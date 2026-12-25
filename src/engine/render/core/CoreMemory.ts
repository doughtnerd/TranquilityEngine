/**
 * The render core's module and its memory, from the TypeScript side (ADR 0827; `api-and-models.md` section 4.4).
 *
 * The committed module (`./wasm/myco_render.wasm`) is instantiated once a page or process, and only when
 * {@link CoreMemory.load} is called: nothing here runs, and the module is not fetched, until then. The first thing
 * asked of it is `abi_version()` (`checkAbiVersion`).
 *
 * **Views.** The core's tables are columns in the module's linear memory; TypeScript reads and writes them through
 * typed arrays over that memory ({@link CoreMemory.views}, {@link CoreMemory.log}). Two things end a view's life:
 *
 * - **The core moves a table to a larger block.** That happens only inside a call on the generated may-grow list
 *   (`MAY_GROW`), which includes `frame_begin`, **refused or not** (ruling R42). Every such call is made through
 *   {@link CoreMemory.call}, which looks at every table's addresses again when the call returns and makes new views
 *   where one changed.
 * - **The memory grows**: its buffer is replaced and every view over the old one is detached (it reads as empty and
 *   a write through it is lost without an error). A call on the may-grow list is where the core grows it on purpose,
 *   but anything that allocates in the module can (the glue's own strings, a device call, a caller of
 *   `memory.grow`), so the list is not the test. The test is the memory itself: {@link CoreMemory.sync}
 *   compares `memory.buffer` with the buffer the views were made over, in every build, and makes them again when it
 *   is another. The host calls it at every point of a frame where views are taken.
 *
 * {@link CoreMemory.epoch} counts the times views were made again: whoever keeps views in fields of its own (a
 * writer's hot path) keeps the epoch with them and takes them again when it differs. A stale view is never an error
 * to throw each frame: it is taken again and the write goes on.
 *
 * **How long a view holds.** From when it is taken until the next call on the may-grow list, or the next growth of
 * the memory: so within `write` (between `frame_begin` and `plan`) and within `apply` (after `plan`) unless the feed
 * itself calls something that grows. `frame_open`, which opens the write window before `frame_begin` (ruling R55),
 * is not on the list (class A0): views taken before it are good after it, and it is a plain call here.
 *
 * Looking again costs about 120 calls into the module and allocates nothing while no address changed; `sync` alone
 * is one comparison.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { wasmModuleSource } from "../../wasm/moduleSource";
import { CAPACITIES, checkAbiVersion, EXPORT_CLASS, makeViews, MAY_GROW, STATUS_OK, TABLES, type ExportName, type TableViews } from "./abi";

type Glue = typeof import("./wasm/myco_render.js");
type Raw = import("./wasm/myco_render.js").InitOutput;

/** The exports that take or return JavaScript values: the glue's functions stand in for the raw ones. */
const GLUE_CALLS = ["device_attach_web", "seam_texture_import", "source_hash", "texture_import"] as const;
type GlueCalls = Pick<Glue, (typeof GLUE_CALLS)[number]>;

/**
 * Every export of the module (`api-and-models.md` section 5.1), by its name there. A pointer comes back as the
 * signed `i32` WebAssembly returns: read it with `>>> 0`.
 */
export type CoreCalls = Pick<Omit<Raw, keyof GlueCalls> & GlueCalls, Exclude<ExportName, DeclaredAhead>>;

/** Exports a layout revision declared before the module has them: revision 6's `seam_texture_release` (task B20). */
type DeclaredAhead = "seam_texture_release";

/** A generated table: an entry of `TABLES`. */
export type CoreTable = (typeof TABLES)[number];

/** The row tables (ids 1 to 5): those with handles, dirty groups and a log of written rows. */
export type RowTableId = 1 | 2 | 3 | 4 | 5;
const ROW_TABLES = 5;

const NO_LOG = new Uint32Array(0);

let loading: Promise<CoreMemory> | null = null;

/** The module, its memory and the current views of every table. */
export class CoreMemory {
  /**
   * The page's one instance of the module, instantiated on the first call. Rejects when the module was built for
   * another layout than this engine (`checkAbiVersion`: the message names both and the command to rebuild).
   */
  static load(): Promise<CoreMemory> {
    return (loading ??= (async () => {
      const glue = await import("./wasm/myco_render.js");
      const raw = await glue.default({ module_or_path: await wasmModuleSource(new URL("./wasm/myco_render.wasm", import.meta.url)) });
      checkAbiVersion(raw.abi_version());
      return new CoreMemory(glue, raw);
    })());
  }

  /** The module's linear memory. Its `buffer` is replaced when it grows. */
  readonly memory: WebAssembly.Memory;
  /**
   * The module's exports. Those that can move memory (`MAY_GROW`, and `core_init` and `core_dispose`, which make
   * and drop every table) end by looking at the tables again; one that returns a promise looks again when it settles.
   */
  readonly call: CoreCalls;

  private readonly raw: Raw;
  private buffer: ArrayBufferLike | null = null;
  private words = NO_LOG;
  private record = new DataView(new ArrayBuffer(0));
  private count = 0;
  private logCapacity = 0;
  private readonly tables: TableViews<CoreTable>[] = [];
  private readonly ptrs: Uint32Array[] = TABLES.map((table) => new Uint32Array(table.columns.length));
  private readonly rows = new Uint32Array(TABLES.length);
  private readonly logs: Uint32Array[] = [];
  private readonly logPtrs = new Uint32Array(ROW_TABLES);
  private readonly logLengths = new Uint32Array(ROW_TABLES);

  private constructor(glue: Glue, raw: Raw) {
    this.raw = raw;
    this.memory = raw.memory;
    const grows = new Set<string>(MAY_GROW);
    const fromGlue = new Set<string>(GLUE_CALLS);
    const settled = <T>(out: T): T => (this.refresh(), out);
    const call: Record<string, unknown> = {};
    for (const name of Object.keys(EXPORT_CLASS)) {
      const fn = (fromGlue.has(name) ? glue[name as keyof GlueCalls] : raw[name as keyof Raw]) as (...args: unknown[]) => unknown;
      // Five arguments is the most an export takes; a WebAssembly function ignores those past its own.
      call[name] = !grows.has(name)
        ? fn
        : (a: unknown, b: unknown, c: unknown, d: unknown, e: unknown): unknown => {
            const out = settled(fn(a, b, c, d, e));
            return out instanceof Promise ? out.then(settled) : out;
          };
    }
    // The logs hold what the last `frame_begin` that returned Ok asked for (`log_ptr`'s contract in the core's scene).
    call.frame_begin = (capacities: number, settings: number): number => {
      const status = raw.frame_begin(capacities, settings);
      if (this.memory.buffer !== this.buffer) this.refresh(); // the record is read through the memory as it is now
      if (status === STATUS_OK) {
        const asked = this.record.getUint32((capacities >>> 0) + CAPACITIES.fields.logRows.offset, true);
        if (asked > this.logCapacity) this.logCapacity = asked;
      }
      this.refresh();
      return status;
    };
    call.core_init = (config: number, length: number): number => {
      const status = raw.core_init(config, length);
      if (status === STATUS_OK) this.logCapacity = 0;
      this.refresh();
      return status;
    };
    call.core_dispose = (): void => {
      raw.core_dispose();
      this.logCapacity = 0;
      this.refresh();
    };
    this.call = call as unknown as CoreCalls;
    this.refresh();
  }

  /** Grows by one each time a view was made again: views taken at another epoch are not the tables' any more. */
  get epoch(): number {
    return this.count;
  }

  /**
   * The views of `table` as of the last look: one typed array a column, by the column's name (`makeViews`). Empty
   * while the core has not reserved the table. They hold until the next call on the may-grow list or the next growth
   * of the memory: take them again whenever {@link epoch} has changed, and call {@link sync} first where the memory
   * may have grown since.
   */
  views<T extends CoreTable>(table: T): TableViews<T> {
    return this.tables[table.id - 1] as unknown as TableViews<T>;
  }

  /** The rows the core has reserved for the table with this id (`table_capacity`), as of the last look. */
  capacity(table: number): number {
    return this.rows[table - 1] ?? 0;
  }

  /**
   * A row table's log of written rows: element 0 is the count, the rows follow, and there are {@link logRows} of
   * them. Empty (length 0) while the table has no row.
   */
  log(table: RowTableId): Uint32Array {
    return this.logs[table - 1] ?? NO_LOG;
  }

  /** How many rows a writer may put in each log: past it a writer only raises the count (ruling R40). */
  get logRows(): number {
    return this.logCapacity;
  }

  /** The whole memory as 32-bit words, as it is now: for reading what an export wrote at an address. */
  get u32(): Uint32Array {
    return this.words;
  }

  /** The whole memory as it is now: for reading and writing records. */
  get data(): DataView {
    return this.record;
  }

  /**
   * Makes every view again when the memory's buffer is not the one they were made over: the memory grew outside a
   * call this object wraps. One comparison when it did not. Every build runs it; nothing is thrown.
   */
  sync(): void {
    if (this.memory.buffer !== this.buffer) this.refresh();
  }

  /** Looks at every table's addresses again and makes new views where the memory or a table moved. */
  private refresh(): void {
    const raw = this.raw;
    const buffer = this.memory.buffer;
    const replaced = buffer !== this.buffer;
    let changed = replaced;
    if (replaced) {
      this.buffer = buffer;
      this.words = new Uint32Array(buffer);
      this.record = new DataView(buffer);
    }
    for (let t = 0; t < TABLES.length; t++) {
      const table = TABLES[t]!;
      const ptrs = this.ptrs[t]!;
      const capacity = raw.table_capacity(table.id) >>> 0;
      let moved = replaced || capacity !== this.rows[t] || !this.tables[t];
      for (let c = 0; c < ptrs.length; c++) {
        const ptr = raw.table_column_ptr(table.id, c) >>> 0;
        if (ptr !== ptrs[c]) {
          ptrs[c] = ptr;
          moved = true;
        }
      }
      if (!moved) continue;
      this.rows[t] = capacity;
      this.tables[t] = makeViews(buffer, table, { ptr: ptrs, capacity }) as unknown as TableViews<CoreTable>;
      changed = true;
    }
    for (let t = 0; t < ROW_TABLES; t++) {
      const ptr = raw.log_ptr(t + 1) >>> 0;
      const length = ptr ? 1 + this.logCapacity : 0;
      if (!replaced && ptr === this.logPtrs[t] && length === this.logLengths[t] && this.logs[t]) continue;
      this.logPtrs[t] = ptr;
      this.logLengths[t] = length;
      this.logs[t] = ptr ? new Uint32Array(buffer, ptr, length) : NO_LOG;
      changed = true;
    }
    if (changed) this.count++;
  }
}
