/**
 * @internal A tangent-space normal in the mesh's own frame, for code in the core frame's surface slots (a shader graph's:
 * `graphPlacement.ts`), as KSL (ADR 0250): what the lit template does with its normal map when the mesh has tangents
 * (`native/render/shaders/geometry.wgsl`, `perturb_normal_mesh` and then `two_sided_normal`), so one map shades the
 * same on both.
 *
 * What a slot is given differs in two ways. The normal and the tangent are unit length, where the template takes them as
 * interpolated: the two agree at a vertex, and between vertices as far as the two vectors shrink alike. And the normal
 * is already turned to the viewer on a back face, with nothing that says so (`SurfaceCtx`).
 */
import { shaderSource, type ShaderSource } from "../../shaderSource/shaderSource";

/**
 * `mycoMeshNormal(n, tangent, across, mapped)`: the world normal of `mapped` (the map's texel made -1 to 1) on a surface
 * whose normal is `n`, turned to the viewer, and whose world tangent is `tangent` (its handedness in w; the bitangent,
 * `cross(n, tangent) * w`, runs along +v). `across` is the direction v grows in, from the screen derivatives, or 0: on
 * a back face it runs against the bitangent `n` gives, and the frame is then the front's turned whole, as the template
 * turns it. A zero tangent gives `n`; unit length, or 0 for no direction at all.
 */
export const MESH_NORMAL: ShaderSource = shaderSource(/* KSL */ `
FN(KV3, mycoMeshNormal, KV3 n, KV4 tangent, KV3 across, KV3 mapped) {
  VAR(KV3, along) = KV3(tangent.x, tangent.y, tangent.z);
  VAR(KV3, up) = cross(n, along) * tangent.w;
  VAR(KF, side) = select(1.0, -1.0, dot(up, across) < 0.0);
  VAR(KV3, turned) = along * (side * mapped.x) + up * mapped.y + n * mapped.z;
  VAR(KF, size) = length(turned);
  if (size == 0.0) {
    return KV3(0.0, 0.0, 0.0);
  }
  return turned / size;
}
`);
