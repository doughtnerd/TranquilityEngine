/**
 * The simulated wake height field (ADR 0459, the "field" wake mode): a square grid of water heights
 * around the camera, stepped by the damped 2D wave equation, that moving hulls press into. The waves
 * they make spread, interfere and fade on their own, so a fast hull leaves a V (its half-angle is
 * asin(wave speed / hull speed)), a turning hull a curved one, and two hulls' wakes cross. A foam
 * channel is laid under the hulls and where the water moves fast, spreads a little and fades.
 *
 * ADR 0663 adds two more inputs to `step`. **Footprints** of bodies in the water are rasterised each frame
 * into a per-cell occupancy (metres of body below rest level), and the water moves by its change since the
 * last frame, and the water a body pushes aside rises in the open water just outside it, so the field's
 * volume is kept. A body dropping in pushes up a ring, a moving body
 * a mound ahead and a trough behind, a resting body nothing. A **solid mask** (the shore's depth map) holds
 * cells inside ground or walls at 0 with no flow across their edges, so waves reflect off them.
 *
 * Plain maths on the CPU, no World or renderer: `wakes.ts` drives it, the water's renderer uploads
 * `pack`'s texels, and its tests drive it directly. Cell (i, j) covers world x in
 * [originX + i·cell, originX + (i + 1)·cell) and likewise z with j; index `j · resolution + i`.
 */

import type { WaterFootprint } from "./disturbances";

/** Where the water can't go (the shore depth map: ground and walls), in world coordinates. */
export interface WaterSolidMask {
  solidAt(x: number, z: number): boolean;
}

/** A hull pressing into the field this step. */
export interface WakeFieldSource {
  /** Its node's position on the water (m). */
  x: number;
  z: number;
  /** Its heading on the water, a unit vector. */
  hx: number;
  hz: number;
  /** How far ahead of (x, z) along the heading the stem is, and the stern (usually negative), in metres. */
  bow: number;
  stern: number;
  /** Half its beam (m). */
  beam: number;
  /** How hard it presses, 0..1 (its speed's wake strength × the wake's own strength). */
  strength: number;
  /** How much foam it lays, 0..1. */
  foam: number;
  /** ADR 0665: the footprint image the GPU field presses instead of the ellipse (this CPU field keeps the ellipse). */
  footprint?: WakeFootprint | null;
}

/** A hull's footprint image (ADR 0665, `WaterWake.footprint`) and where it lies under its node. */
export interface WakeFootprint {
  /** The image's asset reference. */
  image: string;
  /** Its size (m) across and along the node's forward, and its centre's offset from the node, across and along. */
  sizeX: number;
  sizeZ: number;
  offsetX: number;
  offsetZ: number;
  /** How deep white presses (m), and how far its edge is softened (m). */
  draft: number;
  feather: number;
}

/** Wave speed on the field (m/s): about the speed of 6 m deep-water waves. */
export const WAKE_FIELD_WAVE_SPEED = 3;
/** The field's simulation step (s): a frame's time is stepped in these, at most `MAX_STEPS` a frame. */
export const WAKE_FIELD_STEP = 1 / 60;
export const MAX_STEPS = 4;
/** How quickly waves lose their motion (per second; e^-t·DAMPING), and how quickly raised or lowered water settles back to level. */
export const DAMPING = 0.2;
export const SETTLE = 0.25;
/**
 * The wave equation here doesn't disperse, so a steady hull would only make a smooth V front; its
 * pressing pulses `PULSE` of its depth at `PULSE_HZ`, sending out trains of ripples that the hull's motion
 * lays out in a V, as a real hull's pitching and its bow wave's breaking do.
 */
export const PULSE = 0.6;
export const PULSE_HZ = 1.6;
/** How deep a hull at full strength presses the water at its middle (m). */
export const DEPTH = 0.6;
/** How strongly a step pulls the water under a hull toward its pressed shape (0..1). */
export const PRESS = 0.6;
/**
 * The bow wave: water a hull at full strength heaps up (m) in a ridge along each side of its bow, set
 * back from the stem at the bow's own flare (the angle from the stem to the beam's widest point, kept
 * within `BOW_FLARE`), with arms as long as `BOW_ARM` metres plus `BOW_ARM_SPEED` × the strength. As
 * the hull moves on, each heap is let go and the wave equation carries it up and out: the V of a bow wave.
 */
export const BOW_RISE = 0.35;
export const BOW_PRESS = 0.5;
export const BOW_WIDTH = 0.35;
export const BOW_ARM = 1;
export const BOW_ARM_SPEED = 2.5;
export const BOW_FLARE: [number, number] = [(15 * Math.PI) / 180, (40 * Math.PI) / 180];
/** Foam: seconds to fade to 1/e; how much it spreads to neighbours per step; vertical speed (m/s) above which the water whitens. */
export const FOAM_LIFE = 1.3;
export const FOAM_SPREAD = 0.06;
export const FOAM_CHURN = 1.1;
/** Cells along each edge where waves are absorbed, so they don't reflect back off the border. */
export const SPONGE = 12;
/** The most the occupancy may move the water in one cell per simulation step (m); the rest follows on later frames. */
const OCC_MAX_STEP = 0.5;
/** How far (m) the water a body pushes aside spreads past its edge: the radius of the box it is spread by. */
export const OCC_SPREAD = 0.75;
/** Foam where the occupancy changes faster than this (m/s), reaching the footprint's `foam` at this much faster again. */
export const OCC_FOAM_RATE = 0.5;
export const OCC_FOAM_RANGE = 1;

/** Occupancy state, allocated the first time `step` is given footprints. Rectangles are inclusive cell ranges; empty when i0 > i1. */
interface Occupancy {
  /** What the water holds now (m below rest, strength-weighted). */
  held: Float32Array;
  /** This frame's rasterised footprints. */
  target: Float32Array;
  /** The footprints' foam per cell. */
  foamW: Float32Array;
  /** The frame's change in `held`, and scratch for spreading it. */
  delta: Float32Array;
  tmp: Float32Array;
  weight: Float32Array;
  /** The water's change per simulation step this frame (m, positive lowers it). */
  source: Float32Array;
  /** Bounds of what is held, one per cluster of bodies; the regions `source` covers this frame (apart, so each is worked alone). */
  heldRects: Rect[];
  sourceRects: Rect[];
  /** A running sum per column, for the column blur. */
  sums: Float64Array;
}

type Rect = [i0: number, j0: number, i1: number, j1: number];
const emptyRect = (): Rect => [1, 1, 0, 0];

export class WakeField {
  readonly cell: number;
  originX = 0;
  originZ = 0;
  private h: Float32Array;
  private prev: Float32Array;
  private foam: Float32Array;
  private scratch: Float32Array;
  private placed = false;
  private carry = 0;
  private clock = 0;
  private occ: Occupancy | null = null;
  /** The solid mask, its cells (1 = solid), and whether they need sampling again. */
  private mask: WaterSolidMask | null = null;
  private solid: Uint8Array | null = null;
  private maskStale = false;

  constructor(
    readonly resolution: number,
    readonly size: number,
  ) {
    const n = resolution * resolution;
    this.cell = size / resolution;
    this.h = new Float32Array(n);
    this.prev = new Float32Array(n);
    this.foam = new Float32Array(n);
    this.scratch = new Float32Array(n);
  }

  /**
   * Keep (x, z) near the middle of the field: once it is more than a sixteenth of the field from the
   * middle (or the first time), the grid moves by whole cells, keeping the water it still covers.
   */
  recenter(x: number, z: number): void {
    const n = this.resolution;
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
    if (Math.max(Math.abs(di), Math.abs(dj)) < n / 16) return;
    for (const name of ["h", "prev", "foam"] as const) this[name] = this.shifted(this[name], di, dj);
    const occ = this.occ;
    if (occ) {
      // What the water holds moves with it, so a body at rest still matches it.
      occ.held = this.shifted(occ.held, di, dj);
      occ.foamW = this.shifted(occ.foamW, di, dj);
      occ.sourceRects.length = 0;
      const moved: Rect[] = [];
      for (const r of occ.heldRects) {
        const s: Rect = [Math.max(0, r[0] - di), Math.max(0, r[1] - dj), Math.min(n - 1, r[2] - di), Math.min(n - 1, r[3] - dj)];
        if (s[0] <= s[2] && s[1] <= s[3]) moved.push(s);
      }
      occ.heldRects = moved;
    }
    this.originX += di * this.cell;
    this.originZ += dj * this.cell;
    if (this.mask) this.maskStale = true;
  }

  /**
   * Advance the water `dt` seconds with `sources` pressing into it (whole steps; the remainder carries to
   * the next call). `footprints` are the bodies in the water this frame (ADR 0663): the water moves by the
   * change in what they occupy, so pass them every frame (an empty list once none are left; the water they
   * held fills back in). `solid` marks ground and walls the water reflects off; it is sampled again when
   * it changes or the field moves.
   */
  step(dt: number, sources: readonly WakeFieldSource[], footprints?: readonly WaterFootprint[], solid?: WaterSolidMask | null): void {
    if (!(dt > 0)) return;
    this.useMask(solid ?? null);
    this.carry = Math.min(this.carry + dt, MAX_STEPS * WAKE_FIELD_STEP);
    let steps = 0;
    for (let c = this.carry; c >= WAKE_FIELD_STEP; c -= WAKE_FIELD_STEP) steps++;
    if (steps === 0) return;
    const occ = this.occ;
    if ((footprints !== undefined && footprints.length > 0) || (occ !== null && occ.heldRects.length > 0)) this.occupy(footprints ?? [], steps);
    else if (occ) occ.sourceRects.length = 0;
    while (this.carry >= WAKE_FIELD_STEP) {
      this.carry -= WAKE_FIELD_STEP;
      this.substep(WAKE_FIELD_STEP, sources);
    }
  }

  /** Still water and no foam. */
  clear(): void {
    this.h.fill(0);
    this.prev.fill(0);
    this.foam.fill(0);
    this.carry = 0;
    this.clock = 0;
    this.occ = null;
  }

  /** The water's height (m) at world (x, z), bilinear between cell centres; 0 off the field. */
  heightAt(x: number, z: number): number {
    return this.bilinear(this.h, x, z);
  }

  /** The foam amount (0..1) at world (x, z); 0 off the field. */
  foamAt(x: number, z: number): number {
    return this.bilinear(this.foam, x, z);
  }

  /** Writes four floats per cell into `out`: height, ∂h/∂x, ∂h/∂z (world units) and foam (0..1). */
  pack(out: Float32Array): void {
    const n = this.resolution, h = this.h, foam = this.foam, inv = 1 / (2 * this.cell);
    for (let j = 0; j < n; j++) {
      const up = j < n - 1 ? n : 0, down = j > 0 ? -n : 0;
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const r = i < n - 1 ? 1 : 0, l = i > 0 ? -1 : 0;
        const o = k * 4;
        out[o] = h[k]!;
        out[o + 1] = (h[k + r]! - h[k + l]!) * inv * (r - l === 2 ? 1 : 2);
        out[o + 2] = (h[k + up]! - h[k + down]!) * inv * (up - down === 2 * n ? 1 : 2);
        out[o + 3] = Math.min(1, foam[k]!);
      }
    }
  }

  private substep(dt: number, sources: readonly WakeFieldSource[]): void {
    const n = this.resolution;
    const h = this.h, prev = this.prev, foam = this.foam, next = this.scratch;
    const c2 = (WAKE_FIELD_WAVE_SPEED * dt / this.cell) ** 2;
    const keep = Math.exp(-DAMPING * dt);
    const settle = Math.exp(-SETTLE * dt);
    this.clock += dt;
    const fade = Math.exp(-dt / FOAM_LIFE);
    this.applyOccupancy();
    const solid = this.solid;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const hk = h[k]!;
        let lap: number;
        if (solid) {
          // Solid cells hold still; a solid neighbour reads as this cell's own height (no flow across the edge).
          if (solid[k]) {
            next[k] = 0;
            continue;
          }
          lap = (i > 0 ? (solid[k - 1] ? hk : h[k - 1]!) : 0) + (i < n - 1 ? (solid[k + 1] ? hk : h[k + 1]!) : 0)
            + (j > 0 ? (solid[k - n] ? hk : h[k - n]!) : 0) + (j < n - 1 ? (solid[k + n] ? hk : h[k + n]!) : 0) - 4 * hk;
        } else {
          lap = (i > 0 ? h[k - 1]! : 0) + (i < n - 1 ? h[k + 1]! : 0) + (j > 0 ? h[k - n]! : 0) + (j < n - 1 ? h[k + n]! : 0) - 4 * hk;
        }
        let v = (hk + (hk - prev[k]!) * keep + c2 * lap) * settle;
        const edge = Math.min(i, j, n - 1 - i, n - 1 - j);
        if (edge < SPONGE) {
          const s = (SPONGE - edge) / SPONGE;
          v *= 1 - 0.2 * s * s;
        }
        next[k] = v;
        // Foam where the water moves fast (crests breaking at the bow and the sides).
        const churn = Math.abs(v - hk) / dt - FOAM_CHURN;
        if (churn > 0) foam[k] = foam[k]! + churn * 0.25 * dt;
      }
    }
    // next becomes the current water, the current the previous.
    this.prev = h;
    this.h = next;
    this.scratch = prev;
    for (const s of sources) this.press(s);
    // Foam spreads a little to its neighbours and fades.
    const f2 = this.scratch;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const fk = foam[k]!;
        const avg = ((i > 0 ? foam[k - 1]! : 0) + (i < n - 1 ? foam[k + 1]! : 0) + (j > 0 ? foam[k - n]! : 0) + (j < n - 1 ? foam[k + n]! : 0)) * 0.25;
        f2[k] = Math.min(1.5, (fk + (avg - fk) * FOAM_SPREAD) * fade);
      }
    }
    this.foam = f2;
    this.scratch = foam;
  }

  /** Takes `mask` for this step: samples it per cell centre when it is new or the field has moved. */
  private useMask(mask: WaterSolidMask | null): void {
    if (mask !== this.mask) {
      this.mask = mask;
      this.maskStale = mask !== null;
      if (!mask) this.solid = null;
    }
    if (!this.maskStale || !mask || !this.placed) return;
    this.maskStale = false;
    const n = this.resolution, cell = this.cell;
    const solid = (this.solid ??= new Uint8Array(n * n));
    const h = this.h, prev = this.prev, foam = this.foam;
    for (let j = 0; j < n; j++) {
      const z = this.originZ + (j + 0.5) * cell;
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const s = mask.solidAt(this.originX + (i + 0.5) * cell, z) ? 1 : 0;
        solid[k] = s;
        if (s) h[k] = prev[k] = foam[k] = 0;
      }
    }
  }

  /**
   * Rasterises this frame's footprints and works out how far the water moves in each of the frame's
   * `steps` simulation steps: the change in occupancy (clamped, the rest left for later frames) lowers the
   * water where a body moved in and raises it where one moved out, and the same volume rises (or falls) in
   * the open water just around it, so the field's volume is kept.
   */
  private occupy(footprints: readonly WaterFootprint[], steps: number): void {
    const n = this.resolution, cell = this.cell;
    const occ = (this.occ ??= {
      held: new Float32Array(n * n), target: new Float32Array(n * n), foamW: new Float32Array(n * n),
      delta: new Float32Array(n * n), tmp: new Float32Array(n * n), weight: new Float32Array(n * n), source: new Float32Array(n * n),
      sums: new Float64Array(n), heldRects: [], sourceRects: [],
    });
    // The water pushed aside lands up to `pad` cells out from where the occupancy changed.
    const spread = Math.max(1, Math.round(OCC_SPREAD / cell));
    const pad = spread;
    const padded = (r: Rect): Rect => [Math.max(0, r[0] - pad), Math.max(0, r[1] - pad), Math.min(n - 1, r[2] + pad), Math.min(n - 1, r[3] + pad)];
    // This frame's raster (`target` is all 0 between frames), and the regions to work: each footprint's and
    // what was held, padded, merged where they overlap so each region is worked on its own.
    const regions: Rect[] = [];
    for (const f of footprints) {
      const r = emptyRect();
      this.rasterise(f, occ.target, occ.foamW, r);
      if (r[0] <= r[2]) regions.push(padded(r));
    }
    for (const r of occ.heldRects) regions.push(padded(r));
    mergeOverlapping(regions);
    occ.heldRects.length = 0;
    occ.sourceRects = regions;
    for (const r of regions) this.occupyRegion(occ, r, steps, spread);
  }

  /**
   * One region of `occupy`: moves what is held toward this frame's raster (clamped to `OCC_MAX_STEP` a
   * step), lays foam where it changes fast, and works out `source` over the region.
   */
  private occupyRegion(occ: Occupancy, sr: Rect, steps: number, spread: number): void {
    const n = this.resolution;
    const { held, target, foamW, delta, tmp, weight, source } = occ;
    const limit = OCC_MAX_STEP * steps;
    const frameTime = steps * WAKE_FIELD_STEP;
    const solid = this.solid, foam = this.foam;
    const hr = emptyRect();
    for (let j = sr[1]; j <= sr[3]; j++) {
      for (let i = sr[0]; i <= sr[2]; i++) {
        const k = j * n + i;
        const t = target[k]!;
        target[k] = 0;
        if (solid && solid[k]) {
          held[k] = delta[k] = weight[k] = 0;
          continue;
        }
        const was = held[k]!;
        const d = Math.max(-limit, Math.min(limit, t - was));
        const now = was + d;
        held[k] = now;
        delta[k] = d;
        // Open water (no body holds it) takes what is pushed aside.
        weight[k] = now === 0 ? 1 : 0;
        if (now !== 0) grow(hr, i, j);
        if (d !== 0) {
          // Foam where the body moves the water fast: entering, leaving, its leading and trailing edges.
          const rate = Math.abs(d) / frameTime - OCC_FOAM_RATE;
          if (rate > 0) foam[k] = Math.max(foam[k]!, foamW[k]! * Math.min(1, rate / OCC_FOAM_RANGE));
        }
        if (now === 0) foamW[k] = 0;
      }
    }
    if (hr[0] <= hr[2]) occ.heldRects.push(hr);
    // Each changed cell's water goes to (or, where a body left, comes from) the open cells near it, by a box
    // kernel normalised per cell, so the sum is kept exactly. W = box(open) is how much open water each cell
    // reaches (0 deep inside a large body, whose change then stays put rather than vanish); then
    // q = delta / W, and the open cells take open · box(q).
    box(weight, tmp, source, n, sr, spread, occ.sums);
    for (let j = sr[1]; j <= sr[3]; j++) {
      for (let i = sr[0]; i <= sr[2]; i++) {
        const k = j * n + i;
        const w = source[k]!;
        if (w > 1e-6) weight[k] = delta[k]! / w;
        else weight[k] = delta[k] = 0;
      }
    }
    box(weight, tmp, weight, n, sr, spread, occ.sums);
    const inv = 1 / steps;
    for (let j = sr[1]; j <= sr[3]; j++) {
      for (let i = sr[0]; i <= sr[2]; i++) {
        const k = j * n + i;
        const open = held[k] === 0 && !(solid && solid[k]);
        source[k] = (delta[k]! - (open ? weight[k]! : 0)) * inv;
      }
    }
  }

  /** Adds a footprint's occupancy (m below rest × strength) to `target` and its foam to `foamW`, growing `rect` over the cells it touches. */
  private rasterise(f: WaterFootprint, target: Float32Array, foamW: Float32Array, rect: Rect): void {
    const strength = Math.max(0, Math.min(1, f.strength));
    const depth = f.depth * strength;
    if (!(depth > 0)) return;
    const n = this.resolution, cell = this.cell;
    const a = Math.max(0, f.halfLength), b = Math.max(0, f.halfWidth);
    const foamAmount = Math.max(0, Math.min(1, f.foam)) * strength;
    if (Math.min(a, b) < cell) {
      // Narrower than a cell: its volume, split bilinearly over the four nearest cells so it moves smoothly.
      const volume = Math.PI * a * b * depth * (f.profile === "round" ? 2 / 3 : 1);
      if (!(volume > 0)) return;
      const fx = (f.x - this.originX) / cell - 0.5, fz = (f.z - this.originZ) / cell - 0.5;
      const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
      const per = volume / (cell * cell);
      for (let dj = 0; dj < 2; dj++) {
        for (let di = 0; di < 2; di++) {
          const ci = i + di, cj = j + dj;
          if (ci < 0 || cj < 0 || ci >= n || cj >= n) continue;
          const w = (di ? tx : 1 - tx) * (dj ? tz : 1 - tz);
          if (w <= 0) continue;
          const k = cj * n + ci;
          target[k] = target[k]! + per * w;
          foamW[k] = Math.max(foamW[k]!, foamAmount);
          grow(rect, ci, cj);
        }
      }
      return;
    }
    let hx = f.hx, hz = f.hz;
    const len = Math.hypot(hx, hz);
    if (len > 1e-6) {
      hx /= len;
      hz /= len;
    } else {
      hx = 1;
      hz = 0;
    }
    // The ellipse's axis-aligned bounds.
    const ex = Math.hypot(a * hx, b * hz), ez = Math.hypot(a * hz, b * hx);
    const i0 = Math.max(0, Math.floor((f.x - ex - this.originX) / cell));
    const i1 = Math.min(n - 1, Math.floor((f.x + ex - this.originX) / cell));
    const j0 = Math.max(0, Math.floor((f.z - ez - this.originZ) / cell));
    const j1 = Math.min(n - 1, Math.floor((f.z + ez - this.originZ) / cell));
    const ia = 1 / a, ib = 1 / b, round = f.profile === "round";
    for (let j = j0; j <= j1; j++) {
      const z = this.originZ + (j + 0.5) * cell - f.z;
      for (let i = i0; i <= i1; i++) {
        const x = this.originX + (i + 0.5) * cell - f.x;
        const u = (x * hx + z * hz) * ia, v = (z * hx - x * hz) * ib;
        const r2 = u * u + v * v;
        if (r2 >= 1) continue;
        const k = j * n + i;
        target[k] = target[k]! + (round ? depth * Math.sqrt(1 - r2) : depth);
        foamW[k] = Math.max(foamW[k]!, foamAmount);
        grow(rect, i, j);
      }
    }
  }

  /** One simulation step's share of the frame's occupancy change: shifts the water's height and its last height alike, so it adds no velocity. */
  private applyOccupancy(): void {
    const occ = this.occ;
    if (!occ) return;
    const n = this.resolution, h = this.h, prev = this.prev, source = occ.source;
    for (const r of occ.sourceRects) {
      for (let j = r[1]; j <= r[3]; j++) {
        for (let i = r[0]; i <= r[2]; i++) {
          const k = j * n + i;
          const s = source[k]!;
          h[k] = h[k]! - s;
          prev[k] = prev[k]! - s;
        }
      }
    }
  }

  /** Pull the water under a hull toward its pressed shape, heap it up along the bow, and lay foam there. */
  private press(s: WakeFieldSource): void {
    if (!(s.strength > 0)) return;
    const n = this.resolution, cell = this.cell, h = this.h, foam = this.foam;
    const half = Math.max(0.1, (s.bow - s.stern) / 2);
    const mid = (s.bow + s.stern) / 2;
    const beam = Math.max(0.1, s.beam);
    const cx = s.x + s.hx * mid, cz = s.z + s.hz * mid;
    // The bow's flare: from the stem back to the widest point of the hull, a little outside it.
    const flare = Math.min(BOW_FLARE[1], Math.max(BOW_FLARE[0], Math.atan2(beam * 1.15, half)));
    const flareTan = Math.tan(flare);
    const arm = BOW_ARM + BOW_ARM_SPEED * s.strength;
    const rise = BOW_RISE * s.strength;
    const reach = half + beam + arm;
    const depth = DEPTH * s.strength * (1 + PULSE * Math.sin(this.clock * PULSE_HZ * Math.PI * 2));
    const i0 = Math.max(0, Math.floor((cx - reach - this.originX) / cell));
    const i1 = Math.min(n - 1, Math.ceil((cx + reach - this.originX) / cell));
    const j0 = Math.max(0, Math.floor((cz - reach - this.originZ) / cell));
    const j1 = Math.min(n - 1, Math.ceil((cz + reach - this.originZ) / cell));
    for (let j = j0; j <= j1; j++) {
      const z = this.originZ + (j + 0.5) * cell - cz;
      for (let i = i0; i <= i1; i++) {
        const x = this.originX + (i + 0.5) * cell - cx;
        const alongM = x * s.hx + z * s.hz;
        const acrossM = x * -s.hz + z * s.hx;
        const along = alongM / half;
        const across = acrossM / beam;
        const r2 = along * along + across * across;
        const k = j * n + i;
        if (r2 < 1) {
          const w = (1 - r2) * (1 - r2);
          h[k] = h[k]! + (-depth * w - h[k]!) * PRESS;
          // Foam churned under the aft half of the hull.
          const aft = Math.min(1, Math.max(0, 0.6 - along));
          foam[k] = Math.max(foam[k]!, s.foam * s.strength * Math.min(1, 2 * w) * aft);
          continue;
        }
        // The bow ridge, outside the hull: how far back from the stem, and how far out past the arm's line.
        const back = half - alongM;
        if (back < -0.3 || back > arm) continue;
        const out = Math.abs(acrossM) - (Math.max(back, 0) * flareTan + 0.1);
        const crest = Math.exp(-(((out - 0.15) / BOW_WIDTH) ** 2));
        if (crest < 0.02) continue;
        const along01 = back / arm;
        const taper = smooth(-0.3, 0.25, back) * (1 - smooth(0.55, 1, along01));
        const target = rise * crest * taper;
        if (target > h[k]!) h[k] = h[k]! + (target - h[k]!) * BOW_PRESS;
        // White water along the crest by the stem only: further back the ridge is a wave, not breaking water.
        foam[k] = Math.max(foam[k]!, 0.7 * s.foam * s.strength * crest * taper * (1 - smooth(0.15, 0.45, along01)));
      }
    }
  }

  private shifted(a: Float32Array, di: number, dj: number): Float32Array {
    const n = this.resolution, out = this.scratch === a ? new Float32Array(a.length) : this.scratch;
    out.fill(0);
    for (let j = 0; j < n; j++) {
      const sj = j + dj;
      if (sj < 0 || sj >= n) continue;
      const i0 = Math.max(0, -di), i1 = Math.min(n, n - di);
      if (i1 > i0) out.set(a.subarray(sj * n + i0 + di, sj * n + i1 + di), j * n + i0);
    }
    this.scratch = a;
    return out;
  }

  private bilinear(a: Float32Array, x: number, z: number): number {
    const n = this.resolution;
    const fx = (x - this.originX) / this.cell - 0.5, fz = (z - this.originZ) / this.cell - 0.5;
    if (!this.placed || fx < 0 || fz < 0 || fx > n - 1 || fz > n - 1) return 0;
    const i = Math.min(n - 2, Math.floor(fx)), j = Math.min(n - 2, Math.floor(fz));
    const tx = fx - i, tz = fz - j, k = j * n + i;
    const top = a[k]! + (a[k + 1]! - a[k]!) * tx;
    const bottom = a[k + n]! + (a[k + n + 1]! - a[k + n]!) * tx;
    return top + (bottom - top) * tz;
  }
}

/** Grows `r` to cover cell (i, j). */
function grow(r: Rect, i: number, j: number): void {
  if (r[0] > r[2]) {
    r[0] = r[2] = i;
    r[1] = r[3] = j;
    return;
  }
  if (i < r[0]) r[0] = i;
  else if (i > r[2]) r[2] = i;
  if (j < r[1]) r[1] = j;
  else if (j > r[3]) r[3] = j;
}

/** Merges the (non-empty) rectangles in `rects` in place until no two overlap. */
function mergeOverlapping(rects: Rect[]): void {
  for (let merged = true; merged; ) {
    merged = false;
    for (let a = 0; a < rects.length; a++) {
      for (let b = rects.length - 1; b > a; b--) {
        const p = rects[a]!, q = rects[b]!;
        if (p[0] > q[2] || q[0] > p[2] || p[1] > q[3] || q[1] > p[3]) continue;
        p[0] = Math.min(p[0], q[0]);
        p[1] = Math.min(p[1], q[1]);
        p[2] = Math.max(p[2], q[2]);
        p[3] = Math.max(p[3], q[3]);
        rects.splice(b, 1);
        merged = true;
      }
    }
  }
}

/**
 * A box blur (one pass each way) of `src` into `dst` inside `r`, reading 0 outside it; `tmp` is
 * scratch and `dst` may be `src`. Its kernel is symmetric, which the occupancy's exact volume relies on.
 */
function box(src: Float32Array, tmp: Float32Array, dst: Float32Array, n: number, r: Rect, rad: number, sums: Float64Array): void {
  boxRows(src, tmp, n, r, rad);
  boxColumns(tmp, dst, n, r, rad, sums);
}

/** A box blur of radius `rad` along each row of `r`, reading 0 outside it. */
function boxRows(src: Float32Array, dst: Float32Array, n: number, r: Rect, rad: number): void {
  const [i0, j0, i1, j1] = r;
  const norm = 1 / (2 * rad + 1);
  for (let j = j0; j <= j1; j++) {
    const base = j * n;
    let sum = 0;
    for (let i = i0; i <= Math.min(i1, i0 + rad - 1); i++) sum += src[base + i]!;
    for (let i = i0; i <= i1; i++) {
      const add = i + rad, drop = i - rad - 1;
      if (add <= i1) sum += src[base + add]!;
      if (drop >= i0) sum -= src[base + drop]!;
      dst[base + i] = sum * norm;
    }
  }
}

/** A box blur of radius `rad` down each column of `r`, reading 0 outside it; walks rows in order, keeping a running sum per column in `sums`. */
function boxColumns(src: Float32Array, dst: Float32Array, n: number, r: Rect, rad: number, sums: Float64Array): void {
  const [i0, j0, i1, j1] = r;
  const norm = 1 / (2 * rad + 1);
  sums.fill(0, i0, i1 + 1);
  for (let j = j0; j <= Math.min(j1, j0 + rad - 1); j++) {
    const base = j * n;
    for (let i = i0; i <= i1; i++) sums[i] = sums[i]! + src[base + i]!;
  }
  for (let j = j0; j <= j1; j++) {
    const add = j + rad, drop = j - rad - 1;
    if (add <= j1) {
      const base = add * n;
      for (let i = i0; i <= i1; i++) sums[i] = sums[i]! + src[base + i]!;
    }
    if (drop >= j0) {
      const base = drop * n;
      for (let i = i0; i <= i1; i++) sums[i] = sums[i]! - src[base + i]!;
    }
    const base = j * n;
    for (let i = i0; i <= i1; i++) dst[base + i] = sums[i]! * norm;
  }
}

/** Hermite step from 0 at `a` to 1 at `b`. */
function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
