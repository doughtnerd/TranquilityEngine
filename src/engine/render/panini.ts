/**
 * Panini projection (ADR 0785 §4.4; Sharpless, Postle, German, "Pannini: A New Projection for Rendering Wide Angle
 * Perspective Images", Computational Aesthetics 2010), the renderer-neutral maths: the inverse map the full-screen pass
 * samples through, the forward map lens flares go through, and the crop scale. HDRP's Panini Projection settings:
 * Distance (`paniniDistance`, the strength `d`, 0–1) and Crop to Fit (`paniniCropToFit`, 0–1). The KSL twin (names in
 * `PANINI_KSL`) runs in `babylon/paniniPass.ts`; these mirrors are the reference the tests pin. No Babylon here.
 *
 * **Spaces.** Points are in NDC of the output, −1…1 with (0, 0) the centre. `extents` are the view's half-extents on the
 * unit image plane, `[tan(fovX / 2), tan(fovY / 2)]`: NDC × extents is a point on the plane at distance 1. The paper's
 * cylindrical stereographic form maps that plane through a cylinder viewed from `d` behind its axis: `d` = 0 is
 * rectilinear (no change), `d` = 1 is the classic Panini.
 */

/** Below this horizontal field of view the pass is skipped: the warp is under a pixel at 1080p (ADR 0785 §4.4). */
export const PANINI_MIN_FOV_X_DEGREES = 60;

/** The KSL functions of the pass (ADR 0785 §4.4). */
export const PANINI_KSL = Object.freeze({
  /** `KV2 mycoPaniniInverse(KV2 ndc, KV2 extents, KF d, KF scale)`: the rectilinear NDC the output pixel reads. */
  inverse: "mycoPaniniInverse",
  /** `KV2 mycoPaniniForward(KV2 ndc, KV2 extents, KF d, KF scale)`: where a rectilinear NDC point lands. */
  forward: "mycoPaniniForward",
  /** `KV4 mycoCatmullRom(texture, KV2 uv, KV2 texel)`: the 9-tap Catmull-Rom read the pass samples with. */
  catmullRom: "mycoCatmullRom",
} as const);

/** The view's half-extents on the unit image plane for a vertical field of view `fovY` (radians) and `aspect` (width / height). Writes `out[0..1]`. */
export function paniniExtents(fovY: number, aspect: number, out: number[]): void {
  throw new Error("paniniExtents: not built (ADR 0785 T6)");
}

/** Whether the pass runs (ADR 0785 §4.4): `distance` above 0 and the horizontal field of view at least `PANINI_MIN_FOV_X_DEGREES`. */
export function paniniActive(distance: number, extents: readonly [number, number]): boolean {
  throw new Error("paniniActive: not built (ADR 0785 T6)");
}

/**
 * The crop scale (ADR 0785 §4.4): the warp pulls the edges in, so the output is scaled up by this to fill the screen.
 * `cropToFit` 1 crops to the screen's horizontal edge; 0 keeps the whole warped image (scale 1); between, a lerp. At least 1.
 */
export function paniniCropScale(distance: number, cropToFit: number, extents: readonly [number, number]): number {
  throw new Error("paniniCropScale: not built (ADR 0785 T6)");
}

/**
 * The inverse map: the rectilinear NDC point an output pixel at `x`, `y` (NDC) shows, for strength `distance` and crop
 * `scale` (`paniniCropScale`). Writes `out[0..1]`. Identity at `distance` 0 with `scale` 1.
 */
export function paniniInverse(x: number, y: number, distance: number, scale: number, extents: readonly [number, number], out: number[]): void {
  throw new Error("paniniInverse: not built (ADR 0785 T6)");
}

/** The forward map, `paniniInverse`'s inverse: where a rectilinear NDC point `x`, `y` lands on the output. Writes `out[0..1]`. */
export function paniniForward(x: number, y: number, distance: number, scale: number, extents: readonly [number, number], out: number[]): void {
  throw new Error("paniniForward: not built (ADR 0785 T6)");
}
