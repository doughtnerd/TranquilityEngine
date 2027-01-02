/**
 * Interpolate and integrate (ADR 0784 §6, T37; Wright 2021 s. 39, Lumen 2022 p. 183): at full internal resolution
 * each pixel takes the grid probes around it (bilinear by their place, times the plane weight, with a per-pixel jitter
 * of the lookup), with the adaptive probes near it where those can't stand for it, each by its distance on screen and
 * the same plane weight (Lumen weighs its adaptive probes as its uniform ones: an 8 × 8 cell across an edge holds one
 * probe, which stands for one of its two surfaces), or the world probes where no screen probe can. Diffuse: each probe's octahedral irradiance map (the filter's integral of its 64 directions)
 * read bilinearly at the pixel's normal (`giIrradianceLookup`), the same E/π quantity the world probes and Babylon's environment irradiance hold. Specular: the
 * probes' radiance in the reflected direction (bilinear between their texels, about 0.2 sr each: a lobe near roughness 0.4) blended toward the
 * irradiance (the cosine lobe) as roughness rises past `maxRoughnessToTrace` (`giRoughSpecularBlend`); smooth pixels get the same
 * coarse answer until traced reflections (`reflections.ts`) replace it. Outputs, before the temporal filter
 * (`gatherHistory.ts`): diffuse with what the frame counts for in alpha (how much of the light the probes' rays have told,
 * at least `GI_WORLD_PROBE_SAMPLE`, which it is where the world probes stood in), specular with how far the light changed
 * around the probes (`probeMemory.ts`). Renderer-neutral, no Babylon.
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

// A probe's filtered radiance round dir, bilinear between its directions' texels: by the one texel dir is in, a bent
// surface showed the texels as facets (K139).
fn giProbeLobeRadiance(probe: u32, dir: vec3f) -> vec3f {
  let l = giIrradianceLookup(giOctEncode(dir), f32(GI_PROBE_OCT_SIZE));
  let first = giFilteredAt(probe);
  var sum = vec3f(0.0);
  for (var c = 0u; c < 4u; c++) {
    let o = vec2u(c & 1u, c >> 1u);
    let t = giOctBorderSource(vec2u(l.xy) + o, GI_PROBE_OCT_SIZE) - vec2u(1u);
    let share = select(1.0 - l.z, l.z, o.x == 1u) * select(1.0 - l.w, l.w, o.y == 1u);
    sum += giUnpackRadiance(probeMaps[first + t.x + t.y * GI_PROBE_OCT_SIZE]) * share;
  }
  return sum;
}

// How much of a probe's light its rays have told, and how far the light changed around it.
fn giScreenProbeState(half: u32, probe: u32) -> vec2f {
  let at = giPositionAt(half, probe);
  return vec2f(bitcast<f32>(probeMaps[at + GI_STATE_KNOWN]), unpack2x16unorm(probeMaps[at + GI_STATE_CHANGE]).y);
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
  let d = textureLoad(depthTex, giImageTexel(vec2i(px)), 0).r;
  s.depth = d;
  s.sky = giIsSkyDepth(d);
  if (s.sky) {
    return s;
  }
  s.view = giPixelPosition(vec2f(px), d);
  s.world = giToWorld(s.view);
  let nt = textureLoad(normalTex, giImageTexel(vec2i(px)), 0);
  let n = nt.xyz;
  s.viewNormal = n / max(length(n), 1e-6);
  s.planar = mycoPlanarReceiverPixel(nt.a);
  s.normal = giNormalToWorld(s.viewNormal);
  s.toEye = normalize(view.eye - s.world);
  let r = textureLoad(reflectivityTex, giImageTexel(vec2i(px)), 0);
  s.f0 = r.rgb;
  s.roughness = clamp(1.0 - r.a, 0.0, 1.0);
  return s;
}

struct GiGathered {
  diffuse: vec3f,
  specular: vec3f,
  // Whether a screen probe stood for the pixel; else the light is the world probes'.
  probed: bool,
  // How much of the light the probes' rays have told, and how far the light changed around them (0 to 1 both).
  known: f32,
  change: f32,
}

// The light gathered at pixel px, whose surface is s.
fn giGatherPixel(px: vec2u, s: GiPixel) -> GiGathered {
  let half = giThisHalf();
  var jitter = vec2f(0.0);
  if ((view.flags & GI_VIEW_REFERENCE) == 0u) {
    jitter = giGatherJitter(px.x + px.y * u32(view.size.x), view.frame, f32(GI_SCREEN_PROBE_PIXELS));
  }
  let corners = giGridCorners(half, vec2f(px) + jitter, s.view, s.viewNormal, s.depth);
  let r = reflect(-s.toEye, s.normal);
  var diffuse = vec3f(0.0);
  var lobe = vec3f(0.0);
  var cosineLobe = vec3f(0.0);
  var weight = 0.0;
  var state = vec2f(0.0);
  for (var k = 0u; k < 4u; k++) {
    let w = corners.weights[k];
    if (w <= 0.0) {
      continue;
    }
    let probe = corners.probes[k];
    diffuse += giScreenProbeIrradiance(probe, s.normal) * w;
    lobe += giProbeLobeRadiance(probe, r) * w;
    cosineLobe += giScreenProbeIrradiance(probe, r) * w;
    state += giScreenProbeState(half, probe) * w;
    weight += w;
  }
  if (giNeedsAdaptive(corners.sum) && (view.flags & GI_VIEW_ADAPTIVE) != 0u) {
    let cells = vec2i(view.grid * 2u);
    let own = vec2i(px / GI_ADAPTIVE_PIXELS);
    for (var c = 0; c < 9; c++) {
      let cell = own + vec2i(c % 3 - 1, c / 3 - 1);
      if (any(cell < vec2i(0)) || any(cell >= cells)) {
        continue;
      }
      let slot = adaptiveRead[1u + u32(cell.x) + u32(cell.y) * view.grid.x * 2u];
      if (slot == GI_NONE || slot >= view.adaptiveCapacity) {
        continue;
      }
      let probe = view.grid.x * view.grid.y + slot;
      let share = giAdaptiveShare(vec2f(giRecordPixel(half, probe)) - vec2f(px), f32(GI_ADAPTIVE_PIXELS));
      if (share <= 0.0) {
        continue;
      }
      let w = share * giPlaneWeight(s.view, s.viewNormal, giRecordPosition(half, probe), s.depth);
      if (w <= 0.0) {
        continue;
      }
      diffuse += giScreenProbeIrradiance(probe, s.normal) * w;
      lobe += giProbeLobeRadiance(probe, r) * w;
      cosineLobe += giScreenProbeIrradiance(probe, r) * w;
      state += giScreenProbeState(half, probe) * w;
      weight += w;
    }
  }
  if (weight > 0.0) {
    diffuse /= weight;
    lobe /= weight;
    cosineLobe /= weight;
    state /= weight;
  } else {
    // No screen probe stands for this pixel: the world probes (and their cosine lobe for the specular).
    diffuse = giProbeIrradiance(s.world, s.normal, s.world, s.normal, true);
    lobe = giWorldProbeRadiance(s.world, r, s.normal).rgb;
    cosineLobe = giProbeIrradiance(s.world, s.normal, s.world, r, true);
  }
  let blend = giRoughSpecularBlend(s.roughness, view.maxRoughness);
  return GiGathered(max(diffuse, vec3f(0.0)), max(mix(lobe, cosineLobe, blend), vec3f(0.0)), weight > 0.0, max(state.x, GI_WORLD_PROBE_SAMPLE), state.y);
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
  let g = giGatherPixel(id.xy, s);
  textureStore(gatherDiffuseOut, vec2i(id.xy), vec4f(g.diffuse, g.known));
  textureStore(gatherSpecularOut, vec2i(id.xy), vec4f(g.specular, g.change));
}
`;
