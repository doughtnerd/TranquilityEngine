/**
 * The bilateral pass's rules (ADR 0784 §7, T45; Lumen 2022 p. 181): how much of a screen-space 5 × 5 average a pixel
 * takes, by how new its history is and how noisy its neighbourhood, and what each neighbour weighs in it. The traced
 * reflections' pass is `reflectionDenoise.ts`' `reflectionBilateral`. Renderer-neutral, no Babylon. Internal: not public
 * API.
 *
 * KSL rules (`BILATERAL_RULES`): the amount and a neighbour's weight.
 */
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** History younger than this many frames is new: the bilateral takes it whole on its first frame, none from here on. */
export const GI_BILATERAL_FRAMES = 4;
/** The neighbourhood's luminance deviation over its mean past which a pixel is noisy (a GPU-tuned constant). */
export const GI_BILATERAL_DEVIATION = 0.5;

export const BILATERAL_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_BILATERAL_FRAMES) = ${fl(GI_BILATERAL_FRAMES)};
CONST(KF, GI_BILATERAL_DEVIATION) = ${fl(GI_BILATERAL_DEVIATION)};

// How much of the bilateral a traced pixel takes: all of it on its first frame of history, none from
// GI_BILATERAL_FRAMES frames on, unless its neighbourhood is noisy (deviation over mean past GI_BILATERAL_DEVIATION,
// all of it at twice that).
FN(KF, giBilateralAmount, KF frames, KF deviation) {
  VAR(KF, fresh) = clamp((GI_BILATERAL_FRAMES - frames) / (GI_BILATERAL_FRAMES - 1.0), 0.0, 1.0);
  VAR(KF, noisy) = clamp((deviation - GI_BILATERAL_DEVIATION) / GI_BILATERAL_DEVIATION, 0.0, 1.0);
  return max(fresh, noisy);
}

// A neighbour's weight in the bilateral: a Gaussian of its squared pixel distance (sigma 1.5 px), the surfaces' likeness
// (as the reuse's), and an edge stop on the relative luminance gap.
FN(KF, giBilateralWeight, KF distance2, KF depthGap, KF normalCos, KF lumaGap) {
  VAR(KF, likeness) = clamp(1.0 - depthGap / 0.05, 0.0, 1.0) * clamp((normalCos - 0.9) / 0.1, 0.0, 1.0);
  return exp(-distance2 / 4.5) * likeness / (1.0 + 4.0 * lumaGap);
}
`);
