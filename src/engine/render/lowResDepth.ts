/**
 * ADR 0673: the depth rules of half-resolution particle drawing, written once in KSL (ADR 0250) so the Babylon passes
 * (`render/babylon/lowResTransparency.ts`) compile them to WGSL and GLSL and a test runs them as JavaScript. No
 * renderer here.
 *
 * Depths are linear view depths (metres from the camera's plane), as the scene depth holds them (ADR 0109); 0 means
 * nothing was drawn there, so it counts as infinitely far.
 *
 * - `mycoNearestDepth(a, b, c, d)`: the downsample's rule. A half-size texel takes the *nearest* of the four full-size
 *   depths it covers, so a particle behind a thin edge is hidden by it rather than bleeding over it. 0 only when all
 *   four are 0.
 * - `mycoUpsampleWeights(full, depths, f)`: the composite's rule, the weights of the four nearest half-size texels
 *   (`depths` in the order (x0, y0), (x1, y0), (x0, y1), (x1, y1), `f` the pixel's fractional place between them)
 *   for a full-size pixel at depth `full`: bilinear when every texel's depth is within `LOW_RES_DEPTH_TOLERANCE` of
 *   the pixel's, else all on the texel whose depth is closest to it (the bilateral "nearest depth" upsample), so
 *   particles don't halo across depth edges.
 */
import { fl, shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** How far (a share of the pixel's depth) the four half-size depths may differ from a pixel's before the upsample stops blending them. */
export const LOW_RES_DEPTH_TOLERANCE = 0.1;

/** The downsample and upsample depth rules (see the file comment). */
export const LOW_RES_DEPTH: ShaderSource = shaderSource(/* KSL */ `
FN(KF, mycoFarIfNone, KF d) {
  return select(d, 3.0e38, d <= 0.0);
}
FN(KF, mycoNearestDepth, KF a, KF b, KF c, KF d) {
  VAR(KF, m) = min(min(mycoFarIfNone(a), mycoFarIfNone(b)), min(mycoFarIfNone(c), mycoFarIfNone(d)));
  return select(m, 0.0, m >= 3.0e38);
}
FN(KV4, mycoUpsampleWeights, KF full, KV4 depths, KV2 f) {
  VAR(KF, z) = mycoFarIfNone(full);
  VAR(KV4, d) = KV4(mycoFarIfNone(depths.x), mycoFarIfNone(depths.y), mycoFarIfNone(depths.z), mycoFarIfNone(depths.w));
  VAR(KV4, e) = abs(d - KV4(z, z, z, z));
  VAR(KF, worst) = max(max(e.x, e.y), max(e.z, e.w));
  if (worst <= ${fl(LOW_RES_DEPTH_TOLERANCE)} * z) {
    return KV4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
  }
  VAR(KF, best) = e.x;
  VAR(KV4, w) = KV4(1.0, 0.0, 0.0, 0.0);
  if (e.y < best) { best = e.y; w = KV4(0.0, 1.0, 0.0, 0.0); }
  if (e.z < best) { best = e.z; w = KV4(0.0, 0.0, 1.0, 0.0); }
  if (e.w < best) { best = e.w; w = KV4(0.0, 0.0, 0.0, 1.0); }
  return w;
}
`);
