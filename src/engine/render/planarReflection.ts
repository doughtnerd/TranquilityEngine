/**
 * Planar reflection probes (ADR 0785 §1), the renderer-neutral maths: the mirror matrix, Lengyel's oblique near plane,
 * which draws take a probe, the mip a rough receiver reads, which probes render this frame, and how big their views
 * are. The Babylon side (`babylon/planarReflections.ts`, `babylon/planarReceiver.ts`) builds the views and receivers
 * from these; no Babylon here.
 *
 * **Conventions.** Matrices are 16 numbers in Babylon's `Matrix.m` order: row-vector maths (`v' = v × M`) stored row
 * by row, which is the same array as column-vector maths stored column by column (WebGL's). The translation is at
 * 12–14. View space is left-handed, the camera looking down +Z (Babylon's default). A plane is `[a, b, c, d]` with a
 * unit normal `(a, b, c)`: the points `p` on it have `a·px + b·py + c·pz + d = 0`, and its front is where that is
 * positive.
 *
 * References: Lengyel, "Oblique View Frustum Depth Projection and Clipping", *Journal of Game Development* 1(2), 2005
 * (§3 for the [−1, 1] depth range; the [0, 1] form drops the far row's offset); HDRP's Planar Reflection Probe (17.0)
 * for the settings and ranking.
 */

/** A 3-vector as plain numbers. */
export type Vec3 = readonly [number, number, number];

/** A plane `[a, b, c, d]`: unit normal (a, b, c), `a·x + b·y + c·z + d = 0` on it, positive in front. */
export type Plane = readonly [number, number, number, number];

/** `PlanarReflectionProbe.refresh` (HDRP's Realtime Mode). */
export type PlanarRefresh = "everyFrame" | "onEnable" | "onDemand";
export const PLANAR_REFRESHES: readonly PlanarRefresh[] = ["everyFrame", "onEnable", "onDemand"];

/** `PlanarReflectionProbe.resolution`: the tier's `planarResolution`, or a fixed share of the camera's internal size. */
export type PlanarResolution = "tier" | "quarter" | "half" | "full";
export const PLANAR_RESOLUTIONS: readonly PlanarResolution[] = ["tier", "quarter", "half", "full"];

/** The share of the viewing camera's internal size each fixed `PlanarResolution` renders at. */
export const PLANAR_RESOLUTION_SCALE: Readonly<Record<Exclude<PlanarResolution, "tier">, number>> = Object.freeze({ quarter: 0.25, half: 0.5, full: 1 });

/**
 * How many `everyFrame` probes render every frame (ADR 0785 §1.5); the ones ranked after them render every other frame,
 * alternating, and keep a texture a frame old in between.
 */
export const PLANAR_EVERY_FRAME = 2;

/** The mirror's slab (ADR 0785 §1.3): the probe's rectangle `size` in its node's XY plane, `influenceDepth` off it. */
export interface PlanarSlab {
  /** World to the probe node's local space (16 numbers, `Matrix.m` order): the mirror is local z = 0, its normal +Z. */
  readonly worldToLocal: ArrayLike<number>;
  /** Half the rectangle's width and height, metres. */
  readonly halfWidth: number;
  readonly halfHeight: number;
  /** Metres off the plane, either side, a draw may lie and still take the probe. */
  readonly influenceDepth: number;
}

/**
 * One mirrored view a camera renders this frame (ADR 0785 §1.2). The frame graph draws it before the camera's own passes
 * with `planPlanarView`'s reduced plan. Reused frame to frame: the matrices are filled in place.
 */
export interface PlanarView {
  /** The probe's index in the frame's candidate list (`rankProbes`' input). */
  probe: number;
  /** The target's size in pixels (`planarViewSize`). */
  width: number;
  height: number;
  /** 4 (MSAA) where the tier is High or Ultra, else 1: the view has no history to accumulate. */
  samples: 1 | 4;
  /** Mip levels of the target: `planarMipCount(width, height)` with `roughReflections`, else 1. */
  mips: number;
  /** The viewing camera's view matrix reflected in the mirror (`view = mirror × cameraView`). */
  readonly view: Float32Array;
  /** The viewing camera's projection with its near plane moved onto the mirror (`obliqueProjection`). */
  readonly projection: Float32Array;
  /** The mirror plane in world space, moved `clipOffset` below the surface. */
  readonly plane: [number, number, number, number];
  /** Far distance, metres (the probe's `far`, or the camera's at 0). */
  far: number;
  /** Layers drawn (the probe's `cullingMask`). */
  cullingMask: number;
  /** The reflection flips the front-face winding; the view's renderer draws with the opposite cull face. */
  readonly flipWinding: true;
}

/** What `rankProbes` ranks: a probe's state as seen from the viewing camera. */
export interface PlanarCandidate {
  /** The rectangle meets the camera's frustum. */
  readonly inView: boolean;
  /** The camera is on the mirror's front side. */
  readonly facesCamera: boolean;
  /** The rectangle's projected area, as a share of the screen (0–1). */
  readonly screenArea: number;
  /** The share of the screen's pixels its receivers covered last frame (0–1; 1 when unknown). */
  readonly receiverShare: number;
}

/** Scratch for `obliqueProjection`'s 4×5 augmented system (module-level: single-threaded, no per-call allocation). */
const SOLVE = new Float64Array(20);
/** Scratch for `takesProbe`: centre (0–2), the world axes in slab space (3–11), box half extents (12–14), slab half extents (15–17). */
const SAT = new Float64Array(18);

function copyProjection(projection: ArrayLike<number>, out: Float32Array): Float32Array {
  for (let i = 0; i < 16; i++) out[i] = projection[i];
  return out;
}

/** Whether the axis `(lx, ly, lz)` separates the box in `SAT` from the slab (touching doesn't separate). */
function separatedOn(lx: number, ly: number, lz: number): boolean {
  const s = SAT;
  const centre = Math.abs(s[0] * lx + s[1] * ly + s[2] * lz);
  const slab = s[15] * Math.abs(lx) + s[16] * Math.abs(ly) + s[17] * Math.abs(lz);
  const box =
    s[12] * Math.abs(s[3] * lx + s[4] * ly + s[5] * lz) + s[13] * Math.abs(s[6] * lx + s[7] * ly + s[8] * lz) + s[14] * Math.abs(s[9] * lx + s[10] * ly + s[11] * lz);
  return centre > slab + box;
}

/** A new, empty view to fill (one per tier slot, made once). */
export function createPlanarView(): PlanarView {
  return { probe: -1, width: 0, height: 0, samples: 1, mips: 1, view: new Float32Array(16), projection: new Float32Array(16), plane: [0, 0, 1, 0], far: 0, cullingMask: 0, flipWinding: true };
}

/**
 * The reflection in `plane` (unit normal, world space) as a matrix: `p' = p − 2 (n·p + d) n`. Writes `out` and returns
 * it. Its determinant is −1, which is why the mirrored view flips the winding.
 */
export function mirrorMatrix(plane: Plane, out: Float32Array): Float32Array {
  const a = plane[0];
  const b = plane[1];
  const c = plane[2];
  const d = plane[3];
  // Row-vector maths (p' = p × M): m[i·4 + j] = δij − 2 nᵢ nⱼ, the translation row −2 d n.
  out[0] = 1 - 2 * a * a;
  out[1] = -2 * a * b;
  out[2] = -2 * a * c;
  out[3] = 0;
  out[4] = -2 * b * a;
  out[5] = 1 - 2 * b * b;
  out[6] = -2 * b * c;
  out[7] = 0;
  out[8] = -2 * c * a;
  out[9] = -2 * c * b;
  out[10] = 1 - 2 * c * c;
  out[11] = 0;
  out[12] = -2 * d * a;
  out[13] = -2 * d * b;
  out[14] = -2 * d * c;
  out[15] = 1;
  return out;
}

/**
 * `projection` with its near plane replaced by `viewPlane` (in the camera's view space, its front toward what should
 * draw), so nothing behind the mirror draws and no clip plane is needed (Lengyel 2005). `ndcHalfZ`: the depth range is
 * [0, 1] (WebGPU, `engine.isNDCHalfZRange`) rather than [−1, 1] (WebGL). Writes `out` and returns it; `projection` is
 * left as it was (they may not be the same array).
 */
export function obliqueProjection(projection: ArrayLike<number>, viewPlane: Plane, ndcHalfZ: boolean, out: Float32Array): Float32Array {
  // Column-vector reading of the same array: clip row j is (m[j], m[4+j], m[8+j], m[12+j]).
  // Q = P⁻¹ (sx, sy, 1, 1): the far-plane corner on the clip plane's far side, found by solving P·Q = (sx, sy, 1, 1)
  // with Gaussian elimination in module scratch (no allocation, no matrix inverse, any off-axis projection).
  const sx = viewPlane[0] < 0 ? -1 : 1;
  const sy = viewPlane[1] < 0 ? -1 : 1;
  const g = SOLVE;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) g[r * 5 + c] = projection[c * 4 + r];
  }
  g[4] = sx;
  g[9] = sy;
  g[14] = 1;
  g[19] = 1;
  for (let col = 0; col < 4; col++) {
    let pivot = col;
    let best = Math.abs(g[col * 5 + col]);
    for (let r = col + 1; r < 4; r++) {
      const v = Math.abs(g[r * 5 + col]);
      if (v > best) {
        best = v;
        pivot = r;
      }
    }
    if (best === 0) return copyProjection(projection, out);
    if (pivot !== col) {
      for (let c = col; c < 5; c++) {
        const t = g[col * 5 + c];
        g[col * 5 + c] = g[pivot * 5 + c];
        g[pivot * 5 + c] = t;
      }
    }
    const inv = 1 / g[col * 5 + col];
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const f = g[r * 5 + col] * inv;
      if (f === 0) continue;
      for (let c = col; c < 5; c++) g[r * 5 + c] -= f * g[col * 5 + c];
    }
  }
  const qx = g[4] / g[0];
  const qy = g[9] / g[5 + 1];
  const qz = g[14] / g[10 + 2];
  const qw = g[19] / g[15 + 3];
  const a = viewPlane[0];
  const b = viewPlane[1];
  const c = viewPlane[2];
  const d = viewPlane[3];
  const cq = a * qx + b * qy + c * qz + d * qw;
  const wq = projection[3] * qx + projection[7] * qy + projection[11] * qz + projection[15] * qw;
  // The plane must keep Q's side; otherwise it misses the frustum and the projection stays as it was.
  if (!(cq * wq > 0)) return copyProjection(projection, out);
  // [−1, 1]: z' = s·C − w-row, s = 2 (w·Q) / (C·Q). [0, 1]: z' = s·C, s = (w·Q) / (C·Q).
  const s = (ndcHalfZ ? 1 : 2) * (wq / cq);
  const o = ndcHalfZ ? 0 : 1;
  const m3 = projection[3];
  const m7 = projection[7];
  const m11 = projection[11];
  const m15 = projection[15];
  copyProjection(projection, out);
  out[2] = s * a - o * m3;
  out[6] = s * b - o * m7;
  out[10] = s * c - o * m11;
  out[14] = s * d - o * m15;
  return out;
}

/** Scratch for `obliqueProjectionFor`: the projection read with standard depth. */
const STANDARD = new Float32Array(16);

/**
 * The clip-space depth row of `m` (column-vector reading: m[2], m[6], m[10], m[14]) turned between reversed and standard
 * depth, in place. Both are their own inverse: [0, 1] reversed is `z' = w − z` (near at 1, far at 0); [−1, 1] reversed
 * is `z' = −z` (near at +1, far at −1), as Babylon builds them (`PerspectiveFovLHToRef` with `reverseDepthBufferMode`).
 */
function flipDepthRow(m: Float32Array, ndcHalfZ: boolean): void {
  for (let c = 2; c < 16; c += 4) m[c] = ndcHalfZ ? m[c + 1] - m[c] : -m[c];
}

/**
 * `obliqueProjection` for either depth convention (ADR 0785 §1.2): with `reversed` (`engine.useReverseDepthBuffer`, near
 * at 1) the projection is turned to standard depth, its near plane moved onto `viewPlane`, and turned back, so the
 * mirror is still the near plane (depth 1) and what is behind it clips. Writes `out` and returns it; allocates nothing.
 */
export function obliqueProjectionFor(projection: ArrayLike<number>, viewPlane: Plane, ndcHalfZ: boolean, reversed: boolean, out: Float32Array): Float32Array {
  if (!reversed) return obliqueProjection(projection, viewPlane, ndcHalfZ, out);
  copyProjection(projection, STANDARD);
  flipDepthRow(STANDARD, ndcHalfZ);
  obliqueProjection(STANDARD, viewPlane, ndcHalfZ, out);
  flipDepthRow(out, ndcHalfZ);
  return out;
}

/**
 * Whether a draw whose world bounds are `min`–`max` takes the probe (ADR 0785 §1.3): the box meets the slab (the
 * rectangle, `influenceDepth` either side). The receiver's per-pixel rules are `takesProbeAt`'s.
 */
export function takesProbe(slab: PlanarSlab, min: Vec3, max: Vec3): boolean {
  const m = slab.worldToLocal;
  const cwx = (min[0] + max[0]) * 0.5;
  const cwy = (min[1] + max[1]) * 0.5;
  const cwz = (min[2] + max[2]) * 0.5;
  const s = SAT;
  s[0] = cwx * m[0] + cwy * m[4] + cwz * m[8] + m[12];
  s[1] = cwx * m[1] + cwy * m[5] + cwz * m[9] + m[13];
  s[2] = cwx * m[2] + cwy * m[6] + cwz * m[10] + m[14];
  // The world axes in the slab's space (rows of the rotation part).
  s[3] = m[0];
  s[4] = m[1];
  s[5] = m[2];
  s[6] = m[4];
  s[7] = m[5];
  s[8] = m[6];
  s[9] = m[8];
  s[10] = m[9];
  s[11] = m[10];
  s[12] = (max[0] - min[0]) * 0.5;
  s[13] = (max[1] - min[1]) * 0.5;
  s[14] = (max[2] - min[2]) * 0.5;
  s[15] = slab.halfWidth;
  s[16] = slab.halfHeight;
  s[17] = slab.influenceDepth;
  // Separating-axis test, the 15 axes of two boxes (the slab's are the local axes).
  if (separatedOn(1, 0, 0) || separatedOn(0, 1, 0) || separatedOn(0, 0, 1)) return false;
  for (let k = 0; k < 3; k++) {
    const ax = s[3 + k * 3];
    const ay = s[4 + k * 3];
    const az = s[5 + k * 3];
    if (separatedOn(ax, ay, az)) return false;
    // local X, Y, Z × the box's axis k
    if (separatedOn(0, -az, ay) || separatedOn(az, 0, -ax) || separatedOn(-ay, ax, 0)) return false;
  }
  return true;
}

/**
 * Whether a receiver's pixel reads the planar texture (ADR 0785 §1.3), the shader's rule: its roughness is at most
 * `maxRoughness` and its normal faces the probe's (`normalDotPlane` > 0).
 */
export function takesProbeAt(roughness: number, maxRoughness: number, normalDotPlane: number): boolean {
  return roughness <= maxRoughness && normalDotPlane > 0;
}

/**
 * `k` of `planarMip`: the pixels one metre spans at one metre from the mirrored view's eye, `height / (2 tan(fovY / 2))`.
 * One value per view and frame.
 */
export function planarMipK(viewHeight: number, fovY: number): number {
  return viewHeight / (2 * Math.tan(fovY * 0.5));
}

/**
 * The mip a receiver reads (ADR 0785 §1.3): `log2(1 + roughness² × distanceToPlane × k)`, held to `0…maxMip`.
 * `distanceToPlane` is the reflected point's distance from the mirror, metres.
 */
export function planarMip(roughness: number, distanceToPlane: number, k: number, maxMip: number): number {
  const m = Math.log2(1 + roughness * roughness * (distanceToPlane > 0 ? distanceToPlane : 0) * k);
  return m < 0 ? 0 : m > maxMip ? maxMip : m;
}

/** Mip levels of a `width × height` planar target: down to the level whose shorter side is 4 pixels, at least 1. */
export function planarMipCount(width: number, height: number): number {
  let side = width < height ? width : height;
  let levels = 1;
  while (Math.floor(side / 2) >= 4) {
    side = Math.floor(side / 2);
    levels++;
  }
  return levels;
}

/**
 * Which probes render (ADR 0785 §1.5): those in view and facing the camera, ranked by `screenArea × receiverShare`,
 * largest first, at most `max` (the tier's `planarReflections`). Writes their indices into `out` in rank order and
 * returns how many. Ties keep the candidates' order. Allocates nothing once `out` is long enough.
 */
export function rankProbes(candidates: readonly PlanarCandidate[], max: number, out: number[]): number {
  let count = 0;
  if (max <= 0) return 0;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (!c.inView || !c.facesCamera) continue;
    const key = c.screenArea * c.receiverShare;
    if (count === max) {
      const last = candidates[out[count - 1]];
      if (key <= last.screenArea * last.receiverShare) continue;
      count--;
    }
    // Insert after every probe that ranks at least as high, so ties keep the candidates' order.
    let at = count;
    while (at > 0) {
      const prev = candidates[out[at - 1]];
      if (prev.screenArea * prev.receiverShare >= key) break;
      out[at] = out[at - 1];
      at--;
    }
    out[at] = i;
    count++;
  }
  return count;
}

/**
 * Whether the `everyFrame` probe at `rank` (0 first, from `rankProbes`) renders on frame `frame` (ADR 0785 §1.5): the
 * first `PLANAR_EVERY_FRAME` every frame, the rest every other frame, alternating by rank (odd ranks on odd frames).
 */
export function planarRendersOnFrame(rank: number, frame: number): boolean {
  return rank < PLANAR_EVERY_FRAME || (rank & 1) === (frame & 1);
}

/**
 * The view's target size for a camera rendering at `internalWidth × internalHeight` (ADR 0785 §1.5): `resolution`'s
 * share, or the tier's `planarResolution` for `tier`; each side rounded and at least 1. Writes `out[0..1]`.
 */
export function planarViewSize(internalWidth: number, internalHeight: number, resolution: PlanarResolution, tierScale: number, out: number[]): void {
  const scale = resolution === "tier" ? tierScale : PLANAR_RESOLUTION_SCALE[resolution];
  const w = Math.round(internalWidth * scale);
  const h = Math.round(internalHeight * scale);
  out[0] = w < 1 ? 1 : w;
  out[1] = h < 1 ? 1 : h;
}
