/**
 * The sampling maths of ADR 0783 §3 in KSL, so the sampling kernel (T13) compiles exactly what these tests run in
 * JavaScript: a light's importance, the weighted reservoir step with sample warping, the unlisted reservoir's clamp, the
 * merged pick's probability and sample weight, the dithered numbers of several samples, the grid walk's stride and which
 * pixel of a 2 × 2 samples this frame. Pure functions of their arguments; no bindings. Internal.
 *
 * - **Importance** (`mlImportance`): `log2(luminance + 1)` of a light's pre-exposed unshadowed luminance at the pixel
 *   (grey, white albedo), the talk's weight (p. 19), or 0 (dropped) under the exposure-relative threshold (p. 22). In
 *   proportion to the luminance for lights the picture isn't burnt out by, so whichever lights a pixel picks its samples
 *   add up to nearly the same; a very strong light, which may well be hidden, takes less than its share. (The log of
 *   the luminance alone, plus 1, is another function: it gave a light a hundredth as strong as another half as many
 *   samples, and the picture some thirty times the variance; K107.)
 * - **Reservoir** (`mlReservoirStep`): Chao's streaming form of weighted reservoir sampling (Efraimidis and Spirakis
 *   2006): item `i` replaces the pick with probability `wᵢ / Σw`. One uniform number serves the whole stream by warping
 *   (Ogaki 2021, the talk's p. 20): after each decision it is rescaled into the interval the decision used, so it is
 *   again uniform. The state is `KV4(Σw, u, pick, pick's weight)`; `pick` is a light index held in a float (exact below
 *   2²⁴, past the table's 2²⁰).
 * - **Two reservoirs and the clamp** (`mlUnlistedScale`): listed lights (the tile's visible list) and unlisted ones (every
 *   N-th light of the grid cell) are weighed apart; before they merge, the unlisted sum is scaled so it is at most 20 % of
 *   the total (50 % after a failed reprojection), the talk's p. 16. With nothing listed nothing is scaled.
 * - **Merge** (`mlPickListed`): the listed pick wins with probability `ΣL / (ΣL + s·ΣU)`. A light's probability is then
 *   `w·(listed ? 1 : s) / total` (`mlProbability`), and a sample's shading weight `1 / (probability × samples)`.
 * - **Unlisted candidates** are every `stride`-th light of the cell (`mlGridStride`, from a random start), so each is a
 *   candidate with probability `1 / stride`: its weight enters the unlisted sum times `stride` (`mlCandidateWeight`), so
 *   the sum estimates the whole cell's and the probability above is the light's own.
 * - **Several samples** (`mlSampleNumber`): sample `k` of `n` uses the pixel's blue-noise number offset by `k / n`
 *   (dithered offsets, p. 21), so the samples are stratified.
 * - **Sample pixels** (`mlSamplePixel`): with `stride` 2, one pixel of each 2 × 2 cell samples, rotating over 4 frames
 *   with a per-cell offset (p. 24), so every pixel samples once in 4 frames.
 * - **Where samples are** (`mlSampleIndex`): sample `k` of sample pixel `(x, y)` (a pixel with `stride` 1, a 2 × 2 cell
 *   with 2) of a `width` × `height` sample grid is row `(k × height + y) × width + x`: one plane per sample number.
 */
import { shaderSource } from "../shaderSource/shaderSource";

/** The unlisted reservoir's largest share of the total (§3): 20 %, or 50 % after a failed reprojection. */
export const UNLISTED_SHARE = 0.2;
export const UNLISTED_SHARE_CUT = 0.5;

export const SAMPLING_MATH = shaderSource(/* KSL */ `
CONST(KF, ML_UNLISTED_SHARE) = ${UNLISTED_SHARE.toFixed(2)};
CONST(KF, ML_UNLISTED_SHARE_CUT) = ${UNLISTED_SHARE_CUT.toFixed(2)};

FN(KF, mlImportance, KF luminance, KF threshold) {
  if (luminance <= 0.0) {
    return 0.0;
  }
  if (luminance < threshold) {
    return 0.0;
  }
  return log2(luminance + 1.0);
}

FN(KF, mlCandidateWeight, KF importance, KU stride) {
  return importance * KF(max(stride, 1u));
}

FN(KV4, mlReservoirStart, KF u) {
  return KV4(0.0, u, -1.0, 0.0);
}

FN(KV4, mlReservoirStep, KV4 state, KF index, KF weight) {
  if (weight <= 0.0) {
    return state;
  }
  VAR(KF, total) = state.x + weight;
  VAR(KF, p) = weight / total;
  if (state.y < p) {
    return KV4(total, min(state.y / p, 0.99999994), index, weight);
  }
  return KV4(total, min((state.y - p) / (1.0 - p), 0.99999994), state.z, state.w);
}

FN(KF, mlUnlistedScale, KF listedSum, KF unlistedSum, KF cut) {
  if (listedSum <= 0.0) {
    return 1.0;
  }
  if (unlistedSum <= 0.0) {
    return 1.0;
  }
  VAR(KF, share) = ML_UNLISTED_SHARE;
  if (cut > 0.5) {
    share = ML_UNLISTED_SHARE_CUT;
  }
  VAR(KF, most) = listedSum * share / (1.0 - share);
  if (unlistedSum > most) {
    return most / unlistedSum;
  }
  return 1.0;
}

FN(KB, mlPickListed, KF listedSum, KF scaledUnlistedSum, KF u) {
  VAR(KF, total) = listedSum + scaledUnlistedSum;
  if (total <= 0.0) {
    return false;
  }
  return u * total < listedSum;
}

FN(KF, mlProbability, KF importance, KF listed, KF unlistedScale, KF total) {
  if (total <= 0.0) {
    return 0.0;
  }
  VAR(KF, w) = importance;
  if (listed < 0.5) {
    w = importance * unlistedScale;
  }
  return w / total;
}

FN(KF, mlSampleWeight, KF probability, KU samples) {
  if (probability <= 0.0) {
    return 0.0;
  }
  return 1.0 / (probability * KF(max(samples, 1u)));
}

FN(KF, mlSampleNumber, KF noise, KU k, KU n) {
  return fract(noise + KF(k) / KF(max(n, 1u)));
}

FN(KU, mlGridStride, KU count, KU gridLights, KF cut) {
  VAR(KU, weighed) = max(gridLights, 1u);
  if (cut > 0.5) {
    weighed = weighed * 2u;
  }
  return max(1u, (count + weighed - 1u) / weighed);
}

FN(KU, mlSamplePixel, KU cellX, KU cellY, KU frame) {
  VAR(KU, h) = (cellX * 1973u) ^ (cellY * 9277u);
  h = (h ^ (h >> 7u)) * 739982445u;
  return (frame + (h >> 13u)) % 4u;
}

FN(KU, mlSampleIndex, KU x, KU y, KU k, KU width, KU height) {
  return (k * height + y) * width + x;
}
`);
