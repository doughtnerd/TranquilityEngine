/**
 * The renderer-neutral rules of virtual shadow maps (ADR 0782 §7, §9): the tier table (pool sizes, `lodBias`, pages a
 * frame, SMRT rays and steps, the marking stride, the raster's clip), which shadowed local lights take a camera's 16
 * slots, and the request the rig makes for a light in a slot. The Babylon side (`babylon/lighting.ts`, wave 2) applies
 * them; `render/vsm/` builds the pool and kernels from a tier.
 *
 * Contract written by the M4 lead before wave 1; T9 fills the table and the slot rule.
 *
 * G0 (decision D34, the owner's Radeon 8060S): pages are marked at stride 2 on every tier (0.13 ms against 0.45 ms at
 * 1440p, for 6 % fewer pages), and the raster clips by discard (1.8× faster than clip distances on RDNA 3.5).
 */
import type { ShadowFilter } from "./lightRules";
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
}

/** A light keeps its slot until it is this much farther than the 16th nearest candidate (ADR 0782 §7: 25 %). */
export const SLOT_HYSTERESIS = 1.25;

const notBuilt = (): never => {
  throw new Error("virtual shadow rules: not built yet (ADR 0782 wave 1, T9)");
};

/** Each `shadows` tier's virtual shadow settings (ADR 0782 §9, corrected at G0). */
export const VIRTUAL_SHADOW_TIERS: Readonly<Record<VirtualShadowTierName, VirtualShadowTier>> = Object.freeze({} as Record<VirtualShadowTierName, VirtualShadowTier>);

/** The tier's virtual shadow settings, or null where it has none (`virtualShadows` off, or `shadows` `off`/`low`). */
export function virtualShadowTier(shadows: ShadowQuality, virtualShadows: boolean): VirtualShadowTier | null {
  return notBuilt();
}

/** The distance from a camera to a light's sphere of `range` (0 inside it). */
export function sphereDistance(cx: number, cy: number, cz: number, lx: number, ly: number, lz: number, range: number): number {
  return notBuilt();
}

/**
 * One camera's slots (ADR 0782 §7): which lights hold its `slots` and at which index, kept across frames so a light
 * keeps its index (its mask channel) while it holds a slot. Allocates nothing per frame.
 */
export class VirtualShadowSlots {
  /** The light id in each slot, −1 for a free slot. */
  readonly lights: Int32Array;

  constructor(readonly slots = 16) {
    this.lights = new Int32Array(slots).fill(-1);
  }

  /**
   * This frame's slots from `candidates`: lights already holding a slot keep it while they are candidates within
   * `SLOT_HYSTERESIS` × the `slots`-th nearest candidate's distance; free slots go to the nearest others. Lights past
   * the slots are lit unshadowed (ADR 0782 §7). Returns the slots in use.
   */
  update(candidates: VirtualShadowCandidates): number {
    return notBuilt();
  }

  /** The slot `light` holds, or −1. */
  slotOf(light: number): number {
    return notBuilt();
  }
}
