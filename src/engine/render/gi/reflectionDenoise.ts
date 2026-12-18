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
 * - **The bilateral pass** (`reflectionBilateral`, after the history; Lumen 2022 p. 181): a traced pixel whose history
 *   is new (fewer than `GI_BILATERAL_FRAMES` frames) or whose 3 × 3 neighbourhood is noisy (luminance deviation over
 *   mean past `GI_BILATERAL_DEVIATION`) is blended, by how new or noisy (`giBilateralAmount`), toward a 5 × 5 average
 *   weighted by distance, depth, normal and luminance likeness (`giBilateralWeight`). Its result is the view's
 *   specular; the history keeps the unfiltered accumulation, so the filter never feeds back into itself.
 *
 * KSL rules (`REFLECTION_DENOISE_RULES`): the reuse weight, the bilateral's amount and weight.
 */
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** History younger than this many frames is new: the bilateral takes it whole on its first frame, none from here on. */
export const GI_BILATERAL_FRAMES = 4;
/** The neighbourhood's luminance deviation over its mean past which a pixel is noisy (a GPU-tuned constant). */
export const GI_BILATERAL_DEVIATION = 0.5;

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

CONST(KF, GI_BILATERAL_FRAMES) = ${fl(GI_BILATERAL_FRAMES)};
CONST(KF, GI_BILATERAL_DEVIATION) = ${fl(GI_BILATERAL_DEVIATION)};

// How much of the bilateral a traced pixel takes: all of it on its first frame of history, none from
// GI_BILATERAL_FRAMES frames on, unless its neighbourhood is noisy (deviation over mean past GI_BILATERAL_DEVIATION,
// all of it at twice that).
FN(KF, giBilateralAmount, KF frames, KF deviation) {
  VAR(KF, fresh) = clamp((GI_BILATERAL_FRAMES - frames) / (GI_BILATERAL_FRAMES - 1.0), 0.0, 1.0);
  VAR(KF, noisy) = clamp((deviation - GI_BILATERAL_DEVIATION) / GI_BILATERAL_DEVIATION, 0.0, 1.0);
  return max(fresh, noisy);
}

// A neighbour's weight in the bilateral: a Gaussian of its squared pixel distance (sigma 1.5 px), the surfaces' likeness
// (as the reuse's), and an edge stop on the relative luminance gap.
FN(KF, giBilateralWeight, KF distance2, KF depthGap, KF normalCos, KF lumaGap) {
  VAR(KF, likeness) = clamp(1.0 - depthGap / 0.05, 0.0, 1.0) * clamp((normalCos - 0.9) / 0.1, 0.0, 1.0);
  return exp(-distance2 / 4.5) * likeness / (1.0 + 4.0 * lumaGap);
}
`);

export const REFLECTION_BILATERAL_WGSL = /* wgsl */ `
fn giLuma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

@compute @workgroup_size(8, 8)
fn reflectionBilateral(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let px = vec2i(id.xy);
  let centre = textureLoad(specularCurrentTex, px, 0);
  let s = giPixelAt(id.xy);
  if (!giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
    textureStore(filteredOut, px, centre);
    return;
  }
  // The neighbourhood's luminance deviation over its mean.
  var mean = 0.0;
  var square = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let q = clamp(px + vec2i(i, j), vec2i(0), vec2i(size) - vec2i(1));
      let l = giLuma(textureLoad(specularCurrentTex, q, 0).rgb);
      mean += l;
      square += l * l;
    }
  }
  mean /= 9.0;
  let deviation = sqrt(max(square / 9.0 - mean * mean, 0.0)) / max(mean, 1e-4);
  let amount = giBilateralAmount(centre.a, deviation);
  if (amount <= 0.0) {
    textureStore(filteredOut, px, centre);
    return;
  }
  let luma = giLuma(centre.rgb);
  var sum = centre.rgb;
  var weight = 1.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      let q = px + vec2i(i, j);
      if ((i == 0 && j == 0) || any(q < vec2i(0)) || any(q >= vec2i(size))) {
        continue;
      }
      let c = textureLoad(specularCurrentTex, q, 0).rgb;
      let otherDepth = textureLoad(depthTex, q, 0).r;
      let otherNormal = giNormalToWorld(textureLoad(normalTex, q, 0).xyz);
      let gap = abs(otherDepth - s.depth) / max(s.depth, 1e-4);
      let lumaGap = abs(giLuma(c) - luma) / max(luma, 1e-4);
      let w = giBilateralWeight(f32(i * i + j * j), gap, dot(otherNormal, s.normal), lumaGap);
      sum += c * w;
      weight += w;
    }
  }
  textureStore(filteredOut, px, vec4f(mix(centre.rgb, sum / weight, amount), centre.a));
}
`;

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
