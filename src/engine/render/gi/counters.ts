/**
 * Dynamic GI's counters (ADR 0784 §11): `layout.ts`'s `GI_COUNTERS`, written by the lighting, probe, gather and
 * reflection kernels, read back a few frames late through `GpuReadback` into one `GiCounters` object updated in place.
 * As `distanceField/counters.ts`. Raw WebGPU, no Babylon. Internal: not public API.
 */
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { GpuReadback, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { GiCounters } from "./index";
import { GI_COUNTERS } from "./layout";

type MutableCounters = { -readonly [K in keyof GiCounters]: GiCounters[K] };

/** Staging buffers in flight. */
const SLOTS = 3;

/** GI's counters, read back. */
export class GiCounterReadback {
  /** The counters (zeros until read back); one object, updated in place. */
  readonly counters: GiCounters;
  private readonly values: MutableCounters;
  private readonly readback: GpuReadback;
  private readonly done: ((data: ArrayBuffer) => void)[] = [];
  private readonly resolveSlot: (() => void)[] = [];
  private pending = -1;
  private source: GpuBuffer | null = null;
  private readonly copy = (encoder: GpuEncoder): void => {
    this.pending = this.source ? this.readback.record(encoder, this.source) : -1;
  };

  constructor(device: GpuDevice) {
    this.values = { facesLit: 0, probesTraced: 0, probesMoved: 0, probesInvalid: 0, raysScreen: 0, raysField: 0, raysWorldProbe: 0, raysSky: 0, reflectionRays: 0, historyResets: 0, screenProbes: 0, adaptiveProbes: 0, facesSkipped: 0, probesSkipped: 0 };
    this.counters = this.values;
    this.readback = new GpuReadback(device, GI_COUNTERS.WORDS * 4, "gi counters", SLOTS);
    for (let s = 0; s < SLOTS; s++) {
      this.done.push((data) => this.read(data));
      this.resolveSlot.push(() => this.readback.resolve(s, this.done[s]!));
    }
  }

  /** Copies `source` (the counters buffer, `GI_COUNTERS.WORDS` words) on `commands` and maps it once submitted. */
  request(commands: GpuCommands, source: GpuBuffer): void {
    this.source = source;
    commands.record(this.copy);
    if (this.pending >= 0) commands.submitted(this.resolveSlot[this.pending]!);
  }

  dispose(): void {
    this.readback.dispose();
  }

  private read(data: ArrayBuffer): void {
    const w = new Uint32Array(data), v = this.values;
    if (w.length < GI_COUNTERS.WORDS) return;
    v.facesLit = w[GI_COUNTERS.FACES_LIT]!;
    v.probesTraced = w[GI_COUNTERS.PROBES_TRACED]!;
    v.probesMoved = w[GI_COUNTERS.PROBES_MOVED]!;
    v.probesInvalid = w[GI_COUNTERS.PROBES_INVALID]!;
    v.raysScreen = w[GI_COUNTERS.RAYS_SCREEN]!;
    v.raysField = w[GI_COUNTERS.RAYS_FIELD]!;
    v.raysWorldProbe = w[GI_COUNTERS.RAYS_WORLD_PROBE]!;
    v.raysSky = w[GI_COUNTERS.RAYS_SKY]!;
    v.reflectionRays = w[GI_COUNTERS.REFLECTION_RAYS]!;
    v.historyResets = w[GI_COUNTERS.HISTORY_RESETS]!;
    v.screenProbes = w[GI_COUNTERS.SCREEN_PROBES]!;
    v.adaptiveProbes = w[GI_COUNTERS.ADAPTIVE_PROBES]!;
    v.facesSkipped = w[GI_COUNTERS.FACES_SKIPPED]!;
    v.probesSkipped = w[GI_COUNTERS.PROBES_SKIPPED]!;
  }
}
