/**
 * The many-lights counters on the CPU (ADR 0783 §10, "Stats"): one view's GPU counters (`layout.ts`'s `COUNTERS`, the
 * grid clears them and every pass of the view adds to them) read back a few frames late through `GpuReadback`, into one
 * `ManyLightsCounters` object updated in place. Raw WebGPU, no Babylon. Internal: not public API.
 *
 * - `request` copies the counters buffer once a frame, before the view's grid clears it (so what arrives is the last
 *   frame's), into a free staging buffer mapped after the submit. A frame whose staging buffers are all still mapping
 *   skips its copy. Nothing is allocated per frame but what `GpuReadback` itself does when bytes arrive.
 * - `gridIndices` is what the pool stored: the GPU's count is the pool's cursor, indices asked for, so past the pool's
 *   capacity it is the capacity. `meanListLength` is list entries over tiles listed. `lights` is the CPU's row count.
 */
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { GpuReadback, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { ManyLightsCounters } from "./index";
import { ENERGY_SCALE } from "./energy";
import { COUNTERS } from "./layout";

type MutableCounters = { -readonly [K in keyof ManyLightsCounters]: ManyLightsCounters[K] };

/** Staging buffers in flight: a copy a frame, each mapped a frame or two after its submit. */
const SLOTS = 3;

export class ManyLightsCounterReadback {
  /** The view's latest counters (zeros until the first readback arrives), updated in place. */
  readonly counters: ManyLightsCounters;
  private readonly values: MutableCounters = {
    lights: 0,
    gridIndices: 0,
    cappedCells: 0,
    poolOverflowCells: 0,
    skippedCells: 0,
    samples: 0,
    raysScreenBlocked: 0,
    raysScreenClear: 0,
    raysVirtualMap: 0,
    raysDistanceField: 0,
    raysUnknown: 0,
    raysDuplicate: 0,
    pagesRequested: 0,
    meanListLength: 0,
    historyResets: 0,
    referenceFrames: 0,
    energy: 0,
    late: 0,
  };
  private readonly readback: GpuReadback;
  private readonly done = (data: ArrayBuffer): void => this.read(data);
  private readonly resolveSlot: (() => void)[] = [];
  private pending = -1;
  private source: GpuBuffer | null = null;
  /** Requests so far (one an `encodeView`); per slot, the frame its copy describes and that frame's energy blocks. */
  private frames = 0;
  private readonly slotFrame = new Float64Array(SLOTS);
  private readonly slotBlocks = new Float64Array(SLOTS);
  /** The frame the counters describe (-1: none yet), and the blocks of the frame last encoded (0: energy not measured). */
  private measured = -1;
  private blocks = 0;
  private reading = 0;
  private readonly copy = (encoder: GpuEncoder): void => {
    this.pending = this.source ? this.readback.record(encoder, this.source) : -1;
    if (this.pending >= 0) {
      this.slotFrame[this.pending] = this.frames - 2;
      this.slotBlocks[this.pending] = this.blocks;
    }
  };

  /** `poolCapacity`: the view's grid's (`LightGrid.poolCapacity`). */
  constructor(
    device: GpuDevice,
    private readonly poolCapacity: number,
  ) {
    this.counters = this.values;
    this.readback = new GpuReadback(device, COUNTERS.WORDS * 4, "many lights counters", SLOTS);
    for (let s = 0; s < SLOTS; s++)
      this.resolveSlot.push(() => {
        this.reading = s;
        this.readback.resolve(s, this.done);
      });
  }

  /** The table's rows this frame. */
  setLights(count: number): void {
    this.values.lights = count;
  }

  /** Frames reference mode has accumulated this frame (0 out of it). */
  setReferenceFrames(frames: number): void {
    this.values.referenceFrames = frames;
  }

  /**
   * Copies `source` (the view's counters buffer, last frame's) on `commands`, before the view's grid clears it, and maps
   * it once submitted. `blocks`: this frame's energy blocks (`energy.ts`' `energyBlocks`), 0 when it isn't measured.
   */
  request(commands: GpuCommands, source: GpuBuffer, blocks = 0): void {
    this.source = source;
    this.frames++;
    if (this.measured >= 0) this.values.late = this.frames - 1 - this.measured;
    commands.record(this.copy);
    this.blocks = blocks;
    if (this.pending >= 0) commands.submitted(this.resolveSlot[this.pending]!);
  }

  dispose(): void {
    this.readback.dispose();
  }

  private read(data: ArrayBuffer): void {
    const w = new Uint32Array(data);
    if (w.length < COUNTERS.WORDS) return;
    const c = this.values;
    c.gridIndices = Math.min(w[COUNTERS.GRID_INDICES]!, this.poolCapacity);
    c.cappedCells = w[COUNTERS.CAPPED_CELLS]!;
    c.poolOverflowCells = w[COUNTERS.POOL_OVERFLOW_CELLS]!;
    c.skippedCells = w[COUNTERS.SKIPPED_CELLS]!;
    c.samples = w[COUNTERS.SAMPLES]!;
    c.raysScreenBlocked = w[COUNTERS.RAYS_SCREEN_BLOCKED]!;
    c.raysScreenClear = w[COUNTERS.RAYS_SCREEN_CLEAR]!;
    c.raysVirtualMap = w[COUNTERS.RAYS_VIRTUAL_MAP]!;
    c.raysDistanceField = w[COUNTERS.RAYS_DISTANCE_FIELD]!;
    c.raysUnknown = w[COUNTERS.RAYS_UNKNOWN]!;
    c.raysDuplicate = w[COUNTERS.RAYS_DUPLICATE]!;
    c.pagesRequested = w[COUNTERS.PAGES_REQUESTED]!;
    const tiles = w[COUNTERS.LIST_TILES]!;
    c.meanListLength = tiles > 0 ? w[COUNTERS.LIST_ENTRIES]! / tiles : 0;
    c.historyResets = w[COUNTERS.HISTORY_RESETS]!;
    const blocks = this.slotBlocks[this.reading]!;
    c.energy = blocks > 0 ? w[COUNTERS.ENERGY]! / (ENERGY_SCALE * blocks) : 0;
    this.measured = this.slotFrame[this.reading]!;
    c.late = this.frames - 1 - this.measured;
  }
}
