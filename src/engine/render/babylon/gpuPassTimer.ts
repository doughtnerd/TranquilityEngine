// What a frame cost the GPU (ADR 0780 §3.3's `gpuMs`, which dynamic resolution steers by).
//
// WebGPU: the sum of every pass's own duration, render and compute alike, from timestamp queries (`timestampWrites`)
// where the device has `timestamp-query`. While timing runs, the timer adds the writes to each pass begun on the
// device's command encoders (Babylon's and the engine's own kernels: GI, many lights, shadows, fog, culling), so no pass
// is missed, and resolves the frame's queries once, after the frame's last submit, into a buffer it maps a few frames
// later. That is Unreal's way (one query set per frame, read back once), not Babylon's: its own timing covers only its
// render passes (the compute work, two thirds of an Ultra frame in the Night City bench, read as nothing) and reads each
// pass back with its own command encoder, submit and buffer map (50 extra submits a frame there).
// WebGL2: Babylon's whole-frame timer query where the browser exposes it. Else NaN.
// Each pass is also named (ADR 0825, `passMs`): by the frame graph task it ran in, which Babylon announces as a debug
// group around the task's execution (`_debugPushGroup`, which the timer listens to), and by the pass's own label (the
// engine's kernels label theirs). Naming and summing live in `../passTimes.ts`, which any renderer shares.
// Timing runs only while the renderer sets the timer `active` (someone reads `Graphics.frameStats.gpuMs`, or dynamic
// resolution is on).
import "@babylonjs/core/Engines/AbstractEngine/abstractEngine.timeQuery.js"; // getGPUFrameTimeCounter (WebGL2's timer query)
import { PassTimes, type PassMs } from "../passTimes";

/** The timestamp writes of a pass (WebGPU's `TimestampWrites`, as compute passes take them too). */
export interface TimestampWrites {
  querySet: unknown;
  beginningOfPassWriteIndex: number;
  endOfPassWriteIndex: number;
}

/** The name of Babylon's pass to the canvas, which runs outside the frame graph's tasks. */
const MAIN_PASS = "main render pass";

/**
 * A pass's label as `PassTimes` can key it. Babylon labels its own render passes `[frame|count] - target - RenderPass`
 * (and `[frame|count] - MainRenderPass`), a new string every pass: one of those is named by its task alone, so the
 * names stay a fixed set and nothing is made per pass. The engine's kernels label theirs with a constant.
 */
function stableLabel(label: string | undefined): string | null {
  if (!label) return null;
  if (label.charCodeAt(0) !== 91 /* "[" */) return label;
  return label.endsWith("MainRenderPass") ? MAIN_PASS : null;
}

/** A render or compute pass's descriptor, as far as the timer touches it. */
interface PassDescriptor {
  label?: string;
  timestampWrites?: TimestampWrites;
}

/** What the timer uses of a WebGPU command encoder. */
export interface TimedEncoder {
  beginRenderPass(descriptor: PassDescriptor): unknown;
  beginComputePass(descriptor?: PassDescriptor): unknown;
  resolveQuerySet(querySet: unknown, first: number, count: number, destination: unknown, offset: number): void;
  copyBufferToBuffer(source: unknown, sourceOffset: number, destination: unknown, destinationOffset: number, size: number): void;
  finish(): unknown;
}

/** What the timer uses of a mappable WebGPU buffer. */
export interface TimedBuffer {
  mapAsync(mode: number, offset: number, size: number): Promise<void>;
  getMappedRange(offset: number, size: number): ArrayBuffer;
  unmap(): void;
}

/** What the timer uses of a WebGPU device. */
export interface TimedDevice {
  readonly features: { has(name: string): boolean };
  createCommandEncoder(descriptor?: unknown): TimedEncoder;
  createQuerySet(descriptor: { label?: string; type: "timestamp"; count: number }): unknown;
  createBuffer(descriptor: { label?: string; size: number; usage: number }): TimedBuffer;
  readonly queue: { submit(commandBuffers: unknown[]): void };
}

/** What `GpuPassTimer` uses of a Babylon engine (WebGPU, WebGL2 or the null engine). */
export interface TimedEngine {
  readonly isWebGPU: boolean;
  /** WebGPU: the device every pass is encoded on. */
  readonly _device?: TimedDevice;
  /** WebGL2: the timer query's capability, when the browser exposes it. */
  getCaps(): { timerQuery?: unknown };
  /** WebGL2: Babylon's whole-frame timer query. */
  captureGPUFrameTime?(on: boolean): void;
  getGPUFrameTimeCounter?(): PerfCounterLike;
  /** WebGPU: Babylon's debug groups, which the frame graph opens around each task (named `Kind (name)`). */
  _debugPushGroup?(name: string, target?: unknown): void;
  _debugPopGroup?(target?: unknown): void;
}

/** A Babylon performance counter, as the engine's WebGL2 GPU frame time keeps it (nanoseconds). */
interface PerfCounterLike {
  readonly current: number;
  readonly count: number;
}

// WebGPU's buffer usages and map mode (the globals are absent outside a browser).
const MAP_READ = 0x1, COPY_SRC = 0x4, COPY_DST = 0x8, QUERY_RESOLVE = 0x200;
const MAP_MODE_READ = 1;

/** Passes timed in one frame, at most (the rest of a frame's passes go untimed). */
const MAX_PASSES = 1024;
/** Frames in flight: a frame whose slot is still being read back goes untimed. */
const SLOTS = 4;

/** One frame's queries: its query set, where they resolve, and the mappable copy read back. */
interface Slot {
  readonly querySet: unknown;
  readonly resolve: TimedBuffer;
  readonly read: TimedBuffer;
  /** The `timestampWrites` of each pass index, made once. */
  readonly writes: TimestampWrites[];
  /** The frame graph task and the label of each pass index (what `PassTimes` names it by). */
  readonly tasks: (string | null)[];
  readonly labels: (string | null)[];
  busy: boolean;
}

/** Marks a command encoder whose passes are timed (the timer that times them). */
const TIMED = Symbol("myco.gpuPassTimer");
type MarkedEncoder = TimedEncoder & { [TIMED]?: GpuPassTimer | null };
/** Encoder prototypes whose `beginRenderPass` and `beginComputePass` already defer to the encoder's timer. */
const patchedPrototypes = new WeakSet<object>();

function patchPrototype(proto: TimedEncoder): void {
  if (patchedPrototypes.has(proto)) return;
  patchedPrototypes.add(proto);
  const beginRender = proto.beginRenderPass;
  const beginCompute = proto.beginComputePass;
  proto.beginRenderPass = function (this: MarkedEncoder, descriptor: PassDescriptor) {
    const timer = this[TIMED];
    return timer ? timer.begin(this, beginRender, descriptor) : beginRender.call(this, descriptor);
  };
  proto.beginComputePass = function (this: MarkedEncoder, descriptor?: PassDescriptor) {
    const timer = this[TIMED];
    return timer ? timer.begin(this, beginCompute, descriptor) : beginCompute.call(this, descriptor);
  };
}

/**
 * The GPU time of a renderer's frames: see the head of this file. It measures only while `active`; the renderer calls
 * `endFrame` after each frame's last submit.
 */
export class GpuPassTimer {
  private source: "none" | "passes" | "frame" = "none";
  private engine: TimedEngine | null = null;
  private device: TimedDevice | null = null;
  private counter: PerfCounterLike | null = null;
  private on = false;
  /** WebGL2: the counter's sample count when timing last started (only later samples are this run's). */
  private countAtStart = 0;
  /** WebGPU: the frame slots (made when timing first starts), the one this frame's passes write, and its passes. */
  private readonly slots: Slot[] = [];
  private slot: Slot | null = null;
  private passes = 0;
  /** WebGPU: bumped each time timing starts, so a read-back of an earlier run is dropped. */
  private run = 0;
  /** The last frame read back (ns), or NaN before one has. */
  private lastNs = Number.NaN;
  /** WebGPU: the last frame's passes by name, and whether one has been read back this run. */
  private readonly times = new PassTimes();
  private haveTimes = false;
  /** WebGPU: the frame graph task being executed (the outermost debug group open), and how many groups are open. */
  private task: string | null = null;
  private groups = 0;
  /** Scratch: the descriptor of a compute pass begun without one, and the submit's list. */
  private readonly bare: PassDescriptor = {};
  private readonly submitList: unknown[] = [];

  /**
   * Make `engine`'s frames timeable (once per engine); timing starts when `active` is set. False when it can't: no
   * `timestamp-query` on the WebGPU device, no timer query in WebGL2, or the null engine; `ms` then stays NaN.
   */
  attach(engine: TimedEngine): boolean {
    if (engine.isWebGPU) {
      const device = engine._device;
      if (!device || !device.features.has("timestamp-query")) return false;
      const create = device.createCommandEncoder.bind(device);
      // Every encoder of the device is marked (Babylon makes the next frame's at the end of this one): while timing runs,
      // its passes get the frame's timestamp writes.
      device.createCommandEncoder = (descriptor?: unknown) => {
        const encoder = create(descriptor) as MarkedEncoder;
        patchPrototype(Object.getPrototypeOf(encoder) as TimedEncoder);
        encoder[TIMED] = this;
        return encoder;
      };
      this.watchTasks(engine);
      this.source = "passes";
      this.engine = engine;
      this.device = device;
      return true;
    }
    if (!engine.getCaps().timerQuery || !engine.captureGPUFrameTime || !engine.getGPUFrameTimeCounter) return false;
    this.counter = engine.getGPUFrameTimeCounter();
    this.source = "frame";
    this.engine = engine;
    return true;
  }

  /** Whether frames are being timed. Set it between frames; turning it on, `ms` is NaN until a frame of this run is back. */
  get active(): boolean {
    return this.on;
  }

  set active(on: boolean) {
    const engine = this.engine;
    if (on === this.on || !engine) return;
    if (this.source === "passes") {
      this.run++;
      this.slot = on ? this.freeSlot() : null;
      this.passes = 0;
    } else {
      engine.captureGPUFrameTime!(on);
      this.countAtStart = this.counter?.count ?? 0;
    }
    this.on = on;
    this.lastNs = Number.NaN;
    this.haveTimes = false;
  }

  /**
   * The GPU time of each pass of the latest frame measured, by name (see `passMs` of `FrameStats`), or null while none
   * has been, while inactive, and where only the whole frame is timed (WebGL2). One record, rewritten in place.
   */
  get passMs(): PassMs | null {
    return this.on && this.source === "passes" && this.haveTimes ? this.times.record : null;
  }

  /** The GPU time of the latest frame measured (a few frames back), in ms; NaN while none has been, or while inactive. */
  get ms(): number {
    if (!this.on) return Number.NaN;
    if (this.source === "passes") return this.lastNs / 1e6;
    const c = this.counter;
    return c && c.count > this.countAtStart ? c.current / 1e6 : Number.NaN;
  }

  /**
   * The frame's last submit is done: resolve its passes' timestamps after it, read them back, and take the next frame's
   * slot (none while every slot is still being read: that frame goes untimed).
   */
  endFrame(): void {
    if (this.source !== "passes" || !this.on) return;
    const slot = this.slot, device = this.device!;
    if (slot && this.passes > 0) {
      const count = this.passes;
      const encoder = device.createCommandEncoder() as MarkedEncoder;
      encoder[TIMED] = null; // the read-back's own encoder has no passes to time
      encoder.resolveQuerySet(slot.querySet, 0, count * 2, slot.resolve, 0);
      encoder.copyBufferToBuffer(slot.resolve, 0, slot.read, 0, count * 16);
      this.submitList[0] = encoder.finish();
      device.queue.submit(this.submitList);
      this.submitList.length = 0;
      slot.busy = true;
      const run = this.run;
      slot.read.mapAsync(MAP_MODE_READ, 0, count * 16).then(
        () => this.readBack(slot, count, run),
        () => void (slot.busy = false),
      );
      this.slot = null;
    }
    if (!this.slot) this.slot = this.freeSlot();
    this.passes = 0;
    this.task = null; // a group left open (an error mid-task) mustn't name the next frame's passes
    this.groups = 0;
  }

  /** Begin a pass on a timed encoder, with the frame's next pair of timestamp writes when it has none of its own. */
  begin(encoder: TimedEncoder, begin: (this: TimedEncoder, d: PassDescriptor) => unknown, descriptor: PassDescriptor | undefined): unknown {
    const slot = this.slot;
    if (!slot || this.passes >= MAX_PASSES || (descriptor && descriptor.timestampWrites)) return begin.call(encoder, descriptor!);
    const d = descriptor ?? this.bare;
    slot.tasks[this.passes] = this.task;
    slot.labels[this.passes] = stableLabel(descriptor?.label);
    d.timestampWrites = slot.writes[this.passes++]!;
    try {
      return begin.call(encoder, d);
    } finally {
      d.timestampWrites = undefined; // the caller's descriptor is left as it came (Babylon reuses its own)
    }
  }

  private freeSlot(): Slot | null {
    for (const s of this.slots) if (!s.busy) return s;
    if (this.slots.length >= SLOTS) return null;
    const device = this.device!;
    const querySet = device.createQuerySet({ label: "gpuPassTimer", type: "timestamp", count: MAX_PASSES * 2 });
    const writes: TimestampWrites[] = [];
    for (let i = 0; i < MAX_PASSES; i++) writes.push({ querySet, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 });
    const slot: Slot = {
      querySet,
      resolve: device.createBuffer({ label: "gpuPassTimer.resolve", size: MAX_PASSES * 16, usage: QUERY_RESOLVE | COPY_SRC }),
      read: device.createBuffer({ label: "gpuPassTimer.read", size: MAX_PASSES * 16, usage: MAP_READ | COPY_DST }),
      writes,
      tasks: new Array<string | null>(MAX_PASSES).fill(null),
      labels: new Array<string | null>(MAX_PASSES).fill(null),
      busy: false,
    };
    this.slots.push(slot);
    return slot;
  }

  /** A frame's timestamps are mapped: its passes' durations summed (a pass the GPU wrote no pair for adds nothing). */
  private readBack(slot: Slot, count: number, run: number): void {
    const words = new Uint32Array(slot.read.getMappedRange(0, count * 16));
    let ns = 0;
    const times = this.times;
    times.begin();
    for (let i = 0; i < count; i++) {
      const b = words[i * 4]! + words[i * 4 + 1]! * 4294967296;
      const e = words[i * 4 + 2]! + words[i * 4 + 3]! * 4294967296;
      if (b > 0 && e > b) {
        ns += e - b;
        times.add(slot.tasks[i]!, slot.labels[i]!, (e - b) / 1e6);
      }
    }
    slot.read.unmap();
    slot.busy = false;
    if (run === this.run && this.on) {
      this.lastNs = ns;
      this.haveTimes = true;
    }
  }

  /** Follow the engine's debug groups: the frame graph opens one around each task, so the outermost names its passes. */
  private watchTasks(engine: TimedEngine): void {
    const push = engine._debugPushGroup, pop = engine._debugPopGroup;
    engine._debugPushGroup = (name: string, target?: unknown) => {
      if (this.on && this.groups++ === 0) this.task = name;
      push?.call(engine, name, target);
    };
    engine._debugPopGroup = (target?: unknown) => {
      if (this.on && this.groups > 0 && --this.groups === 0) this.task = null;
      pop?.call(engine, target);
    };
  }
}
