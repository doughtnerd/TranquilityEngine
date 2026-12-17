/**
 * The virtual shadow maps' counters on the CPU (ADR 0782 §8, wave-1 task T8): the frame's GPU counters (`layout.ts`'s
 * `COUNTERS`, summed over the frame's views by the kernels) read back a few frames late through `GpuReadback`, into one
 * `VsmCounters` object updated in place. `RenderStats`' page counters (wave 2) read it through `VirtualShadows.counters`.
 *
 * Once a frame, before `encodeFrame` clears the counters, `request` copies the buffer (last frame's totals) into a free
 * staging buffer and maps it after the submit; a frame whose staging buffers are all still mapping skips its copy.
 * Nothing is allocated per frame but what `GpuReadback` does when bytes arrive. Internal: not public API.
 */
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { GpuReadback, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { VsmCounters } from "./index";
import { COUNTERS } from "./layout";

type MutableCounters = { -readonly [K in keyof VsmCounters]: VsmCounters[K] };

/** Staging buffers in flight: a copy a frame, each mapped a frame or two after its submit. */
const SLOTS = 3;

export class VsmCounterReadback {
  private readonly readback: GpuReadback;
  private readonly values: MutableCounters = { requested: 0, resident: 0, allocated: 0, drawn: 0, composed: 0, invalidated: 0, evicted: 0, failures: 0, pairs: 0, pairsDropped: 0, pending: 0, lodBias: 0 };
  private readonly done = (data: ArrayBuffer): void => this.read(data);
  private readonly resolveSlot: (() => void)[] = [];
  private pending = -1;
  private source: GpuBuffer | null = null;
  private readonly copy = (encoder: GpuEncoder): void => {
    this.pending = this.source ? this.readback.record(encoder, this.source) : -1;
  };

  constructor(device: GpuDevice) {
    this.readback = new GpuReadback(device, COUNTERS.WORDS * 4, "vsm counters", SLOTS);
    for (let s = 0; s < SLOTS; s++) this.resolveSlot.push(() => this.readback.resolve(s, this.done));
  }

  /** The latest counters (zeros until the first readback arrives); one object, updated in place. */
  get counters(): VsmCounters {
    return this.values;
  }

  /** Copies `source` (the counters buffer, as last frame left it) on `commands` and maps it once submitted. */
  request(commands: GpuCommands, source: GpuBuffer): void {
    this.source = source;
    commands.record(this.copy);
    if (this.pending >= 0) commands.submitted(this.resolveSlot[this.pending]!);
  }

  dispose(): void {
    this.readback.dispose();
  }

  /** How many frames' counters have arrived (each arrival is one frame's totals: the pool-pressure rule steps on it). */
  get arrivals(): number {
    return this.arrived;
  }

  private arrived = 0;

  private read(data: ArrayBuffer): void {
    if (data.byteLength < COUNTERS.WORDS * 4) return;
    this.arrived++;
    const u = new Uint32Array(data, 0, COUNTERS.WORDS);
    const c = this.values;
    c.requested = u[COUNTERS.REQUESTED]!;
    c.resident = u[COUNTERS.RESIDENT]!;
    c.allocated = u[COUNTERS.ALLOCATED]!;
    c.drawn = u[COUNTERS.DRAWN]!;
    c.composed = u[COUNTERS.COMPOSED]!;
    c.invalidated = u[COUNTERS.INVALIDATED]!;
    c.evicted = u[COUNTERS.EVICTED]!;
    c.failures = u[COUNTERS.FAILURES]!;
    c.pairs = u[COUNTERS.PAIRS]!;
    c.pairsDropped = u[COUNTERS.PAIRS_DROPPED]!;
    c.pending = u[COUNTERS.PENDING]!;
    c.lodBias = new Float32Array(data, COUNTERS.LOD_BIAS * 4, 1)[0]!;
  }
}
