/**
 * The probe-space filter (ADR 0784 §6, T36; Wright 2021 s. 57–58): each grid probe's map gathers the same texel of its
 * 3 × 3 grid neighbours, each weighted by how well it stands on this probe's plane (`giPlaneWeight`) and by the angle
 * between the texel's direction and the neighbour's hit seen from this probe (a near hit from a probe a metre away is
 * another direction here; the sky is the same everywhere). A texel behind a probe's surface (`giRayFacing`) holds no light
 * that probe traced, only a stand-in, so none is taken from a neighbour turned away from it: in a corner two probes of two
 * walls stand on each other's planes. Adaptive probes and reference mode keep their own map. The
 * filtered map is then integrated against the clamped cosine into the probe's octahedral irradiance map
 * (`SCREEN_PROBE_IRRADIANCE_SIZE`² texels and a border, Lumen's default `IrradianceFormat`), each texel the irradiance
 * over π for its direction (the quantity the world probes' SH and Babylon's environment irradiance hold), which the
 * gather reads bilinearly at each pixel's normal. It also answers, for the probe, how far the light changed around it (the
 * trace's sums over it and its eight neighbours, `giLightChange` and `giLightDrift`) and how much of its light its rays have told
 * (`probeMemory.ts`): the gather and next frame's trace read both. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * KSL rule (`PROBE_FILTER_RULES`): the angle weight.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { GI_RAY_TEXELS } from "./probeRayMath";
import { GI_DISPATCH_FOLD } from "./probeTrace";

/** The angle between a texel's direction and a neighbour's hit past which the neighbour's texel isn't reused (radians). */
export const GI_FILTER_ANGLE = (15 * Math.PI) / 180;

export const PROBE_FILTER_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_FILTER_COS) = ${Math.cos(GI_FILTER_ANGLE)};

// A neighbour texel's weight for the cosine between this texel's direction and the neighbour's hit seen from here: 1
// for the same direction, 0 at GI_FILTER_ANGLE apart.
FN(KF, giFilterAngleWeight, KF cosError) {
  return clamp((cosError - GI_FILTER_COS) / (1.0 - GI_FILTER_COS), 0.0, 1.0);
}

// The probe's own texel's weight: 1 facing its hemisphere, else next to nothing (a neighbour that faces it says it all).
FN(KF, giFilterOwnWeight, KB facing) {
  if (facing) {
    return 1.0;
  }
  return 1e-3;
}
`);

export const PROBE_FILTER_WGSL = /* wgsl */ `
var<workgroup> filterSkip: u32;
var<workgroup> filterRadiance: array<vec3f, ${GI_RAY_TEXELS}>;
var<workgroup> filterKnown: array<vec2f, ${GI_RAY_TEXELS}>;

fn giRawRadiance(half: u32, probe: u32, texel: u32) -> vec3f {
  return giUnpackRadiance(probeMaps[giRawAt(half, probe) + texel * 2u]);
}

fn giRawDistance(half: u32, probe: u32, texel: u32) -> f32 {
  return unpack2x16float(probeMaps[giRawAt(half, probe) + texel * 2u + 1u]).x;
}

fn giProbeStateAt(half: u32, probe: u32, word: u32) -> f32 {
  return bitcast<f32>(probeMaps[giPositionAt(half, probe) + word]);
}

// How far the light changed around a probe at p (normal n, view depth depth, in grid cell cell): over its own
// sums and those of the grid probes around it on its plane, the two from word on: giLightChange of what this
// frame's rays found, or of the smoothed, or giLightDrift of the light the pixels show.
fn giChangeAround(half: u32, probe: u32, cell: vec2i, p: vec3f, n: vec3f, depth: f32, word: u32) -> f32 {
  var sums = vec2f(0.0);
  var squares = vec3f(0.0);
  var weights = vec2f(0.0);
  for (var k = 0; k < 10; k++) {
    // The nine cells (its own among them for an adaptive probe: another probe's), then the probe itself.
    var other = probe;
    var w = 1.0;
    if (k < 9) {
      let c = cell + vec2i(k % 3 - 1, k / 3 - 1);
      if (any(c < vec2i(0)) || any(c >= vec2i(view.grid))) {
        continue;
      }
      other = u32(c.x) + u32(c.y) * view.grid.x;
      if (other == probe || (records[giRecordAt(half, other) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u) {
        continue;
      }
      w = giPlaneWeight(p, n, vec3f(giProbeStateAt(half, other, 0u), giProbeStateAt(half, other, 1u), giProbeStateAt(half, other, 2u)), depth);
    }
    let now = giProbeStateAt(half, other, word);
    let memory = giProbeStateAt(half, other, word + 1u);
    // (under 0: nothing shown of it yet)
    if (w <= 0.0 || memory < 0.0 || now + memory <= 0.0) {
      continue;
    }
    let gap = now - memory;
    sums += vec2f(now, memory) * w;
    squares += vec3f(gap * gap, gap * memory, memory * memory) * w;
    weights += vec2f(w, w * w);
  }
  if (weights.x <= 0.0) {
    return 0.0;
  }
  let mean = sums / weights.x;
  let count = weights.x * weights.x / weights.y;
  if (word == GI_STATE_LIGHT) {
    return giLightDrift(mean.x, mean.y, squares / weights.x, count, view.historyFrames);
  }
  return giLightChange(mean.x, mean.y, squares / weights.x, count, word == GI_STATE_SMOOTH_NOW);
}

@compute @workgroup_size(${GI_RAY_TEXELS})
fn screenProbeFilter(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let probe = wid.x + wid.y * ${GI_DISPATCH_FOLD}u;
  let half = giThisHalf();
  if (lid == 0u) {
    var skip = 1u;
    if (probe < giProbeCount()) {
      skip = select(0u, 1u, (records[giRecordAt(half, probe) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u);
    }
    filterSkip = skip;
  }
  if (workgroupUniformLoad(&filterSkip) != 0u) {
    return;
  }
  let gridCount = view.grid.x * view.grid.y;
  let texel = vec2u(lid % GI_PROBE_OCT_SIZE, lid / GI_PROBE_OCT_SIZE);
  let dir = giOctTexelDirection(texel, GI_PROBE_OCT_SIZE);
  let at = giPositionAt(half, probe);
  let p = vec3f(bitcast<f32>(probeMaps[at]), bitcast<f32>(probeMaps[at + 1u]), bitcast<f32>(probeMaps[at + 2u]));
  let depth = bitcast<f32>(probeMaps[at + 3u]);
  let n = giNormalToWorld(giRecordNormal(half, probe));
  let cosine = dot(dir, n);
  let known = max(cosine, 0.0) * solidAngles[lid];
  let rays = f32(u32(unpack2x16float(probeMaps[giRawAt(half, probe) + lid * 2u + 1u]).y) >> 3u);
  filterKnown[lid] = vec2f(giKnownShare(rays), 1.0) * known;
  if (lid == 0u) {
    let own = vec2i(giRecordPixel(half, probe) / GI_SCREEN_PROBE_PIXELS);
    let change = max(giChangeAround(half, probe, own, p, n, depth, GI_STATE_NOW), giChangeAround(half, probe, own, p, n, depth, GI_STATE_SMOOTH_NOW));
    let drift = giChangeAround(half, probe, own, p, n, depth, GI_STATE_LIGHT);
    probeMaps[at + GI_STATE_CHANGE] = pack2x16unorm(vec2f(change, giPictureChange(change, drift, view.historyFrames)));
  }
  var weight = giFilterOwnWeight(giRayFacing(cosine));
  var sum = giRawRadiance(half, probe, lid) * weight;
  if (probe < gridCount && (view.flags & GI_VIEW_REFERENCE) == 0u) {
    let cell = vec2i(i32(probe % view.grid.x), i32(probe / view.grid.x));
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let c = cell + vec2i(i, j);
        if ((i == 0 && j == 0) || any(c < vec2i(0)) || any(c >= vec2i(view.grid))) {
          continue;
        }
        let other = u32(c.x) + u32(c.y) * view.grid.x;
        if ((records[giRecordAt(half, other) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u || !giRayFacing(dot(dir, giNormalToWorld(giRecordNormal(half, other))))) {
          continue;
        }
        let oat = giPositionAt(half, other);
        let q = vec3f(bitcast<f32>(probeMaps[oat]), bitcast<f32>(probeMaps[oat + 1u]), bitcast<f32>(probeMaps[oat + 2u]));
        let plane = giPlaneWeight(p, n, q, depth);
        if (plane <= 0.0) {
          continue;
        }
        let hit = q + dir * giRawDistance(half, other, lid);
        let seen = normalize(hit - p);
        let w = plane * giFilterAngleWeight(dot(seen, dir));
        sum += giRawRadiance(half, other, lid) * w;
        weight += w;
      }
    }
  }
  let filtered = max(sum / weight, vec3f(0.0));
  probeMaps[giFilteredAt(probe) + lid] = giPackRadiance(filtered);
  // The irradiance map: each texel (a border texel stands for the interior texel it copies) the filtered map's 64
  // directions weighted by their solid angle and the clamped cosine to the texel's direction, over π.
  filterRadiance[lid] = filtered * (solidAngles[lid] / 3.141592653589793);
  workgroupBarrier();
  if (lid == 0u) {
    var told = vec2f(0.0);
    for (var k = 0u; k < ${GI_RAY_TEXELS}u; k++) {
      told += filterKnown[k];
    }
    probeMaps[at + GI_STATE_KNOWN] = bitcast<u32>(told.x / max(told.y, 1e-6));
  }
  let bordered = GI_IRRADIANCE_SIZE + 2u;
  for (var t = lid; t < GI_IRRADIANCE_WORDS; t += ${GI_RAY_TEXELS}u) {
    let source = giOctBorderSource(vec2u(t % bordered, t / bordered), GI_IRRADIANCE_SIZE) - vec2u(1u);
    let normal = giOctTexelDirection(source, GI_IRRADIANCE_SIZE);
    var irradiance = vec3f(0.0);
    for (var k = 0u; k < ${GI_RAY_TEXELS}u; k++) {
      let d = giOctTexelDirection(vec2u(k % GI_PROBE_OCT_SIZE, k / GI_PROBE_OCT_SIZE), GI_PROBE_OCT_SIZE);
      irradiance += filterRadiance[k] * max(dot(normal, d), 0.0);
    }
    probeMaps[giIrradianceAt(probe) + t] = giPackRadiance(irradiance);
  }
}
`;
