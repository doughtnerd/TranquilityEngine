/**
 * @internal The surface maths of hair and skin (ADR 0691; task D18′), as KSL (ADR 0250) a shader compiles as WGSL and
 * JavaScript runs: functions of their arguments alone. `hairSkinEyeWgsl.ts` places them in the frame's templates; the
 * eye's are `render/eyeShading.ts`.
 */
import { shaderSource, type ShaderSource } from "../../shaderSource/shaderSource";

/**
 * Hair's strand direction: `mycoHairStrand(N, tangent, dp1, dp2, duv1, duv2, flow)`. `tangent` the surface's (world
 * space, its handedness in w), or 0: then the direction the position moves in as u grows, from the screen derivatives of
 * position and UV. `flow` the flow map's red and green made -1 to 1 (u and v's directions in the surface), or 0 for none:
 * the strand then runs along the tangent. An 8-bit map has no exact 0.5, so a flow under 0.02 is none. The answer lies in
 * the surface (at right angles to `N`) and is unit length; 0 where the mesh has neither tangent nor UV.
 */
export const HAIR_STRAND: ShaderSource = shaderSource(/* KSL */ `
FN(KV3, mycoHairStrand, KV3 N, KV4 tangent, KV3 dp1, KV3 dp2, KV2 duv1, KV2 duv2, KV2 flow) {
  VAR(KV3, along) = KV3(tangent.x, tangent.y, tangent.z);
  VAR(KF, hand) = tangent.w;
  if (dot(along, along) < 0.25) {
    VAR(KF, turn) = select(1.0, -1.0, duv1.x * duv2.y - duv2.x * duv1.y < 0.0);
    along = (dp1 * duv2.y - dp2 * duv1.y) * turn;
    VAR(KV3, up) = (dp2 * duv1.x - dp1 * duv2.x) * turn;
    hand = select(1.0, -1.0, dot(cross(N, along), up) < 0.0);
  }
  along = along - N * dot(N, along);
  VAR(KF, size) = length(along);
  if (size < 1e-16) {
    return KV3(0.0, 0.0, 0.0);
  }
  along = along / size;
  if (dot(flow, flow) < 0.0004) {
    return along;
  }
  return normalize(along * flow.x + cross(N, along) * (hand * flow.y));
}
`);

/**
 * Skin's two rules: `mycoSkinCurvature(dn, dp)`, the surface's curvature per millimetre from how much its normal and its
 * position (metres) change over a pixel, and `mycoSkinDiffuse(f0, specular)`, what the diffuse albedo is multiplied by
 * when a dielectric F0 `f0` becomes `f0 * specular` (the albedo holds `1 - f0` of the base colour: `surface_albedo`).
 */
export const SKIN_SURFACE: ShaderSource = shaderSource(/* KSL */ `
FN(KF, mycoSkinCurvature, KV3 dn, KV3 dp) {
  return length(dn) / max(length(dp) * 1000.0, 0.00000001);
}

FN(KF, mycoSkinDiffuse, KF f0, KF specular) {
  return (1.0 - f0 * specular) / max(1.0 - f0, 0.0001);
}
`);
