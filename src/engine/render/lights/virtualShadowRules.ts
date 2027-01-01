/**
 * The renderer-neutral rules of virtual shadow maps (ADR 0782 §7, §9): the tier table (pool sizes, `lodBias`, pages a
 * frame, SMRT rays and steps, the marking stride, the raster's clip), which shadowed local lights take a camera's 16
 * slots, and the request the rig makes for a light in a slot. The Babylon side (`babylon/lighting.ts`, wave 2) applies
 * them; `render/vsm/` builds the pool and kernels from a tier.
 *
 * Contract written by the M4 lead before wave 1; T9 filled the table and the slot rule.
 *
 * G0 (decision D34, the owner's Radeon 8060S): pages are marked at stride 2 on every tier (0.13 ms against 0.45 ms at
 * 1440p, for 6 % fewer pages), and the raster clips by discard (1.8× faster than clip distances on RDNA 3.5).
 */
import { selectNearest, type ShadowFilter } from "./lightRules";
import type { LightShadowMethod } from "./manyLightRules";
import type { ShadowQuality } from "../../core/graphics";

/** The tiers' `shadows` values that have virtual shadow maps (`low` and `off` keep cascades). */
export type VirtualShadowTierName = "medium" | "high" | "ultra";

/** How the raster keeps a triangle inside its page (ADR 0782 §4): a fragment `discard`, or four clip distances. */
export type VsmRasterClip = "discard" | "clipDistances";

/** A pool texture's size in texels (`depth32float`, pages of 128² side by side). */
export interface VsmPoolSize {
  readonly width: number;
  readonly height: number;
}

/** What a tier's `shadows` sets for virtual shadow maps (ADR 0782 §9). */
export interface VirtualShadowTier {
  /** Pages of the static pool (every resident page, still casters only) and its texture. */
  readonly staticPages: number;
  readonly staticPool: VsmPoolSize;
  /** Pages of the composite pool (pages with a mover: static depth plus movers) and its texture. */
  readonly compositePages: number;
  readonly compositePool: VsmPoolSize;
  /** Added to the sun's level (each +1 halves resolution); the pool-pressure rule raises it further (wave 3). */
  readonly lodBias: number;
  /** Added to local lights' mips. */
  readonly localLodBias: number;
  /** Pages drawn from scratch a frame at most, coarsest first; the rest wait a frame and read coarser. */
  readonly pagesPerFrame: number;
  /** The sun's SMRT rays and steps per ray (wave 3). */
  readonly sunRays: number;
  readonly sunSteps: number;
  /** Local lights' SMRT rays and steps (one step lower than the sun's). */
  readonly localRays: number;
  readonly localSteps: number;
  /** Mark one pixel per `markStride`² cell, rotating through the cell over frames (1: every pixel). */
  readonly markStride: 1 | 2;
  /** The raster's clip (G0: discard). */
  readonly rasterClip: VsmRasterClip;
  /** Pair capacity a frame (overflow drops pairs and counts them). */
  readonly pairs: number;
  /** Local lights a camera shadows through virtual maps (16). */
  readonly slots: number;
  /** Draws through Babylon's shadow-depth effect a frame for casters no raw pipeline can draw (wave 5). */
  readonly babylonPageDraws: number;
  /** Past this distance from the camera a `shadowMoves` caster casts its rest pose and counts as still (metres). */
  readonly shadowMovesDistance: number;
  /** The sun's clipmap levels. */
  readonly firstLevel: number;
  readonly lastLevel: number;
}

/**
 * A light the rig shadows through virtual maps this frame (instead of a `ShadowRequest`, ADR 0782 §6). Its Babylon
 * light keeps `shadowEnabled` false; the lit materials read its mask channel (`slot`) or the sun's mask.
 */
export interface VirtualShadowRequest {
  /** The renderer's id for the light (stable while the light lives). */
  readonly light: number;
  readonly kind: "directional" | "spot" | "point";
  /** False for a Light that's off (ADR 0699): its pages stay, unrequested. */
  readonly drawn: boolean;
  /** The camera's slot (0…15) for a local light; −1 for the sun. */
  readonly slot: number;
  /** `pcss` becomes SMRT where the tier has soft shadows (wave 3); `pcf` is the hard 3 × 3 filter. */
  readonly filter: ShadowFilter;
  /** The Light's `shadowNormalBias` in metres, added to `normalBias` texels of the level it reads. */
  readonly normalBias: number;
  /** SMRT: the sun's cone in degrees, or a local light's source radius in metres, scaled by `shadowSoftness`. */
  readonly softness: number;
  /**
   * A local light's place in line for a slot (ADR 0783 §4, T21): its Light's `shadowMethod` while the many-lights pass
   * samples it, else `auto` (the method has no effect without the pass). Absent: `auto`.
   */
  readonly shadowMethod?: LightShadowMethod;
  /**
   * A local light the many-lights pass samples and traces (ADR 0783 T22): its samples request its pages, so no view
   * marks its pixel range and the local mask never holds it. Absent: false.
   */
  readonly sampled?: boolean;
}

/**
 * A candidate for a camera's slots: a shadow-casting spot or point light whose range meets the camera's view, and its
 * distance from the camera to its sphere (`max(0, |camera − light| − range)`).
 */
export interface VirtualShadowCandidates {
  /** Candidates this frame. */
  count: number;
  /** Each candidate's light id (`VirtualShadowRequest.light`). */
  readonly ids: Int32Array | number[];
  /** Each candidate's distance to its sphere. */
  readonly distances: Float32Array | number[];
  /**
   * Each candidate's `SLOT_METHOD` (ADR 0783 §4, T21: its Light's `shadowMethod` while the many-lights pass samples
   * it); all `AUTO` when absent.
   */
  readonly methods?: Uint8Array | number[];
}

/**
 * How a candidate takes a slot (ADR 0783 §4's `Light.shadowMethod`, Unreal's per-light Shadow Method): `SHADOW_MAP`
 * lights are first in line (nearest first among them), `AUTO` lights take the slots left (nearest first, 0782 §7),
 * `TRACED` lights never take one. The rig gives every light `AUTO` while the many-lights pass doesn't sample it.
 */
export const SLOT_METHOD = { AUTO: 0, SHADOW_MAP: 1, TRACED: 2 } as const;

/** `SLOT_METHOD` of a Light's `shadowMethod`. */
export function slotMethod(method: LightShadowMethod): number {
  return method === "shadowMap" ? SLOT_METHOD.SHADOW_MAP : method === "traced" ? SLOT_METHOD.TRACED : SLOT_METHOD.AUTO;
}

/** A light keeps its slot until it is this much farther than the 16th nearest candidate (ADR 0782 §7: 25 %). */
export const SLOT_HYSTERESIS = 1.25;

/** A pool of `pages` pages of 128² laid out `columns` pages wide. */
const pool = (columns: number, rows: number): VsmPoolSize => Object.freeze({ width: columns * 128, height: rows * 128 });

/**
 * Each `shadows` tier's virtual shadow settings (ADR 0782 §9, corrected at G0: D34 marks at stride 2 and clips by
 * discard on every tier). Local lights' SMRT is one step below the sun's on the ladder 1 × 4, 2 × 4, 4 × 6, 8 × 8.
 *
 * The composite pages and the pairs are twice the record's (CM4, K119): a field of grass that sways is a mover in every
 * page the view asks for within `shadowMovesDistance`, and each of its clumps is a pair in every page it stands over.
 */
export const VIRTUAL_SHADOW_TIERS: Readonly<Record<VirtualShadowTierName, VirtualShadowTier>> = Object.freeze({
  medium: Object.freeze({
    staticPages: 256,
    staticPool: pool(16, 16),
    compositePages: 256,
    compositePool: pool(16, 16),
    lodBias: 1,
    localLodBias: 1,
    pagesPerFrame: 64,
    sunRays: 2,
    sunSteps: 4,
    localRays: 1,
    localSteps: 4,
    markStride: 2,
    rasterClip: "discard",
    pairs: 131072,
    slots: 16,
    babylonPageDraws: 128,
    shadowMovesDistance: 30,
    firstLevel: 2,
    lastLevel: 15,
  }),
  high: Object.freeze({
    staticPages: 1024,
    staticPool: pool(32, 32),
    compositePages: 512,
    compositePool: pool(16, 32),
    lodBias: 0,
    localLodBias: 0,
    pagesPerFrame: 256,
    sunRays: 4,
    sunSteps: 6,
    localRays: 2,
    localSteps: 4,
    markStride: 2,
    rasterClip: "discard",
    pairs: 262144,
    slots: 16,
    babylonPageDraws: 128,
    shadowMovesDistance: 50,
    firstLevel: 2,
    lastLevel: 15,
  }),
  ultra: Object.freeze({
    staticPages: 2048,
    staticPool: pool(32, 64),
    compositePages: 1024,
    compositePool: pool(32, 32),
    lodBias: 0,
    localLodBias: 0,
    pagesPerFrame: 512,
    sunRays: 8,
    sunSteps: 8,
    localRays: 4,
    localSteps: 6,
    markStride: 2,
    rasterClip: "discard",
    pairs: 262144,
    slots: 16,
    babylonPageDraws: 128,
    shadowMovesDistance: 80,
    firstLevel: 2,
    lastLevel: 15,
  }),
});

/** The tier's virtual shadow settings, or null where it has none (`virtualShadows` off, or `shadows` `off`/`low`). */
export function virtualShadowTier(shadows: ShadowQuality, virtualShadows: boolean): VirtualShadowTier | null {
  if (!virtualShadows) return null;
  return shadows === "medium" || shadows === "high" || shadows === "ultra" ? VIRTUAL_SHADOW_TIERS[shadows] : null;
}

/** The distance from a camera to a light's sphere of `range` (0 inside it). */
export function sphereDistance(cx: number, cy: number, cz: number, lx: number, ly: number, lz: number, range: number): number {
  return Math.max(0, Math.hypot(cx - lx, cy - ly, cz - lz) - range);
}

/**
 * One camera's slots (ADR 0782 §7): which lights hold its `slots` and at which index, kept across frames so a light
 * keeps its index (its mask channel) while it holds a slot. Allocates nothing per frame.
 */
export class VirtualShadowSlots {
  /** The light id in each slot, −1 for a free slot. */
  readonly lights: Int32Array;
  /** The nearest candidates this frame, nearest first (indices into `keys`). */
  private readonly nearest: number[] = [];
  /**
   * The candidates that may take a slot (not `TRACED`), as their index in the candidates, and each one's rank key: its
   * distance for `AUTO`, `−1 / (1 + distance)` for `SHADOW_MAP` (below every `AUTO` key, nearest first among them).
   */
  private eligible = new Int32Array(16);
  private keys = new Float64Array(16);

  constructor(readonly slots = 16) {
    this.lights = new Int32Array(slots).fill(-1);
  }

  /**
   * This frame's slots from `candidates`: `SHADOW_MAP` lights rank before `AUTO` ones, each nearest first, and `TRACED`
   * lights take none (ADR 0783 §4, T21). Lights already holding a slot keep it while they are candidates ranked within
   * the `slots`-th one (the same method and within `SLOT_HYSTERESIS` × its distance, or a method ahead of it); free
   * slots go to the best ranked others, lowest slot first. Lights past the slots are lit unshadowed (ADR 0782 §7).
   * Returns the slots in use.
   */
  update(candidates: VirtualShadowCandidates): number {
    const { ids, distances, methods } = candidates;
    const n = Math.max(0, candidates.count);
    if (this.eligible.length < n) {
      this.eligible = new Int32Array(Math.max(n, this.eligible.length * 2));
      this.keys = new Float64Array(this.eligible.length);
    }
    let m = 0;
    for (let i = 0; i < n; i++) {
      const method = methods ? methods[i]! : SLOT_METHOD.AUTO;
      if (method === SLOT_METHOD.TRACED) continue;
      this.eligible[m] = i;
      this.keys[m] = method === SLOT_METHOD.SHADOW_MAP ? -1 / (1 + distances[i]!) : distances[i]!;
      m++;
    }
    const chosen = selectNearest(this.keys, m, this.slots, this.nearest);
    // The last slot's rank: a holder of a better method stays; one of its method within the hysteresis of its distance.
    const lastKey = chosen === this.slots ? this.keys[this.nearest[chosen - 1]!]! : Infinity;
    const lastFirst = lastKey < 0;
    const limit = chosen === this.slots ? distances[this.eligible[this.nearest[chosen - 1]!]!]! * SLOT_HYSTERESIS : Infinity;
    // Holders stay while they're candidates within the limit.
    for (let s = 0; s < this.slots; s++) {
      const id = this.lights[s]!;
      if (id < 0) continue;
      let keep = false;
      for (let e = 0; e < m; e++) {
        const i = this.eligible[e]!;
        if (ids[i] === id) {
          const first = this.keys[e]! < 0;
          keep = first !== lastFirst ? first : distances[i]! <= limit;
          break;
        }
      }
      if (!keep) this.lights[s] = -1;
    }
    // Free slots to the best ranked others.
    let free = 0;
    for (let c = 0; c < chosen; c++) {
      const id = ids[this.eligible[this.nearest[c]!]!]!;
      if (this.slotOf(id) >= 0) continue;
      while (free < this.slots && this.lights[free]! >= 0) free++;
      if (free === this.slots) break;
      this.lights[free] = id;
    }
    let used = 0;
    for (let s = 0; s < this.slots; s++) if (this.lights[s]! >= 0) used++;
    return used;
  }

  /** The slot `light` holds, or −1. */
  slotOf(light: number): number {
    for (let s = 0; s < this.slots; s++) if (this.lights[s] === light) return s;
    return -1;
  }
}
