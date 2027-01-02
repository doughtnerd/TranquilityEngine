/**
 * Reflection tracing (ADR 0784 §7, T44; Lumen 2022 p. 182–186): `reflectionTrace`, an invocation a ray: a pixel at
 * `full`, a 2 × 2 of them at `quarter` (so its dispatch is half as wide and as high), which no lane of the GPU then sits
 * out for the three that rest. Each pixel that traces this frame (`reflectionRays.ts`: none rougher than
 * `maxRoughnessToTrace`, nor the sky) samples a
 * visible normal of its GGX lobe and traces the reflected ray the gather's way (`probeTrace.ts`' `giTraceRay`): the
 * screen (last frame's finished colour, a blurrier mip the rougher the pixel and the longer the ray), the field to
 * `traceDistance` (a hit lit by `giHitLighting`, emission included), then the world probes and the sky. It writes the
 * hit's radiance and distance, and the ray's direction for the spatial reuse; a pixel with no ray this frame
 * writes a negative distance. Counts `reflectionRays`. Renderer-neutral, no Babylon. Internal: not public API.
 */

export const REFLECTIONS_WGSL = /* wgsl */ `
var<workgroup> tileRays: atomic<u32>;

@compute @workgroup_size(8, 8)
fn reflectionTrace(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lid: u32) {
  let size = vec2u(view.size);
  var px = id.xy;
  if ((view.flags & GI_VIEW_REFLECTIONS_FULL) == 0u) {
    // This frame's pixel of a 2 x 2; the others have no ray (one past the texture's edge is not written).
    let turn = vec2u(giQuarterX(view.frame), giQuarterY(view.frame));
    px = 2u * id.xy + turn;
    for (var k = 1u; k < 4u; k++) {
      textureStore(reflectionOut, vec2i(2u * id.xy + (turn ^ vec2u(k & 1u, k >> 1u))), vec4f(0.0, 0.0, 0.0, -1.0));
    }
  }
  if (px.x < size.x && px.y < size.y) {
    let s = giPixelAt(px);
    if (!giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
      textureStore(reflectionOut, vec2i(px), vec4f(0.0, 0.0, 0.0, -1.0));
    } else {
      let alpha = giReflectionAlpha(s.roughness);
      let basis = giBasis(s.normal);
      let ve = normalize(s.toEye * basis);
      let seed = (px.x + px.y * size.x) * 9781u + view.frame * 6271u;
      let h = giSampleVndf(ve, alpha, giHash(seed), giHash(seed + 1u));
      var l = reflect(-s.toEye, basis * h);
      if (dot(l, s.normal) <= 0.0) {
        l = reflect(-s.toEye, s.normal);
      }
      let bias = max(0.02, s.depth * 0.003);
      let origin = s.world + s.normal * bias;
      // The colour's mip grows with roughness and distance (a cone of about the lobe's width).
      let r = giTraceRay(origin, s.normal, l, min(view.reflectionDistance, s.depth), view.reflectionDistance, giHash(seed + 2u), s.roughness * 4.0);
      textureStore(reflectionOut, vec2i(px), vec4f(r.radiance, r.distance));
      textureStore(reflectionRayOut, vec2i(px), vec4f(giOctEncode(l), 0.0, 0.0));
      atomicAdd(&tileRays, 1u);
    }
  }
  workgroupBarrier();
  if (lid == 0u) {
    atomicAdd(&giCounters.reflectionRays, atomicLoad(&tileRays));
  }
}
`;
