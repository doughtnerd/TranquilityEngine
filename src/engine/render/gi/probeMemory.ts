/**
 * What a screen probe remembers, and how it tells that the light changed (ADR 0784 §6; K114), in KSL: compiled into the
 * trace, filter and gather kernels and run as JavaScript by `stillGather.test.ts`. Renderer-neutral, no Babylon.
 * Internal: not public API.
 *
 * A probe has half a ray a texel. A texel that kept its last ray's light whole was that one ray's luck until the next
 * reached it: 0 or all of a small panel, over a whole probe cell. And the guide, which reads that memory, left a texel
 * whose rays had all missed, so the miss lasted. Four things keep a still room still:
 * - **A texel is the running mean of its rays** (`giTexelMemory`, `giTexelShare`), of the last `GI_TEXEL_MEMORY`, a
 *   frame counting for the rays it sent. (Lumen's surface cache keeps such a count a texel, its screen probes a history
 *   by a fixed weight: Wright et al. 2022 p. 78, `r.Lumen.ScreenProbeGather.TemporalFilterProbes`.) The packed word's
 *   steps are 1.1 % and 2.2 % apart, wider than what one frame moves a long mean by, so the mean is dithered into
 *   them (`giDitherRadiance`) and does not stick.
 * - **The guide looks around a texel** (`giGuideLuminance`): a quarter of its brightest neighbour's light, so the
 *   directions about a lamp are always tried, whatever the last rays found.
 * - **What a probe knows** (`giKnownShare`): the share of its light that rays have told, not the world probes that stand
 *   in for a texel no ray reached. A pixel's history counts a frame for that much (`gatherHistory.ts`).
 * - **A change of the light is found where the noise is known** (`giLightChange`): the light this frame's rays found
 *   against what the same texels remembered, over the probe and its eight neighbours. How far the nine disagree is the
 *   noise; a gap of their mean past it is a change, and shortens the texels' memory and the pixels' histories at once.
 *   It is tested on this frame's rays (a light switched off) and on a mean over some eight frames, whose noise is a
 *   quarter (one lamp of several, a dimmer). What is found starts the light there again from that frame's rays, so a
 *   lucky ray taken for a change stays on the surface as a smudge (K141): a frame's rays are held to more. And the
 *   memory lags a light that only moves (a panel sliding past) by some hundredths, which is no change to start again
 *   for: along a wall's edge, where a cell's probe is on the wall some frames only, one frame alone is another picture
 *   each time. A probe with no neighbour on its surface is held to `GI_PROBE_NOISE`.
 * - **And where the picture lags the light** (`giLightDrift`, K143): a lamp that gave a wall a fifth of its light is no
 *   change past that noise, and the texels forget it within a few frames, while the pixels' history of 32 showed it half
 *   a second longer, beside a patch where it was most of the light and gone at once. So a probe keeps what such a history
 *   shows of its own light (`giShownLight`), and the gap between the two, over the same nine, shortens the pixels'
 *   histories (not the texels' memory): to the frames in which a mean's noise is as small as the gap, and never under
 *   `GI_DRIFT_FRAMES`, since a light that only moves needs a mean as well. A memory borrowed from the next cell tells
 *   neither: that probe saw the same light from elsewhere. And where a change is found, the picture still fades to it,
 *   over `GI_FADE_FRAMES` (`giPictureChange`): at once there and slower beside it, the edge of what was found showed.
 */
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** Rays a texel's running mean holds at most. */
export const GI_TEXEL_MEMORY = 16;
/** Rays the memory of the nearest probe counts for, where the cell's own last probe was on another surface. */
export const GI_BORROWED_MEMORY = 4;
/** Rays from which a texel's light counts as known. */
const GI_KNOWN_RAYS = 8;
/** The share of its brightest neighbour's light a texel is guided by at least. */
const GI_GUIDE_AROUND = 0.25;
/** This frame's share of the smoothed sums a slow change is found in. */
const GI_CHANGE_SMOOTHING = 0.125;
/** How far a single probe's sums lie apart by chance, as a share of its light: what a lone probe's noise is taken as. */
const GI_PROBE_NOISE = 0.3;
/** Standard errors of the probes' mean that are chance: in one frame's rays, which every probe asks anew each frame, and
 *  in the smoothed sums and the light the probes hold, which change slowly. */
const GI_CHANGE_ERRORS = 3;
const GI_SLOW_ERRORS = 2;
/** How far a single probe's light lies by chance from what the pixels show, as a share of it. */
const GI_DRIFT_NOISE = 0.05;
/** How many times the probes' noise (squared) over the gap's square a history holds in frames. */
const GI_DRIFT_MEAN = 20;
/** The frames a history keeps at least where the picture lags the light. */
const GI_DRIFT_FRAMES = 10;
/** The frames it keeps at least where the light was found to have changed. */
const GI_FADE_FRAMES = 2;

export const PROBE_MEMORY_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_TEXEL_MEMORY) = ${fl(GI_TEXEL_MEMORY)};
CONST(KF, GI_BORROWED_MEMORY) = ${fl(GI_BORROWED_MEMORY)};
CONST(KF, GI_KNOWN_RAYS) = ${fl(GI_KNOWN_RAYS)};
CONST(KF, GI_GUIDE_AROUND) = ${fl(GI_GUIDE_AROUND)};
CONST(KF, GI_CHANGE_SMOOTHING) = ${fl(GI_CHANGE_SMOOTHING)};
CONST(KF, GI_PROBE_NOISE) = ${fl(GI_PROBE_NOISE)};
CONST(KF, GI_CHANGE_ERRORS) = ${fl(GI_CHANGE_ERRORS)};
CONST(KF, GI_SLOW_ERRORS) = ${fl(GI_SLOW_ERRORS)};
CONST(KF, GI_DRIFT_NOISE) = ${fl(GI_DRIFT_NOISE)};
CONST(KF, GI_DRIFT_MEAN) = ${fl(GI_DRIFT_MEAN)};
CONST(KF, GI_DRIFT_FRAMES) = ${fl(GI_DRIFT_FRAMES)};
CONST(KF, GI_FADE_FRAMES) = ${fl(GI_FADE_FRAMES)};

// The light a texel is guided by: its own, or a share of its brightest neighbour's.
FN(KF, giGuideLuminance, KF own, KF brightestAround) {
  return max(own, brightestAround * GI_GUIDE_AROUND);
}

// The rays a texel's memory counts for against this frame's: none after a whole change of the light (change 1), few
// where the memory is another probe's.
FN(KF, giTexelMemory, KF rays, KF change, KB borrowed) {
  VAR(KF, most) = GI_TEXEL_MEMORY;
  if (borrowed) {
    most = GI_BORROWED_MEMORY;
  }
  return min(rays, most) * (1.0 - change);
}

// This frame's share of a texel's light, for rays that reached it (at least one) over a memory worth memory rays.
FN(KF, giTexelShare, KF memory, KF rays) {
  return rays / (memory + rays);
}

// Radiance moved by up to half a step of its packed word (giPackRadiance: 2046 and 1022 steps over 32 stops) either
// way, by u in [0, 1): packed, it is the nearer word more often, and right on average.
FN(KV3, giDitherRadiance, KV3 c, KF u) {
  VAR(KF, fine) = exp2((u - 0.5) * 0.015640274);
  VAR(KF, coarse) = exp2((u - 0.5) * 0.031311155);
  return KV3(c.x * fine, c.y * fine, c.z * coarse);
}

// How much of a texel's light rays have told, for the rays its mean holds.
FN(KF, giKnownShare, KF rays) {
  return min(rays / GI_KNOWN_RAYS, 1.0);
}

// This frame's share of the smoothed sums, after a change of the light last frame (1: they start again).
FN(KF, giSumShare, KF change) {
  return 1.0 - (1.0 - GI_CHANGE_SMOOTHING) * (1.0 - change);
}

// The light a history of maxFrames shows of a probe's, from what it showed the frame before (shown; under 0: nothing
// yet), that frame's own light, and how far the light was found to have changed in it.
FN(KF, giShownLight, KF shown, KF light, KF change, KF maxFrames) {
  if (shown < 0.0) {
    return light;
  }
  return shown + (light - shown) / max(maxFrames * (1.0 - change), 1.0);
}

// The probes' disagreement (a variance): how far each one's gap lies from the share of its own light that the mean gap is
// (a lamp near some of them, going out, takes more light from those). From the means giLightChange takes.
FN(KF, giProbeSpread, KF gap, KF memory, KV3 squares) {
  VAR(KF, part) = gap / max(memory, 1e-6);
  return max(squares.x - 2.0 * part * squares.y + part * part * squares.z, 0.0);
}

// How far the light changed, 0 (within chance) to 1, from the probes around: the means over them (by weight) of the
// light rays found now, of what the same texels remembered, and of the gap's square, the gap times the memory and the
// memory's square; how many probes that is worth (the squared sum of the weights over the sum of their squares); and
// whether the sums are the smoothed ones.
FN(KF, giLightChange, KF now, KF memory, KV3 squares, KF probes, KB smoothed) {
  if (now + memory <= 0.0) {
    return 0.0;
  }
  VAR(KF, gap) = now - memory;
  VAR(KF, single) = GI_PROBE_NOISE * memory;
  VAR(KF, least) = 0.1;
  VAR(KF, whole) = 0.4;
  VAR(KF, errors) = GI_CHANGE_ERRORS;
  if (smoothed) {
    single = single * sqrt(GI_CHANGE_SMOOTHING / (2.0 - GI_CHANGE_SMOOTHING));
    least = 0.05;
    whole = 0.2;
    errors = GI_SLOW_ERRORS;
  }
  // The probes' own spread, with one probe's worth of the expected noise beside it.
  VAR(KF, variance) = (giProbeSpread(gap, memory, squares) * probes + single * single) / probes;
  VAR(KF, chance) = errors * sqrt(variance / probes);
  // (luck is a ray that found a lamp: light does not fall by half of itself by it)
  if (gap < 0.0) {
    chance = min(chance, memory * 0.5);
  }
  VAR(KF, beyond) = max(abs(gap) - chance, 0.0);
  if (gap < 0.0) {
    beyond = -beyond;
  }
  VAR(KF, ratio) = abs(log2((memory + beyond + 1e-5) / (memory + 1e-5))) * 0.6931471805599453;
  return clamp((ratio - least) / (whole - least), 0.0, 1.0);
}

// How much of a history of maxFrames to let go of where the picture lags the light, 0 to 1: from the same means, of the
// probes' light now and of what the pixels show of it.
FN(KF, giLightDrift, KF now, KF shown, KV3 squares, KF probes, KF maxFrames) {
  VAR(KF, gap) = now - shown;
  VAR(KF, single) = GI_DRIFT_NOISE * shown;
  VAR(KF, spread) = giProbeSpread(gap, shown, squares);
  VAR(KF, variance) = (spread * probes + single * single) / probes;
  VAR(KF, beyond) = abs(gap) - GI_SLOW_ERRORS * sqrt(variance / probes);
  if (beyond <= 1e-6) {
    return 0.0;
  }
  VAR(KF, frames) = 1.0 + GI_DRIFT_MEAN * (spread + single * single) / (beyond * beyond);
  return clamp(1.0 - max(frames, GI_DRIFT_FRAMES) / max(maxFrames, 1.0), 0.0, 1.0);
}

// How much of a pixel's history of maxFrames to let go of, 0 to 1, from the two above.
FN(KF, giPictureChange, KF change, KF drift, KF maxFrames) {
  return clamp(max(change, drift), 0.0, max(1.0 - GI_FADE_FRAMES / max(maxFrames, 1.0), 0.0));
}
`);
