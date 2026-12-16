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
 *
 * **The maths** (Sharpless et al. 2010, the cylindrical stereographic form, `k = 1 + d`): a ray at horizontal angle φ
 * lands at `S = k / (d + cos φ)`, `x = S sin φ`, `y = S · tan(elevation)`. On the unit image plane a point `(u, v)` has
 * `cos φ = 1 / √(1 + u²)` and `tan(elevation) = v cos φ`, so `x = S u cos φ`, `y = S v cos φ`. The inverse solves the
 * quadratic for `cos φ` (the same one HDRP's `Panini_Generic` uses). `scale` (`paniniCropScale`) zooms the warped image:
 * the output NDC reads the warped plane at `ndc × extents / scale`. The crop follows HDRP's `PaniniProjection`
 * (`CalcCropExtents`): the warped image of the horizontal edge point `(tan(fovX / 2), 0)`, so `cropToFit` 1 puts that
 * edge on the screen's edge.
 */
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** Below this horizontal field of view the pass is skipped: the warp is under a pixel at 1080p (ADR 0785 §4.4). */
export const PANINI_MIN_FOV_X_DEGREES = 60;

/** tan(30°): half the 60° minimum horizontal field of view. */
const MIN_EXTENT_X = Math.tan((PANINI_MIN_FOV_X_DEGREES * Math.PI) / 360);

/** The KSL functions of the pass (ADR 0785 §4.4). */
export const PANINI_KSL = Object.freeze({
  /** `KV2 mycoPaniniInverse(KV2 ndc, KV2 extents, KF d, KF scale)`: the rectilinear NDC the output pixel reads. */
  inverse: "mycoPaniniInverse",
  /** `KV2 mycoPaniniForward(KV2 ndc, KV2 extents, KF d, KF scale)`: where a rectilinear NDC point lands. */
  forward: "mycoPaniniForward",
  /**
   * `KV4 mycoCatmullRom(KV2 uv, KV2 texel)`: the 9-tap Catmull-Rom read (nine bilinear taps, exact for the 4 × 4
   * kernel) of the pass's input texture, `inputTexture`, declared in `PANINI_SOURCE`. `texel` is one texel's size in uv.
   * Negative lobes are clamped to 0, so HDR colours don't go below black.
   */
  catmullRom: "mycoCatmullRom",
  /** The texture the pass samples (`TEXTURE2D`, read by `mycoCatmullRom`). */
  inputTexture: "mycoPaniniInput",
} as const);

/**
 * The pass's KSL (ADR 0785 §4.4): the two maps and the Catmull-Rom read. The 9-tap form is Matt Pettineo's
 * (MJP, "Bicubic Filtering in Fewer Taps", MIT); the maps are the module's maths, above.
 */
export const PANINI_SOURCE: ShaderSource = shaderSource(/* KSL */ `
TEXTURE2D(mycoPaniniInput);

FN(KV2, mycoPaniniInverse, KV2 ndc, KV2 extents, KF d, KF scale) {
  VAR(KV2, p) = (ndc * extents) * (1.0 / scale);
  VAR(KF, k) = 1.0 + d;
  VAR(KF, hyp2) = p.x * p.x + k * k;
  VAR(KF, isect) = p.x * d;
  VAR(KF, c) = (-isect * p.x + k * sqrt(max(hyp2 - isect * isect, 0.0))) / hyp2;
  VAR(KF, s) = k / max(d + c, 0.000001);
  return ((p * (1.0 / (s * c))) / extents);
}

FN(KV2, mycoPaniniForward, KV2 ndc, KV2 extents, KF d, KF scale) {
  VAR(KV2, r) = ndc * extents;
  VAR(KF, c) = inversesqrt(1.0 + r.x * r.x);
  VAR(KF, s) = (1.0 + d) / (d + c);
  return ((r * (s * c * scale)) / extents);
}

FN(KV4, mycoCatmullRom, KV2 uv, KV2 texel) {
  VAR(KV2, pos) = uv / texel;
  VAR(KV2, p1) = floor(pos - KV2(0.5, 0.5)) + KV2(0.5, 0.5);
  VAR(KV2, f) = pos - p1;
  VAR(KV2, w0) = f * (KV2(-0.5, -0.5) + f * (KV2(1.0, 1.0) - f * 0.5));
  VAR(KV2, w1) = KV2(1.0, 1.0) + f * f * (KV2(-2.5, -2.5) + f * 1.5);
  VAR(KV2, w2) = f * (KV2(0.5, 0.5) + f * (KV2(2.0, 2.0) - f * 1.5));
  VAR(KV2, w3) = f * f * (KV2(-0.5, -0.5) + f * 0.5);
  VAR(KV2, w12) = w1 + w2;
  VAR(KV2, t0) = (p1 - KV2(1.0, 1.0)) * texel;
  VAR(KV2, t3) = (p1 + KV2(2.0, 2.0)) * texel;
  VAR(KV2, t12) = (p1 + w2 / w12) * texel;
  VAR(KV4, r) = KTEX(mycoPaniniInput, KV2(t0.x, t0.y)) * (w0.x * w0.y);
  r = r + KTEX(mycoPaniniInput, KV2(t12.x, t0.y)) * (w12.x * w0.y);
  r = r + KTEX(mycoPaniniInput, KV2(t3.x, t0.y)) * (w3.x * w0.y);
  r = r + KTEX(mycoPaniniInput, KV2(t0.x, t12.y)) * (w0.x * w12.y);
  r = r + KTEX(mycoPaniniInput, KV2(t12.x, t12.y)) * (w12.x * w12.y);
  r = r + KTEX(mycoPaniniInput, KV2(t3.x, t12.y)) * (w3.x * w12.y);
  r = r + KTEX(mycoPaniniInput, KV2(t0.x, t3.y)) * (w0.x * w3.y);
  r = r + KTEX(mycoPaniniInput, KV2(t12.x, t3.y)) * (w12.x * w3.y);
  r = r + KTEX(mycoPaniniInput, KV2(t3.x, t3.y)) * (w3.x * w3.y);
  return max(r, KV4(0.0, 0.0, 0.0, 0.0));
}
`);

/** The view's half-extents on the unit image plane for a vertical field of view `fovY` (radians) and `aspect` (width / height). Writes `out[0..1]`. */
export function paniniExtents(fovY: number, aspect: number, out: number[]): void {
  const ey = Math.tan(fovY * 0.5);
  out[0] = ey * aspect;
  out[1] = ey;
}

/** Whether the pass runs (ADR 0785 §4.4): `distance` above 0 and the horizontal field of view at least `PANINI_MIN_FOV_X_DEGREES`. */
export function paniniActive(distance: number, extents: readonly [number, number]): boolean {
  return distance > 0 && extents[0] >= MIN_EXTENT_X - 1e-9;
}

/**
 * The crop scale (ADR 0785 §4.4): the warp pulls the edges in, so the output is scaled up by this to fill the screen.
 * `cropToFit` 1 crops to the screen's horizontal edge; 0 keeps the whole warped image (scale 1); between, a lerp. At least 1.
 */
export function paniniCropScale(distance: number, cropToFit: number, extents: readonly [number, number]): number {
  const d = distance < 0 ? 0 : distance > 1 ? 1 : distance;
  const crop = cropToFit < 0 ? 0 : cropToFit > 1 ? 1 : cropToFit;
  // The warped image of the horizontal edge point, over the edge: HDRP's `scaleX` (= `scaleY`), at most 1.
  const full = (1 + d) / (1 + d * Math.sqrt(1 + extents[0] * extents[0]));
  const shrink = 1 + (full - 1) * crop; // HDRP's `paniniS`: lerp(1, scale, cropToFit)
  return shrink < 1 ? 1 / shrink : 1;
}

/**
 * The inverse map: the rectilinear NDC point an output pixel at `x`, `y` (NDC) shows, for strength `distance` and crop
 * `scale` (`paniniCropScale`). Writes `out[0..1]`. Identity at `distance` 0 with `scale` 1.
 */
export function paniniInverse(x: number, y: number, distance: number, scale: number, extents: readonly [number, number], out: number[]): void {
  const px = (x * extents[0]) / scale;
  const py = (y * extents[1]) / scale;
  const k = 1 + distance;
  const hyp2 = px * px + k * k;
  const isect = px * distance;
  const c = (-isect * px + k * Math.sqrt(Math.max(hyp2 - isect * isect, 0))) / hyp2; // cos φ
  const s = k / Math.max(distance + c, 1e-6);
  const f = 1 / (s * c);
  out[0] = (px * f) / extents[0];
  out[1] = (py * f) / extents[1];
}

/** The forward map, `paniniInverse`'s inverse: where a rectilinear NDC point `x`, `y` lands on the output. Writes `out[0..1]`. */
export function paniniForward(x: number, y: number, distance: number, scale: number, extents: readonly [number, number], out: number[]): void {
  const rx = x * extents[0];
  const ry = y * extents[1];
  const c = 1 / Math.sqrt(1 + rx * rx);
  const f = ((1 + distance) / (distance + c)) * c * scale;
  out[0] = (rx * f) / extents[0];
  out[1] = (ry * f) / extents[1];
}
