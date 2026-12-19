/**
 * Interpolate and integrate (ADR 0784 §6, T37; Wright 2021 s. 39, Lumen 2022 p. 183): at full internal resolution
 * each pixel takes the grid probes around it (bilinear by their place, times the plane weight, with a per-pixel jitter
 * of the lookup), or the adaptive probe of its 8 × 8 cell where those can't stand for it, or the world probes where no
 * screen probe can. Diffuse: each probe's octahedral irradiance map (the filter's integral of its 64 directions)
 * read bilinearly at the pixel's normal (`giIrradianceLookup`), the same E/π quantity the world probes and Babylon's environment irradiance hold. Specular: the
 * probes' radiance in the reflected direction (one texel, about 0.2 sr: a lobe near roughness 0.4) blended toward the
 * irradiance (the cosine lobe) as roughness rises past `maxRoughnessToTrace` (`giRoughSpecularBlend`); smooth pixels get the same
 * coarse answer until traced reflections (`reflections.ts`) replace it. Outputs, before the temporal filter
 * (`gatherHistory.ts`): diffuse with the pixel's view depth in alpha, specular. Renderer-neutral, no Babylon.
 * Internal: not public API.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

export const GATHER_RULES: ShaderSource = shaderSource(/* KSL */ `
// How far a pixel's specular has gone from the probes' texel radiance toward their cosine lobe: 0 at or below
// maxRoughness (the traced range), 1 at roughness 1.
FN(KF, giRoughSpecularBlend, KF roughness, KF maxRoughness) {
  return clamp((roughness - maxRoughness) / max(1.0 - maxRoughness, 1e-4), 0.0, 1.0);
}

// Where a probe's bordered irradiance map (size² texels inside a one-texel border) is read bilinearly for an
// octahedral coordinate in [-1, 1]²: the lower texel (x, y, in the bordered map) and the weights toward the next (z, w).
FN(KV4, giIrradianceLookup, KV2 oct, KF size) {
  VAR(KV2, f) = clamp(oct * 0.5 + KV2(0.5, 0.5), KV2(0.0, 0.0), KV2(1.0, 1.0)) * size + KV2(0.5, 0.5);
  VAR(KV2, base) = min(floor(f), KV2(size, size));
  return KV4(base.x, base.y, f.x - base.x, f.y - base.y);
}

// The lookup's jitter for a pixel (s. 39): up to a quarter of a probe cell either way, different each frame.
FN(KV2, giGatherJitter, KU pixel, KU frame, KF cellPixels) {
  return (KV2(giHash(pixel * 2654435761u + frame), giHash(pixel * 2246822519u + frame + 7u)) - KV2(0.5, 0.5)) * (cellPixels * 0.5);
}
`);

export const GATHER_WGSL = /* wgsl */ `
fn giScreenProbeIrradiance(probe: u32, n: vec3f) -> vec3f {
  let l = giIrradianceLookup(giOctEncode(n), f32(GI_IRRADIANCE_SIZE));
  let at = giIrradianceAt(probe) + u32(l.x) + u32(l.y) * (GI_IRRADIANCE_SIZE + 2u);
  let row = GI_IRRADIANCE_SIZE + 2u;
  let bottom = mix(giUnpackRadiance(probeMaps[at]), giUnpackRadiance(probeMaps[at + 1u]), l.z);
  let top = mix(giUnpackRadiance(probeMaps[at + row]), giUnpackRadiance(probeMaps[at + row + 1u]), l.z);
  return mix(bottom, top, l.w);
}

fn giProbeTexelRadiance(probe: u32, dir: vec3f) -> vec3f {
  let t = giOctDirectionTexel(dir, GI_PROBE_OCT_SIZE);
  return giUnpackRadiance(probeMaps[giFilteredAt(probe) + t.x + t.y * GI_PROBE_OCT_SIZE]);
}

struct GiPixel {
  sky: bool,
  depth: f32,
  view: vec3f,
  world: vec3f,
  normal: vec3f,
  viewNormal: vec3f,
  toEye: vec3f,
  roughness: f32,
  f0: vec3f,
  // A planar probe's receiver (ADR 0785 §1.4): the geometry pass's flag in the normal's alpha.
  planar: bool,
}

fn giPixelAt(px: vec2u) -> GiPixel {
  var s: GiPixel;
  let d = textureLoad(depthTex, vec2i(px), 0).r;
  s.depth = d;
  s.sky = giIsSkyDepth(d);
  if (s.sky) {
    return s;
  }
  s.view = giPixelPosition(vec2f(px), d);
  s.world = giToWorld(s.view);
  let nt = textureLoad(normalTex, vec2i(px), 0);
  let n = nt.xyz;
  s.viewNormal = n / max(length(n), 1e-6);
  s.planar = mycoPlanarReceiverPixel(nt.a);
  s.normal = giNormalToWorld(s.viewNormal);
  s.toEye = normalize(view.eye - s.world);
  let r = textureLoad(reflectivityTex, vec2i(px), 0);
  s.f0 = r.rgb;
  s.roughness = clamp(1.0 - r.a, 0.0, 1.0);
  return s;
}

@compute @workgroup_size(8, 8)
fn gatherIntegrate(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let s = giPixelAt(id.xy);
  if (s.sky) {
    textureStore(gatherDiffuseOut, vec2i(id.xy), vec4f(0.0));
    textureStore(gatherSpecularOut, vec2i(id.xy), vec4f(0.0));
    return;
  }
  let half = giThisHalf();
  var jitter = vec2f(0.0);
  if ((view.flags & GI_VIEW_REFERENCE) == 0u) {
    jitter = giGatherJitter(id.x + id.y * size.x, view.frame, f32(GI_SCREEN_PROBE_PIXELS));
  }
  let corners = giGridCorners(half, vec2f(id.xy) + jitter, s.view, s.viewNormal, s.depth);
  let r = reflect(-s.toEye, s.normal);
  var diffuse = vec3f(0.0);
  var lobe = vec3f(0.0);
  var cosineLobe = vec3f(0.0);
  var weight = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let w = corners.weights[k];
    if (w <= 0.0) {
      continue;
    }
    let probe = corners.probes[k];
    diffuse += giScreenProbeIrradiance(probe, s.normal) * w;
    lobe += giProbeTexelRadiance(probe, r) * w;
    cosineLobe += giScreenProbeIrradiance(probe, r) * w;
    weight += w;
  }
  if (giNeedsAdaptive(corners.sum) && (view.flags & GI_VIEW_ADAPTIVE) != 0u) {
    let cell = min(id.xy / GI_ADAPTIVE_PIXELS, view.grid * 2u - vec2u(1u));
    let slot = adaptiveRead[1u + cell.x + cell.y * view.grid.x * 2u];
    if (slot != GI_NONE && slot < view.adaptiveCapacity) {
      let probe = view.grid.x * view.grid.y + slot;
      let w = 1.0;
      diffuse += giScreenProbeIrradiance(probe, s.normal) * w;
      lobe += giProbeTexelRadiance(probe, r) * w;
      cosineLobe += giScreenProbeIrradiance(probe, r) * w;
      weight += w;
    }
  }
  if (weight > 0.0) {
    diffuse /= weight;
    lobe /= weight;
    cosineLobe /= weight;
  } else {
    // No screen probe stands for this pixel: the world probes (and their cosine lobe for the specular).
    diffuse = giProbeIrradiance(s.world, s.normal, true);
    lobe = giWorldProbeRadiance(s.world, r).rgb;
    cosineLobe = giProbeIrradiance(s.world, r, true);
  }
  let blend = giRoughSpecularBlend(s.roughness, view.maxRoughness);
  let specular = mix(lobe, cosineLobe, blend);
  textureStore(gatherDiffuseOut, vec2i(id.xy), vec4f(max(diffuse, vec3f(0.0)), s.depth));
  textureStore(gatherSpecularOut, vec2i(id.xy), vec4f(max(specular, vec3f(0.0)), s.roughness));
}
`;
