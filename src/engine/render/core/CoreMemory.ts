/**
 * The render core's module and its memory, from the TypeScript side (ADR 0827; `api-and-models.md` section 4.4).
 *
 * The committed module (`./wasm/myco_render.wasm`) is instantiated once a page or process, and only when
 * {@link CoreMemory.load} is called: nothing here runs, and the module is not fetched, until then. The first thing
 * asked of it is `abi_version()` (`checkAbiVersion`). Its null-device build (`./wasm/myco_render_null.wasm`, a
 * {@link CoreDevice} of `"null"`) is a second instance, loaded only by `load("null")`; the worker build's page-side
 * module (`./wasm/myco_render_page.wasm`, {@link CoreBuild} `"page"`, task W2) a third, loaded only by `load("page")`.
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
 * **The masks block** (layout revision 7, the group call): two bit sets at `seam_masks_ptr()`, {@link CoreMemory.seamLeave}
 * then {@link CoreMemory.seamDone}, each sized from `Capacities.passes` by `frame_begin`. Its address is looked at
 * again with the tables', after every call on the may-grow list (`execute_group` is one), so its views follow the same
 * rule. A frame `frame_begin` refused may have grown it: no group runs after a refused frame, and the next accepted
 * one, whose pass capacity is at least as large, sizes the views again.
 *
 * Looking again costs about 120 calls into the module and allocates nothing while no address changed; `sync` alone
 * is one comparison.
 *
 * **An instance that threw or trapped is dead** (task FX13; `layouts.md`, "A core instance that threw or trapped"). The
 * module is built with `panic = "abort"`, and an exception a browser call throws passes through it without unwinding:
 * either way the core's borrow stays held and its state is half written, so nothing can be asked of that instance
 * again. Every export of {@link CoreMemory.call} is called inside one `try` (made once an export, when the memory is
 * made: a call costs no closure and no object): whatever comes out of the module, a `WebAssembly.RuntimeError` or
 * anything else, marks the memory {@link CoreMemory.dead} with {@link CoreMemory.death} (the panic's text from
 * `panic_ptr` when the module wrote one) and is thrown on to the caller; every later call throws that death at once,
 * **without entering the module** (the calls that only give something back answer 0 instead, `GIVES_BACK`, so what
 * is built on the core can be let go of to its end). A panic outside a call (a callback the browser runs) is found by
 * {@link CoreMemory.panicked}, which a host asks once a frame. The views stay readable and writable (the memory is
 * still there), so a writer that goes on for the rest of a frame harms nothing. {@link CoreMemory.load} gives a new
 * instance of the build once the one it has is dead.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { wasmModuleSource } from "../../wasm/moduleSource";
import { CAPACITIES, checkAbiVersion, EXPORT_CLASS, makeViews, MAY_GROW, seamMaskWords, STATUS_OK, TABLES, type ExportName, type TableViews } from "./abi";

// The null-device build (`myco_render_null.js`) declares the same functions: one type stands for both.
type Glue = typeof import("./wasm/myco_render.js");
type Raw = import("./wasm/myco_render.js").InitOutput;

/**
 * Which build of the module a core runs on, as a backend (ADR 0540 treats the null device as one): `"gpu"`, the
 * browser's (`myco_render.wasm`: a `GPUDevice` attached with `device_attach_web`), or `"null"`, the same module over
 * `render-null`'s recording device (`myco_render_null.wasm`, seam T15: attached with `device_attach_null`, it draws
 * nothing and logs every draw, `draw_log`), for unit tests and headless runs. Each build is loaded only when asked for:
 * a page that never asks for `"null"` never fetches its module.
 */
export type CoreDevice = "gpu" | "null";

/** The exports that take or return JavaScript values: the glue's functions stand in for the raw ones. */
const GLUE_CALLS = ["device_attach_web", "present_surface_attach", "seam_texture_import", "source_hash", "texture_import"] as const;
type GlueCalls = Pick<Glue, (typeof GLUE_CALLS)[number]>;

/**
 * Layout revision 7's exports (`docs/plans/2026-12-render-core-stages-rev7.md` section 2) with their arguments named,
 * where the generated glue names them `a`, `b`. Each returns what section 2 says: a status (`STATUS_*`), an address,
 * a count or a bit set, as the signed `i32` WebAssembly returns.
 */
interface Revision7Calls {
  /** A2 (task C2): the pass rows of group `group` (`GROUP_DEPTH`) but those in the masks block's `leave`; a status. */
  execute_group(group: number): number;
  /** A0: the masks block's address (`leave`, then `done`), 0 before the first `frame_begin` with a pass. */
  seam_masks_ptr(): number;
  /** A1 (task B5): occluder geometry `id` from the `OccluderGeometry` record at `descPtr`; a status. */
  occlusion_geometry(id: number, descPtr: number): number;
  /** A1 (task B5): occluder `id` from the `Occluder` record at `descPtr`; a status. */
  occlusion_occluder(id: number, descPtr: number): number;
  /** A0 (task B5): `OcclusionOut` as six `u32` at `outPtr`; a status. */
  occlusion_block(outPtr: number): number;
  /** A0 (task B9): the counts, or one column of `LightsOut`, `which` one of `LIGHTS_BLOCK_*`, at `outPtr`; a status. */
  lights_block(which: number, outPtr: number): number;
  /** A0 (task C18): `LocalOut` as ten `u32` at `outPtr`; a status. */
  local_casters(outPtr: number): number;
  /** A0 (task B6b): the bit set of instance streams with a run this frame (bit `i`: table 13's column `i`). */
  batch_writes(): number;
  /** A0 (task B6b): stream `stream`'s runs as `[first, count]` pairs at `outPtr`, at most `BATCH_RUNS_MOST`; how many. */
  batch_written(stream: number, outPtr: number): number;
  /** A0 (task B8): the skin palette arena's address (`Capacities.palette_joints × 12` f32), 0 while none. */
  skin_palette_ptr(): number;
}

/**
 * The host's buffers on the core's device and their readbacks (CM3, seam S0b; `render-wasm/src/exports/buffers.rs`,
 * which gives each call's contract), with their arguments named. Sizes and offsets are bytes, multiples of 4; a
 * status is a `STATUS_*`. `HostBuffers.ts` is their caller.
 */
export interface BufferCalls {
  /** A1: the address of at least `length` bytes on a 4-byte boundary, kept until the next call; 0: refused, or `length` 0 (which gives the block back). */
  buffer_stage(length: number): number;
  /** A2: a buffer of `bytes` bytes with `usage` (bits of WebGPU's `GPUBufferUsage` but the map bits); its handle, 0 when refused. */
  buffer_alloc(bytes: number, usage: number): number;
  /** A2: `length` bytes at `ptr` into buffer `buffer` at byte `offset`; a status. */
  buffer_write(buffer: number, offset: number, ptr: number, length: number): number;
  /** A2: destroys buffer `buffer`; a status. */
  buffer_free(buffer: number): number;
  /** A2: asks for `bytes` bytes of buffer `buffer` from byte `offset`, answered a later frame under `channel`; a status. */
  readback_request(buffer: number, offset: number, bytes: number, channel: number): number;
  /** A0: the oldest answered readback into the `capacity` bytes at `outPtr` (a 12-byte header, then its bytes); the bytes it takes in all, 0: none. More than `capacity`: not taken. */
  readback_take(outPtr: number, capacity: number): number;
}

/**
 * The host's passes (CM3 task D8a; `render-wasm/src/exports/passes.rs`, which gives each call's contract), with their
 * arguments named. The record `pass_declare` reads is the layout's (`PASS_RECORD_*`, layout revision 12).
 * `frame/hostPasses.ts` is their caller. Absent from the page-side module of the worker build (it has no device).
 */
export interface PassCalls {
  /** A2: declares the host pass the record at `ptr` (`length` bytes of the module's memory) describes; its handle (never 0), 0 when refused. Needs no device. */
  pass_declare(ptr: number, length: number): number;
  /** A1: ends host pass `pass`: no later frame runs it and its handle is dead; a status (`STATUS_BAD_ARGUMENT`: a handle that names no pass). */
  pass_free(pass: number): number;
  /** A1: 1 when host pass `pass` ran in the last core frame drawn (its pipelines ready, its buffers there), else 0. */
  pass_ran(pass: number): number;
}

/**
 * The core's registry of material shaders, plugins and features (CM3 seam S0h;
 * `render-wasm/src/exports/materials.rs`, which gives each call's contract), with their arguments named. The record
 * the two register calls read is the registry's own (`layouts.md` section 15, "The registry").
 * `frame/shaderRegistry.ts` is their caller. Absent from the page-side module of the worker build (it has no
 * registry).
 */
export interface MaterialCalls {
  /** A1: registers the material shader the record at `ptr` (`length` bytes of the module's memory) describes; 1 when it is registered (now, or before with the same bytes), 0 when refused. Needs no device. */
  material_shader_register(ptr: number, length: number): number;
  /** A1: registers the plugin the record at `ptr` describes, its code and the feature that turns it on; 1 or 0 as `material_shader_register`. */
  material_plugin_register(ptr: number, length: number): number;
  /** A1: the bit of the feature named by the `length` UTF-8 bytes at `ptr`, plus 1 (a name with no bit is given the next); 0 when refused. */
  material_feature(ptr: number, length: number): number;
  /** A0: how many refusals the registry has counted; with `outLength` of 4 or more, the last one's words at `outPtr` (their byte length as a `u32`, then as many of the UTF-8 bytes as fit). */
  material_refusals(outPtr: number, outLength: number): number;
}

/**
 * A cluster model's records and its pages' bytes into the core (CM3 task D8b″;
 * `render-wasm/src/exports/clusters.rs`, which gives each call's contract), with their arguments named. The block
 * `cluster_records` reads is the store's (`layouts.md` section 15, "The clusters' records").
 * `frame/clusterRows.ts` is their caller. Absent from the page-side module of the worker build (it has no store).
 */
export interface ClusterCalls {
  /** A1: takes in the records of the cluster model whose row `model` is the handle of, from the block at `ptr` (`length` bytes); the token for the row's `data` (never 0), 0 when refused. `length` 0 forgets the model's records and pages. Needs no device. */
  cluster_records(model: number, ptr: number, length: number): number;
  /** A1: puts page `page` (its index in the model) of model `model` in the pool, from the `length` bytes at `ptr`; 1 when it is in, 0 when refused. `length` 0 takes it out. The next core frame writes the bytes to the device. */
  cluster_page(model: number, page: number, ptr: number, length: number): number;
  /** A0: the size in bytes the pool never grows past becomes `bytes` (0: unchanged); the limit in effect. */
  cluster_pool_limit(bytes: number): number;
  /** A0: the error in pixels under which a cluster is drawn and not refined becomes `pixels` for every cluster view (the tier's `clusterPixelError` over its `lodBias`; 0: unchanged); the threshold in effect. */
  cluster_pixel_error(pixels: number): number;
  /** A0: how many times the pool's bytes were lost (every page is handed again when it steps); with `outLength` of 4 or more, the state's words at `outPtr` (that count, the pages in, the models in, the pool's bytes, the bytes used, a version, the marks' frame and their drawn and wanted pages, the pool's limit, the last refusal's code plus 1). */
  cluster_state(outPtr: number, outLength: number): number;
  /** A0: how many calls the store refused; with `outLength` of 4 or more, the last one's words at `outPtr` (their byte length as a `u32`, then as many of the UTF-8 bytes as fit). */
  cluster_refusals(outPtr: number, outLength: number): number;
}

/**
 * The generated kernels' texts (CM4, task KT; `render-wasm/src/exports/kernel_texts.rs`, which gives each call's
 * contract). `kernelTexts.ts` is their caller. Absent from the page-side module of the worker build (no passes).
 */
export interface KernelTextCalls {
  /** A0: the modules whose text a pass waits for, a bit each. */
  kernel_texts_wanted(): number;
  /** A1: the address of `length` bytes for the next `kernel_text`; 0 when refused. */
  kernel_text_stage(length: number): number;
  /** A1: takes module `module`'s file from `length` bytes at `ptr`, or with 0 bytes that it did not load; 1 when taken. */
  kernel_text(module: number, ptr: number, length: number): number;
}

/**
 * Every export of the module (`api-and-models.md` section 5.1), by its name there. A pointer comes back as the
 * signed `i32` WebAssembly returns: read it with `>>> 0`.
 */
export type CoreCalls = Pick<
  Omit<Raw, keyof GlueCalls | keyof Revision7Calls | keyof BufferCalls | keyof PassCalls | keyof MaterialCalls | keyof ClusterCalls | keyof KernelTextCalls> &
    GlueCalls &
    Revision7Calls &
    BufferCalls &
    PassCalls &
    MaterialCalls &
    ClusterCalls &
    KernelTextCalls,
  ExportName
>;

/** A generated table: an entry of `TABLES`. */
export type CoreTable = (typeof TABLES)[number];

/**
 * The row tables the page writes: those with handles, dirty groups and a log of written rows. The one list of them
 * on the TypeScript side, in id order: the drawable table and tables 2 to 5 (the proof), the light table (14), the
 * probe table (15), the fog volume table (16), the LOD group table (19, layout revision 7), and layout revision 11's row tables: skin instances (21), static blocks
 * (23), cluster models (24), cluster pages (25), crowd archetypes (26), terrains (28), terrain details (30) and
 * lightmaps (31), and revision 15's decals (32) and field instances (33). Revision 11's lists (22 morph weights, 27 crowd agents, 29 terrain
 * patches) are rewritten whole each frame, with no handles, and are not here.
 */
export const ROW_TABLE_IDS = [1, 2, 3, 4, 5, 14, 15, 16, 19, 21, 23, 24, 25, 26, 28, 30, 31, 32, 33] as const;
/** A row table's id: an entry of {@link ROW_TABLE_IDS}. */
export type RowTableId = (typeof ROW_TABLE_IDS)[number];
const ROW_TABLES = ROW_TABLE_IDS.length;
/** By table id: its place in {@link ROW_TABLE_IDS}. */
const ROW_SLOT = new Uint8Array(ROW_TABLE_IDS[ROW_TABLES - 1] + 1);
for (let slot = 0; slot < ROW_TABLES; slot++) ROW_SLOT[ROW_TABLE_IDS[slot]!] = slot;

/**
 * The exports that only give something back to the core (a row, a mesh's geometry, a texture, a buffer, a host pass, a
 * present surface, an import slot's hold). On a dead instance each answers 0 (`STATUS_OK`; for `mesh_free`, "held
 * nothing") and does not throw: what it would free went with the instance's memory, and the parts built on a core are
 * let go of through these (their `dispose`), which must run to its end for what they hold outside the core.
 */
const GIVES_BACK: ReadonlySet<string> = new Set<ExportName>(["table_free", "mesh_free", "texture_free", "buffer_free", "pass_free", "present_surface_release", "seam_texture_release"]);

const NO_LOG = new Uint32Array(0);
/** The most bytes of a panic's text the module's block holds after its length (`render-wasm/src/panic.rs`: 4 KiB less the length). */
const PANIC_TEXT_MOST = 4092;

/**
 * A build of the module, as {@link CoreMemory.load} takes it: a {@link CoreDevice}, or `"page"`, the page-side module
 * of the worker build (`myco_render_page.wasm`, `native/render/crates/render-page`, about 80 KB): the staging store
 * (every table, the row tables' handles, dirty masks and logs, the write window), the worker's packet writer
 * (`packet_pack`), view planning and the queries, with no planner, no device and no glue. Its exports of the core's names
 * have the core's contract, so a host, its writers and its views run over it as over the core; the exports it lacks (the
 * device's, the plan's, the textures') are absent from {@link CoreMemory.call}.
 */
export type CoreBuild = CoreDevice | "page";

/**
 * Each build's one live instance, by {@link CoreBuild}: made on the first `load` that asks for it, and made again by the
 * first `load` after it died (`memory` is the instance once `loading` settled).
 */
const builds: Partial<Record<CoreBuild, { loading: Promise<CoreMemory>; memory: CoreMemory | null }>> = {};

/** The builds whose glue holds an instance (live or dead): the next one is made through its reset (`glueModule`). */
const instanced = new Set<CoreBuild>();

/** The null build's glue and module: reached only by `load("null")`, so a page bundles its fetch in a chunk it never loads. */
async function nullModule(): Promise<{ glue: Glue; source: URL | Uint8Array }> {
  const glue = (await import("./wasm/myco_render_null.js")) as unknown as Glue;
  return { glue, source: await wasmModuleSource(new URL("./wasm/myco_render_null.wasm", import.meta.url)) };
}

/** The page-side module, compiled once: every instance of it is made from this. */
let pageCompiled: Promise<WebAssembly.Module> | null = null;

/**
 * The page-side module, instantiated: it imports nothing and has no glue, so it is compiled and instantiated as it is,
 * a new instance each call. Reached only by `load("page")`.
 */
async function pageModule(): Promise<Raw> {
  pageCompiled ??= (async () => {
    const source = await wasmModuleSource(new URL("./wasm/myco_render_page.wasm", import.meta.url));
    const bytes = source instanceof URL ? await (await fetch(source)).arrayBuffer() : source;
    return WebAssembly.compile(bytes as BufferSource);
  })();
  const compiling = pageCompiled;
  try {
    const instance = await WebAssembly.instantiate(await compiling, {});
    return instance.exports as unknown as Raw;
  } catch (err) {
    if (pageCompiled === compiling) pageCompiled = null; // the next load fetches and compiles again
    throw err;
  }
}

/**
 * A new instance of a build whose glue already holds one (`again`), or its first. The glue keeps one instance at a
 * time: `__wbg_reset_state` (wasm-bindgen's, asked for by `native/render/build.mjs`) instantiates the compiled module
 * again in its place, after which the glue's functions and `initSync()`'s answer are the new instance's, and a closure
 * the instance before handed the browser throws rather than run in the new one's memory. A glue built without it
 * cannot give a second instance: the load rejects and says how to rebuild.
 */
async function glueModule(device: CoreDevice, again: boolean): Promise<{ glue: Glue; raw: Raw }> {
  if (!again) {
    if (device === "null") {
      const { glue, source } = await nullModule();
      return { glue, raw: await glue.default({ module_or_path: source }) };
    }
    const glue = await import("./wasm/myco_render.js");
    return { glue, raw: await glue.default({ module_or_path: await wasmModuleSource(new URL("./wasm/myco_render.wasm", import.meta.url)) }) };
  }
  // The glue kept the compiled module: nothing is fetched or compiled for the next instance.
  const glue = device === "null" ? ((await import("./wasm/myco_render_null.js")) as unknown as Glue) : await import("./wasm/myco_render.js");
  const reset = (glue as { __wbg_reset_state?: () => void }).__wbg_reset_state;
  if (typeof reset !== "function") throw new Error("The render core's module instance is dead, and this build of its glue cannot make another (it has no __wbg_reset_state): run `npm run build:render`.");
  reset();
  // With an instance in place `initSync` answers its exports and reads no argument.
  return { glue, raw: (glue.initSync as (module?: unknown) => Raw)() };
}

/**
 * What every call on a dead instance throws (the file's header, "An instance that threw or trapped is dead"): `cause`
 * is what came out of the module first, `panic` the module's panic text (`panic_ptr`), empty when it wrote none (an
 * exception a browser call threw through it, a trap that is no Rust panic). `why` is the death in a phrase, for whoever
 * says it on the console.
 */
export class CoreDeadError extends Error {
  constructor(
    readonly panic: string,
    cause: unknown,
    readonly why: string = panic ? `the module panicked: ${panic}` : `a call into the module threw ${describe(cause)}`,
  ) {
    super(`The render core's module instance is dead: a call into it threw or trapped${panic ? ` (${panic})` : ""}, so nothing more can be asked of it. First thrown: ${describe(cause)}`, { cause });
    this.name = "CoreDeadError";
  }
}

function describe(thrown: unknown): string {
  if (thrown instanceof Error) return `${thrown.name}: ${thrown.message}`;
  try {
    return String(thrown);
  } catch {
    return "a value with no text";
  }
}

/** The page-side module's stand-in for the glue: it has none of the glue's calls. */
const NO_GLUE = {} as Glue;

/**
 * Task W11: who takes the bytes the page's writers hand the page-side module ({@link CoreMemory.tap}): each is the
 * caller's bytes copied out of the module's memory into a buffer of its own, the tap's to keep. Called for what the
 * module took: a mesh's room committed, a texture allocated, a level taken (`texture_write` answered 1), a texture freed.
 */
export interface UploadTap {
  /** Mesh `mesh`'s bytes as its room held them at the commit: vertices in `layout`, then indices from the next 4-byte boundary. */
  meshCommitted(mesh: number, layout: number, vertexBytes: number, indexBytes: number, bytes: ArrayBuffer): void;
  /** Mesh `mesh`'s geometry was freed (`mesh_free`, on a build of the module that has it; CM3 task W12a). */
  meshFreed?(mesh: number): void;
  /** Texture `texture` was made: `layers` is 1 for a plain texture, more for a 2D array (`texture_alloc`'s depth; CM3's seam S0i). */
  textureAllocated(texture: number, width: number, height: number, format: number, mips: number, layers: number): void;
  /** Level `mip` of layer `layer` of `texture` was taken (`layer` is 0 for a plain texture). */
  textureWritten(texture: number, mip: number, bytes: ArrayBuffer, layer: number): void;
  textureFreed(texture: number): void;
}

/** The module, its memory and the current views of every table. */
export class CoreMemory {
  /**
   * The page's one live instance of the module's `device` build (`"gpu"` unless asked), instantiated on the first call
   * for that build, and **again by the first call after that instance died** ({@link dead}): the dead one's memory is
   * let go of (whoever still holds its `CoreMemory` gets {@link CoreDeadError} from every call), and the build's glue,
   * which keeps one instance, serves the new one from then on. Rejects when the module was built for another layout
   * than this engine (`checkAbiVersion`: the message names both and the command to rebuild), and when a dead instance
   * cannot be replaced; a load that rejected is not kept, so the next call tries again.
   */
  static load(device: CoreBuild = "gpu"): Promise<CoreMemory> {
    const held = builds[device];
    // Looked up in the panic block, not only among the deaths a call saw: a callback may have panicked while the
    // instance had no host to look (after the last one's `dispose`).
    if (held && !held.memory?.panicked()) return held.loading;
    const made = async (): Promise<CoreMemory> => {
      if (device === "page") {
        const raw = await pageModule();
        checkAbiVersion(raw.abi_version());
        return new CoreMemory(NO_GLUE, raw);
      }
      const { glue, raw } = await glueModule(device, instanced.has(device));
      instanced.add(device);
      checkAbiVersion(raw.abi_version());
      return new CoreMemory(glue, raw);
    };
    const slot: { loading: Promise<CoreMemory>; memory: CoreMemory | null } = { memory: null, loading: made() };
    builds[device] = slot;
    void slot.loading.then(
      (memory) => (slot.memory = memory),
      () => {
        // The caller hears the rejection through `loading`; it is not the build's answer for the page's life.
        if (builds[device] === slot) delete builds[device];
      },
    );
    return slot.loading;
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
  /** Words in each half of the masks block: what the core sized it for (the largest of an accepted `frame_begin`). */
  private maskWords = 0;
  private masksPtr = 0;
  private leave = NO_LOG;
  private done = NO_LOG;

  private constructor(glue: Glue, raw: Raw) {
    this.raw = raw;
    this.memory = raw.memory;
    const grows = new Set<string>(MAY_GROW);
    const fromGlue = new Set<string>(GLUE_CALLS);
    // A promise an export answered has settled: the tables are looked at again, inside the death's `try` as a call is.
    const settled = <T>(out: T): T => {
      if (this.gone !== null) return out;
      try {
        this.refresh();
      } catch (err) {
        throw this.died(err);
      }
      return out;
    };
    const call: Record<string, unknown> = {};
    for (const name of Object.keys(EXPORT_CLASS)) {
      const fn = (fromGlue.has(name) ? glue[name as keyof GlueCalls] : raw[name as keyof Raw]) as ((...args: unknown[]) => unknown) | undefined;
      // A build without the export (the page-side module has no device, plan or texture calls): absent, as a caller
      // that asks whether the module has it (`frame/materialTextures.ts`) expects.
      if (typeof fn !== "function") continue;
      // The one place an exception out of the module is caught (the file's header): each export's function is made
      // here, once, so a call makes nothing. Five arguments is the most an export takes; a WebAssembly function ignores
      // those past its own.
      const gives = GIVES_BACK.has(name);
      call[name] = !grows.has(name)
        ? (a: unknown, b: unknown, c: unknown, d: unknown, e: unknown): unknown => {
            if (this.gone !== null) {
              if (gives) return 0;
              throw this.gone;
            }
            try {
              return fn(a, b, c, d, e);
            } catch (err) {
              throw this.died(err);
            }
          }
        : (a: unknown, b: unknown, c: unknown, d: unknown, e: unknown): unknown => {
            if (this.gone !== null) {
              if (gives) return 0;
              throw this.gone;
            }
            try {
              const out = fn(a, b, c, d, e);
              this.refresh();
              return out instanceof Promise ? out.then(settled) : out;
            } catch (err) {
              throw this.died(err);
            }
          };
    }
    // The logs hold what the last `frame_begin` that returned Ok asked for (`log_ptr`'s contract in the core's scene).
    call.frame_begin = (capacities: number, settings: number): number => {
      if (this.gone !== null) throw this.gone;
      try {
        const status = raw.frame_begin(capacities, settings);
        if (this.memory.buffer !== this.buffer) this.refresh(); // the record is read through the memory as it is now
        if (status === STATUS_OK) {
          const asked = this.record.getUint32((capacities >>> 0) + CAPACITIES.fields.logRows.offset, true);
          if (asked > this.logCapacity) this.logCapacity = asked;
          // The masks block grows with the pass capacity and never shrinks (`SeamMasks::reserve`).
          const words = seamMaskWords(this.record.getUint32((capacities >>> 0) + CAPACITIES.fields.passes.offset, true));
          if (words > this.maskWords) this.maskWords = words;
        }
        this.refresh();
        return status;
      } catch (err) {
        throw this.died(err);
      }
    };
    call.core_init = (config: number, length: number): number => {
      if (this.gone !== null) throw this.gone;
      try {
        const status = raw.core_init(config, length);
        if (status === STATUS_OK) this.logCapacity = this.maskWords = 0;
        this.refresh();
        return status;
      } catch (err) {
        throw this.died(err);
      }
    };
    call.core_dispose = (): void => {
      if (this.gone !== null) throw this.gone;
      try {
        raw.core_dispose();
        this.logCapacity = this.maskWords = 0;
        this.refresh();
      } catch (err) {
        throw this.died(err);
      }
    };
    if (glue === NO_GLUE) this.tapBytes(call);
    this.call = call as unknown as CoreCalls;
    // Where the module writes a panic's text (`panic_ptr`: static, so the address holds for the instance's life); 0 on
    // a build without one (the page-side module).
    this.panicAt = typeof raw.panic_ptr === "function" ? raw.panic_ptr() >>> 0 : 0;
    this.refresh();
  }

  /** The death every later call throws; null while the instance lives. */
  private gone: CoreDeadError | null = null;
  private readonly panicAt: number;

  /** The instance threw or trapped (the file's header): nothing more can be asked of it, and `load` gives another. */
  get dead(): boolean {
    return this.gone !== null;
  }

  /** Why the instance is dead (what every call on it throws); null while it lives. */
  get death(): CoreDeadError | null {
    return this.gone;
  }

  /**
   * Whether the module has panicked, looked up in its panic block (one read of the memory, no call): true marks the
   * instance {@link dead}. It finds a panic no call saw: one in a callback the browser ran (a pipeline's promise, a
   * mapped buffer), after which the instance's state is as half written as after any other. A host asks once a frame.
   * Always false on a build with no panic block (the page-side module).
   */
  panicked(): boolean {
    if (this.gone !== null) return true;
    const at = this.panicAt;
    if (at === 0) return false;
    try {
      // The record is a view of the memory as it was at the last look: look again when it grew since.
      if (this.memory.buffer !== this.buffer) this.refresh();
      if (this.record.getUint32(at, true) === 0) return false;
      this.died(new Error("the module panicked outside a call (in a callback the browser ran)"));
    } catch (err) {
      this.died(err);
    }
    return true;
  }

  /**
   * Gives the instance up as {@link dead} for something it did not do (`why`, a phrase): a call that answers later never
   * answered, so an exception left it where no call saw it (the attach, `CoreHost.attachDevice`). Nothing once it is dead.
   */
  giveUp(why: string): void {
    if (this.gone === null) this.gone = new CoreDeadError("", new Error(why), why);
  }

  /** Marks the instance dead for `thrown`, what came out of the module (once: the first death stands). Returns `thrown`, for the caller to throw on. */
  private died(thrown: unknown): unknown {
    if (this.gone === null) {
      let panic = "";
      try {
        const at = this.panicAt, buffer = this.memory.buffer;
        const length = at === 0 ? 0 : Math.min(new DataView(buffer).getUint32(at, true), PANIC_TEXT_MOST);
        if (length > 0) panic = new TextDecoder().decode(new Uint8Array(buffer, at + 4, length).slice()).trim();
      } catch {
        // a memory that cannot be read has no text to give
      }
      this.gone = new CoreDeadError(panic, thrown);
    }
    return thrown;
  }

  /**
   * Task W11: the page-side module's bytes calls, watched for {@link CoreMemory.tap}. The module keeps no bytes (a mesh
   * marked for picking keeps its own copy of positions and indices there), so while a tap is set the bytes a caller
   * hands it are copied out first, into a buffer of their own the tap is given. Nothing is copied while none is set.
   */
  private tapBytes(call: Record<string, unknown>): void {
    type Fn = (...args: number[]) => number;
    const mesh_alloc = call.mesh_alloc as Fn | undefined, mesh_commit = call.mesh_commit as Fn | undefined;
    const texture_alloc = call.texture_alloc as Fn | undefined, texture_write = call.texture_write as Fn | undefined, texture_free = call.texture_free as Fn | undefined;
    /** Each mesh handle's room from `mesh_alloc` until its commit: address, vertex bytes, index bytes, layout. */
    const rooms = new Map<number, readonly [number, number, number, number]>();
    if (mesh_alloc && mesh_commit) {
      call.mesh_alloc = (mesh: number, vertexBytes: number, indexBytes: number, layout: number): number => {
        const at = mesh_alloc(mesh, vertexBytes, indexBytes, layout) >>> 0;
        if (at !== 0 && this.tap) rooms.set(mesh, [at, vertexBytes, indexBytes, layout]);
        return at;
      };
      call.mesh_commit = (mesh: number): number => {
        const room = rooms.get(mesh);
        if (room) {
          rooms.delete(mesh);
          const [at, vertexBytes, indexBytes, layout] = room;
          // vertices, then indices from the next 4-byte boundary: the room as `mesh_alloc` laid it out
          const length = Math.ceil(vertexBytes / 4) * 4 + indexBytes;
          this.tap?.meshCommitted(mesh, layout, vertexBytes, indexBytes, new Uint8Array(this.memory.buffer, at, length).slice().buffer);
        }
        return mesh_commit(mesh);
      };
    }
    // CM3 task W12a: a mesh's geometry freed, on a build that has `mesh_free` (task D24's): the worker frees its own.
    const mesh_free = call.mesh_free as Fn | undefined;
    if (mesh_free) {
      call.mesh_free = (mesh: number): number => {
        rooms.delete(mesh);
        const out = mesh_free(mesh);
        this.tap?.meshFreed?.(mesh);
        return out;
      };
    }
    if (texture_alloc && texture_write && texture_free) {
      call.texture_alloc = (width: number, height: number, depth: number, format: number, mips: number): number => {
        const texture = texture_alloc(width, height, depth, format, mips) >>> 0;
        if (texture !== 0) this.tap?.textureAllocated(texture, width, height, format, mips, depth >>> 0);
        return texture;
      };
      // `layer` is the call's last argument, so a caller that names none writes layer 0 (a plain texture's only one).
      call.texture_write = (texture: number, mip: number, ptr: number, length: number, layer = 0): number => {
        // copied before the call, which gives the staging block back
        const bytes = this.tap ? new Uint8Array(this.memory.buffer, ptr >>> 0, length >>> 0).slice().buffer : null;
        const taken = texture_write(texture, mip, ptr, length, layer) >>> 0;
        if (taken === 1 && bytes) this.tap?.textureWritten(texture, mip, bytes, layer >>> 0);
        return taken;
      };
      call.texture_free = (texture: number): number => {
        const status = texture_free(texture) >>> 0;
        if (status === STATUS_OK) this.tap?.textureFreed(texture);
        return status;
      };
    }
  }

  /**
   * Task W11, the page-side module only: who is handed the bytes the page's writers give the module (`UploadTap`), the
   * worker surface's page half while it lives; null: nobody, and nothing is copied.
   */
  tap: UploadTap | null = null;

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
    return this.logs[ROW_SLOT[table]!] ?? NO_LOG;
  }

  /** How many rows a writer may put in each log: past it a writer only raises the count (ruling R40). */
  get logRows(): number {
    return this.logCapacity;
  }

  /**
   * The group call's masks block (layout revision 7, `seam_masks_ptr`): `leave`, the bit set the host writes after
   * `plan` and before `execute_group` (bit `i`: the group's `i`-th pass row in row order). Each half holds
   * `ceil(Capacities.passes / 32)` words of the largest pass capacity an accepted `frame_begin` asked; empty before the
   * first. A view like the tables': it holds until the next call on the may-grow list or growth of the memory.
   */
  get seamLeave(): Uint32Array {
    return this.leave;
  }

  /** The masks block's other half: `done`, the bit set `execute_group` writes (the rows the core encoded). */
  get seamDone(): Uint32Array {
    return this.done;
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
    if (this.memory.buffer !== this.buffer) this.resync();
  }

  /** {@link sync}'s look, which asks the module: not of a dead instance (its views stay as they were), and a throw out of it is a death. */
  private resync(): void {
    if (this.gone !== null) return;
    try {
      this.refresh();
    } catch (err) {
      throw this.died(err);
    }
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
      const id = ROW_TABLE_IDS[t]!;
      // A table's log exists once it has a row (`reserve_row_table` in the core's scene): a table nobody asked for is not asked.
      const ptr = this.rows[id - 1] ? raw.log_ptr(id) >>> 0 : 0;
      const length = ptr ? 1 + this.logCapacity : 0;
      if (!replaced && ptr === this.logPtrs[t] && length === this.logLengths[t] && this.logs[t]) continue;
      this.logPtrs[t] = ptr;
      this.logLengths[t] = length;
      this.logs[t] = ptr ? new Uint32Array(buffer, ptr, length) : NO_LOG;
      changed = true;
    }
    const masks = raw.seam_masks_ptr() >>> 0;
    const words = masks ? this.maskWords : 0;
    if (replaced || masks !== this.masksPtr || words !== this.leave.length) {
      this.masksPtr = masks;
      this.leave = words ? new Uint32Array(buffer, masks, words) : NO_LOG;
      this.done = words ? new Uint32Array(buffer, masks + words * 4, words) : NO_LOG;
      changed = true;
    }
    if (changed) this.count++;
  }
}
