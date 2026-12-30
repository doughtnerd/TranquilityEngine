/**
 * Volumetric fog's lookup (ADR 0675), in KSL (ADR 0250): what everything that reads the integrated froxel atlas shares,
 * the apply-to-opaque pass and the height-fog hook's `MYCO_VOLUMETRIC_FOG` variant on transparent surfaces alike. The
 * conventions are `render/volumetricGrid.ts`'s (the JavaScript side of the same maths).
 *
 * Uniforms (vec4s):
 * - `mycoVolInfo`: x 1 while the camera drawing has a grid (0: fall back to analytic fog), y slices Z, z the slices'
 *   start and w their end (view depth, metres);
 * - `mycoVolGrid`: this frame's columns X, rows Y, atlas tiles across, tiles down;
 * - `mycoVolAtlas`: the atlas's allocated width and height in texels (ADR 0821 gap 34: the textures are sized for the
 *   largest grid, and a frame's smaller grid is laid out from their first texel), and the GPU cell texture's;
 * - `mycoVolView[3]`: the world-to-view matrix's rows; `mycoVolProj` `[P0, P5, P8, P9]`, `mycoVolProj2` `[P12, P13, P11, P15]`.
 *
 * `mycoVolumetricFog` is the integrated atlas: froxel (i, j, k) holds the light scattered toward the camera (rgb) and the
 * transmittance (a) from the camera to the far edge of slice k, sampled bilinearly within a tile and blended between
 * slices by hand (no 3D textures on WebGL2).
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { DEPTH_DISTRIBUTION_SCALE } from "../volumetricGrid";

/** The uniforms the lookup declares, in the order `FROXEL_LOOKUP_VEC4S` packs them. */
export const FROXEL_LOOKUP_UNIFORMS = ["mycoVolInfo", "mycoVolGrid", "mycoVolView", "mycoVolProj", "mycoVolProj2", "mycoVolAtlas"] as const;
/** The integrated atlas's sampler name. */
export const FROXEL_ATLAS = "mycoVolumetricFog";

/** Floats in a camera's packed lookup uniforms: info, grid, three view rows, the two projection vec4s, the textures' sizes. */
export const VOLUMETRIC_VIEW_FLOATS = 32;

/** No grid: the lookup falls back to analytic fog. */
export const VOLUMETRIC_OFF = new Float32Array(VOLUMETRIC_VIEW_FLOATS);
VOLUMETRIC_OFF.set([0, 1, 0.1, 1, 1, 1, 1, 1]);
VOLUMETRIC_OFF.set([1, 1, 1, 1], 28);

/**
 * The slice maths and the camera transforms, over any slice range and projection (the passes reuse them for the previous
 * frame). Slices follow Unreal's distribution (ADR 0771; `sliceDepth`, `sliceOf` and `DEPTH_DISTRIBUTION_SCALE` in
 * `volumetricGrid.ts`): depth `start + (2^(w / S) − 1) / B`, B = `(2^(Z / S) − 1) / (end − start)`.
 */
export const FROXEL_MATH = shaderSource(/* KSL */ `
FN(KF, mycoFroxelScale, KV4 info) {
  VAR(KF, s) = max(info.z, 1e-4);
  VAR(KF, e) = max(info.w, s * 1.0001);
  return (exp2(info.y / ${DEPTH_DISTRIBUTION_SCALE}.0) - 1.0) / (e - s);
}
FN(KF, mycoFroxelSliceOf, KF z, KV4 info) {
  VAR(KF, s) = max(info.z, 1e-4);
  return ${DEPTH_DISTRIBUTION_SCALE}.0 * log2(max(1.0 + mycoFroxelScale(info) * (z - s), 1e-6));
}
FN(KF, mycoFroxelDepth, KF w, KV4 info) {
  return max(info.z, 1e-4) + (exp2(w / ${DEPTH_DISTRIBUTION_SCALE}.0) - 1.0) / mycoFroxelScale(info);
}
FN(KV3, mycoFroxelToView, KV3 p, KV4 r0, KV4 r1, KV4 r2) {
  return KV3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
}
FN(KV2, mycoFroxelUv, KV3 v, KV4 proj, KV4 proj2) {
  VAR(KF, w) = proj2.z * v.z + proj2.w;
  VAR(KF, x) = (proj.x * v.x + proj.z * v.z + proj2.x) / w;
  VAR(KF, y) = (proj.y * v.y + proj.w * v.z + proj2.y) / w;
  return KV2(x * 0.5 + 0.5, y * 0.5 + 0.5);
}
FN(KV2, mycoFroxelAtlasUv, KV2 uv, KF k, KV4 grid, KV4 atlas) {
  VAR(KF, ty) = floor((k + 0.5) / grid.z);
  VAR(KF, tx) = k - grid.z * ty;
  VAR(KF, x) = tx * grid.x + clamp(uv.x * grid.x, 0.5, grid.x - 0.5);
  VAR(KF, y) = ty * grid.y + clamp(uv.y * grid.y, 0.5, grid.y - 0.5);
  return KV2(x / max(atlas.x, 1.0), y / max(atlas.y, 1.0));
}
`);

/** The camera and grid uniforms (`FROXEL_LOOKUP_UNIFORMS`), which the froxel passes declare too. */
export const FROXEL_CAMERA = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolInfo);
UNIFORM(KV4, mycoVolGrid);
UNIFORM(KV4[3], mycoVolView);
UNIFORM(KV4, mycoVolProj);
UNIFORM(KV4, mycoVolProj2);
UNIFORM(KV4, mycoVolAtlas);
`);

/** The lookup: the integrated (S, T) at a screen position and view depth, and where a ray leaves the grid. */
export const FROXEL_LOOKUP = shaderSource(
  FROXEL_MATH,
  FROXEL_CAMERA,
  /* KSL */ `
TEXTURE2D(mycoVolumetricFog);
FN(KV4, mycoFroxelTap, KV2 uv, KF k) {
  return KTEX(mycoVolumetricFog, mycoFroxelAtlasUv(uv, k, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
}
FN(KV4, mycoFroxelIntegrated, KV2 uv, KF z) {
  VAR(KF, n) = UNI(mycoVolInfo).y;
  VAR(KF, w) = clamp(mycoFroxelSliceOf(z, UNI(mycoVolInfo)), 0.0, n);
  VAR(KF, s) = w - 1.0;
  VAR(KF, k0) = floor(s);
  VAR(KF, t) = s - k0;
  VAR(KV4, a) = KV4(0.0, 0.0, 0.0, 1.0);
  if (k0 >= 0.0) { a = mycoFroxelTap(uv, k0); }
  VAR(KV4, b) = mycoFroxelTap(uv, min(k0 + 1.0, n - 1.0));
  return mix(a, b, t);
}
FN(KV3, mycoFroxelEnd, KV3 p, KV3 eye, KF z) {
  VAR(KF, end) = UNI(mycoVolInfo).w;
  if (abs(UNI(mycoVolProj2).w) < 1e-6) { return eye + (p - eye) * (end / max(z, 1e-6)); }
  return p - UNI(mycoVolView)[2].xyz * (z - end);
}
`,
);
