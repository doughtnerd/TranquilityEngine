/**
 * Guiding (ADR 0783 §3): where a pixel finds last frame's visible light list, in KSL, so the sampling kernel compiles
 * exactly what `guiding.test.ts` runs in JavaScript. Pure functions; no bindings. Internal.
 *
 * The lists (`lightGrid.ts`'s `lists` pass) are built from last frame's samples at last frame's pixels, so they live in
 * last frame's screen. Wave 1 read them at the pixel's own tile, which is right only for a still camera: a pixel that
 * moved a tile looked up another surface's lights. Wave 2 reprojects: the pixel's world position through last frame's
 * world-to-clip (`PARAMS.PREVIOUS_CLIP`) gives where it was (`mlPreviousPixel`), and the list is read there, at one of
 * the 4 nearest list tiles picked stochastically by bilinear weight (`mlListTile`; the talk's p. 14 reads its guiding
 * stochastically too), so tile edges don't show. A pixel that was off screen last frame has no list: it samples as after
 * a cut (`mlGuideCut`: the unlisted share rises to 50 % and the grid walk weighs twice the lights).
 *
 * Reprojecting by camera motion only (not the velocity target) is deliberate: the list is a hint, sampling stays
 * unbiased whatever it holds (every light is in exactly one of the two reservoirs), and the grid pass already reads
 * this frame's camera; a moving object's pixels read the list behind them for a frame.
 *
 * Also here: `mlHashNumber`, a per-pixel, per-sample, per-frame uniform number apart from the blue noise (the second
 * reservoir's, the merge's, the grid walk's start, a sample's point on its light), as PCG's output permutation
 * (Jarzynski and Olano, "Hash Functions for GPU Rendering", JCGT 2020).
 *
 * References: Narkowicz and Costa, "MegaLights", SIGGRAPH 2025 Advances, p. 14–16 (ideas only).
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { LIST_TILE } from "./layout";

export const GUIDING = shaderSource(/* KSL */ `
CONST(KF, ML_LIST_TILE_F) = ${LIST_TILE.toFixed(1)};

FN(KU, mlPcg, KU v) {
  VAR(KU, state) = v * 747796405u + 2891336453u;
  VAR(KU, word) = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

FN(KF, mlHashNumber, KU x, KU y, KU k, KU frame) {
  VAR(KU, h) = mlPcg(x + mlPcg(y + mlPcg(k + mlPcg(frame))));
  return KF(h >> 8u) / 16777216.0;
}

FN(KV3, mlPreviousPixel, KV4 clip, KV2 previousSize) {
  if (clip.w <= 1e-6) {
    return KV3(0.0, 0.0, 0.0);
  }
  VAR(KF, x) = (clip.x / clip.w * 0.5 + 0.5) * previousSize.x;
  VAR(KF, y) = (clip.y / clip.w * 0.5 + 0.5) * previousSize.y;
  if (x < 0.0 || y < 0.0 || x >= previousSize.x || y >= previousSize.y) {
    return KV3(x, y, 0.0);
  }
  return KV3(x, y, 1.0);
}

FN(KU, mlListTile, KV2 pixel, KF u, KU tilesX, KU tilesY) {
  VAR(KF, fx) = pixel.x / ML_LIST_TILE_F - 0.5;
  VAR(KF, fy) = pixel.y / ML_LIST_TILE_F - 0.5;
  VAR(KF, bx) = floor(fx);
  VAR(KF, by) = floor(fy);
  VAR(KF, wx) = fx - bx;
  VAR(KF, wy) = fy - by;
  VAR(KF, v) = u;
  VAR(KF, tx) = bx;
  if (v < wx) {
    tx = bx + 1.0;
    v = v / max(wx, 1e-6);
  } else {
    v = (v - wx) / max(1.0 - wx, 1e-6);
  }
  VAR(KF, ty) = by;
  if (v < wy) {
    ty = by + 1.0;
  }
  VAR(KU, cx) = KU(clamp(tx, 0.0, KF(tilesX) - 1.0));
  VAR(KU, cy) = KU(clamp(ty, 0.0, KF(tilesY) - 1.0));
  return cy * tilesX + cx;
}

FN(KF, mlGuideCut, KB viewCut, KV3 previous) {
  if (viewCut) {
    return 1.0;
  }
  if (previous.z < 0.5) {
    return 1.0;
  }
  return 0.0;
}
`);
