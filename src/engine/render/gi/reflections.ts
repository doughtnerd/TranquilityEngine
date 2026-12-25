/**
 * Reflection tracing (ADR 0784 §7, T44; Lumen 2022 p. 182–186): `reflectionTrace`, in 8 × 8 tiles at full internal
 * resolution. A tile whose pixels are all rougher than `maxRoughnessToTrace` (or sky) traces nothing. Each pixel that
 * traces this frame (every such pixel at `full`, one of each 2 × 2 in turn at `quarter`: `reflectionRays.ts`) samples a
 * visible normal of its GGX lobe and traces the reflected ray the gather's way (`probeTrace.ts`' `giTraceRay`): the
 * screen (last frame's finished colour, a blurrier mip the rougher the pixel and the longer the ray), the field to
 * `traceDistance` (a hit lit by `giHitLighting`, emission included), then the world probes and the sky. It writes the
 * hit's radiance and distance, and the ray's direction and pdf for the spatial reuse; a pixel with no ray this frame
 * writes a negative distance. Counts `reflectionRays`. Renderer-neutral, no Babylon. Internal: not public API.
 */

export const REFLECTIONS_WGSL = /* wgsl */ `
var<workgroup> tileTraces: atomic<u32>;
var<workgroup> tileRays: atomic<u32>;

// Whether this pixel traces this frame (rate and roughness).
fn giPixelTraces(px: vec2u, s: GiPixel) -> bool {
  if (!giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
    return false;
  }
  return (view.flags & GI_VIEW_REFLECTIONS_FULL) != 0u || giQuarterTraces(px.x, px.y, view.frame);
}

@compute @workgroup_size(8, 8)
fn reflectionTrace(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (lid == 0u) {
    atomicStore(&tileTraces, 0u);
    atomicStore(&tileRays, 0u);
  }
  workgroupBarrier();
  let size = vec2u(view.size);
  let inside = id.x < size.x && id.y < size.y;
  var s: GiPixel;
  s.sky = true;
  var traces = false;
  if (inside) {
    s = giPixelAt(id.xy);
    traces = giPixelTraces(id.xy, s);
    if (traces) {
      atomicAdd(&tileTraces, 1u);
    }
  }
  // A tile with nothing to trace does no more than write "no ray" (p. 186). It does not return here: the group meets
  // again at the barrier below, and Direct3D's older compiler (FXC, which Chromium falls back to where DXC is missing)
  // rejects a barrier after a return taken on a value it cannot prove the same for the whole group.
  let tileHasRays = workgroupUniformLoad(&tileTraces) != 0u;
  if (inside) {
    if (!tileHasRays || !traces) {
      textureStore(reflectionOut, vec2i(id.xy), vec4f(0.0, 0.0, 0.0, -1.0));
    } else {
      let alpha = max(s.roughness * s.roughness, 0.002);
      let basis = giBasis(s.normal);
      let ve = normalize(s.toEye * basis);
      let seed = (id.x + id.y * size.x) * 9781u + view.frame * 6271u;
      let h = giSampleVndf(ve, alpha, giHash(seed), giHash(seed + 1u));
      let pdf = giVndfPdf(ve, h, alpha);
      var l = reflect(-s.toEye, basis * h);
      if (dot(l, s.normal) <= 0.0) {
        l = reflect(-s.toEye, s.normal);
      }
      let bias = max(0.02, s.depth * 0.003);
      let origin = s.world + s.normal * bias;
      // The colour's mip grows with roughness and distance (a cone of about the lobe's width).
      let r = giTraceRay(origin, s.normal, l, min(view.reflectionDistance, s.depth), view.reflectionDistance, giHash(seed + 2u), s.roughness * 4.0);
      textureStore(reflectionOut, vec2i(id.xy), vec4f(r.radiance, r.distance));
      textureStore(reflectionRayOut, vec2i(id.xy), vec4f(giOctEncode(l), pdf, 0.0));
      atomicAdd(&tileRays, 1u);
    }
  }
  workgroupBarrier();
  if (lid == 0u) {
    atomicAdd(&giCounters.reflectionRays, atomicLoad(&tileRays));
  }
}
`;
