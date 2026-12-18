/**
 * GI's world update on the CPU (ADR 0784 §4–§5): where the voxel-lighting and world-probe clipmaps are this frame,
 * which share of the faces relights, and which probes trace. It writes `worldKernels.ts`' `GiWorldParams` words and the
 * probe schedule; nothing here allocates per frame. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * - **Voxel clipmaps** follow the field's (`DistanceFieldMerge.origins`): clipmap k's lighting voxel is `8 / m` field
 *   voxels (`voxelsPerBrick` m), its corner the field clipmap's, so its voxels scroll with the field's bricks and the
 *   voxel surface (rebuilt only in merged bricks) is never stale. Clipmap k relights a `1 / PERIODS[k]` share of its
 *   faces a frame, in blocks of `GI_RELIGHT_BLOCK` neighbouring faces (ADR 0802) (4, 8, 16, 32 frames: the layout's `VOXEL_CLIPMAP.PERIOD`; ADR 0792: Godot's SDFGI relights
 *   its cascades every 4 frames by default, `frames_to_update_lights`, and Unreal's surface cache 1/32 of its texels a
 *   frame, `r.LumenScene.DirectLighting.UpdateFactor` 32).
 * - **Probe clipmaps** centre on the eye, a probe every `PROBE_SPACING_VOXELS` field voxels (Godot's `PROBE_DIVISOR`),
 *   `probeGrid` probes per axis, y spaced as x and z (fewer probes, half the height).
 * - **The schedule** (`probesPerFrame` a frame): probes that entered with a scroll first (flagged
 *   `GI_SCHEDULE_ENTERED`: their slot's history is another probe's), every probe on a cut, then a rotation through
 *   every probe, so each is traced every `total / probesPerFrame` frames (far ones a quarter as often, in the kernel).
 *   Lumen and DDGI rank by how much a probe's light changed; a rotation is the simple first step (to tune on a GPU).
 */
import { CLIPMAP0_EXTENT, FIELD_CLIPMAPS } from "../distanceField/layout";
import { GI_CLIPMAP_FLAGS, PROBE_CLIPMAP, PROBE_SPACING_VOXELS, VOXEL_CLIPMAP, VOXEL_FACES } from "./layout";
import { GI_PARAMS, GI_RELIGHT_BLOCK, GI_SCHEDULE_ENTERED } from "./worldKernels";
import { rebaseCells } from "../../core/renderOrigin";

/** Frames over which clipmap k relights all its faces. */
export const VOXEL_PERIODS = [4, 8, 16, 32] as const;

export interface WorldScheduleOptions {
  readonly fieldSize: number;
  readonly voxelsPerBrick: number;
  readonly probeGrid: readonly [number, number, number];
  readonly probesPerFrame: number;
}

/** The world update's clipmaps and schedule, refilled each frame. */
export class WorldSchedule {
  /** Lighting voxels per axis of each clipmap. */
  readonly voxelSize: number;
  readonly probesPerClipmap: number;
  readonly probeTotal: number;
  /** The frame's probe slots (with `GI_SCHEDULE_ENTERED`), `scheduled` of them. */
  readonly schedule: Uint32Array;
  scheduled = 0;
  /** Faces relit this frame in all clipmaps, and where each clipmap's start (`GI_PARAMS.FACE_FIRST`). */
  faceTotal = 0;
  readonly faceFirst = new Uint32Array(FIELD_CLIPMAPS);
  /** Each clipmap's first probe (world probe coordinates) and spacing; whether any scrolled this frame. */
  readonly probeOrigins = new Int32Array(FIELD_CLIPMAPS * 3);
  readonly probeSpacing = new Float32Array(FIELD_CLIPMAPS);
  /** Each clipmap's field voxel (metres), made once: a double computed each frame can box. */
  readonly fieldVoxels = new Float64Array(FIELD_CLIPMAPS);
  scrolled = false;
  /** Bumped when a probe clipmap moved (the probe volumes' boxes). */
  version = 0;

  private readonly entered: Uint32Array;
  private readonly slabTexel = new Int32Array(3);
  /** Whether a slot waits in `entered` (a slot entering along two axes at once is listed once). */
  private readonly waiting: Uint8Array;
  private enteredCount = 0;
  private cursor = 0;
  private placed = false;
  /** A rebase moved the probe clipmaps since the last plan. */
  private rebased = false;

  constructor(private readonly options: WorldScheduleOptions) {
    const [gx, gy, gz] = options.probeGrid;
    this.voxelSize = (options.fieldSize / 8) * options.voxelsPerBrick;
    this.probesPerClipmap = gx * gy * gz;
    this.probeTotal = FIELD_CLIPMAPS * this.probesPerClipmap;
    this.schedule = new Uint32Array(Math.max(1, options.probesPerFrame));
    this.entered = new Uint32Array(this.probeTotal);
    this.waiting = new Uint8Array(this.probeTotal);
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      this.fieldVoxels[k] = (CLIPMAP0_EXTENT * 2 ** k) / options.fieldSize;
      this.probeSpacing[k] = PROBE_SPACING_VOXELS * this.fieldVoxels[k]!;
    }
  }

  /** Clipmap k's field voxel (metres). */
  fieldVoxel(k: number): number {
    return this.fieldVoxels[k]!;
  }

  /**
   * The render origin moved by (`dx`, `dy`, `dz`) m (new − old, whole multiples of 1,024 m; ADR 0786 §3.2): the eye
   * is in the new render space from the next `plan`. Each probe clipmap's integer origin moves by the whole probes the
   * rebase is, so it doesn't scroll. When that move is a whole number of its grid on each axis, every probe keeps its
   * slot (toroidal) and its history; otherwise the probes sit in other slots now and the clipmap's every probe enters
   * (traced again, history void). The voxel clipmaps follow the field's origins, which its schedule moves alike.
   */
  rebase(dx: number, dy: number, dz: number): void {
    if (!this.placed || (dx === 0 && dy === 0 && dz === 0)) return;
    const grid = this.options.probeGrid;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const spacing = PROBE_SPACING_VOXELS * this.fieldVoxels[k]!; // in doubles: `probeSpacing` is f32
      let whole = true;
      for (let a = 0; a < 3; a++) {
        const cells = rebaseCells(a === 0 ? dx : a === 1 ? dy : dz, spacing);
        if (cells % grid[a]! !== 0) whole = false;
        this.probeOrigins[k * 3 + a] -= cells;
      }
      if (!whole) this.enterClipmap(k);
    }
    this.rebased = true;
  }

  /**
   * The frame: the voxel clipmaps from the field's corners (`fieldOrigins`, field voxels, x y z a clipmap; null before
   * the field's first merge), the probe clipmaps around `eye`, and the schedule. `frame` picks the faces' phase.
   */
  plan(eye: ArrayLike<number>, cut: boolean, frame: number, fieldOrigins: Int32Array | null, params: { f32: Float32Array; u32: Uint32Array; i32: Int32Array }): void {
    const m = this.options.voxelsPerBrick, n = this.voxelSize;
    let first = 0;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const at = GI_PARAMS.VOXEL_CLIPMAPS + k * VOXEL_CLIPMAP.WORDS;
      const voxel = (this.fieldVoxels[k]! * 8) / m;
      const period = VOXEL_PERIODS[k]!;
      const phase = frame % period;
      for (let a = 0; a < 3; a++) {
        const origin = fieldOrigins ? (fieldOrigins[k * 3 + a]! / 8) * m : 0;
        params.i32[at + VOXEL_CLIPMAP.ORIGIN_VOXEL + a] = origin;
        params.f32[at + VOXEL_CLIPMAP.ORIGIN + a] = origin * voxel;
      }
      params.f32[at + VOXEL_CLIPMAP.VOXEL] = voxel;
      params.u32[at + VOXEL_CLIPMAP.SIZE] = n;
      params.u32[at + VOXEL_CLIPMAP.PERIOD] = period;
      params.u32[at + VOXEL_CLIPMAP.PHASE] = phase;
      params.u32[at + VOXEL_CLIPMAP.FLAGS] = fieldOrigins ? GI_CLIPMAP_FLAGS.VALID : 0;
      this.faceFirst[k] = first;
      params.u32[GI_PARAMS.FACE_FIRST + k] = first;
      const faces = VOXEL_FACES * n * n * n;
      first += fieldOrigins ? Math.max(0, Math.ceil((Math.ceil(faces / GI_RELIGHT_BLOCK) - phase) / period)) * GI_RELIGHT_BLOCK : 0;
    }
    this.faceTotal = first;
    params.u32[GI_PARAMS.FACE_TOTAL] = first;
    params.u32[GI_PARAMS.VOXELS_PER_BRICK] = m;
    this.placeProbes(eye, cut, params);
    this.fillSchedule();
    params.u32[GI_PARAMS.SCHEDULED] = this.scheduled;
    params.u32[GI_PARAMS.PROBES_PER_CLIPMAP] = this.probesPerClipmap;
  }

  private placeProbes(eye: ArrayLike<number>, cut: boolean, params: { f32: Float32Array; u32: Uint32Array; i32: Int32Array }): void {
    const grid = this.options.probeGrid;
    this.scrolled = this.rebased; // the probe volumes' boxes moved with the space
    this.rebased = false;
    const everything = cut || !this.placed;
    if (everything) this.enteredCount = 0;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const at = GI_PARAMS.PROBE_CLIPMAPS + k * PROBE_CLIPMAP.WORDS;
      const spacing = this.probeSpacing[k]!;
      let moved = false;
      for (let a = 0; a < 3; a++) {
        const origin = Math.floor(eye[a]! / spacing - grid[a]! / 2);
        const old = this.probeOrigins[k * 3 + a]!;
        if (this.placed && origin !== old) {
          moved = true;
          if (!everything) this.enterSlab(k, a, old, origin);
        }
        this.probeOrigins[k * 3 + a] = origin;
        params.i32[at + PROBE_CLIPMAP.ORIGIN_PROBE + a] = origin;
        params.f32[at + PROBE_CLIPMAP.ORIGIN + a] = (origin + 0.5) * spacing;
        params.u32[at + PROBE_CLIPMAP.GRID + a] = grid[a]!;
      }
      params.f32[at + PROBE_CLIPMAP.SPACING] = spacing;
      params.u32[at + PROBE_CLIPMAP.PROBES] = this.probesPerClipmap;
      params.u32[at + PROBE_CLIPMAP.FLAGS] = GI_CLIPMAP_FLAGS.VALID | (moved ? GI_CLIPMAP_FLAGS.SCROLLED : 0);
      if (moved) this.scrolled = true;
    }
    if (everything) {
      // Every probe is new: all of them, nearest clipmap first.
      for (let s = 0; s < this.probeTotal; s++) {
        this.entered[s] = s | GI_SCHEDULE_ENTERED;
        this.waiting[s] = 1;
      }
      this.enteredCount = this.probeTotal;
      this.version++;
    } else if (this.scrolled) this.version++;
    this.placed = true;
  }

  /** Every probe of clipmap k entered (not already waiting). */
  private enterClipmap(k: number): void {
    const first = k * this.probesPerClipmap;
    for (let s = first; s < first + this.probesPerClipmap; s++) {
      if (this.waiting[s]) continue;
      this.waiting[s] = 1;
      this.entered[this.enteredCount++] = s | GI_SCHEDULE_ENTERED;
    }
  }

  /** The probes of clipmap k that entered along axis a as its first probe moved from `from` to `to`. */
  private enterSlab(k: number, a: number, from: number, to: number): void {
    const grid = this.options.probeGrid;
    const g = grid[a]!;
    const delta = to - from;
    const count = Math.min(Math.abs(delta), g);
    // World coordinates entering: [from + g, to + g) moving up, [to, from) moving down.
    const start = delta > 0 ? Math.max(from + g, to) : to;
    const b = (a + 1) % 3, c = (a + 2) % 3;
    for (let i = 0; i < count; i++) {
      const w = start + i;
      const ta = ((w % g) + g) % g;
      for (let u = 0; u < grid[b]!; u++)
        for (let v = 0; v < grid[c]!; v++) {
          const t = this.slabTexel;
          t[a] = ta;
          t[b] = u;
          t[c] = v;
          const slot = k * this.probesPerClipmap + t[0]! + grid[0]! * (t[1]! + grid[1]! * t[2]!);
          if (this.waiting[slot]) continue;
          this.waiting[slot] = 1;
          this.entered[this.enteredCount++] = slot | GI_SCHEDULE_ENTERED;
        }
    }
  }

  private fillSchedule(): void {
    const cap = this.schedule.length;
    let n = 0;
    // Entered probes first, oldest first.
    const fromEntered = Math.min(cap, this.enteredCount);
    for (let i = 0; i < fromEntered; i++) {
      const word = this.entered[i]!;
      this.waiting[word & ~GI_SCHEDULE_ENTERED] = 0;
      this.schedule[n++] = word;
    }
    if (fromEntered > 0) {
      this.entered.copyWithin(0, fromEntered, this.enteredCount);
      this.enteredCount -= fromEntered;
    }
    // Then the rotation (not on a frame with entered probes: one probe in two workgroups would race).
    while (fromEntered === 0 && n < cap && n < this.probeTotal) {
      this.schedule[n++] = this.cursor;
      this.cursor = (this.cursor + 1) % this.probeTotal;
    }
    this.scheduled = n;
  }
}
