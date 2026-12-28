/**
 * @internal The core frame's `PassHost` (CM3 seam S0g, over task D8a's runner; the design's `PassHost.declare`,
 * `api-and-models.md` §2.2): a kernel or a full-screen draw declared from TypeScript as a `PassSpec`
 * (`render/feature/passes.ts`) and run inside the core frame, with no Rust build. `CoreRenderHost.passes` is one.
 *
 * **What a spec becomes.** The core takes a pass as a record of words and text (`pass_declare`; the layout's
 * `PASS_RECORD_*`, layout revision 12, which this file writes from the generated constants) over **host buffers**
 * (`HostBuffers.ts`). A spec names its buffers; this file owns them by name:
 *
 * | `PassSpec` | the record |
 * |---|---|
 * | `kind` | `"compute"`: a kernel. `"fullscreen"`: one triangle over the finished frame (tone mapped, before it is presented), whose module's fragment entry reads `FullscreenOut` |
 * | `phase` | the module of the core frame the pass runs before: `shadows`: the cascade pass; `geometry`: the geometry pass; `lighting`, `opaque`: the colour pass; `sky` to `post`: the tone map; `finish`, `overlay`: the present pass |
 * | `reads` | each a named buffer, bound read-only (`var<storage, read>`), bindings 0 on in the order listed |
 * | `writes` | each a buffer `{ kind: "buffer", name, bytes, lifetime }`, made the first time a spec names it, bound read-write (`var<storage, read_write>`), the bindings after the reads'. `frame` and `persistent` are one lifetime here: until the last pass that names it is freed |
 * | `module`, `entry` | the WGSL text and its entry point (one step) |
 * | `size` | a full-screen pass's is `"view"`; a kernel's is not read |
 * | `dispatch` | `fixed`: the workgroups; `buffer`: three `u32` at `offset` of the named buffer, which an earlier pass wrote (indirect). Not read for a full-screen pass |
 *
 * All bindings are group 0. A full-screen pass draws only in a frame that finishes one (a surface to present to: the
 * tone map ran); a kernel runs in every core frame. A buffer lives until the last pass that names it is freed and {@link HostPasses.release}
 * gave back what {@link HostPasses.buffer} made. Its handle ({@link HostPasses.buffer}) is what the core's buffer
 * port (`coreBuffers.ts`) writes and reads back.
 *
 * **What is refused, by name** (one warning for each pass and reason; the id returned then names nothing, and
 * {@link HostPasses.ran} answers false for it): a `raster` or `copy` pass (the kinds draw; a copy is the graph's);
 * a full-screen pass outside the `finish` and `overlay` phases, or of another `size` than `"view"`; a texture in
 * `writes`, a `previousFrame` read, a `history` lifetime (the graph's textures are not a host pass's yet); a read
 * of a buffer nobody made; a buffer named twice in one spec, or made with another size; `queues`, `enabledBy`, a
 * `view` or `count` dispatch; more than `PASS_RECORD_BINDINGS_MOST` (8) buffers, a module over
 * `PASS_RECORD_MODULE_BYTES_MOST` (64 KiB), more than `PASS_RECORD_PASSES_MOST` (8) passes at once; whatever else
 * the core refuses (text that is no entry point's name). A uniform binding cannot be asked for (a `PassSpec` has no
 * field for it): a kernel declares its inputs as read-only storage.
 *
 * **In a worker** (task W12b; the port `workerCalls(host)`) a declaration goes with the frame's uploads, with this
 * page's buffer numbers for the worker to put its own in, and is taken here at once: what only the core refuses of it is
 * said by the worker and counted (`Results.diagnostics().hostRefusals`). **{@link HostPasses.ran} answers false there**:
 * nothing of the worker's answer says which passes ran. An owner that waits for a pass's result asks for its buffer's
 * readback, whose bytes are what the frame's passes wrote.
 *
 * **A device lost and replaced.** The buffers and the passes' pipelines go with the device. When the core is given
 * its next (`CoreHost.onDeviceAttached`), every buffer is made again under its name, zeroed, and every pass is
 * declared again over them: a pass's id here stays, and it runs again once its pipelines are ready. What a buffer
 * held is gone: who wrote it writes it again (it compares `CoreHost.deviceAttaches`, as every writer does).
 *
 * Nothing here runs in a frame: declaring allocates (the record's bytes), `ran` is one call into the module.
 *
 * Imports the render interface's types, the host's type and ports, and the generated layout.
 */
import type { PassId } from "../../feature/ids";
import type { PassHost, PassPhase, PassSpec } from "../../feature/passes";
import {
  PASS_RECORD_BINDING_WORD_BINDING,
  PASS_RECORD_BINDING_WORD_BUFFER,
  PASS_RECORD_BINDING_WORD_SIZE,
  PASS_RECORD_BINDING_WORD_USE,
  PASS_RECORD_BINDING_WORDS,
  PASS_RECORD_BINDINGS_MOST,
  PASS_RECORD_HEADER_WORDS,
  PASS_RECORD_MODULE_BYTES_MOST,
  PASS_RECORD_PASSES_MOST,
  PASS_RECORD_SIZE_FIXED,
  PASS_RECORD_SIZE_INDIRECT,
  PASS_RECORD_STEP_WORD_A,
  PASS_RECORD_STEP_WORD_B,
  PASS_RECORD_STEP_WORD_C,
  PASS_RECORD_STEP_WORD_ENTRY_LENGTH,
  PASS_RECORD_STEP_WORD_ENTRY_OFFSET,
  PASS_RECORD_STEP_WORD_SIZE,
  PASS_RECORD_STEP_WORDS,
  PASS_RECORD_TARGET_FINISH,
  PASS_RECORD_TARGET_NONE,
  PASS_RECORD_USE_STORAGE_READ,
  PASS_RECORD_USE_STORAGE_READ_WRITE,
  PASS_RECORD_VERSION,
  PASS_RECORD_WORD_BEFORE,
  PASS_RECORD_WORD_BINDING_COUNT,
  PASS_RECORD_WORD_MODULE_LENGTH,
  PASS_RECORD_WORD_MODULE_OFFSET,
  PASS_RECORD_WORD_STEP_COUNT,
  PASS_RECORD_WORD_TARGET,
  PASS_RECORD_WORD_VERSION,
  PASS_RECORD_WORD_WORK,
  PASS_RECORD_WORK_COMPUTE,
  PASS_RECORD_WORK_FULLSCREEN,
} from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import type { PassCalls } from "../CoreMemory";
import { BUFFER_USAGE, HostBuffers } from "../HostBuffers";
import { KEY_RANGE_NAMES } from "../passNames";
import { workerCalls } from "../workerCalls";

/** What a named buffer is made with: a kernel reads and writes it, the host writes it and reads it back, a dispatch reads its sizes. */
const USAGE = BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_SRC | BUFFER_USAGE.COPY_DST | BUFFER_USAGE.INDIRECT;

/** The core frame's module a phase's passes run before, by its key range's name (`passNames.ts`, the core's `keys::Pass`). */
const BEFORE: Readonly<Record<PassPhase, string>> = {
  shadows: "shadows",
  geometry: "gbuffer",
  lighting: "colour",
  opaque: "colour",
  sky: "tonemap",
  decals: "tonemap",
  transmissive: "tonemap",
  transparent: "tonemap",
  post: "tonemap",
  finish: "present",
  overlay: "present",
};

/** A buffer of this host's, by name. */
interface NamedBuffer {
  readonly name: string;
  readonly bytes: number;
  /** The core's handle on the device it has now; 0 while there is none. */
  handle: number;
  /** The passes that name it, and one for {@link HostPasses.buffer}'s own hold. */
  users: number;
  /** {@link HostPasses.buffer} made or took it, and {@link HostPasses.release} has not given it back. */
  held: boolean;
}

/** A spec as the record has it. */
interface Translated {
  readonly work: number;
  readonly before: number;
  readonly target: number;
  /** The buffers bound, in binding order, each with its use. */
  readonly bindings: readonly { readonly buffer: NamedBuffer; readonly use: number }[];
  readonly entry: Uint8Array;
  readonly module: Uint8Array;
  /** A fixed dispatch's workgroups, or null with `indirect`. */
  readonly groups: readonly [number, number, number] | null;
  readonly indirect: { readonly buffer: NamedBuffer; readonly offset: number } | null;
}

/** A pass declared here. */
interface Declared {
  readonly name: string;
  readonly pass: Translated;
  /** The core's handle of it, or its number in a worker; 0 while it is not declared there (disabled, refused, or waiting for a device's buffers). */
  handle: number;
  enabled: boolean;
}

const utf8 = new TextEncoder();

/** See the file's header. One a render host. */
export class HostPasses implements PassHost {
  private readonly passes = new Map<number, Declared>();
  private readonly buffers = new Map<string, NamedBuffer>();
  private last = 0;
  /** Stops hearing of the core's devices; null until the first pass or buffer. */
  private unhear: (() => void) | null = null;

  /**
   * `core` is the surface's core, read when a pass is first declared; `say` warns once a key (`RenderHost.warnOnce`:
   * the message without its `[myco]`).
   */
  constructor(
    private readonly core: () => CoreHost,
    private readonly say: (key: string, message: string) => void,
  ) {}

  /**
   * Declares `spec` (the file's header has what each field becomes and what is refused). From the next frame the
   * core runs it in every core frame, once its pipelines are ready, until it is freed or disabled. Returns the
   * pass's id here: never 0, never used again, and kept across a replaced device.
   */
  declare(spec: PassSpec): PassId {
    // the two the Babylon backend's pass host throws for too (`render/babylon/hostPasses.ts`): a caller's mistakes
    if (!spec.name) throw new Error("[myco] passes.declare: a pass needs a name (its label and its passMs key)");
    for (const declared of this.passes.values()) {
      if (declared.name === spec.name) throw new Error(`[myco] passes.declare: a pass named "${spec.name}" is declared already`);
    }
    const id = ++this.last;
    const pass = this.translate(spec);
    if (pass) {
      const declared: Declared = { name: spec.name, pass, handle: 0, enabled: true };
      this.passes.set(id, declared);
      this.listen();
      this.make(declared);
    }
    return id as PassId;
  }

  /**
   * Turns pass `p` off (the core runs it no more, and it keeps its buffers) or on again (declared again: it runs
   * once its pipelines are ready). The core has no switch of its own for a host pass.
   */
  setEnabled(p: PassId, on: boolean): void {
    const declared = this.passes.get(p);
    if (!declared || declared.enabled === on) return;
    declared.enabled = on;
    if (on) this.make(declared);
    else this.unmake(declared);
  }

  /**
   * Whether pass `p` ran in the last core frame drawn: its pipelines ready and its buffers there. What its owner
   * waits for before it reads the pass's buffers back. False for an id that names no pass, a pass turned off,
   * while a replaced device's pipelines compile, and for every pass of a core in a worker (the file's header).
   */
  ran(p: PassId): boolean {
    const declared = this.passes.get(p);
    if (!declared || declared.handle === 0) return false;
    return (this.calls().pass_ran?.(declared.handle) ?? 0) >>> 0 === 1;
  }

  /** Ends pass `p`: the core runs it no more, its id names nothing, and a buffer no other pass names (and {@link buffer} does not hold) is freed. */
  free(p: PassId): void {
    const declared = this.passes.get(p);
    if (!declared) return;
    this.passes.delete(p);
    this.unmake(declared);
    const { bindings, indirect } = declared.pass;
    for (let i = 0; i < bindings.length; i++) this.drop(bindings[i]!.buffer);
    if (indirect) this.drop(indirect.buffer);
  }

  /**
   * The core's handle of the buffer named `name`, for the buffer port's `write` and `request` (`coreBuffers.ts`); 0
   * when no buffer has the name, or while the core has no device. With `bytes` (a multiple of 4), a buffer nobody
   * made yet is made, zeroed, and held until {@link release}: a pass's input that no pass writes. The handle changes
   * when the device is replaced: ask again rather than keep it across frames.
   */
  buffer(name: string, bytes?: number): number {
    let buffer = this.buffers.get(name);
    if (bytes !== undefined && (!buffer || !buffer.held)) {
      if (!buffer) {
        if (!sized(bytes)) {
          this.say(`hostBuffer:${name}:size`, `host buffer "${name}": ${bytes} bytes is not a size (a multiple of 4, above 0)`);
          return 0;
        }
        buffer = this.named(name, bytes);
      } else if (buffer.bytes !== bytes) {
        this.say(`hostBuffer:${name}:resized`, `host buffer "${name}" is ${buffer.bytes} bytes: it cannot be made again with ${bytes}`);
        return 0;
      }
      buffer.held = true;
      buffer.users++;
      this.listen();
    }
    return buffer ? buffer.handle : 0;
  }

  /** Gives back the hold {@link buffer} took on the buffer named `name`: freed once no pass names it. */
  release(name: string): void {
    const buffer = this.buffers.get(name);
    if (!buffer || !buffer.held) return;
    buffer.held = false;
    this.drop(buffer);
  }

  /** The render host is disposed: every pass is ended and every buffer freed. */
  dispose(): void {
    for (const declared of this.passes.values()) this.unmake(declared);
    this.passes.clear();
    if (this.buffers.size !== 0) {
      const port = coreBuffers(this.core());
      for (const buffer of this.buffers.values()) if (buffer.handle !== 0) port.free(buffer.handle);
      this.buffers.clear();
    }
    this.unhear?.();
    this.unhear = null;
  }

  /** The module's pass calls: each absent on a build without it. */
  private calls(): Partial<PassCalls> {
    return this.core().memory.call;
  }

  /** Hears of the core's devices from the first pass or buffer on. */
  private listen(): void {
    this.unhear ??= this.core().onDeviceAttached(() => this.restore());
  }

  /** The core has another device: the buffers again under their names, then the passes over them. */
  private restore(): void {
    const port = coreBuffers(this.core());
    // the handles of before died with their device: nothing of them is freed
    for (const buffer of this.buffers.values()) buffer.handle = port.alloc(buffer.bytes, USAGE);
    for (const declared of this.passes.values()) {
      // a pass outlives its device in the core, waiting for its buffers: ended there, and declared over the new ones
      this.unmake(declared);
      if (declared.enabled) this.make(declared);
    }
  }

  private refuse(name: string, key: string, why: string): null {
    this.say(`hostPass:${name}:${key}`, `pass "${name}": ${why}`);
    return null;
  }

  /** `spec` as the record has it, its buffers made and counted; null (said once) for a spec that is not a host pass. */
  private translate(spec: PassSpec): Translated | null {
    const name = spec.name;
    if (spec.kind !== "compute" && spec.kind !== "fullscreen") {
      return this.refuse(name, "kind", `a "${spec.kind}" pass is not a host pass (a host pass is a kernel, "compute", or a draw over the finished frame, "fullscreen")`);
    }
    const fullscreen = spec.kind === "fullscreen";
    if (fullscreen && spec.phase !== "finish" && spec.phase !== "overlay") {
      return this.refuse(name, "phase", `a full-screen host pass draws over the finished frame: its phase is "finish" or "overlay", not "${spec.phase}"`);
    }
    if (fullscreen && spec.size !== "view") return this.refuse(name, "size", `a full-screen host pass is the view's size ("view")`);
    if (spec.queues !== undefined && spec.queues.length !== 0) return this.refuse(name, "queues", "a host pass takes part in no draw queue");
    if (spec.enabledBy !== undefined) return this.refuse(name, "enabledBy", `no switch turns a host pass on by name ("${spec.enabledBy}"): PassHost.setEnabled does`);
    const dispatch = spec.dispatch;
    if (!fullscreen && dispatch.kind !== "fixed" && dispatch.kind !== "buffer") {
      return this.refuse(name, "dispatch", `a "${dispatch.kind}" dispatch is not a host pass's (fixed workgroups, or the sizes in a buffer)`);
    }
    const module = utf8.encode(spec.module);
    if (module.length > PASS_RECORD_MODULE_BYTES_MOST) {
      return this.refuse(name, "module", `its module is ${module.length} bytes: a host pass's holds ${PASS_RECORD_MODULE_BYTES_MOST} at most`);
    }
    // the buffer a dispatch's sizes are in counts with the bound ones, unless it is one of them
    const sizesApart = !fullscreen && dispatch.kind === "buffer" && !spec.reads.some((r) => r.name === dispatch.resource) && !spec.writes.some((w) => w.name === dispatch.resource);
    const named = spec.reads.length + spec.writes.length + (sizesApart ? 1 : 0);
    if (named > PASS_RECORD_BINDINGS_MOST) {
      return this.refuse(name, "bindings", `it names ${named} buffers: a host pass holds ${PASS_RECORD_BINDINGS_MOST} at most`);
    }
    let live = 0;
    for (const declared of this.passes.values()) if (declared.enabled) live++;
    if (live >= PASS_RECORD_PASSES_MOST) return this.refuse(name, "passes", `${PASS_RECORD_PASSES_MOST} host passes are declared already, the most the core runs`);

    // the buffers: checked whole before any is made or counted
    const seen = new Set<string>();
    for (const read of spec.reads) {
      if (read.previousFrame) return this.refuse(name, "history", `it reads last frame's "${read.name}": a host pass has no history resource`);
      if (!this.buffers.has(read.name)) return this.refuse(name, "read", `it reads "${read.name}", a buffer no pass writes and PassHost made none of`);
      if (seen.has(read.name)) return this.refuse(name, "twice", `it names "${read.name}" twice: a pass binds a buffer once`);
      seen.add(read.name);
    }
    /** Each written buffer's size, by name. */
    const written = new Map<string, number>();
    for (const write of spec.writes) {
      if (write.kind !== "buffer") return this.refuse(name, "texture", `it writes the texture "${write.name}": a host pass writes buffers (the frame's textures are the graph's)`);
      if (write.lifetime === "history") return this.refuse(name, "history", `"${write.name}" is a history resource: a host pass has none`);
      if (seen.has(write.name)) return this.refuse(name, "twice", `it names "${write.name}" twice: a pass binds a buffer once (a buffer it reads and writes is listed in writes)`);
      seen.add(write.name);
      if (!sized(write.bytes)) return this.refuse(name, "bytes", `"${write.name}" is ${write.bytes} bytes: not a size (a multiple of 4, above 0)`);
      const made = this.buffers.get(write.name);
      if (made && made.bytes !== write.bytes) return this.refuse(name, "bytes", `"${write.name}" is ${made.bytes} bytes already: it cannot be written as ${write.bytes}`);
      written.set(write.name, write.bytes);
    }
    if (!fullscreen && dispatch.kind === "buffer") {
      const sizes = this.buffers.get(dispatch.resource)?.bytes ?? written.get(dispatch.resource);
      if (sizes === undefined) return this.refuse(name, "dispatch", `its sizes are in "${dispatch.resource}", a buffer nobody made`);
      if (!Number.isInteger(dispatch.offset) || dispatch.offset % 4 !== 0 || dispatch.offset < 0 || dispatch.offset + 12 > sizes) {
        return this.refuse(name, "dispatch", `its sizes are three u32 at byte ${dispatch.offset} of "${dispatch.resource}" (${sizes} bytes): not inside it on a 4-byte boundary`);
      }
    }

    const bindings: { buffer: NamedBuffer; use: number }[] = [];
    for (const read of spec.reads) bindings.push({ buffer: this.take(read.name, 0), use: PASS_RECORD_USE_STORAGE_READ });
    for (const [write, bytes] of written) bindings.push({ buffer: this.take(write, bytes), use: PASS_RECORD_USE_STORAGE_READ_WRITE });
    const indirect = !fullscreen && dispatch.kind === "buffer" ? { buffer: this.take(dispatch.resource, 0), offset: dispatch.offset } : null;
    return {
      work: fullscreen ? PASS_RECORD_WORK_FULLSCREEN : PASS_RECORD_WORK_COMPUTE,
      before: KEY_RANGE_NAMES.indexOf(BEFORE[spec.phase]),
      target: fullscreen ? PASS_RECORD_TARGET_FINISH : PASS_RECORD_TARGET_NONE,
      bindings,
      entry: utf8.encode(spec.entry),
      module,
      groups: !fullscreen && dispatch.kind === "fixed" ? [dispatch.x, dispatch.y, dispatch.z] : null,
      indirect,
    };
  }

  /** The buffer named `name`, counted once more for a pass; made with `bytes` when nobody made it. */
  private take(name: string, bytes: number): NamedBuffer {
    const buffer = this.buffers.get(name) ?? this.named(name, bytes);
    buffer.users++;
    return buffer;
  }

  /** A new buffer under `name`: on the device now, or with no handle until the core has one. */
  private named(name: string, bytes: number): NamedBuffer {
    const buffer: NamedBuffer = { name, bytes, handle: coreBuffers(this.core()).alloc(bytes, USAGE), users: 0, held: false };
    this.buffers.set(name, buffer);
    return buffer;
  }

  /** One user of `buffer` fewer; freed with its last. */
  private drop(buffer: NamedBuffer): void {
    if (--buffer.users > 0) return;
    this.buffers.delete(buffer.name);
    if (buffer.handle !== 0) coreBuffers(this.core()).free(buffer.handle);
    buffer.handle = 0;
  }

  /** Declares `declared` in the core, over its buffers' handles of now; left undeclared while one has none (no device yet: {@link restore} makes it). */
  private make(declared: Declared): void {
    const pass = declared.pass;
    for (let i = 0; i < pass.bindings.length; i++) if (pass.bindings[i]!.buffer.handle === 0) return;
    if (pass.indirect && pass.indirect.buffer.handle === 0) return;
    const { bytes: record, handles } = encode(pass), worker = workerCalls(this.core());
    if (worker) {
      declared.handle = worker.declarePass(record, handles);
      return;
    }
    // the record crosses in the buffers' staging block, which is theirs alone (`HostBuffers.staged`)
    const buffers = coreBuffers(this.core());
    const at = buffers instanceof HostBuffers ? buffers.staged(record) : 0;
    if (at !== 0) declared.handle = (this.calls().pass_declare?.(at, record.length) ?? 0) >>> 0;
    if (declared.handle === 0) {
      this.refuse(declared.name, "core", "the core refused it (an entry point that is no name, a binding it cannot make, or no memory for it)");
    }
  }

  /** Ends `declared` in the core, if it is declared there. */
  private unmake(declared: Declared): void {
    if (declared.handle === 0) return;
    const worker = workerCalls(this.core());
    if (worker) worker.freePass(declared.handle);
    else this.calls().pass_free?.(declared.handle);
    declared.handle = 0;
  }
}

/** Whether `bytes` is a host buffer's size. */
function sized(bytes: number): boolean {
  return Number.isInteger(bytes) && bytes > 0 && bytes % 4 === 0;
}

/**
 * The record `pass_declare` reads, of `pass` over its buffers' handles of now: the layout's words, then the module's text
 * and the entry point's. `handles`: the byte offsets of the words that hold a buffer's handle.
 */
function encode(pass: Translated): { readonly bytes: Uint8Array; readonly handles: readonly number[] } {
  const handles: number[] = [];
  const count = pass.bindings.length;
  const words = PASS_RECORD_HEADER_WORDS + count * PASS_RECORD_BINDING_WORDS + PASS_RECORD_STEP_WORDS;
  const moduleAt = words * 4, entryAt = moduleAt + pass.module.length;
  const bytes = new Uint8Array(entryAt + pass.entry.length);
  bytes.set(pass.module, moduleAt);
  bytes.set(pass.entry, entryAt);
  const view = new DataView(bytes.buffer);
  const put = (word: number, value: number): void => view.setUint32(word * 4, value >>> 0, true);
  put(PASS_RECORD_WORD_VERSION, PASS_RECORD_VERSION);
  put(PASS_RECORD_WORD_WORK, pass.work);
  put(PASS_RECORD_WORD_BEFORE, pass.before);
  put(PASS_RECORD_WORD_TARGET, pass.target);
  put(PASS_RECORD_WORD_BINDING_COUNT, count);
  put(PASS_RECORD_WORD_STEP_COUNT, 1);
  put(PASS_RECORD_WORD_MODULE_OFFSET, moduleAt);
  put(PASS_RECORD_WORD_MODULE_LENGTH, pass.module.length);
  let first = PASS_RECORD_HEADER_WORDS;
  for (let i = 0; i < count; i++) {
    const binding = pass.bindings[i]!;
    put(first + PASS_RECORD_BINDING_WORD_BINDING, i);
    put(first + PASS_RECORD_BINDING_WORD_USE, binding.use);
    put(first + PASS_RECORD_BINDING_WORD_BUFFER, binding.buffer.handle);
    handles.push((first + PASS_RECORD_BINDING_WORD_BUFFER) * 4);
    // 0: the buffer to its end
    put(first + PASS_RECORD_BINDING_WORD_SIZE, 0);
    first += PASS_RECORD_BINDING_WORDS;
  }
  if (pass.indirect) {
    put(first + PASS_RECORD_STEP_WORD_SIZE, PASS_RECORD_SIZE_INDIRECT);
    put(first + PASS_RECORD_STEP_WORD_A, pass.indirect.buffer.handle);
    handles.push((first + PASS_RECORD_STEP_WORD_A) * 4);
    put(first + PASS_RECORD_STEP_WORD_B, pass.indirect.offset);
    put(first + PASS_RECORD_STEP_WORD_C, 0);
  } else {
    const groups = pass.groups ?? [0, 0, 0];
    put(first + PASS_RECORD_STEP_WORD_SIZE, PASS_RECORD_SIZE_FIXED);
    put(first + PASS_RECORD_STEP_WORD_A, groups[0]);
    put(first + PASS_RECORD_STEP_WORD_B, groups[1]);
    put(first + PASS_RECORD_STEP_WORD_C, groups[2]);
  }
  put(first + PASS_RECORD_STEP_WORD_ENTRY_OFFSET, entryAt);
  put(first + PASS_RECORD_STEP_WORD_ENTRY_LENGTH, pass.entry.length);
  return { bytes, handles };
}
