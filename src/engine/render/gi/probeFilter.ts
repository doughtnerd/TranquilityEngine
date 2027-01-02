/**
 * The probe-space filter (ADR 0784 §6, T36; Wright 2021 s. 56–64): each probe's map gathers the same texel of the grid
 * probes in the 3 × 3 cells around it, each weighted by how well it stands on this probe's plane (`giPlaneWeight`) and by
 * the angle between the texel's direction and the neighbour's hit seen from this probe (a near hit from a probe a metre
 * away is another direction here; the sky is the same everywhere). The neighbour's hit counts as no farther than the
 * probe's own: the angle alone keeps all distant light and would fill a contact shadow with it (s. 61). **Three times
 * over** (Lumen's `SpatialFilterNumPasses`), so that a probe hears those three cells away: the first two passes go to
 * and fro between the halves of the raw maps (last frame's is of no more use by then), the hits staying this frame's.
 *
 * A texel no ray went to (`probeTrace.ts`) gives its neighbours nothing and takes theirs. A texel behind a probe's surface
 * (`giRayFacing`) holds no light that probe traced, so none is taken from a neighbour turned away from it: in a corner
 * two probes of two walls stand on each other's planes. Reference mode keeps each probe's own map.
 *
 * The filtered map is then integrated against the clamped cosine into the probe's octahedral irradiance map
 * (`SCREEN_PROBE_IRRADIANCE_SIZE`² texels and a border, Lumen's default `IrradianceFormat`), each texel the irradiance
 * over π for its direction (the quantity the world probes' SH and Babylon's environment irradiance hold), which the
 * gather reads bilinearly at each pixel's normal. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * KSL rules (`PROBE_FILTER_RULES`): the angle weight, the texel's own.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { GI_RAY_TEXELS } from "./probeRayMath";
import { GI_DISPATCH_FOLD } from "./probeTrace";

/** The angle between a texel's direction and a neighbour's hit past which the neighbour's texel isn't reused (radians; Lumen's
 * `SpatialFilterMaxRadianceHitAngle`). */
export const GI_FILTER_ANGLE = (10 * Math.PI) / 180;

export const PROBE_FILTER_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_FILTER_COS) = ${Math.cos(GI_FILTER_ANGLE)};

// A neighbour texel's weight for the cosine between this texel's direction and the neighbour's hit seen from here: 1
// for the same direction, 0 at GI_FILTER_ANGLE apart.
FN(KF, giFilterAngleWeight, KF cosError) {
  return clamp((cosError - GI_FILTER_COS) / (1.0 - GI_FILTER_COS), 0.0, 1.0);
}

// The probe's own texel's weight: 1 where its rays told its light, else next to nothing (any neighbour's says more).
FN(KF, giFilterOwnWeight, KB told) {
  if (told) {
    return 1.0;
  }
  return 1e-3;
}
`);

/** The passes before the last, which also makes the irradiance maps: the half each reads, this frame's or last frame's. */
const pass = (entry: string, from: string, into: string, first: boolean) => /* wgsl */ `
@compute @workgroup_size(${GI_RAY_TEXELS})
fn ${entry}(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let probe = wid.x + wid.y * ${GI_DISPATCH_FOLD}u;
  if (lid == 0u) {
    filterSkip = giFilterSkips(probe);
  }
  if (workgroupUniformLoad(&filterSkip) != 0u) {
    return;
  }
  probeMaps[giRawAt(${into}, probe) + lid * 2u] = giPackRadiance(giFilterTexel(probe, lid, ${from}, ${first}));
}
`;

export const PROBE_FILTER_WGSL = /* wgsl */ `
var<workgroup> filterSkip: u32;
var<workgroup> filterRadiance: array<vec3f, ${GI_RAY_TEXELS}>;

// A texel's light in a half of the raw maps; its hit distance, and whether a ray told it, are this frame's.
fn giRawRadiance(half: u32, probe: u32, texel: u32) -> vec3f {
  return giUnpackRadiance(probeMaps[giRawAt(half, probe) + texel * 2u]);
}

fn giRawHit(probe: u32, texel: u32) -> vec2f {
  return unpack2x16float(probeMaps[giRawAt(giThisHalf(), probe) + texel * 2u + 1u]);
}

fn giFilterSkips(probe: u32) -> u32 {
  if (probe >= giProbeCount()) {
    return 1u;
  }
  return select(0u, 1u, (records[giRecordAt(giThisHalf(), probe) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u);
}

// A probe's texel and those of the grid probes around it, read from a half of the raw maps. first: only the texels a ray
// went to hold light (the passes after it read what it filled).
fn giFilterTexel(probe: u32, lid: u32, held: u32, first: bool) -> vec3f {
  let half = giThisHalf();
  let dir = giOctTexelDirection(vec2u(lid % GI_PROBE_OCT_SIZE, lid / GI_PROBE_OCT_SIZE), GI_PROBE_OCT_SIZE);
  let at = giPositionAt(half, probe);
  let p = vec3f(bitcast<f32>(probeMaps[at]), bitcast<f32>(probeMaps[at + 1u]), bitcast<f32>(probeMaps[at + 2u]));
  let depth = bitcast<f32>(probeMaps[at + 3u]);
  let n = giNormalToWorld(giRecordNormal(half, probe));
  let own = giRawHit(probe, lid);
  let asked = own.y > 0.0;
  var weight = giFilterOwnWeight(giRayFacing(dot(dir, n)) && (asked || !first));
  var sum = giRawRadiance(held, probe, lid) * weight;
  if ((view.flags & GI_VIEW_REFERENCE) == 0u) {
    let cell = vec2i(giRecordPixel(half, probe) / GI_SCREEN_PROBE_PIXELS);
    for (var k = 0; k < 9; k++) {
      let c = cell + vec2i(k % 3 - 1, k / 3 - 1);
      if (any(c < vec2i(0)) || any(c >= vec2i(view.grid))) {
        continue;
      }
      // (in its own cell an adaptive probe has the grid's beside it)
      let other = u32(c.x) + u32(c.y) * view.grid.x;
      if (other == probe || (records[giRecordAt(half, other) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u || !giRayFacing(dot(dir, giNormalToWorld(giRecordNormal(half, other))))) {
        continue;
      }
      let found = giRawHit(other, lid);
      if (first && found.y <= 0.0) {
        continue;
      }
      let oat = giPositionAt(half, other);
      let q = vec3f(bitcast<f32>(probeMaps[oat]), bitcast<f32>(probeMaps[oat + 1u]), bitcast<f32>(probeMaps[oat + 2u]));
      let plane = giPlaneWeight(p, n, q, depth);
      if (plane <= 0.0) {
        continue;
      }
      let hit = q + dir * select(found.x, min(found.x, own.x), asked);
      let w = plane * giFilterAngleWeight(dot(normalize(hit - p), dir));
      sum += giRawRadiance(held, other, lid) * w;
      weight += w;
    }
  }
  return max(sum / weight, vec3f(0.0));
}
${pass("screenProbeFilterFirst", "giThisHalf()", "giLastHalf()", true)}${pass("screenProbeFilterAgain", "giLastHalf()", "giThisHalf()", false)}
@compute @workgroup_size(${GI_RAY_TEXELS})
fn screenProbeFilter(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let probe = wid.x + wid.y * ${GI_DISPATCH_FOLD}u;
  if (lid == 0u) {
    filterSkip = giFilterSkips(probe);
  }
  if (workgroupUniformLoad(&filterSkip) != 0u) {
    return;
  }
  let filtered = giFilterTexel(probe, lid, giThisHalf(), false);
  probeMaps[giFilteredAt(probe) + lid] = giPackRadiance(filtered);
  // The irradiance map: each texel (a border texel stands for the interior texel it copies) the filtered map's 64
  // directions weighted by their solid angle and the clamped cosine to the texel's direction, over π.
  filterRadiance[lid] = filtered * (solidAngles[lid] / 3.141592653589793);
  workgroupBarrier();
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
