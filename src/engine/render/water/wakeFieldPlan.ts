/**
 * The GPU wake field's frame plan (ADR 0665): what the GPU field runs this frame, worked out on the CPU from the same
 * inputs the CPU `WakeField` takes. It keeps the field's place (origin, recentring by whole cells), its clock and its
 * carried time, packs the hulls and footprints into the bodies texels the kernels read (`wakeFieldKernels.ts`), and
 * samples the solid mask into texels when it changes. It holds no water: the heights live in the renderer's targets.
 *
 * Renderer-neutral, no World: `wakes.ts` drives it like a `WakeField`, and the renderer runs `frame` once a frame.
 */
import type { WaterFootprint } from "./disturbances";
import {
  BOW_ARM, BOW_ARM_SPEED, BOW_FLARE, BOW_RISE, DEPTH, MAX_STEPS, OCC_SPREAD, PULSE, PULSE_HZ,
  WAKE_FIELD_STEP, type WakeFieldSource, type WakeFootprint, type WaterSolidMask,
} from "./wakeField";

/** Most hulls pressed at once, and most footprints stamped (the nearest to the focus come first in what `wakes.ts` passes). */
export const WAKE_GPU_HULLS = 32;
export const WAKE_GPU_FOOTPRINTS = 128;
/** Texels per hull or footprint in the bodies texture. */
export const WAKE_GPU_BODY_TEXELS = 5;
/** The footprints' atlas (ADR 0665): `WAKE_GPU_ATLAS` texels a side, a tile of `WAKE_GPU_TILE` per image and feather. */
export const WAKE_GPU_ATLAS = 512;
export const WAKE_GPU_TILE = 64;
export const WAKE_GPU_ATLAS_TILES = (WAKE_GPU_ATLAS / WAKE_GPU_TILE) ** 2;

/** A footprint tile to fill from its image: its slot, the image, and the feather's blur radius in the image's uv. */
export interface WakeFootprintTile {
  slot: number;
  image: string;
  blur: [u: number, v: number];
}
/** The bodies texture: hulls in row 0, footprints in row 1. */
export const WAKE_GPU_BODIES_WIDTH = WAKE_GPU_FOOTPRINTS * WAKE_GPU_BODY_TEXELS;

/** What the renderer runs this frame. */
export interface WakeFieldGpuFrame {
  /** Clear every target to still water first (a new field, or `clear`). */
  clear: boolean;
  /** Move the water by whole cells before stepping (the texel the cell (i, j) now reads is (i + di, j + dj)); null for none. */
  shift: [di: number, dj: number] | null;
  /** Simulation steps this frame (0: nothing to step), and each step's hull pulse (1 + PULSE·sin(clock·…)). */
  steps: number;
  pulses: number[];
  /** Hulls and footprints in `bodies` (RGBA texels, `WAKE_GPU_BODIES_WIDTH` × 2). */
  hulls: number;
  footprints: number;
  bodies: Float32Array;
  /** Whether the occupancy is stamped this frame: there are footprints now, or there were last time it was stamped. */
  stamp: boolean;
  /** The solid mask, one byte a cell (255 solid), when it changed this frame; `solidOn` false: no mask. */
  solid: Uint8Array | null;
  solidOn: boolean;
  /** Footprint tiles to fill this frame (images not drawn into the atlas yet); a hull uses its tile once it's filled. */
  tileJobs: WakeFootprintTile[];
}

export class WakeFieldPlan {
  readonly cell: number;
  originX = 0;
  originZ = 0;
  readonly frame: WakeFieldGpuFrame;
  private placed = false;
  private carry = 0;
  private clock = 0;
  private stamped = false;
  private mask: WaterSolidMask | null = null;
  private maskStale = false;
  private solidTexels: Uint8Array | null = null;
  /** Each footprint's tile (by image, size and feather), whether it's filled, and the frame it was last used. */
  private readonly tiles = new Map<string, { slot: number; used: number; filled: boolean; job: WakeFootprintTile }>();
  private frames = 0;

  constructor(
    readonly resolution: number,
    readonly size: number,
  ) {
    this.cell = size / resolution;
    this.frame = { clear: true, shift: null, steps: 0, pulses: [], hulls: 0, footprints: 0, bodies: new Float32Array(WAKE_GPU_BODIES_WIDTH * 2 * 4), stamp: false, solid: null, solidOn: false, tileJobs: [] };
  }

  /** As `WakeField.recenter`: the grid follows (x, z) by whole cells once it is a sixteenth of the field away. */
  recenter(x: number, z: number): void {
    const ox = Math.floor((x - this.size / 2) / this.cell) * this.cell;
    const oz = Math.floor((z - this.size / 2) / this.cell) * this.cell;
    if (!this.placed) {
      this.originX = ox;
      this.originZ = oz;
      this.placed = true;
      return;
    }
    const di = Math.round((ox - this.originX) / this.cell);
    const dj = Math.round((oz - this.originZ) / this.cell);
    if (Math.max(Math.abs(di), Math.abs(dj)) < this.resolution / 16) return;
    const s = this.frame.shift;
    this.frame.shift = s ? [s[0] + di, s[1] + dj] : [di, dj];
    this.originX += di * this.cell;
    this.originZ += dj * this.cell;
    if (this.mask) this.maskStale = true;
  }

  /**
   * As `WakeField.step`: plans this frame's steps (whole 1/60 s steps, the rest carried, at most four) with `sources`
   * pressing and `footprints` stamped, and `solid` holding the water still. The renderer runs `frame` next, then calls
   * `ran`.
   */
  step(dt: number, sources: readonly WakeFieldSource[], footprints?: readonly WaterFootprint[], solid?: WaterSolidMask | null): void {
    const f = this.frame;
    f.steps = 0;
    f.pulses.length = 0;
    this.useMask(solid ?? null);
    if (!(dt > 0)) return;
    this.carry = Math.min(this.carry + dt, MAX_STEPS * WAKE_FIELD_STEP);
    while (this.carry >= WAKE_FIELD_STEP) {
      this.carry -= WAKE_FIELD_STEP;
      this.clock += WAKE_FIELD_STEP;
      f.pulses.push(1 + PULSE * Math.sin(this.clock * PULSE_HZ * Math.PI * 2));
      f.steps++;
    }
    if (f.steps === 0) return;
    this.frames++;
    f.tileJobs.length = 0;
    f.bodies.fill(0);
    f.hulls = 0;
    for (const s of sources) if (f.hulls < WAKE_GPU_HULLS && this.packHull(s, f.hulls)) f.hulls++;
    f.footprints = 0;
    for (const p of footprints ?? []) if (f.footprints < WAKE_GPU_FOOTPRINTS && this.packFootprint(p, f.footprints)) f.footprints++;
    f.stamp = f.footprints > 0 || this.stamped;
    this.stamped = f.footprints > 0;
  }

  /** The renderer ran `frame`: what it consumed is reset. */
  ran(): void {
    const f = this.frame;
    f.clear = false;
    f.shift = null;
    f.solid = null;
    f.steps = 0;
  }

  /** The renderer drew the tile in `slot`: hulls press it from the next frame. */
  tileFilled(slot: number): void {
    for (const t of this.tiles.values()) if (t.slot === slot) t.filled = true;
  }

  /** Still water and no foam. */
  clear(): void {
    this.frame.clear = true;
    this.frame.shift = null;
    this.carry = 0;
    this.clock = 0;
    this.stamped = false;
  }

  /** Samples `mask` per cell centre when it is new or the field moved (as `WakeField` does), into `frame.solid`. */
  private useMask(mask: WaterSolidMask | null): void {
    const f = this.frame;
    if (mask !== this.mask) {
      this.mask = mask;
      this.maskStale = mask !== null;
      if (!mask && f.solidOn) {
        f.solidOn = false;
        f.solid = null;
      }
    }
    if (!this.maskStale || !mask || !this.placed) return;
    this.maskStale = false;
    const n = this.resolution, cell = this.cell;
    const texels = (this.solidTexels ??= new Uint8Array(n * n));
    for (let j = 0; j < n; j++) {
      const z = this.originZ + (j + 0.5) * cell;
      for (let i = 0; i < n; i++) texels[j * n + i] = mask.solidAt(this.originX + (i + 0.5) * cell, z) ? 255 : 0;
    }
    f.solid = texels;
    f.solidOn = true;
  }

  /** Writes hull `q`'s constants (as `WakeField.press` works them out) into row 0; false when it doesn't press. */
  private packHull(s: WakeFieldSource, q: number): boolean {
    if (!(s.strength > 0)) return false;
    const half = Math.max(0.1, (s.bow - s.stern) / 2);
    const mid = (s.bow + s.stern) / 2;
    const beam = Math.max(0.1, s.beam);
    const flare = Math.min(BOW_FLARE[1], Math.max(BOW_FLARE[0], Math.atan2(beam * 1.15, half)));
    const arm = BOW_ARM + BOW_ARM_SPEED * s.strength;
    const o = q * WAKE_GPU_BODY_TEXELS * 4;
    const b = this.frame.bodies;
    let reach = half + beam + arm;
    const fp = s.footprint;
    const slot = fp && fp.draft > 0 ? this.tile(fp) : -1;
    if (fp && slot >= 0) {
      // The footprint's rect, from the node (the hull's middle is `mid` ahead of it), must be within the reach.
      reach = Math.max(reach, Math.abs(mid) + Math.hypot(Math.abs(fp.offsetX) + fp.sizeX / 2, Math.abs(fp.offsetZ) + fp.sizeZ / 2));
      b.set([fp.sizeX, fp.sizeZ, fp.offsetX, fp.offsetZ, slot + 1, fp.draft, s.strength, mid], o + 12);
    }
    b.set([s.x + s.hx * mid, s.z + s.hz * mid, s.hx, s.hz, half, beam, Math.tan(flare), arm, BOW_RISE * s.strength, DEPTH * s.strength, s.foam * s.strength, reach], o);
    return true;
  }

  /**
   * `fp`'s atlas tile once it's filled, else -1 (it's asked for in `tileJobs`, and the ellipse presses meanwhile). A
   * new image, size or feather takes a free tile, or the least recently used one when all are taken.
   */
  private tile(fp: WakeFootprint): number {
    const key = `${fp.image}|${fp.sizeX}|${fp.sizeZ}|${fp.feather}`;
    let t = this.tiles.get(key);
    if (!t) {
      let slot = this.tiles.size;
      if (slot >= WAKE_GPU_ATLAS_TILES) {
        let oldest = "", used = Infinity;
        for (const [k, v] of this.tiles) if (v.used < used) [oldest, used] = [k, v.used];
        slot = this.tiles.get(oldest)!.slot;
        this.tiles.delete(oldest);
      }
      t = { slot, used: this.frames, filled: false, job: { slot, image: fp.image, blur: [fp.feather / fp.sizeX, fp.feather / fp.sizeZ] } };
      this.tiles.set(key, t);
    }
    t.used = this.frames;
    if (t.filled) return t.slot;
    if (!this.frame.tileJobs.includes(t.job)) this.frame.tileJobs.push(t.job);
    return -1;
  }

  /**
   * Writes footprint `q` into row 1: centre and heading; half-axes, depth and profile (0 round, 1 flat); foam, and the
   * rim's peak height and outer scale `S`. The rim is a hump over the ring between the footprint's ellipse and the
   * same ellipse scaled by `S`, 4t(1 − t) across it (0 at both edges, so a cell passing from rim to body doesn't drop
   * by both at once), holding the footprint's volume, so the stamp sums to zero. A footprint narrower than a cell is
   * widened to one, keeping its volume, so it never falls between cell centres.
   */
  private packFootprint(p: WaterFootprint, q: number): boolean {
    const strength = Math.max(0, Math.min(1, p.strength));
    let depth = p.depth * strength;
    let a = Math.max(0, p.halfLength), b = Math.max(0, p.halfWidth);
    if (!(depth > 0) || !(a > 0) || !(b > 0)) return false;
    const a2 = Math.max(a, this.cell), b2 = Math.max(b, this.cell);
    depth *= (a * b) / (a2 * b2);
    a = a2;
    b = b2;
    let hx = p.hx, hz = p.hz;
    const len = Math.hypot(hx, hz);
    [hx, hz] = len > 1e-6 ? [hx / len, hz / len] : [1, 0];
    const round = p.profile === "round";
    const volume = Math.PI * a * b * depth * (round ? 2 / 3 : 1);
    // The ring reaches `OCC_SPREAD` past the narrower side (further along the longer one), within 1.25–3 × the ellipse.
    const scale = Math.min(3, Math.max(1.25, 1 + OCC_SPREAD / Math.min(a, b)));
    // ∫ 4t(1 − t) over the ring (ρ from 1 to S in the ellipse's own units, area a·b·2πρ dρ): a·b·2π(S − 1)(2/3 + (S − 1)/3).
    const ring = a * b * 2 * Math.PI * (scale - 1) * (2 / 3 + (scale - 1) / 3);
    const o = (WAKE_GPU_BODIES_WIDTH + q * WAKE_GPU_BODY_TEXELS) * 4;
    this.frame.bodies.set([p.x, p.z, hx, hz, a, b, depth, round ? 0 : 1, Math.max(0, Math.min(1, p.foam)) * strength, volume / ring, scale, 0], o);
    return true;
  }

}
