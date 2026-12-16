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

/** A new, empty view to fill (one per tier slot, made once). */
export function createPlanarView(): PlanarView {
  return { probe: -1, width: 0, height: 0, samples: 1, mips: 1, view: new Float32Array(16), projection: new Float32Array(16), plane: [0, 0, 1, 0], far: 0, cullingMask: 0, flipWinding: true };
}

/**
 * The reflection in `plane` (unit normal, world space) as a matrix: `p' = p − 2 (n·p + d) n`. Writes `out` and returns
 * it. Its determinant is −1, which is why the mirrored view flips the winding.
 */
export function mirrorMatrix(plane: Plane, out: Float32Array): Float32Array {
  throw new Error("mirrorMatrix: not built (ADR 0785 T1)");
}

/**
 * `projection` with its near plane replaced by `viewPlane` (in the camera's view space, its front toward what should
 * draw), so nothing behind the mirror draws and no clip plane is needed (Lengyel 2005). `ndcHalfZ`: the depth range is
 * [0, 1] (WebGPU, `engine.isNDCHalfZRange`) rather than [−1, 1] (WebGL). Writes `out` and returns it; `projection` is
 * left as it was (they may not be the same array).
 */
export function obliqueProjection(projection: ArrayLike<number>, viewPlane: Plane, ndcHalfZ: boolean, out: Float32Array): Float32Array {
  throw new Error("obliqueProjection: not built (ADR 0785 T1)");
}

/**
 * Whether a draw whose world bounds are `min`–`max` takes the probe (ADR 0785 §1.3): the box meets the slab (the
 * rectangle, `influenceDepth` either side). The receiver's per-pixel rules are `takesProbeAt`'s.
 */
export function takesProbe(slab: PlanarSlab, min: Vec3, max: Vec3): boolean {
  throw new Error("takesProbe: not built (ADR 0785 T1)");
}

/**
 * Whether a receiver's pixel reads the planar texture (ADR 0785 §1.3), the shader's rule: its roughness is at most
 * `maxRoughness` and its normal faces the probe's (`normalDotPlane` > 0).
 */
export function takesProbeAt(roughness: number, maxRoughness: number, normalDotPlane: number): boolean {
  throw new Error("takesProbeAt: not built (ADR 0785 T1)");
}

/**
 * `k` of `planarMip`: the pixels one metre spans at one metre from the mirrored view's eye, `height / (2 tan(fovY / 2))`.
 * One value per view and frame.
 */
export function planarMipK(viewHeight: number, fovY: number): number {
  throw new Error("planarMipK: not built (ADR 0785 T1)");
}

/**
 * The mip a receiver reads (ADR 0785 §1.3): `log2(1 + roughness² × distanceToPlane × k)`, held to `0…maxMip`.
 * `distanceToPlane` is the reflected point's distance from the mirror, metres.
 */
export function planarMip(roughness: number, distanceToPlane: number, k: number, maxMip: number): number {
  throw new Error("planarMip: not built (ADR 0785 T1)");
}

/** Mip levels of a `width × height` planar target: down to the level whose shorter side is 4 pixels, at least 1. */
export function planarMipCount(width: number, height: number): number {
  throw new Error("planarMipCount: not built (ADR 0785 T1)");
}

/**
 * Which probes render (ADR 0785 §1.5): those in view and facing the camera, ranked by `screenArea × receiverShare`,
 * largest first, at most `max` (the tier's `planarReflections`). Writes their indices into `out` in rank order and
 * returns how many. Ties keep the candidates' order. Allocates nothing once `out` is long enough.
 */
export function rankProbes(candidates: readonly PlanarCandidate[], max: number, out: number[]): number {
  throw new Error("rankProbes: not built (ADR 0785 T1)");
}

/**
 * Whether the `everyFrame` probe at `rank` (0 first, from `rankProbes`) renders on frame `frame` (ADR 0785 §1.5): the
 * first `PLANAR_EVERY_FRAME` every frame, the rest every other frame, alternating by rank (odd ranks on odd frames).
 */
export function planarRendersOnFrame(rank: number, frame: number): boolean {
  throw new Error("planarRendersOnFrame: not built (ADR 0785 T1)");
}

/**
 * The view's target size for a camera rendering at `internalWidth × internalHeight` (ADR 0785 §1.5): `resolution`'s
 * share, or the tier's `planarResolution` for `tier`; each side rounded and at least 1. Writes `out[0..1]`.
 */
export function planarViewSize(internalWidth: number, internalHeight: number, resolution: PlanarResolution, tierScale: number, out: number[]): void {
  throw new Error("planarViewSize: not built (ADR 0785 T1)");
}
