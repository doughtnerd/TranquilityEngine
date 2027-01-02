/**
 * Which rays a screen probe sends (ADR 0784 §6, T34), as Lumen's structured importance sampling does it (Wright,
 * "Radiance Caching for Real-Time Global Illumination", SIGGRAPH 2021, s. 43–55), in KSL: compiled into the trace kernel
 * and run as JavaScript by `gatherRules.test.ts`. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * A probe's 64 octahedral texels are its directions. **Each that can light its surface is asked every frame**, by one ray
 * somewhere within it; only those the surface hardly takes light from, by its cosine, are left out (`giRayWorth`). The
 * rays they leave go to the brightest directions, by last frame's light there times the cosine: three spare rays and the
 * texel's own make four, one in each quarter of it (`giRaysOfTexel`, `giRayPlace`). Last frame's light never leaves a
 * direction out ("we might have missed that small bright light source last frame but we still need to trace in that
 * direction", s. 52). With fewer rays than directions (`medium`'s 32) those of the least cosine go without.
 *
 * A texel's light is the mean of its rays. One without a ray is left to its neighbours in the filter (`probeFilter.ts`).
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** Texels a probe's map has. */
export const GI_RAY_TEXELS = 64;
/** The share of an even spread's light a direction must at least give a surface to be asked (Lumen's `MinPDFToTrace`). */
const GI_RAY_CULL = 0.1;

export const PROBE_RAY_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_RAY_CULL) = ${GI_RAY_CULL};

// What a surface takes of the light from a texel: its direction's cosine with the normal (0 below the horizon) times the
// texel's solid angle.
FN(KF, giRayShare, KF cosine, KF solidAngle) {
  return max(cosine, 0.0) * solidAngle;
}

// Whether a texel of that share is worth a ray: of the shares' sum, pi, a tenth of a 64th at least.
FN(KB, giRayWorth, KF share) {
  return share > GI_RAY_CULL * 3.141592653589793 / ${GI_RAY_TEXELS}.0;
}

// Whether a texel faces the probe's hemisphere (its centre's cosine above -0.2: texels across the horizon count).
FN(KB, giRayFacing, KF cosine) {
  return cosine > -0.2;
}

// A texel's rays of a frame's rays: before texels with a larger share and brighter texels with more light to give, of asked
// texels that are worth a ray.
FN(KU, giRaysOfTexel, KB worth, KU before, KU brighter, KU asked, KU rays) {
  if (!worth || before >= rays) {
    return 0u;
  }
  if (brighter < (rays - min(asked, rays)) / 3u) {
    return 4u;
  }
  return 1u;
}

// Where in its texel ([0, 1) each way) ray k of count goes, for a point u of the unit square: anywhere, or in the k-th quarter.
FN(KV2, giRayPlace, KU k, KU count, KV2 u) {
  if (count < 4u) {
    return u;
  }
  return (KV2(KF(k & 1u), KF(k >> 1u)) + u) * 0.5;
}
`);

/**
 * WGSL: the trace workgroup's ray choice (64 threads, one a texel): `giChooseRays(lid, share, light, n)`, a texel's share
 * and its share times last frame's light, fills `rayTexel[0..rayCount)` with each ray's texel, its number there and how
 * many that texel has (8 bits each).
 */
export const PROBE_RAYS_WGSL = /* wgsl */ `
var<workgroup> rayShare: array<f32, ${GI_RAY_TEXELS}>;
var<workgroup> rayLight: array<f32, ${GI_RAY_TEXELS}>;
var<workgroup> rayAsked: array<u32, ${GI_RAY_TEXELS}>;
var<workgroup> rayCounts: array<u32, ${GI_RAY_TEXELS}>;
var<workgroup> rayTexel: array<u32, ${GI_RAY_TEXELS}>;
var<workgroup> rayCount: u32;

fn giChooseRays(lid: u32, share: f32, light: f32, n: u32) {
  rayShare[lid] = share;
  rayLight[lid] = light;
  workgroupBarrier();
  var before = 0u;
  var asked = 0u;
  for (var i = 0u; i < ${GI_RAY_TEXELS}u; i++) {
    let other = rayShare[i];
    asked += select(0u, 1u, giRayWorth(other));
    before += select(0u, 1u, other > share || (other == share && i < lid));
  }
  let worth = giRayWorth(share);
  rayAsked[lid] = select(0u, 1u, worth && before < n);
  workgroupBarrier();
  var brighter = 0u;
  for (var i = 0u; i < ${GI_RAY_TEXELS}u; i++) {
    brighter += select(0u, 1u, rayAsked[i] == 1u && (rayLight[i] > light || (rayLight[i] == light && i < lid)));
  }
  rayCounts[lid] = giRaysOfTexel(worth, before, brighter, asked, n);
  workgroupBarrier();
  var first = 0u;
  for (var i = 0u; i < lid; i++) {
    first += rayCounts[i];
  }
  let own = rayCounts[lid];
  for (var k = 0u; k < own; k++) {
    rayTexel[first + k] = lid | (k << 8u) | (own << 16u);
  }
  if (lid == ${GI_RAY_TEXELS - 1}u) {
    rayCount = first + own;
  }
  workgroupBarrier();
}
`;
