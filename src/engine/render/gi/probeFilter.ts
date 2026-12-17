/**
 * The probe-space filter (ADR 0784 §6, T36; Wright 2021 s. 57–58): each grid probe's map gathers the same texel of its
 * 3 × 3 grid neighbours, each weighted by how well it stands on this probe's plane (`giPlaneWeight`) and by the angle
 * between the texel's direction and the neighbour's hit seen from this probe (a near hit from a probe a metre away is
 * another direction here; the sky is the same everywhere). Adaptive probes and reference mode keep their own map. The
 * filtered map is then projected onto L1 SH (`octahedral.ts`' convention, as the world probes), which the gather
 * evaluates per pixel. Renderer-neutral, no Babylon. Internal: not public API.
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
`);

export const PROBE_FILTER_WGSL = /* wgsl */ `
var<workgroup> filterSkip: u32;
var<workgroup> filterShR: array<vec4f, ${GI_RAY_TEXELS}>;
var<workgroup> filterShG: array<vec4f, ${GI_RAY_TEXELS}>;
var<workgroup> filterShB: array<vec4f, ${GI_RAY_TEXELS}>;

fn giRawRadiance(half: u32, probe: u32, texel: u32) -> vec3f {
  return giUnpackRadiance(probeMaps[giRawAt(half, probe) + texel * 2u]);
}

fn giRawDistance(half: u32, probe: u32, texel: u32) -> f32 {
  return unpack2x16float(probeMaps[giRawAt(half, probe) + texel * 2u + 1u]).x;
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
  var sum = giRawRadiance(half, probe, lid);
  var weight = 1.0;
  if (probe < gridCount && (view.flags & GI_VIEW_REFERENCE) == 0u) {
    let cell = vec2i(i32(probe % view.grid.x), i32(probe / view.grid.x));
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let c = cell + vec2i(i, j);
        if ((i == 0 && j == 0) || any(c < vec2i(0)) || any(c >= vec2i(view.grid))) {
          continue;
        }
        let other = u32(c.x) + u32(c.y) * view.grid.x;
        if ((records[giRecordAt(half, other) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u) {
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
  // L1 SH of the filtered map: solid-angle-weighted sums, then octahedral.ts' convolution (as the world probes').
  let sa = solidAngles[lid];
  filterShR[lid] = vec4f(1.0, dir) * (filtered.x * sa);
  filterShG[lid] = vec4f(1.0, dir) * (filtered.y * sa);
  filterShB[lid] = vec4f(1.0, dir) * (filtered.z * sa);
  workgroupBarrier();
  if (lid == 0u) {
    var r = vec4f(0.0);
    var g = vec4f(0.0);
    var b = vec4f(0.0);
    for (var k = 0u; k < ${GI_RAY_TEXELS}u; k++) {
      r += filterShR[k];
      g += filterShG[k];
      b += filterShB[k];
    }
    let scale = vec4f(0.07957747154594767, 0.15915494309189535, 0.15915494309189535, 0.15915494309189535);
    let sh = array<vec4f, 3>(r * scale, g * scale, b * scale);
    let shAt = giShAt(probe);
    for (var c = 0u; c < 3u; c++) {
      for (var s = 0u; s < 4u; s++) {
        probeMaps[shAt + c * 4u + s] = bitcast<u32>(sh[c][s]);
      }
    }
  }
}
`;
