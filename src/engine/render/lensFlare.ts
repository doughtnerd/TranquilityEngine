/**
 * Data-driven lens flares (ADR 0785 §4.2, HDRP's Lens Flare (SRP)), the renderer-neutral part: where each element's
 * copies land on the screen, how faded and bright a flare is, and the limits the GPU passes are built to. The asset
 * format is `scene/lensFlare.ts`'s; the occlusion pass (`babylon/lensFlareOcclusion.ts`) and the instanced draw
 * (`babylon/lensFlarePass.ts`) use these. No Babylon here.
 *
 * **Screen space** here is NDC: x and y in −1…1, (0, 0) the screen's centre, +y up. A flare's axis runs from its light's
 * projected position through the centre; an element at `position` p sits at `light × (1 − p)` (p = 1 the centre,
 * p = 2 the light mirrored through it). A directional light's flare sits at infinity along the light (its direction
 * projected with w = 0). Positions are rectilinear: with Panini on, the draw maps them through `paniniForward`.
 */
import type { LensFlareElement } from "../scene/lensFlare";

/** The most flares a camera draws and tests (ADR 0785 §4.2): the occlusion row texture's width. */
export const LENS_FLARE_MAX_PER_CAMERA = 64;

/** Copies an element may draw. */
export const LENS_FLARE_MAX_COUNT = 64;

/** The occlusion samples a `LensFlare` takes by default (HDRP's Sample Count). */
export const LENS_FLARE_DEFAULT_SAMPLES = 16;

/** The occlusion value follows the tested one over about this many seconds, so flares don't pop (ADR 0785 §4.2). */
export const LENS_FLARE_OCCLUSION_SECONDS = 0.1;

/** Floats per copy in `layoutFlareElement`'s output: NDC x, y, size (share of the screen's height), rotation (radians). */
export const LENS_FLARE_COPY_FLOATS = 4;

/** The KSL functions of the flare draw and its procedural shapes (ADR 0785 §4.2). */
export const LENS_FLARE_KSL = Object.freeze({
  /** `KF mycoFlareCircle(KV2 p, KF falloff)`: coverage of a unit circle at `p` (−1…1). */
  circle: "mycoFlareCircle",
  /** `KF mycoFlarePolygon(KV2 p, KF sides, KF roundness, KF falloff)`: a regular polygon's coverage. */
  polygon: "mycoFlarePolygon",
  /** `KF mycoFlareRing(KV2 p, KF falloff)`: a thin ring's coverage. */
  ring: "mycoFlareRing",
  /** `KF mycoFlareOcclusion(KU index)`: the flare's occlusion texel, read in the vertex shader (0 collapses its quads). */
  occlusion: "mycoFlareOcclusion",
} as const);

/**
 * Write element `element`'s copies for a flare whose light projects to `lightX`, `lightY` (NDC) into `out` from `offset`,
 * `LENS_FLARE_COPY_FLOATS` each: positions along the axis by `position`, `spread` and `distribution` (`random` from the
 * element's `seed`, so a flare looks the same every frame), sizes by `scale` (× `scaleCurve` for `curve`) and
 * `globalScale`, rotation by `rotation` and, with `autoRotate`, the axis's angle. Returns the copies written (`count`,
 * at most `LENS_FLARE_MAX_COUNT`). Allocates nothing.
 */
export function layoutFlareElement(element: LensFlareElement, lightX: number, lightY: number, globalScale: number, out: Float32Array, offset: number): number {
  throw new Error("layoutFlareElement: not built (ADR 0785 T5)");
}

/** A `LensFlare` component's fades, as `lensFlareFade` reads them. */
export interface LensFlareFades {
  /** Metres from the camera where the distance fade starts and where the flare is gone (start ≥ end: no fade). */
  readonly distanceFade: readonly [number, number];
  /** The share of the screen's half-size, at its edge, over which the flare fades out (0: none). */
  readonly screenEdgeFade: number;
}

/**
 * How much of a flare is left by its fades (ADR 0785 §4.2), 0–1: the distance fade (linear from start to end) times the
 * screen-edge fade at the light's NDC position (1 inside, falling to 0 at the screen's edge over `screenEdgeFade`).
 */
export function lensFlareFade(fades: LensFlareFades, distance: number, lightX: number, lightY: number): number {
  throw new Error("lensFlareFade: not built (ADR 0785 T5)");
}

/**
 * The scale on a flare's brightness from its light (ADR 0785 §4.2): `min(1, exposedLuminance)`, the light's
 * pre-exposed luminance at its position (ADR 0707), so a dim light doesn't flare and no flare is brighter than authored.
 * Negative or NaN reads 0.
 */
export function lensFlareLightScale(exposedLuminance: number): number {
  throw new Error("lensFlareLightScale: not built (ADR 0785 T5)");
}
