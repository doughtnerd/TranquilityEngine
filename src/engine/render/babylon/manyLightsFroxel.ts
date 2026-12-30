/**
 * The many-lights froxel ratio (ADR 0783 §7, T29): how much of the container's light reaches a world point, read from
 * the many-lights froxel volume (`manyLights/volume.ts`) that volumetric fog's media pass samples. Blended draws
 * (`manyLightsMaterial.ts`'s `MYCO_MANY_LIGHTS_FROXEL`) shadow the container's light by it. KSL, so the JS runner tests
 * it. Not public API (ADR 0010).
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { DEPTH_DISTRIBUTION_SCALE } from "../volumetricGrid";

/** The volume's texture, by name. */
export const MANY_LIGHTS_FROXELS = "mycoManyFroxels";
const FROXELS = MANY_LIGHTS_FROXELS;

/**
 * The froxel ratio at a world point (T29, KSL): the point in volumetric fog's grid (`fog/froxelLookup.ts`'s `mycoFroxelUv`
 * and `mycoFroxelSliceOf`, from the fog's view rows `r0`…`r2`, projection terms and `info` = (slices, start, end)), then
 * the volume's alpha between its two nearest slices (`shape` = its columns, rows, slices and tiles across; `atlas` its
 * texture's width and height), as the media pass reads it (`fog/froxelMedia.ts`'s `mycoVolManyLightsAt`).
 */
export const MANY_LIGHTS_FROXEL = shaderSource(/* KSL */ `
TEXTURE2D(${FROXELS});
FN(KV3, mycoManyFroxelPoint, KV3 p, KV4 r0, KV4 r1, KV4 r2, KV4 proj, KV4 proj2, KV4 info) {
  VAR(KV3, v) = KV3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
  VAR(KF, w) = proj2.z * v.z + proj2.w;
  VAR(KF, x) = (proj.x * v.x + proj.z * v.z + proj2.x) / w;
  VAR(KF, y) = (proj.y * v.y + proj.w * v.z + proj2.y) / w;
  VAR(KF, s) = max(info.y, 1e-4);
  VAR(KF, e) = max(info.z, s * 1.0001);
  VAR(KF, scale) = (exp2(info.x / ${DEPTH_DISTRIBUTION_SCALE}.0) - 1.0) / (e - s);
  return KV3(x * 0.5 + 0.5, y * 0.5 + 0.5, ${DEPTH_DISTRIBUTION_SCALE}.0 * log2(max(1.0 + scale * (v.z - s), 1e-6)));
}
FN(KV2, mycoManyFroxelUv, KV2 uv, KF k, KV4 shape, KV4 atlas) {
  VAR(KF, ty) = floor((k + 0.5) / max(shape.w, 1.0));
  VAR(KF, tx) = k - ty * max(shape.w, 1.0);
  VAR(KF, x) = tx * shape.x + clamp(uv.x * shape.x, 0.5, shape.x - 0.5);
  VAR(KF, y) = ty * shape.y + clamp(uv.y * shape.y, 0.5, shape.y - 0.5);
  return KV2(x / max(atlas.x, 1.0), y / max(atlas.y, 1.0));
}
FN(KF, mycoManyFroxelRatio, KV3 p, KV4 r0, KV4 r1, KV4 r2, KV4 proj, KV4 proj2, KV4 info, KV4 shape, KV4 atlas) {
  VAR(KV3, f) = mycoManyFroxelPoint(p, r0, r1, r2, proj, proj2, info);
  VAR(KF, last) = max(shape.z - 1.0, 0.0);
  VAR(KF, kc) = clamp(f.z * shape.z / max(info.x, 1.0) - 0.5, 0.0, last);
  VAR(KF, k0) = floor(kc);
  VAR(KF, a) = KTEX(${FROXELS}, mycoManyFroxelUv(f.xy, k0, shape, atlas)).w;
  VAR(KF, b) = KTEX(${FROXELS}, mycoManyFroxelUv(f.xy, min(k0 + 1.0, last), shape, atlas)).w;
  return mix(a, b, kc - k0);
}
`);
