// Bone reads and overrides from code (ADR 0372; T32): `Animator.bone(name)` returns a handle over this frame's local
// pose (relative to the parent bone). Writes override it for one frame, like Unity's LateUpdate bone writes:
//
// - **When:** a write is held until the frame's transform propagation is done, then applied in a post-propagation hook
//   (`World._afterPropagation`, D100), so writes from `lateUpdate()` (which runs after frame animation, D92), from
//   `update()` and from systems all land this frame. BoneAttachments follow in the same hook list: their follow pass
//   applies pending overrides first (`attachments/follow.ts` calls `applyBoneOverrides`), whichever hook was registered
//   first, so attachments see the overridden pose. The hook stays registered while code keeps writing and goes after a
//   frame with nothing written, so an override kept every frame costs no hook, and no objects, per frame.
// - **Where:** on the host, not in the core. The core's matrix row is its output and may be reused as-is next frame
//   (T82r skips rewriting an unchanged pose), so an override written there would outlive its frame. Instead the host
//   recomputes the overridden bones and their descendants (each keeping its evaluated local transform) from the row
//   into an override copy of the skinning matrices (model × inverse bind, D10), which `skinningMatrices` (render sync,
//   T16) and BoneAttachments read for the rest of the frame. The next `animation.Apply` drops the copy
//   (`clearBoneOverrides`), so a script writes again every frame to keep an override.
// - A handle on a bone the skeleton doesn't have, or on an Animator without a Skeleton, reads the identity and ignores
//   writes, with one warning.
import { Mat4, Quaternion, Vector3 } from "../../../../engine/core/math";
import type { World } from "../../../../engine/core/World";
import { compose34, invert34, multiply34, toMat4 } from "../affine";
import type { Animator } from "../components/Animator";
import type { AnimationFrame } from "../stages/frame";
import type { AnimatorBone } from "../types";
import { MATRIX_FLOATS } from "../wasm/wire/core";
import { animatorRuntime, animatorListOf, matricesChanged, type AnimatorRuntime } from "./instances";
import { onceWarner } from "../../../../engine/core/onceWarnings";

/** Which parts of an `Override` were written this frame (0: none: not pending). */
const P = 1, R = 2, S = 4;

/**
 * One bone's override slot: the parts written this frame (`mask`) and their numbers (`v`: position xyz, rotation xyzw,
 * scale xyz). Made the first time code writes the bone and reused every frame after: a script that keeps an override
 * writes it each frame.
 */
interface Override {
  mask: number;
  readonly v: Float64Array;
}

interface BoneState {
  /** Override slots by bone index; the ones with a `mask` wait for this frame's post-propagation hook. */
  readonly overrides: Map<number, Override>;
  /** How many slots have a `mask`. */
  pending: number;
  /** The overridden skinning matrices for the rest of the frame (bones × 12), or null. */
  posed: Float32Array | null;
  /** The buffer `posed` points at while set (kept between frames). */
  posedBuffer: Float32Array | null;
}

const states = new WeakMap<AnimatorRuntime, BoneState>();
/** Per World: the Animators with pending overrides, and the hook applying them (kept while overrides keep coming). */
const pendingWorlds = new WeakMap<World, { readonly animators: AnimatorRuntime[]; remove: (() => void) | null; applied: boolean }>();

const warnOnce = onceWarner();

function stateOf(rt: AnimatorRuntime): BoneState {
  let s = states.get(rt);
  if (!s) states.set(rt, (s = { overrides: new Map(), pending: 0, posed: null, posedBuffer: null }));
  return s;
}

/** @internal The overridden skinning matrices of `rt` this frame (bones × 12 floats), or null when nothing is overridden. */
export function posedMatrices(rt: AnimatorRuntime): Float32Array | null {
  return states.get(rt)?.posed ?? null;
}

// ------------------------------------------------------------------------------------------------ reading the pose

const m4 = new Float64Array(16);
const a34 = new Float64Array(12);
const b34 = new Float64Array(12);
const inv34 = new Float64Array(12);

/** Bone `b`'s model-space 3×4 into `out` at `o`: the override copy, else the evaluated row, else the rest pose. */
function modelOf(rt: AnimatorRuntime, b: number, out: Float64Array, o: number): void {
  const info = rt.skeleton!.info!;
  const posed = states.get(rt)?.posed;
  if (posed) return multiply34(out, o, posed, b * 12, info.bind, b * 12);
  if (rt.evaluated && rt.instance && rt.ns?.open) {
    const core = rt.ns.core;
    return multiply34(out, o, core.views().matrices, core.matrixOffset(rt.instance) + b * MATRIX_FLOATS, info.bind, b * 12);
  }
  for (let k = 0; k < 12; k++) out[o + k] = info.restModel[b * 12 + k]!;
}

/** Bone `b`'s local 3×4 (relative to its parent) into `out`, from `model` (bones × 12, model space). */
function localFrom(parents: Int32Array, model: Float64Array, b: number, out: Float64Array): void {
  const p = parents[b]!;
  if (p < 0 || !invert34(inv34, 0, model, p * 12)) {
    for (let k = 0; k < 12; k++) out[k] = model[b * 12 + k]!;
    return;
  }
  multiply34(out, 0, inv34, 0, model, b * 12);
}

const tp = [0, 0, 0];
const tq = [0, 0, 0, 1];
const ts = [1, 1, 1];

/** Bone `b`'s evaluated local transform (without this frame's pending writes) into `tp`, `tq`, `ts`. */
function readLocal(rt: AnimatorRuntime, b: number): void {
  const parents = rt.skeleton!.info!.parents;
  const p = parents[b]!;
  modelOf(rt, b, a34, 0);
  if (p >= 0) {
    modelOf(rt, p, b34, 0);
    if (invert34(inv34, 0, b34, 0)) {
      multiply34(b34, 0, inv34, 0, a34, 0);
      a34.set(b34);
    }
  }
  toMat4(m4, 0, a34, 0);
  Mat4.decompose(m4, 0, tp, 0, tq, 0, ts, 0);
}

// ------------------------------------------------------------------------------------------------ handles

/** `BoneHandle.target`'s answer (reused: read at once). */
let targetRt: AnimatorRuntime | null = null;
let targetBone = -1;
/** `BoneHandle.read`'s answer: position xyz, rotation xyzw, scale xyz (reused: read at once). */
const parts = new Float64Array(10);
/** A written vector or quaternion as numbers (`readVec`). */
const written = new Float64Array(4);

class BoneHandle implements AnimatorBone {
  constructor(
    private readonly animator: Animator,
    readonly name: string,
  ) {}

  /** Sets `targetRt` and `targetBone`; false (one warning) when there is no such bone. */
  private target(): boolean {
    const rt = animatorRuntime(this.animator);
    const info = rt?.skeleton?.info;
    if (!rt || !info) {
      if (rt?.instance) warnOnce(`noskel:${this.animator.node.name}`, `[myco] ${this.animator.node.name}: Animator.bone("${this.name}"): the Animator animates no Skeleton, so it has no bones.`);
      return false;
    }
    const b = info.indexOf(this.name);
    if (b < 0) {
      warnOnce(`bone:${rt.skeleton!.path}:${this.name}`, `[myco] ${this.animator.node.name}: Animator.bone(): the skeleton "${rt.skeleton!.path}" has no bone "${this.name}".`);
      return false;
    }
    targetRt = rt;
    targetBone = b;
    return true;
  }

  /** This frame's local pose, with the writes waiting, into `parts`; false when there is no such bone. */
  private read(): boolean {
    if (!this.target()) return false;
    const rt = targetRt!, b = targetBone;
    readLocal(rt, b);
    const o = states.get(rt)?.overrides.get(b);
    const m = o ? o.mask : 0;
    for (let k = 0; k < 3; k++) parts[k] = m & P ? o!.v[k]! : tp[k]!;
    for (let k = 0; k < 4; k++) parts[3 + k] = m & R ? o!.v[3 + k]! : tq[k]!;
    for (let k = 0; k < 3; k++) parts[7 + k] = m & S ? o!.v[7 + k]! : ts[k]!;
    return true;
  }

  /** Writes part `bit` (`P`, `R` or `S`) from `written`; ignored unless every number is finite. */
  private write(bit: number): void {
    if (!this.target()) return;
    const rt = targetRt!, b = targetBone;
    const n = bit === R ? 4 : 3, at = bit === P ? 0 : bit === R ? 3 : 7;
    for (let k = 0; k < n; k++) if (!Number.isFinite(written[k]!)) return;
    const s = stateOf(rt);
    let o = s.overrides.get(b);
    if (!o) s.overrides.set(b, (o = { mask: 0, v: new Float64Array(10) }));
    if (!o.mask) s.pending++;
    o.mask |= bit;
    for (let k = 0; k < n; k++) o.v[at + k] = written[k]!;
    schedule(rt);
  }

  get localPosition(): Vector3 {
    return this.read() ? new Vector3(parts[0]!, parts[1]!, parts[2]!) : new Vector3(0, 0, 0);
  }
  set localPosition(v: Vector3) {
    readVec(v, 3);
    this.write(P);
  }
  get localRotation(): Quaternion {
    return this.read() ? new Quaternion(parts[3]!, parts[4]!, parts[5]!, parts[6]!) : new Quaternion(0, 0, 0, 1);
  }
  set localRotation(v: Quaternion) {
    readVec(v, 4);
    const len = Math.hypot(written[0]!, written[1]!, written[2]!, written[3]!);
    if (!(len > 0)) return;
    for (let k = 0; k < 4; k++) written[k] = written[k]! / len;
    this.write(R);
  }
  get localScale(): Vector3 {
    return this.read() ? new Vector3(parts[7]!, parts[8]!, parts[9]!) : new Vector3(1, 1, 1);
  }
  set localScale(v: Vector3) {
    readVec(v, 3);
    this.write(S);
  }
}

/**
 * A vector or quaternion (or a number array) as `n` numbers into `written` (no arrays made: a script that keeps an
 * override writes it every frame). What isn't a number reads NaN, so the write is ignored: a non-object, or an array
 * shorter than `n`.
 */
function readVec(v: unknown, n: 3 | 4): void {
  if (Array.isArray(v)) {
    for (let k = 0; k < n; k++) written[k] = k < v.length ? Number(v[k]) : Number.NaN;
    return;
  }
  const o = v as { x?: unknown; y?: unknown; z?: unknown; w?: unknown } | null;
  if (!o || typeof o !== "object") {
    written.fill(Number.NaN);
    return;
  }
  written[0] = Number(o.x);
  written[1] = Number(o.y);
  written[2] = Number(o.z);
  if (n === 4) written[3] = Number(o.w);
}

const handles = new WeakMap<Animator, Map<string, BoneHandle>>();

/** @internal `Animator.bone`. */
export function bone(animator: Animator, name: string): AnimatorBone {
  let m = handles.get(animator);
  if (!m) handles.set(animator, (m = new Map()));
  let h = m.get(name);
  if (!h) m.set(name, (h = new BoneHandle(animator, name)));
  return h;
}

// ------------------------------------------------------------------------------------------------ applying

/**
 * Registers the World's post-propagation hook for `rt`'s pending overrides. The hook stays while code keeps writing
 * (each frame, to keep an override) and goes after the first frame with nothing to apply (`boneHook`), so a kept
 * override doesn't register (and allocate) a hook every frame.
 */
function schedule(rt: AnimatorRuntime): void {
  let w = pendingWorlds.get(rt.world);
  if (!w) pendingWorlds.set(rt.world, (w = { animators: [], remove: null, applied: false }));
  if (!w.animators.includes(rt)) w.animators.push(rt);
  w.remove ??= rt.world._afterPropagation(boneHook);
}

/** The World's hook: applies what's pending; with nothing applied this frame (by it or the attachments' pass), it goes. */
function boneHook(world: World): void {
  const w = pendingWorlds.get(world);
  if (!w) return;
  if (w.animators.length || w.applied) {
    applyBoneOverrides(world);
    w.applied = false;
    return;
  }
  w.remove?.();
  w.remove = null;
}

const oldModel: { a: Float64Array } = { a: new Float64Array(0) };
const newModel: { a: Float64Array } = { a: new Float64Array(0) };
/** Which bones `applyTo` recomputed (grown with the largest skeleton). */
const changedBones: { a: Uint8Array } = { a: new Uint8Array(0) };
const local34 = new Float64Array(12);
const trs = new Float64Array(10);

const clearMask = (o: Override): void => {
  o.mask = 0;
};

function clearPending(s: BoneState): void {
  if (!s.pending) return;
  s.overrides.forEach(clearMask);
  s.pending = 0;
}

function applyTo(rt: AnimatorRuntime, s: BoneState): void {
  const info = rt.skeleton?.info;
  if (!info || !s.pending) {
    clearPending(s);
    return;
  }
  const n = info.bones;
  if (oldModel.a.length < n * 12) {
    oldModel.a = new Float64Array(n * 12);
    newModel.a = new Float64Array(n * 12);
    changedBones.a = new Uint8Array(n);
  }
  const before = oldModel.a, after = newModel.a;
  for (let b = 0; b < n; b++) modelOf(rt, b, before, b * 12);
  const posed = s.posedBuffer && s.posedBuffer.length === n * 12 ? s.posedBuffer : (s.posedBuffer = new Float32Array(n * 12));
  const changed = changedBones.a;
  changed.fill(0, 0, n);
  for (let b = 0; b < n; b++) {
    const p = info.parents[b]!;
    const o = s.overrides.get(b);
    const m = o ? o.mask : 0;
    if (!m && (p < 0 || !changed[p])) {
      for (let k = 0; k < 12; k++) after[b * 12 + k] = before[b * 12 + k]!;
    } else {
      localFrom(info.parents, before, b, local34);
      if (m) {
        toMat4(m4, 0, local34, 0);
        Mat4.decompose(m4, 0, tp, 0, tq, 0, ts, 0);
        const v = o!.v;
        for (let k = 0; k < 3; k++) trs[k] = m & P ? v[k]! : tp[k]!;
        for (let k = 0; k < 4; k++) trs[3 + k] = m & R ? v[3 + k]! : tq[k]!;
        for (let k = 0; k < 3; k++) trs[7 + k] = m & S ? v[7 + k]! : ts[k]!;
        compose34(local34, 0, trs, 0, 3, 7);
      }
      if (p < 0) for (let k = 0; k < 12; k++) after[b * 12 + k] = local34[k]!;
      else multiply34(after, b * 12, after, p * 12, local34, 0);
      changed[b] = 1;
    }
    multiply34(posed, b * 12, after, b * 12, info.inverseBind, b * 12);
  }
  s.posed = posed;
  clearPending(s);
  matricesChanged(rt);
}

/**
 * @internal Applies the overrides written this frame in `world` (its post-propagation hook; BoneAttachments' follow
 * pass calls it first too). Idempotent within a frame: what it applied is no longer pending.
 */
export function applyBoneOverrides(world: World): void {
  const w = pendingWorlds.get(world);
  if (!w || !w.animators.length) return;
  const list = w.animators;
  for (let i = 0; i < list.length; i++) {
    const rt = list[i]!;
    const s = states.get(rt);
    if (s && !rt.detached) applyTo(rt, s);
  }
  list.length = 0;
  w.applied = true;
}
/** @internal `animation.Apply`: last frame's overrides end; the core's fresh pose shows until code overrides again. */
export function clearBoneOverrides(frame: AnimationFrame): void {
  const animatorList = animatorListOf(frame.world);
  for (let ai = 0; ai < animatorList.length; ai++) {
    const rt = animatorList[ai]!;
    if (rt.detached) continue;
    if ((rt.animator.updateMode === "fixed") !== frame.fixed) continue;
    const s = states.get(rt);
    if (s?.posed) {
      s.posed = null;
      matricesChanged(rt);
    }
  }
}
