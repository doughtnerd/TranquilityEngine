/**
 * Screen-probe ray guiding's maths (ADR 0784 §6, T34; Wright 2021 s. 43–52, "importance sampling" of the BRDF and last
 * frame's radiance), in KSL: compiled into the trace kernel (`probeRays.ts`) and run as JavaScript by
 * `gatherRules.test.ts`. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * A probe's 64 octahedral texels are its directions. A frame traces `n` rays (32 at `medium`, 64 at `high`). Each
 * texel's chance is a mixture: `1 − guide` of it spread evenly over the texels facing the probe's hemisphere (so every
 * direction that can light the pixel is reached), `guide` of it by the texel's importance, cos × last frame's
 * reprojected radiance (luminance) × its solid angle. The rays are stratified through the mixture's CDF (`(r + u) / n`
 * for ray `r`), which supersamples bright directions (the small sign once seen is traced every frame) and culls dark
 * ones. A texel's estimate is the mean of its rays' radiance; texels no ray reached keep last frame's (reprojected)
 * value, or, with no history, the world probes' (`probeTrace.ts`).
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** The guide's share of the ray choice once a probe has history (0: uniform). To tune on a GPU. */
export const GI_RAY_GUIDE = 0.75;

/** Texels a probe's map has. */
export const GI_RAY_TEXELS = 64;

export const PROBE_RAY_RULES: ShaderSource = shaderSource(/* KSL */ `
// The importance of a texel: its direction's cosine with the probe's normal (0 below the horizon) times last frame's
// luminance there times the texel's solid angle.
FN(KF, giRayImportance, KF cosine, KF luminance, KF solidAngle) {
  return max(cosine, 0.0) * max(luminance, 0.0) * solidAngle;
}

// Whether a texel faces the probe's hemisphere (its centre's cosine above -0.2: texels across the horizon count).
FN(KB, giRayFacing, KF cosine) {
  return cosine > -0.2;
}

// A texel's chance: (1 - guide) spread over the facing texels, guide by importance (none: uniform over the facing).
FN(KF, giRayPdf, KF importance, KF importanceSum, KB facing, KF facingCount, KF guide) {
  if (!facing) {
    return 0.0;
  }
  VAR(KF, even) = 1.0 / max(facingCount, 1.0);
  if (importanceSum <= 0.0) {
    return even;
  }
  return mix(even, importance / importanceSum, guide);
}

// Ray r of n's point on the CDF, stratified with jitter u in [0, 1).
FN(KF, giRayStratum, KU r, KU n, KF u) {
  return (KF(r) + u) / KF(max(n, 1u));
}

// The texel whose CDF bucket holds x: the first texel whose running sum passes it (the last facing texel at the top).
FN(KU, giRayPick, KF[${GI_RAY_TEXELS}] cdf, KF x) {
  VAR(KU, pick) = ${GI_RAY_TEXELS - 1}u;
  VAR(KB, found) = false;
  for (VAR(KI, i) = 0; i < ${GI_RAY_TEXELS}; i++) {
    if (!found && x < cdf[i]) {
      pick = KU(i);
      found = true;
    }
  }
  return pick;
}
`);

/**
 * WGSL: the trace workgroup's ray choice (64 threads, one a texel). Needs `GI_RAY_GUIDE`, the workgroup arrays
 * `rayCdf` and `rayTexel`, and the rules above. `giChooseRays(lid, importance, facing, n, guide, seed)` fills
 * `rayTexel[0..n)`.
 */
export const PROBE_RAYS_WGSL = /* wgsl */ `
var<workgroup> rayImportance: array<f32, ${GI_RAY_TEXELS}>;
var<workgroup> rayFacing: array<u32, ${GI_RAY_TEXELS}>;
var<workgroup> rayCdf: array<f32, ${GI_RAY_TEXELS}>;
var<workgroup> rayTexel: array<u32, ${GI_RAY_TEXELS}>;

fn giChooseRays(lid: u32, importance: f32, facing: bool, n: u32, guide: f32, seed: u32) {
  rayImportance[lid] = importance;
  rayFacing[lid] = select(0u, 1u, facing);
  workgroupBarrier();
  if (lid == 0u) {
    var sum = 0.0;
    var count = 0.0;
    for (var i = 0u; i < ${GI_RAY_TEXELS}u; i++) {
      sum += rayImportance[i];
      count += f32(rayFacing[i]);
    }
    var running = 0.0;
    for (var i = 0u; i < ${GI_RAY_TEXELS}u; i++) {
      running += giRayPdf(rayImportance[i], sum, rayFacing[i] != 0u, count, guide);
      rayCdf[i] = running;
    }
    // The top bucket ends at the last texel with a chance (rounding must not leave x past every bucket).
    for (var i = ${GI_RAY_TEXELS - 1}u; i > 0u; i--) {
      if (rayCdf[i] > rayCdf[i - 1u]) {
        rayCdf[i] = 2.0;
        break;
      }
    }
  }
  workgroupBarrier();
  if (lid < n) {
    let x = giRayStratum(lid, n, giHash(seed * 64u + lid));
    var pick = ${GI_RAY_TEXELS - 1}u;
    for (var i = ${GI_RAY_TEXELS}u; i > 0u; i--) {
      if (x < rayCdf[i - 1u]) {
        pick = i - 1u;
      }
    }
    rayTexel[lid] = pick;
  }
  workgroupBarrier();
}
`;
