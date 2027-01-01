/**
 * The bilateral pass (ADR 0784 §7, T45; Lumen 2022 p. 181; ADR 0821 gap 14): a screen-space 5 × 5 average, edge-aware,
 * that stands in for the temporal filter while a pixel's history is too new to have averaged anything. The filter is
 * one (`BILATERAL_RULES`, `bilateralAverageWgsl`); two passes use it, each after the temporal filter
 * (`gatherHistory.ts`), each writing the texture the materials read and never a history, so it can't feed back into
 * itself and the history converges as it would without it:
 *
 * - **Traced reflections** (`reflectionDenoise.ts`' `reflectionBilateral`): by how new the history is or how noisy the
 *   neighbourhood, with a luminance edge stop. Every frame.
 * - **The gather's diffuse** (`diffuseBilateral`, here): by how new the history is alone (`giFreshAmount` of the frames
 *   since the pixel's surface came into view, `gatherHistory.ts`' state): whole on a history's first frame, a third less
 *   each frame, none from `GI_BILATERAL_FRAMES` on. That is the reflections' fade, and the many-lights pass calls a
 *   history under 4 frames young too (`manyLights/denoise.ts`), so a cut settles on the same frame in all three. Depth
 *   and normal edges only: the diffuse holds no albedo, and its light changes over a probe cell, not a pixel, so a
 *   luminance stop would only keep the noise it is there to remove (the gather's per-pixel lookup jitter,
 *   `gather.ts`). A pixel whose history was rejected on a frame the pass runs (a disocclusion) is as new as one after
 *   a cut.
 *
 *   A view records it only on the frames a pixel that kept its history can take any of it: the reset's frame and the
 *   `GI_BILATERAL_FRAMES − 2` after (`viewPass.ts`), writing the diffuse output in place of that frame's copy. On any
 *   other frame it isn't dispatched, so a settled view pays nothing; a pixel disoccluded then gets no help (the view
 *   can't know of it without reading the GPU back).
 *
 * Renderer-neutral, no Babylon. Internal: not public API.
 *
 * KSL rules (`BILATERAL_RULES`): the amounts and a neighbour's weight.
 */
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** History younger than this many frames is new: the bilateral takes it whole on its first frame, none from here on. */
export const GI_BILATERAL_FRAMES = 4;
/** The neighbourhood's luminance deviation over its mean past which a pixel is noisy (a GPU-tuned constant). */
export const GI_BILATERAL_DEVIATION = 0.5;

export const BILATERAL_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_BILATERAL_FRAMES) = ${fl(GI_BILATERAL_FRAMES)};
CONST(KF, GI_BILATERAL_DEVIATION) = ${fl(GI_BILATERAL_DEVIATION)};

// How much of the bilateral a pixel takes for its history's newness: all of it on the history's first frame, none from
// GI_BILATERAL_FRAMES frames on.
FN(KF, giFreshAmount, KF frames) {
  return clamp((GI_BILATERAL_FRAMES - frames) / (GI_BILATERAL_FRAMES - 1.0), 0.0, 1.0);
}

// How much of the bilateral a traced pixel takes: its newness' (giFreshAmount), unless its neighbourhood is noisy
// (deviation over mean past GI_BILATERAL_DEVIATION, all of it at twice that).
FN(KF, giBilateralAmount, KF frames, KF deviation) {
  VAR(KF, noisy) = clamp((deviation - GI_BILATERAL_DEVIATION) / GI_BILATERAL_DEVIATION, 0.0, 1.0);
  return max(giFreshAmount(frames), noisy);
}

// A neighbour's weight in the bilateral: a Gaussian of its squared pixel distance (sigma 1.5 px), the surfaces' likeness
// (as the reuse's), and an edge stop on the relative luminance gap.
FN(KF, giBilateralWeight, KF distance2, KF depthGap, KF normalCos, KF lumaGap) {
  VAR(KF, likeness) = clamp(1.0 - depthGap / 0.05, 0.0, 1.0) * clamp((normalCos - 0.9) / 0.1, 0.0, 1.0);
  return exp(-distance2 / 4.5) * likeness / (1.0 + 4.0 * lumaGap);
}
`);

export const BILATERAL_WGSL = /* wgsl */ `
fn giLuma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}
`;

/**
 * The filter's kernel as a WGSL function `name(px, size, centre, depth, normal) -> vec3f`: the 5 × 5 average of
 * `texture`'s colour around `px`, the centre (`centre`, of view depth `depth` and world normal `normal`) at weight 1
 * and each neighbour at `giBilateralWeight`; `lumaStop` adds the edge stop on the luminance gap. A neighbour on the sky
 * (no surface, and no normal to compare) is left out. One text per texture it reads: an entry's layout keeps only the
 * bindings its own calls use.
 */
export function bilateralAverageWgsl(name: string, texture: string, lumaStop: boolean): string {
  return /* wgsl */ `
fn ${name}(px: vec2i, size: vec2u, centre: vec3f, depth: f32, normal: vec3f) -> vec3f {${lumaStop ? "\n  let luma = giLuma(centre);" : ""}
  var sum = centre;
  var weight = 1.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      let q = px + vec2i(i, j);
      if ((i == 0 && j == 0) || any(q < vec2i(0)) || any(q >= vec2i(size))) {
        continue;
      }
      let otherDepth = textureLoad(depthTex, giImageTexel(q), 0).r;
      if (giIsSkyDepth(otherDepth)) {
        continue;
      }
      let c = textureLoad(${texture}, q, 0).rgb;
      let otherNormal = giNormalToWorld(textureLoad(normalTex, giImageTexel(q), 0).xyz);
      let gap = abs(otherDepth - depth) / max(depth, 1e-4);
      let lumaGap = ${lumaStop ? "abs(giLuma(c) - luma) / max(luma, 1e-4)" : "0.0"};
      let w = giBilateralWeight(f32(i * i + j * j), gap, dot(otherNormal, normal), lumaGap);
      sum += c * w;
      weight += w;
    }
  }
  return sum / weight;
}
`;
}

export const DIFFUSE_BILATERAL_WGSL = /* wgsl */ `
${bilateralAverageWgsl("giDiffuseBilateralAverage", "diffuseCurrentTex", false)}
// Recorded only while the view's history is new (viewPass.ts): this frame's diffuse (the temporal filter's output, the
// view depth in alpha) into the texture the materials read.
@compute @workgroup_size(8, 8)
fn diffuseBilateral(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let px = vec2i(id.xy);
  let centre = textureLoad(diffuseCurrentTex, px, 0);
  // The sky gathers nothing (no depth); elsewhere the state says how many frames the pixel's surface has been in view.
  var amount = 0.0;
  if (centre.a > 0.0) {
    amount = giFreshAmount(textureLoad(stateCurrentTex, px, 0).z);
  }
  if (amount <= 0.0) {
    textureStore(diffuseFilteredOut, px, centre);
    return;
  }
  let normal = giNormalToWorld(textureLoad(normalTex, giImageTexel(px), 0).xyz);
  let average = giDiffuseBilateralAverage(px, size, centre.rgb, centre.a, normal);
  textureStore(diffuseFilteredOut, px, vec4f(mix(centre.rgb, average, amount), centre.a));
}
`;
