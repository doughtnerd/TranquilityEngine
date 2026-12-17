/**
 * Reflections' denoise (ADR 0784 §7, T45; Lumen 2022 p. 175–181; Stachowiak, "Stochastic Screen-Space Reflections",
 * SIGGRAPH 2015 Advances course, for the ratio estimator). Renderer-neutral, no Babylon. Internal: not public API.
 *
 * - **Spatial reuse** (`reflectionResolve`): a smooth pixel takes the rays of its neighbourhood (3 × 3 at `full`,
 *   5 × 5 at `quarter`, where one pixel in four traced), each weighted by this pixel's GGX lobe toward the ray over the
 *   ray's own pdf (`giReuseWeight`) and by how alike the two surfaces are (depth and normal); the sum over the weights
 *   is the estimate. It writes the radiance and the weighted hit distance (for the history's reprojection).
 * - **Temporal accumulation** is the gather's (`gatherHistory.ts`): a smooth pixel's specular history is read where its
 *   reflection was last frame (the virtual point behind the surface at the hit's distance), not where the surface was.
 * - **The bilateral pass** for high variance and new history is not built: the reuse's neighbourhood and the history's
 *   clamp stand in for it until a GPU says otherwise.
 *
 * KSL rule (`REFLECTION_DENOISE_RULES`): the reuse weight.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

export const REFLECTION_DENOISE_RULES: ShaderSource = shaderSource(/* KSL */ `
// A neighbour's ray's weight at this pixel: this pixel's GGX lobe at the ray's half vector (cos nh), over the ray's pdf,
// times the surfaces' likeness (relative depth gap, normals' cosine); 0 without a ray (pdf <= 0).
FN(KF, giReuseWeight, KF alpha, KF nh, KF pdf, KF depthGap, KF normalCos) {
  if (pdf <= 0.0) {
    return 0.0;
  }
  VAR(KF, likeness) = clamp(1.0 - depthGap / 0.05, 0.0, 1.0) * clamp((normalCos - 0.9) / 0.1, 0.0, 1.0);
  return giGgxD(alpha, nh) / pdf * likeness;
}
`);

export const REFLECTION_DENOISE_WGSL = /* wgsl */ `
@compute @workgroup_size(8, 8)
fn reflectionResolve(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let s = giPixelAt(id.xy);
  if (!giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
    textureStore(resolvedOut, vec2i(id.xy), vec4f(0.0));
    return;
  }
  let alpha = max(s.roughness * s.roughness, 0.002);
  let radius = select(2, 1, (view.flags & GI_VIEW_REFLECTIONS_FULL) != 0u);
  var sum = vec3f(0.0);
  var distance = 0.0;
  var weight = 0.0;
  for (var j = -radius; j <= radius; j++) {
    for (var i = -radius; i <= radius; i++) {
      let q = vec2i(id.xy) + vec2i(i, j);
      if (any(q < vec2i(0)) || any(q >= vec2i(size))) {
        continue;
      }
      let hit = textureLoad(reflectionTex, q, 0);
      if (hit.a < 0.0) {
        continue;
      }
      let ray = textureLoad(reflectionRayTex, q, 0);
      let l = giOctDecode(ray.xy);
      let h = normalize(l + s.toEye);
      let otherDepth = textureLoad(depthTex, q, 0).r;
      let otherNormal = giNormalToWorld(textureLoad(normalTex, q, 0).xyz);
      let gap = abs(otherDepth - s.depth) / max(s.depth, 1e-4);
      var w = giReuseWeight(alpha, max(dot(s.normal, h), 0.0), ray.z, gap, dot(otherNormal, s.normal));
      if (i == 0 && j == 0) {
        w = max(w, 1e-6);
      }
      sum += hit.rgb * w;
      distance += min(hit.a, 1000.0) * w;
      weight += w;
    }
  }
  if (weight <= 0.0) {
    // No ray near: the gather's coarse lobe stands in.
    let g = textureLoad(gatherSpecularTex, vec2i(id.xy), 0);
    textureStore(resolvedOut, vec2i(id.xy), vec4f(g.rgb, 0.0));
    return;
  }
  textureStore(resolvedOut, vec2i(id.xy), vec4f(max(sum / weight, vec3f(0.0)), distance / weight));
}
`;
