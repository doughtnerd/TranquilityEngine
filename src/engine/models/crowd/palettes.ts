/**
 * Crowd bakes (ADR 0786 §4.2, T10): clip palettes and the reduced skeleton of the far skinned tier.
 *
 * - **Clip palettes** (`<model>.crowdclips`): each clip sampled at `rate` Hz (30 by default); per frame, per bone, the
 *   row-major 3 × 4 matrix *model × inverse bind*, exactly the rows `mycoSkin` reads (`PALETTE_FLOATS = 12`). Frames run
 *   from 0 to the clip's duration inclusive, so the GPU interpolates linearly between baked frames and a loop's last
 *   frame meets its first. Root motion is removed: the root bone's horizontal travel over the clip is taken out as a
 *   straight line (the whole pose shifted back by it each frame) and recorded as the clip's speed in metres a second;
 *   the simulation moves the agent, the clip plays in place.
 * - **Poses** come through a `PoseSampler` port: the editor's bake drives the animation core (0370) through it; tests
 *   use an analytic sampler. A pose is local TRS per bone (10 floats: translation xyz, rotation quaternion xyzw, scale
 *   xyz), parents before children.
 * - **Reduced skeleton** (16–24 bones: hips, spine, head and limbs): `reduceSkeleton` keeps the bones whose Humanoid
 *   role is in `REDUCED_ROLES` (or, without roles, the shallowest bones) and maps every other bone to its nearest kept
 *   ancestor; `remapWeights` folds a mesh's influences onto the kept bones and renormalises.
 *
 * Pure, allocation at bake time only. Internal: not public API.
 */
import type { ImportedSkeleton } from "../../animation/import/skeleton";

/** Floats per bone per frame (row-major 3 × 4; matches `skinKernel.ts` `PALETTE_FLOATS`). */
export const CROWD_PALETTE_FLOATS = 12;
/** Floats per bone of a sampled local pose: translation xyz, rotation xyzw, scale xyz. */
export const POSE_FLOATS = 10;
/** The default bake rate in frames a second. */
export const CROWD_BAKE_RATE = 30;
/** The most bones a reduced skeleton keeps. */
export const MAX_REDUCED_BONES = 24;

/** The Humanoid roles a reduced skeleton keeps, in priority order (the first `MAX_REDUCED_BONES` found). */
export const REDUCED_ROLES: readonly string[] = Object.freeze([
  "Hips", "Spine", "Chest", "Head",
  "LeftUpperLeg", "LeftLowerLeg", "LeftFoot", "RightUpperLeg", "RightLowerLeg", "RightFoot",
  "LeftUpperArm", "LeftLowerArm", "LeftHand", "RightUpperArm", "RightLowerArm", "RightHand",
  "Neck", "UpperChest", "LeftShoulder", "RightShoulder", "LeftToes", "RightToes", "Root",
]);

/** The port a bake samples poses through (the animation core in the editor). */
export interface PoseSampler {
  /** The clip's length in seconds. */
  duration(clip: string): number;
  /** Write the skeleton's local pose at `time` into `out` (`POSE_FLOATS` per bone, the skeleton's bone order). */
  sample(clip: string, time: number, out: Float32Array): void;
}

/** One baked clip. */
export interface BakedClip {
  readonly name: string;
  /** Frames, from time 0 to `duration` inclusive. */
  readonly frames: number;
  /** The clip's first bone row in `rows` (frame `f`, bone `b` is row `firstRow + f * bones + b`). */
  readonly firstRow: number;
  readonly duration: number;
  /** In-place root speed in metres a second (the removed root travel over the duration). */
  readonly speed: number;
}

/** A skeleton's clip palettes. */
export interface ClipPalettes {
  readonly rate: number;
  readonly bones: number;
  readonly clips: readonly BakedClip[];
  /** `CROWD_PALETTE_FLOATS` per row. */
  readonly rows: Float32Array;
}

/** Options for `bakeClipPalettes`. */
export interface PaletteBakeOptions {
  /** Frames a second (default `CROWD_BAKE_RATE`). */
  readonly rate?: number;
  /** The bone whose horizontal travel is removed (default: the first root, `parent === -1`). */
  readonly rootBone?: number;
}

/** The parts of a skeleton a bake reads. */
export type PaletteSkeleton = Pick<ImportedSkeleton, "bones" | "inverseBinds">;

/** Bake every clip's palettes (see the module comment). */
export function bakeClipPalettes(skeleton: PaletteSkeleton, sampler: PoseSampler, clips: readonly string[], options: PaletteBakeOptions = {}): ClipPalettes {
  const rate = options.rate ?? CROWD_BAKE_RATE;
  if (!(rate > 0)) throw new Error(`crowd bake: rate must be positive (got ${rate})`);
  const bones = skeleton.bones.length;
  if (skeleton.inverseBinds.length < bones * CROWD_PALETTE_FLOATS) throw new Error("crowd bake: inverseBinds has fewer than 12 floats a bone");
  const root = options.rootBone ?? Math.max(0, skeleton.bones.findIndex((b) => b.parent < 0));
  if (root < 0 || root >= bones) throw new Error(`crowd bake: root bone ${root} out of range`);
  const parents = Int32Array.from(skeleton.bones, (b) => b.parent);
  for (let b = 0; b < bones; b++) if (parents[b] >= b) throw new Error(`crowd bake: bone ${b}'s parent must come before it`);

  const plans = clips.map((name) => {
    const duration = sampler.duration(name);
    if (!(duration >= 0)) throw new Error(`crowd bake: clip "${name}" has no duration`);
    return { name, duration, frames: Math.ceil(duration * rate - 1e-6) + 1 };
  });
  const totalRows = plans.reduce((n, p) => n + p.frames * bones, 0);
  const rows = new Float32Array(totalRows * CROWD_PALETTE_FLOATS);
  const pose = new Float32Array(bones * POSE_FLOATS);
  const model = new Float64Array(bones * 12);
  const out: BakedClip[] = [];
  let firstRow = 0;
  for (const p of plans) {
    // The root's model-space start and end positions give the straight-line travel to remove.
    sampler.sample(p.name, 0, pose);
    modelMatrices(parents, pose, model);
    const sx = model[root * 12 + 3], sz = model[root * 12 + 11];
    sampler.sample(p.name, p.duration, pose);
    modelMatrices(parents, pose, model);
    const dx = model[root * 12 + 3] - sx, dz = model[root * 12 + 11] - sz;
    const speed = p.duration > 0 ? Math.sqrt(dx * dx + dz * dz) / p.duration : 0;
    for (let f = 0; f < p.frames; f++) {
      const t = Math.min(f / rate, p.duration);
      sampler.sample(p.name, t, pose);
      modelMatrices(parents, pose, model);
      const k = p.duration > 0 ? t / p.duration : 0;
      const ox = dx * k, oz = dz * k;
      for (let b = 0; b < bones; b++) {
        const m = b * 12;
        model[m + 3] -= ox;
        model[m + 11] -= oz;
        multiply3x4(model, m, skeleton.inverseBinds, b * 12, rows, (firstRow + f * bones + b) * 12);
      }
    }
    out.push({ name: p.name, frames: p.frames, firstRow, duration: p.duration, speed });
    firstRow += p.frames * bones;
  }
  return { rate, bones, clips: out, rows };
}

/** Local TRS poses to model-space row-major 3 × 4 matrices (parents before children). */
function modelMatrices(parents: Int32Array, pose: Float32Array, out: Float64Array): void {
  for (let b = 0; b < parents.length; b++) {
    const p = b * POSE_FLOATS;
    const tx = pose[p], ty = pose[p + 1], tz = pose[p + 2];
    const x = pose[p + 3], y = pose[p + 4], z = pose[p + 5], w = pose[p + 6];
    const sx = pose[p + 7], sy = pose[p + 8], sz = pose[p + 9];
    // Rotation matrix of the unit quaternion, columns scaled.
    const m = b * 12;
    out[m] = (1 - 2 * (y * y + z * z)) * sx; out[m + 1] = 2 * (x * y - z * w) * sy; out[m + 2] = 2 * (x * z + y * w) * sz; out[m + 3] = tx;
    out[m + 4] = 2 * (x * y + z * w) * sx; out[m + 5] = (1 - 2 * (x * x + z * z)) * sy; out[m + 6] = 2 * (y * z - x * w) * sz; out[m + 7] = ty;
    out[m + 8] = 2 * (x * z - y * w) * sx; out[m + 9] = 2 * (y * z + x * w) * sy; out[m + 10] = (1 - 2 * (x * x + y * y)) * sz; out[m + 11] = tz;
    const parent = parents[b];
    if (parent >= 0) multiply3x4(out, parent * 12, out, m, out, m);
  }
}

/** `out = a × b` for row-major 3 × 4 affine matrices; `out` may alias `b`. */
function multiply3x4(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, out: Float64Array | Float32Array, oo: number): void {
  const b0 = b[bo], b1 = b[bo + 1], b2 = b[bo + 2], b3 = b[bo + 3];
  const b4 = b[bo + 4], b5 = b[bo + 5], b6 = b[bo + 6], b7 = b[bo + 7];
  const b8 = b[bo + 8], b9 = b[bo + 9], b10 = b[bo + 10], b11 = b[bo + 11];
  for (let r = 0; r < 3; r++) {
    const a0 = a[ao + r * 4], a1 = a[ao + r * 4 + 1], a2 = a[ao + r * 4 + 2], a3 = a[ao + r * 4 + 3];
    out[oo + r * 4] = a0 * b0 + a1 * b4 + a2 * b8;
    out[oo + r * 4 + 1] = a0 * b1 + a1 * b5 + a2 * b9;
    out[oo + r * 4 + 2] = a0 * b2 + a1 * b6 + a2 * b10;
    out[oo + r * 4 + 3] = a0 * b3 + a1 * b7 + a2 * b11 + a3;
  }
}

/** A reduced skeleton: the kept bones and where every original bone maps. */
export interface ReducedSkeleton {
  /** Original bone indices kept, in original order (parents before children). */
  readonly kept: Int32Array;
  /** Per original bone, its index in `kept` (itself, or its nearest kept ancestor; a bone above every kept bone maps to 0). */
  readonly map: Int32Array;
  /** Per kept bone, its parent's index in `kept`, or -1. */
  readonly parents: Int32Array;
}

/** The parts of a skeleton `reduceSkeleton` reads. */
export type ReducibleSkeleton = Pick<ImportedSkeleton, "bones" | "roles">;

/** Choose the far tier's bones (see the module comment). */
export function reduceSkeleton(skeleton: ReducibleSkeleton, maxBones = MAX_REDUCED_BONES): ReducedSkeleton {
  const n = skeleton.bones.length;
  for (let b = 0; b < n; b++) if (skeleton.bones[b].parent >= b) throw new Error(`crowd bake: bone ${b}'s parent must come before it`);
  const keep = new Uint8Array(n);
  let count = 0;
  for (const role of REDUCED_ROLES) {
    if (count >= maxBones) break;
    const b = skeleton.roles.indexOf(role);
    if (b >= 0 && !keep[b]) { keep[b] = 1; count++; }
  }
  if (count === 0) {
    // No roles: the shallowest bones, breadth first (depth, then index).
    const depth = new Int32Array(n);
    for (let b = 0; b < n; b++) { const p = skeleton.bones[b].parent; depth[b] = p >= 0 ? depth[p] + 1 : 0; }
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => depth[a] - depth[b] || a - b);
    for (let i = 0; i < Math.min(maxBones, n); i++) keep[order[i]] = 1;
  }
  const kept = Int32Array.from({ length: n }, (_, i) => i).filter((i) => keep[i] === 1);
  const slot = new Int32Array(n).fill(-1);
  kept.forEach((b, i) => { slot[b] = i; });
  const map = new Int32Array(n);
  for (let b = 0; b < n; b++) {
    let a = b;
    while (a >= 0 && slot[a] < 0) a = skeleton.bones[a].parent;
    map[b] = a >= 0 ? slot[a] : 0;
  }
  const parents = new Int32Array(kept.length);
  for (let i = 0; i < kept.length; i++) {
    let a = skeleton.bones[kept[i]].parent;
    while (a >= 0 && slot[a] < 0) a = skeleton.bones[a].parent;
    parents[i] = a >= 0 ? slot[a] : -1;
  }
  return { kept, map, parents };
}

/**
 * Fold a mesh's skin influences onto a reduced skeleton: each joint is replaced by its mapped bone, influences on the
 * same bone are summed, the largest `influences` are kept (heaviest first) and renormalised. `joints` and `weights`
 * hold `influences` entries a vertex; returns new arrays of the same shape.
 */
export function remapWeights(joints: Uint16Array | Uint32Array, weights: Float32Array, influences: number, reduced: ReducedSkeleton): { joints: Uint16Array; weights: Float32Array } {
  if (joints.length !== weights.length || joints.length % influences !== 0) throw new Error("crowd bake: joints and weights must hold `influences` entries a vertex");
  const vertices = joints.length / influences;
  const outJ = new Uint16Array(joints.length);
  const outW = new Float32Array(weights.length);
  const j = new Int32Array(influences);
  const w = new Float64Array(influences);
  for (let v = 0; v < vertices; v++) {
    let used = 0;
    for (let k = 0; k < influences; k++) {
      const weight = weights[v * influences + k];
      if (!(weight > 0)) continue;
      const bone = reduced.map[joints[v * influences + k]];
      let s = 0;
      while (s < used && j[s] !== bone) s++;
      if (s === used) { j[s] = bone; w[s] = 0; used++; }
      w[s] += weight;
    }
    // Heaviest first (insertion sort; at most 8 entries).
    for (let a = 1; a < used; a++) {
      const jj = j[a], ww = w[a];
      let b = a - 1;
      while (b >= 0 && w[b] < ww) { j[b + 1] = j[b]; w[b + 1] = w[b]; b--; }
      j[b + 1] = jj; w[b + 1] = ww;
    }
    let sum = 0;
    for (let s = 0; s < used; s++) sum += w[s];
    for (let s = 0; s < used; s++) {
      outJ[v * influences + s] = j[s];
      outW[v * influences + s] = w[s] / sum;
    }
  }
  return { joints: outJ, weights: outW };
}
