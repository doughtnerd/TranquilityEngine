// Host passes over the render core's module (task D8a): the record `pass_declare` reads, and a host small enough to
// read in one go, over the module's raw exports. Shared by the module's own test of the null build
// (`host_passes.test.mjs`) and the browser case that runs the same calls on a GPU device
// (`tests/e2e/render-core-d8a.spec.ts`, which serves this file to its page). No import: a page loads it as it is.
//
// The record's layout is `native/render/crates/render-wasm/src/exports/passes.rs`'s; the frame's records are the
// generated layout's (`src/engine/render/core/abi.generated.ts`), which the caller hands over as `layout`
// (`{ WIRE_HEADER, CAPACITIES, FRAME_SETTINGS, FRAME_FLAGS, VIEW_REQUEST }`), so nothing here repeats an offset.

/** A pass's work. */
export const WORK = { compute: 0, fullscreen: 1 };
/** The module of the core frame a pass runs before (`pipeline::keys::Pass`'s ids). */
export const BEFORE = { gbuffer: 1, colour: 2, tonemap: 3, present: 4, shadows: 5, localShadows: 6 };
/** How a pass uses a buffer. */
export const BIND = { uniform: 0, storageRead: 1, storageReadWrite: 2 };
/** What a full-screen pass draws into. */
export const TARGET = { none: 0, finish: 1 };
/** A step's size. */
export const DISPATCH = { fixed: 0, indirect: 1 };
/** `GPUBufferUsage`'s bits a host buffer may have. */
export const USAGE = { COPY_SRC: 0x4, COPY_DST: 0x8, UNIFORM: 0x40, STORAGE: 0x80, INDIRECT: 0x100 };
/** render-abi's status codes. */
export const STATUS = { Ok: 0, NotImplemented: 1, NotInitialised: 2, AlreadyInitialised: 3, BadArgument: 4, MemoryRefused: 5, NoDevice: 6, Device: 7, NotReady: 8 };

const HEADER_WORDS = 8;
const BINDING_WORDS = 4;
const STEP_WORDS = 6;
/** The record's version. */
export const PASS_RECORD_VERSION = 1;

/**
 * The record of one pass: `{ work, before, target, bindings: [{ binding, bind, buffer, size }], steps: [{ entry,
 * dispatch, x, y, z }] or [{ entry, dispatch: DISPATCH.indirect, buffer, offset }], module }`. A field left out is 0.
 */
export function encodePass({ work, before, target = 0, bindings = [], steps = [], module = "", version = PASS_RECORD_VERSION }) {
  const utf8 = new TextEncoder();
  const words = HEADER_WORDS + bindings.length * BINDING_WORDS + steps.length * STEP_WORDS;
  const texts = [utf8.encode(module), ...steps.map((step) => utf8.encode(step.entry ?? ""))];
  const bytes = new Uint8Array(words * 4 + texts.reduce((sum, text) => sum + text.length, 0));
  const view = new DataView(bytes.buffer);
  const offsets = [];
  let at = words * 4;
  for (const text of texts) {
    bytes.set(text, at);
    offsets.push([at, text.length]);
    at += text.length;
  }
  const put = (word, value) => view.setUint32(word * 4, value >>> 0, true);
  [version, work, before, target, bindings.length, steps.length, offsets[0][0], offsets[0][1]].forEach((value, word) => put(word, value));
  bindings.forEach((binding, index) => {
    const first = HEADER_WORDS + index * BINDING_WORDS;
    [binding.binding, binding.bind, binding.buffer, binding.size ?? 0].forEach((value, word) => put(first + word, value));
  });
  steps.forEach((step, index) => {
    const first = HEADER_WORDS + bindings.length * BINDING_WORDS + index * STEP_WORDS;
    const size = step.dispatch === DISPATCH.indirect ? [step.buffer, step.offset ?? 0, 0] : [step.x ?? 0, step.y ?? 0, step.z ?? 0];
    [step.dispatch ?? DISPATCH.fixed, ...size, offsets[index + 1][0], offsets[index + 1][1]].forEach((value, word) => put(first + word, value));
  });
  return bytes;
}

/**
 * A host over the module's raw exports `wasm` (its memory, `args_ptr`, `core_init`, `frame_begin`, `plan`,
 * `execute_frame`, the `buffer_*`, `readback_*` and `pass_*` calls): the core made, frames with no row drawn as core
 * frames, host buffers written and read back, passes declared. The device is the caller's to attach, after `init`.
 */
export function hostOf(wasm, layout) {
  const { WIRE_HEADER, CAPACITIES, FRAME_SETTINGS, FRAME_FLAGS } = layout;
  const view = () => new DataView(wasm.memory.buffer);
  const heap = () => new Uint8Array(wasm.memory.buffer);
  const header = (record, at) => {
    view().setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
    view().setUint16(at + WIRE_HEADER.version, record.version, true);
  };
  /** `bytes` in the module's staging block: its address, 0 when refused. */
  const staged = (bytes) => {
    const at = wasm.buffer_stage(bytes.length) >>> 0;
    if (at !== 0) heap().set(bytes, at);
    return at;
  };
  let frames = 0;
  return {
    /** The frames begun. */
    get frames() {
      return frames;
    },
    /** `core_init` with the core's defaults. */
    init: () => wasm.core_init(0, 0) >>> 0,
    /** A host buffer; 0 when refused. */
    alloc: (bytes, usage) => wasm.buffer_alloc(bytes, usage) >>> 0,
    /** Writes `bytes` (a `Uint8Array`, a multiple of 4 long) into `buffer` at `offset`. The core's status. */
    write(buffer, offset, bytes) {
      const at = staged(bytes);
      return at === 0 ? STATUS.MemoryRefused : wasm.buffer_write(buffer, offset, at, bytes.length) >>> 0;
    },
    /** Asks for `size` bytes of `buffer` from `offset` back, under `channel`. The core's status. */
    request: (buffer, offset, size, channel) => wasm.readback_request(buffer, offset, size, channel) >>> 0,
    /** The oldest answered readback not taken yet: `{ channel, frame, bytes }` (a copy), or `null` when none waits. */
    take() {
      const room = 1 << 16;
      const at = wasm.buffer_stage(room) >>> 0;
      const total = at === 0 ? 0 : wasm.readback_take(at, room) >>> 0;
      if (total === 0 || total > room) return null;
      const data = view();
      return { channel: data.getUint32(at, true), frame: data.getUint32(at + 4, true), bytes: heap().slice(at + 12, at + total) };
    },
    /** Declares the pass `pass` describes ({@link encodePass}'s argument, or its bytes). Its handle; 0 when refused. */
    declare(pass) {
      const record = pass instanceof Uint8Array ? pass : encodePass(pass);
      const at = staged(record);
      return at === 0 ? 0 : wasm.pass_declare(at, record.length) >>> 0;
    },
    free: (pass) => wasm.pass_free(pass) >>> 0,
    /** Whether `pass` ran in the last frame drawn. */
    ran: (pass) => wasm.pass_ran(pass) >>> 0 === 1,
    /**
     * One core frame with no drawable: `frame_begin`, `plan`, `execute_frame(surface)`. The first status that is not
     * Ok, else Ok. With `shown` (`{ width, height }`, the surface's pixels), the frame has one camera, shown over
     * the whole of `surface`, that draws no geometry (a view request, planned by `plan_views`), so the present pass
     * puts the finished frame on the canvas; without it the frame has no view and presents nothing.
     */
    frame(surface = 0, shown = null) {
      const capacities = wasm.args_ptr() >>> 0;
      // FrameSettings holds f64 fields: it starts on an 8-byte boundary.
      const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
      heap().fill(0, capacities, settings + FRAME_SETTINGS.stride);
      header(CAPACITIES, capacities);
      header(FRAME_SETTINGS, settings);
      view().setUint32(capacities + CAPACITIES.fields.arenaBytes.offset, 4 * 65536, true);
      view().setUint32(capacities + CAPACITIES.fields.views.offset, 1, true);
      view().setUint32(settings + FRAME_SETTINGS.fields.frame.offset, ++frames, true);
      view().setUint32(settings + FRAME_SETTINGS.fields.flags.offset, FRAME_FLAGS.CORE_FRAME, true);
      view().setUint16(settings + FRAME_SETTINGS.fields.viewCount.offset, shown ? 1 : 0, true);
      const begun = wasm.frame_begin(capacities, settings) >>> 0;
      if (begun !== STATUS.Ok) return begun;
      if (shown) {
        // the argument block is free again after `frame_begin`: the one request, then the count `plan_views` writes
        const at = capacities;
        const request = layout.VIEW_REQUEST;
        const field = request.fields;
        heap().fill(0, at, at + request.stride + 4);
        header(request, at);
        const data = view();
        data.setUint32(at + field.keyHash.offset, 0x0d8a0001, true);
        data.setUint32(at + field.layerMask.offset, 0xffffffff, true);
        data.setUint16(at + field.targetWidth.offset, shown.width, true);
        data.setUint16(at + field.targetHeight.offset, shown.height, true);
        data.setFloat32(at + field.fovY.offset, 1, true);
        data.setFloat32(at + field.near.offset, 0.1, true);
        data.setFloat32(at + field.far.offset, 100, true);
        // the whole target; the camera at the origin, unturned
        [0, 0, 1, 1].forEach((value, lane) => data.setFloat32(at + field.rect.offset + lane * 4, value, true));
        [0, 5, 10, 15].forEach((lane) => data.setFloat32(at + field.world.offset + lane * 4, 1, true));
        data.setUint32(at + field.presentSurface.offset, surface, true);
        const planned = wasm.plan_views(at, 1) >>> 0;
        if (planned !== STATUS.Ok) return planned;
        if (view().getUint32(at + request.stride, true) !== 1) return STATUS.BadArgument;
      }
      wasm.plan();
      return wasm.execute_frame(surface) >>> 0;
    },
  };
}
