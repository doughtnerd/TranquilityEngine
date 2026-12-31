/**
 * Screen-probe tracing (ADR 0784 §6, T34–T35; Lumen: Wright 2021 s. 43–52 for the rays, Wright, Narkowicz and Kelly,
 * "Lumen: Real-time Global Illumination in Unreal Engine 5", SIGGRAPH 2022 Advances course, p. 22–27 and 46 for the
 * trace order). Renderer-neutral, no Babylon. Internal: not public API.
 *
 * `screenProbeTrace`: one workgroup of 64 a probe (one thread a texel of its 8 × 8 octahedral map, world-space
 * directions as the world probes'):
 * 1. **Reprojection** (T33): last frame's grid probe under the probe's previous pixel, kept when its world position is
 *    within the plane tolerance of this probe's plane (`giPlaneWeight`). Its raw map is this probe's history; its
 *    filtered map, the guide's radiance.
 * 2. **Ray choice** (T34, `probeRayMath.ts`): `probeRays` rays through the guided mixture's CDF.
 * 3. **Each ray, in order** (T35): the screen trace (`screenSteps` steps along the ray over at most half the probe's
 *    depth, linear through the geometry pass's view depth; a hit reads last frame's finished colour at the hit's previous
 *    pixel; passing behind a surface or leaving the screen stops it at the last unoccluded point); the field
 *    (`traceFieldHit` to `probeTraceDistance`, a hit lit by `giHitLighting`); the world probes in the ray's direction at
 *    its end (`giWorldProbeRadiance`, trilinear over the valid probes there that see it, sphere-parallaxed); the sky.
 * 4. **The map**: each texel the mean of its rays; a texel no ray reached keeps its history, or without one the world
 *    probes' radiance in its direction, for the surface the probe is on (the sky past them). Counters: rays by the
 *    source that answered, probes placed.
 *
 * 0783's depth chain (`manyLights/depthChain.ts`) would let the screen trace skip empty space; `render/gi/` may not
 * import `render/manyLights/` (the domain guard), so the trace marches the full-resolution depth linearly instead.
 *
 * KSL rules (`PROBE_TRACE_RULES`): the screen trace's depth test and its thickness, and where the field's march starts.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { GI_RAY_TEXELS } from "./probeRayMath";

export const PROBE_TRACE_RULES: ShaderSource = shaderSource(/* KSL */ `
// A screen-trace step's verdict: 0 in front of the surface the pixel shows (go on), 1 a hit (behind it by at most
// thickness), 2 behind it by more (occluded: the trace stops at its last unoccluded point).
FN(KU, giScreenHit, KF rayDepth, KF sceneDepth, KF thickness) {
  if (rayDepth <= sceneDepth) {
    return 0u;
  }
  if (rayDepth - sceneDepth <= thickness) {
    return 1u;
  }
  return 2u;
}

// How thick a surface the screen trace assumes: one and a half steps, and at least 1.5 % of its view depth.
FN(KF, giScreenThickness, KF stepLength, KF depth) {
  return max(stepLength * 1.5, depth * 0.015);
}

// How far off the surface a ray leaves (along its normal) the field's march starts, for a field voxel of voxel metres
// there: out of the half voxel each side the field draws a sheet as (\`fieldSheetThickness\`), less what the screen trace
// already took it away (resume metres along a direction cosine to the normal). From inside it, the march stopped at once
// on the surface the ray leaves and the ray read that surface's own light (Lumen biases its traces off the surface too).
FN(KF, giFieldStartLift, KF voxel, KF cosine, KF resume) {
  return max(0.5 * voxel - max(cosine, 0.0) * resume, 0.0);
}
`);

/** Workgroups a dimension of a dispatch takes at most before it folds into the next. */
export const GI_DISPATCH_FOLD = 32768;

/** WGSL: world-probe radiance in a direction (needs the world kernels' bindings and helpers). */
export const WORLD_PROBE_RADIANCE_WGSL = /* wgsl */ `
// The world probes' radiance along dir from p (a ray continuing past its trace; Wright 2021 s. 70–82, ADR 0784 §6):
// trilinear over the valid probes of the finest clipmap holding p. n is the normal of the surface p is on, or zero for a
// point in the open. In the open, a probe that saw a surface between itself and p, by its stored hit distance toward p,
// is on the far side of it (under a floor, behind a wall) and is left out; when every probe is occluded the plain
// trilinear mean stands. On a surface, each probe is weighed by how well it stands for it (giWorldProbeSurfaceWeight, as
// the irradiance's): a probe just behind a thin wall passes the first test, which allows a fifth of the spacing. Each
// probe is read where the ray meets the sphere of its hit distance along dir (sphere parallax), so a near surface it sees
// is looked up from where the ray would meet it. w: the weight (0: no probe).
fn giWorldProbeRadiance(p: vec3f, dir: vec3f, n: vec3f) -> vec4f {
  let onSurface = any(n != vec3f(0.0));
  let texel = giOctDirectionTexel(dir, GI_PROBE_OCT_SIZE);
  let word = texel.x + texel.y * GI_PROBE_OCT_SIZE;
  for (var k = 0u; k < 4u; k++) {
    let c = params.probeClipmaps[k];
    if ((c.flags & GI_CLIPMAP_VALID) == 0u) {
      continue;
    }
    let spacing = giProbeSpacing(k);
    let q = p / spacing - vec3f(0.5);
    let base = vec3i(floor(q));
    let rel = base - c.originProbe;
    if (any(rel < vec3i(0)) || any(rel >= vec3i(c.grid) - vec3i(1))) {
      continue;
    }
    let frac = q - floor(q);
    var sum = vec3f(0.0);
    var weight = 0.0;
    var allSum = vec3f(0.0);
    var allWeight = 0.0;
    for (var corner = 0u; corner < 8u; corner++) {
      let o = vec3i(i32(corner & 1u), i32((corner >> 1u) & 1u), i32((corner >> 2u) & 1u));
      let slot = giProbeSlot(k, base + o);
      giStamp(slot);
      let state = probeData[slot * GI_PROBE_WORDS + GI_PROBE_STATE + 3u];
      if ((state & GI_PROBE_VALID) == 0u || (state & GI_PROBE_INVALID) != 0u) {
        continue;
      }
      let wt = select(1.0 - frac.x, frac.x, o.x == 1) * select(1.0 - frac.y, frac.y, o.y == 1) * select(1.0 - frac.z, frac.z, o.z == 1);
      let probe = giWorldProbeAt(k, base + o, slot);
      let along = giWorldProbeParallax(slot, probe, p, dir);
      let radiance = giUnpackRadiance(probeData[slot * GI_PROBE_WORDS + along.x + along.y * GI_PROBE_OCT_SIZE]);
      allSum += giUnpackRadiance(probeData[slot * GI_PROBE_WORDS + word]) * wt;
      allWeight += wt;
      if (onSurface) {
        let ws = wt * giWorldProbeSurfaceWeight(slot, probe, p, n, spacing.x);
        sum += radiance * ws;
        weight += ws;
      } else if (giWorldProbeSees(slot, probe, p, spacing.x)) {
        sum += radiance * wt;
        weight += wt;
      }
    }
    if (weight > 0.0) {
      return vec4f(sum / weight, weight);
    }
    if (allWeight > 0.0) {
      return vec4f(allSum / allWeight, allWeight);
    }
    return vec4f(0.0);
  }
  return vec4f(0.0);
}

// Whether a world probe at probe sees p (giProbeSeesPoint, by its hit distance toward p).
fn giWorldProbeSees(slot: u32, probe: vec3f, p: vec3f, spacing: f32) -> bool {
  let toward = p - probe;
  let d = length(toward);
  if (d <= 1.0e-4) {
    return true;
  }
  return giProbeSeesPoint(giProbeHitDistance(slot, giOctDirectionTexel(toward / d, GI_PROBE_OCT_SIZE)), d, spacing);
}

// The texel of a world probe at probe to read for the ray from p along dir: where the ray leaves the sphere of the
// probe's hit distance along dir (the surface the probe sees that way), seen from the probe.
fn giWorldProbeParallax(slot: u32, probe: vec3f, p: vec3f, dir: vec3f) -> vec2u {
  let texel = giOctDirectionTexel(dir, GI_PROBE_OCT_SIZE);
  let radius = giProbeHitDistance(slot, texel);
  if (radius >= GI_PROBE_FAR_DISTANCE * 0.5) {
    return texel;
  }
  let o = p - probe;
  let t = giSphereExit(o, dir, radius);
  if (t < 0.0) {
    return texel;
  }
  let seen = o + dir * t;
  return giOctDirectionTexel(normalize(seen), GI_PROBE_OCT_SIZE);
}

// Past the field: the world probes, else the sky (source in w). n: as giWorldProbeRadiance's.
fn giBeyondField(p: vec3f, dir: vec3f, n: vec3f) -> vec4f {
  let probe = giWorldProbeRadiance(p, dir, n);
  if (probe.w > 0.0) {
    return vec4f(probe.rgb, f32(GI_SOURCE_WORLD_PROBE));
  }
  return vec4f(giSky(dir), f32(GI_SOURCE_SKY));
}
`;

/** WGSL: the screen trace and the ray's whole path (needs the view's bindings, `screenProbes.ts`' helpers). */
export const SCREEN_TRACE_WGSL = /* wgsl */ `
struct GiRayResult {
  radiance: vec3f,
  distance: f32,
  source: u32,
}

// Last frame's finished colour at a world point (z: 1 where it was on screen), in GI's units.
fn giSceneColorAt(p: vec3f, mip: f32) -> vec4f {
  let prev = giPreviousPixel(p);
  if (prev.z < 0.5) {
    return vec4f(0.0);
  }
  // The history holds the view in its corner (a dynamic resolution's sub-rectangle): texels over the texture's size.
  let c = textureSampleLevel(sceneColorTex, skySampler, prev.xy / vec2f(textureDimensions(sceneColorTex, 0)), min(mip, view.colorMips));
  return vec4f(max(c.rgb, vec3f(0.0)) * view.exposureRatio * params.preExposure, 1.0);
}

// A ray from world point origin (off a surface of normal n) along dir: the screen over at most screenLength, then the
// field to fieldLength, then the world probes and the sky. coneMip: the scene colour mip a screen hit reads per metre
// travelled (0: level 0).
fn giTraceRay(origin: vec3f, n: vec3f, dir: vec3f, screenLength: f32, fieldLength: f32, jitter: f32, coneMip: f32) -> GiRayResult {
  var out: GiRayResult;
  var resume = 0.0;
  let steps = max(view.screenSteps, 1u);
  let stepLength = screenLength / f32(steps);
  if (screenLength > 0.0 && view.screenSteps > 0u) {
    for (var i = 0u; i < steps; i++) {
      let t = (f32(i) + jitter) * stepLength;
      let q = origin + dir * t;
      let v = giToView(q);
      if (v.z <= view.near) {
        break;
      }
      let px = giViewPixel(v);
      if (px.x < 0.0 || px.y < 0.0 || px.x >= view.size.x || px.y >= view.size.y) {
        break;
      }
      let sceneDepth = textureLoad(depthTex, vec2i(px), 0).r;
      if (giIsSkyDepth(sceneDepth)) {
        resume = t;
        continue;
      }
      let verdict = giScreenHit(v.z, sceneDepth, giScreenThickness(stepLength, v.z));
      if (verdict == 0u) {
        resume = t;
        continue;
      }
      if (verdict == 1u) {
        let c = giSceneColorAt(q, log2(1.0 + t * coneMip));
        if (c.w > 0.5) {
          out.radiance = c.rgb;
          out.distance = t;
          out.source = GI_SOURCE_SCREEN;
          return out;
        }
      }
      break;
    }
  }
  let start = origin + dir * resume + n * giFieldStartLift(fieldVoxelSize(origin), dot(dir, n), resume);
  let reach = max(fieldLength - resume, 0.0);
  let hit = traceFieldHit(start, dir, reach, FIELD_RAY_EXPAND);
  if (hit.hit) {
    out.radiance = giHitLighting(start + dir * hit.t, dir, true);
    out.distance = resume + hit.t;
    out.source = GI_SOURCE_FIELD;
    return out;
  }
  // The ray goes on from where the march stopped: its reach, or short of it where it left the field or ran out of steps
  // (a grazing ray along a floor), not from its reach regardless, which can lie past the surface it was closing on.
  let beyond = giBeyondField(start + dir * hit.t, dir, vec3f(0.0));
  out.radiance = beyond.rgb;
  out.distance = GI_SKY_FAR;
  out.source = u32(beyond.w);
  return out;
}
`;

/** WGSL: the trace entry point. */
export const PROBE_TRACE_WGSL = /* wgsl */ `
var<workgroup> traceProbe: u32;
var<workgroup> traceHistory: u32;
var<workgroup> traceSkip: u32;
var<workgroup> rayRadiance: array<vec4f, ${GI_RAY_TEXELS}>;
var<workgroup> raySource: array<u32, ${GI_RAY_TEXELS}>;
var<workgroup> sourceCounts: array<atomic<u32>, 5>;

// A texel's solid angle, roughly: the flat area between its corners' directions (two triangles). The guide uses it only
// to weigh texels against each other, and it takes no storage binding (the trace entry has used its eight).
fn giTexelSolidAngle(texel: vec2u) -> f32 {
  let n = f32(GI_PROBE_OCT_SIZE);
  let a = giOctDecode(vec2f(texel) / n * 2.0 - vec2f(1.0));
  let b = giOctDecode((vec2f(texel) + vec2f(1.0, 0.0)) / n * 2.0 - vec2f(1.0));
  let c = giOctDecode((vec2f(texel) + vec2f(0.0, 1.0)) / n * 2.0 - vec2f(1.0));
  let d = giOctDecode((vec2f(texel) + vec2f(1.0)) / n * 2.0 - vec2f(1.0));
  return 0.5 * (length(cross(b - a, c - a)) + length(cross(b - d, c - d)));
}

fn giLuminance(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn giProbeWorldPosition(half: u32, probe: u32) -> vec3f {
  let at = giPositionAt(half, probe);
  return vec3f(bitcast<f32>(probeMaps[at]), bitcast<f32>(probeMaps[at + 1u]), bitcast<f32>(probeMaps[at + 2u]));
}

// Last frame's grid probe standing for this one at world point p (normal n, view depth depth), or GI_NONE.
fn giReprojectProbe(p: vec3f, n: vec3f, depth: f32) -> u32 {
  if ((view.flags & GI_VIEW_RESET) != 0u) {
    return GI_NONE;
  }
  let prev = giPreviousPixel(p);
  if (prev.z < 0.5) {
    return GI_NONE;
  }
  let cell = min(vec2u(prev.xy) / GI_SCREEN_PROBE_PIXELS, view.grid - vec2u(1u));
  let probe = cell.x + cell.y * view.grid.x;
  let last = giLastHalf();
  if ((records[giRecordAt(last, probe) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u) {
    return GI_NONE;
  }
  if (giPlaneWeight(p, n, giProbeWorldPosition(last, probe), depth) <= 0.0) {
    return GI_NONE;
  }
  return probe;
}

@compute @workgroup_size(${GI_RAY_TEXELS})
fn screenProbeTrace(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let probe = wid.x + wid.y * ${GI_DISPATCH_FOLD}u;
  let half = giThisHalf();
  if (lid == 0u) {
    var skip = 1u;
    var history = GI_NONE;
    if (probe < giProbeCount()) {
      let flags = records[giRecordAt(half, probe) + 3u];
      skip = select(0u, 1u, (flags & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u);
      if (skip == 0u) {
        let depth = giRecordDepth(half, probe);
        let p = giToWorld(giRecordPosition(half, probe));
        let n = giNormalToWorld(giRecordNormal(half, probe));
        let at = giPositionAt(half, probe);
        probeMaps[at] = bitcast<u32>(p.x);
        probeMaps[at + 1u] = bitcast<u32>(p.y);
        probeMaps[at + 2u] = bitcast<u32>(p.z);
        probeMaps[at + 3u] = bitcast<u32>(depth);
        history = giReprojectProbe(p, n, depth);
        if ((flags & GI_SCREEN_PROBE_FLAG_ADAPTIVE) != 0u) {
          atomicAdd(&giCounters.adaptiveProbes, 1u);
        } else {
          atomicAdd(&giCounters.screenProbes, 1u);
        }
      }
    }
    traceSkip = skip;
    traceHistory = history;
    for (var s = 0u; s < 5u; s++) {
      atomicStore(&sourceCounts[s], 0u);
    }
  }
  if (workgroupUniformLoad(&traceSkip) != 0u) {
    return;
  }
  let history = workgroupUniformLoad(&traceHistory);
  let depth = giRecordDepth(half, probe);
  let pView = giRecordPosition(half, probe);
  let p = giToWorld(pView);
  let n = giNormalToWorld(giRecordNormal(half, probe));
  let texel = vec2u(lid % GI_PROBE_OCT_SIZE, lid / GI_PROBE_OCT_SIZE);
  let texelDir = giOctTexelDirection(texel, GI_PROBE_OCT_SIZE);
  let cosine = dot(texelDir, n);
  var importance = 0.0;
  var guide = 0.0;
  let reference = (view.flags & GI_VIEW_REFERENCE) != 0u;
  if (history != GI_NONE && !reference) {
    importance = giRayImportance(cosine, giLuminance(giUnpackRadiance(probeMaps[giFilteredAt(history) + lid])), giTexelSolidAngle(texel));
    guide = view.guide;
  }
  let rays = select(min(view.probeRays, ${GI_RAY_TEXELS}u), ${GI_RAY_TEXELS}u, reference);
  let seed = probe * 7919u + view.frame * 104729u;
  giChooseRays(lid, importance, giRayFacing(cosine), rays, guide, seed);

  if (lid < rays) {
    // A direction inside the chosen texel, jittered.
    let t = rayTexel[lid];
    let cell = vec2f(f32(t % GI_PROBE_OCT_SIZE), f32(t / GI_PROBE_OCT_SIZE));
    let u = vec2f(giHash(seed + lid * 3u + 1u), giHash(seed + lid * 3u + 2u));
    let dir = giOctDecode((cell + u) / f32(GI_PROBE_OCT_SIZE) * 2.0 - vec2f(1.0));
    let bias = max(0.02, depth * 0.004);
    let origin = p + n * bias + dir * bias;
    let screenLength = min(view.probeTraceDistance, depth * 0.5);
    let r = giTraceRay(origin, n, dir, screenLength, view.probeTraceDistance, giHash(seed + lid * 3u), 0.0);
    rayRadiance[lid] = vec4f(r.radiance, r.distance);
    raySource[lid] = r.source;
    atomicAdd(&sourceCounts[r.source], 1u);
  }
  workgroupBarrier();

  // This texel: the mean of its rays, else its history, else the world probes.
  var sum = vec3f(0.0);
  var count = 0.0;
  var distance = GI_SKY_FAR;
  var source = GI_SOURCE_NONE;
  for (var r = 0u; r < rays; r++) {
    if (rayTexel[r] == lid) {
      sum += rayRadiance[r].rgb;
      distance = min(distance, rayRadiance[r].w);
      source = raySource[r];
      count += 1.0;
    }
  }
  let out = giRawAt(half, probe) + lid * 2u;
  if (count > 0.0) {
    probeMaps[out] = giPackRadiance(max(sum / count, vec3f(0.0)));
    probeMaps[out + 1u] = pack2x16float(vec2f(min(distance, 60000.0), f32(source)));
  } else if (history != GI_NONE) {
    let source0 = giRawAt(giLastHalf(), history) + lid * 2u;
    probeMaps[out] = probeMaps[source0];
    probeMaps[out + 1u] = (probeMaps[source0 + 1u] & 0x0000ffffu) | (pack2x16float(vec2f(0.0, f32(GI_SOURCE_NONE))) & 0xffff0000u);
  } else {
    let beyond = giBeyondField(p, texelDir, n);
    probeMaps[out] = giPackRadiance(max(beyond.rgb, vec3f(0.0)));
    probeMaps[out + 1u] = pack2x16float(vec2f(GI_SKY_FAR, f32(GI_SOURCE_NONE)));
  }
  workgroupBarrier();
  if (lid == 0u) {
    atomicAdd(&giCounters.raysScreen, atomicLoad(&sourceCounts[GI_SOURCE_SCREEN]));
    atomicAdd(&giCounters.raysField, atomicLoad(&sourceCounts[GI_SOURCE_FIELD]));
    atomicAdd(&giCounters.raysWorldProbe, atomicLoad(&sourceCounts[GI_SOURCE_WORLD_PROBE]));
    atomicAdd(&giCounters.raysSky, atomicLoad(&sourceCounts[GI_SOURCE_SKY]));
  }
}
`;
