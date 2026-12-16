/**
 * The global distance field's counters (ADR 0784 §11): the GPU's (`layout.ts`'s `FIELD_COUNTERS`, written by the merge
 * and the trace library) read back a few frames late through `GpuReadback`, and the CPU's (the instance table and the
 * atlas) set each frame, in one `DistanceFieldCounters` object updated in place. Raw WebGPU, no Babylon. Internal: not
 * public API.
 *
 * Once a frame, before the merge clears the GPU counters, `request` copies the counters buffer into a free staging
 * buffer and maps it after the submit; when the bytes arrive they are written into the object. A frame whose staging
 * buffers are all mapping skips its copy. Nothing is allocated per frame but what `GpuReadback` does when bytes arrive.
 */
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { GpuReadback, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { DistanceFieldCounters } from "./index";
import { FIELD_COUNTERS } from "./layout";

type MutableCounters = { -readonly [K in keyof DistanceFieldCounters]: DistanceFieldCounters[K] };

/** Staging buffers in flight. */
const SLOTS = 3;

/** What the CPU knows of the frame: the instance table's counts and the atlas's. */
export interface FieldCpuCounts {
  readonly instances: number;
  readonly instancesWithoutField: number;
  readonly atlasBytes: number;
  readonly meshesAtMip: number;
  readonly meshesDropped: number;
}

/** The field's counters: the GPU's read back, the CPU's as last set. */
export class FieldCounterReadback {
  /** The counters (zeros until set and read back); one object, updated in place. */
  readonly counters: DistanceFieldCounters;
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
    this.values = { instances: 0, instancesWithoutField: 0, atlasBytes: 0, meshesAtMip: 0, meshesDropped: 0, bricksMerged: 0, bricksStashed: 0, bricksRestored: 0, bricksPending: 0, pairsTested: 0, pairsKept: 0, raysShadow: 0, raysRadiance: 0, raysUnknown: 0, raysMissed: 0, meanSteps: 0 };
    this.counters = this.values;
    this.readback = new GpuReadback(device, FIELD_COUNTERS.WORDS * 4, "distance field counters", SLOTS);
    for (let s = 0; s < SLOTS; s++) {
      this.done.push((data) => this.read(data));
      this.resolveSlot.push(() => this.readback.resolve(s, this.done[s]!));
    }
  }

  /** The frame's CPU counts. */
  setCpu(counts: FieldCpuCounts): void {
    const v = this.values;
    v.instances = counts.instances;
    v.instancesWithoutField = counts.instancesWithoutField;
    v.atlasBytes = counts.atlasBytes;
    v.meshesAtMip = counts.meshesAtMip;
    v.meshesDropped = counts.meshesDropped;
  }

  /** Copies `source` (the counters buffer, `FIELD_COUNTERS.WORDS` words) on `commands` and maps it once submitted. */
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
    if (w.length < FIELD_COUNTERS.WORDS) return;
    v.bricksMerged = w[FIELD_COUNTERS.BRICKS_MERGED]!;
    v.bricksStashed = w[FIELD_COUNTERS.BRICKS_STASHED]!;
    v.bricksRestored = w[FIELD_COUNTERS.BRICKS_RESTORED]!;
    v.bricksPending = w[FIELD_COUNTERS.BRICKS_PENDING]!;
    v.pairsTested = w[FIELD_COUNTERS.PAIRS_TESTED]!;
    v.pairsKept = w[FIELD_COUNTERS.PAIRS_KEPT]!;
    v.raysShadow = w[FIELD_COUNTERS.RAYS_SHADOW]!;
    v.raysRadiance = w[FIELD_COUNTERS.RAYS_RADIANCE]!;
    v.raysUnknown = w[FIELD_COUNTERS.RAYS_UNKNOWN]!;
    v.raysMissed = w[FIELD_COUNTERS.RAYS_MISSED]!;
    const rays = v.raysShadow + v.raysRadiance;
    v.meanSteps = rays > 0 ? w[FIELD_COUNTERS.RAY_STEPS]! / rays : 0;
  }
}
