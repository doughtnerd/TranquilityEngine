// BoneAttachments follow their bones (ADR 0370's frame order, step 7; 0372; T17). Each World with an active
// BoneAttachment registers one hook with `World._afterPropagation`: after transform propagation (so the skeleton's
// node is where this frame's root motion and scripts put it), every attachment's node takes
//
//   world = skeleton node's world matrix × the bone's model-space matrix × offset (position, rotation)
//
// where the bone's model-space matrix is this frame's skinning matrix × the bind matrix (model × inverse bind × bind),
// or the rest pose while no Animator animates the skeleton; with bone overrides this frame (`Animator.bone`, T32), the
// overridden matrices, applied first. `follow` picks what it copies: `both` (position and
// rotation), `position` (keeps the node's own rotation) or `rotation` (keeps its position). The World propagates again
// after the hook, so the attachment's children and render sync see the new pose. Attachments are processed in
// activation order; an attachment that follows a bone of a skeleton carried by another attachment reads that one's
// pose of this frame only if it was activated after it.
import type { World } from "../../../../../engine/core/World";
import { Mat4 } from "../../../../../engine/core/math";
import type { GameObject } from "../../../../../engine/core/GameObject";
import { multiply34, toMat4 } from "../../affine";
import type { BoneAttachment } from "../../components/BoneAttachment";
import { HANDLE_INDEX_MASK, MATRIX_FLOATS } from "../../wasm/wire/core";
import { applyBoneOverrides, posedMatrices } from "../bones";
import { skeletonOnNode, type SkeletonRuntime } from "../instances";
import { setWorldPosition, setWorldRotation } from "../ik/worldPose";

interface FollowList {
  readonly attachments: BoneAttachment[];
  readonly remove: () => void;
}

const lists = new WeakMap<World, FollowList>();

/** @internal Starts following (activation). */
export function joinFollowList(a: BoneAttachment): void {
  const world = a.node.world;
  let list = lists.get(world);
  if (!list) {
    const attachments: BoneAttachment[] = [];
    list = { attachments, remove: world._afterPropagation(follow) };
    lists.set(world, list);
  }
  if (!list.attachments.includes(a)) list.attachments.push(a);
}

/** @internal Stops following (deactivation, detach); the World's hook goes with its last attachment. */
export function leaveFollowList(a: BoneAttachment): void {
  const world = a.node.world;
  const list = lists.get(world);
  if (!list) return;
  const i = list.attachments.indexOf(a);
  if (i >= 0) list.attachments.splice(i, 1);
  if (!list.attachments.length) {
    list.remove();
    lists.delete(world);
  }
}

/**
 * The Skeleton an attachment follows: its `skeleton` node's, or the nearest ancestor's. A destroyed `skeleton` node gives
 * none: its entity may already hold another node (entities are reused), whose Skeleton isn't the one named.
 */
function skeletonFor(world: World, a: BoneAttachment): SkeletonRuntime | null {
  if (a.skeleton) return a.skeleton.isValid ? skeletonOnNode(world, a.skeleton) : null;
  for (let n: GameObject | null = a.node.parent; n; n = n.parent) {
    const s = skeletonOnNode(world, n);
    if (s) return s;
  }
  return null;
}

/** @internal Whether an active BoneAttachment of `world` follows a bone of `s` (servers keep evaluating its pose, T33). */
export function isFollowed(world: World, s: SkeletonRuntime): boolean {
  const list = lists.get(world);
  return !!list && list.attachments.some((a) => skeletonFor(world, a) === s);
}

/** @internal The bones of `s` active BoneAttachments of `world` follow, ascending, each once (T70: what a server evaluates). */
export function followedBones(world: World, s: SkeletonRuntime): number[] {
  return followedBonesInto(world, s, []);
}

/** @internal {@link followedBones} into `out` (emptied first) and returned: allocation-free once `out` has held as many. */
export function followedBonesInto(world: World, s: SkeletonRuntime, out: number[]): number[] {
  let n = 0;
  const list = lists.get(world);
  const info = s.info;
  if (list && info) {
    const attachments = list.attachments;
    for (let k = 0; k < attachments.length; k++) {
      const a = attachments[k]!;
      if (skeletonFor(world, a) !== s) continue;
      const bone = info.indexOf(a.bone);
      if (bone < 0) continue;
      // Insert in ascending order, once (a few bones: a linear insertion beats a set).
      let at = 0;
      while (at < n && out[at]! < bone) at++;
      if (at < n && out[at] === bone) continue;
      for (let j = n; j > at; j--) out[j] = out[j - 1]!;
      out[at] = bone;
      n++;
    }
  }
  if (out.length > n) out.length = n;
  return out;
}

const bone34 = new Float32Array(12);
const skelMat = new Float64Array(16);
const boneMat = new Float64Array(16);
const offsetMat = new Float64Array(16);
const worldMat = new Float64Array(16);
const tmp = new Float64Array(16);
const pos = [0, 0, 0];
const rot = [0, 0, 0, 1];
const scl = [1, 1, 1];
const one = [1, 1, 1];
/** The followed rotation, normalised (what `worldRotation` is set to). */
const followed = { x: 0, y: 0, z: 0, w: 1 };

/** Writes the bone's model-space 3×4 (row-major) into `out`; false when the bone isn't known. */
function boneModelMatrix(s: SkeletonRuntime, bone: number, out: Float32Array): boolean {
  const info = s.info;
  if (!info || bone < 0 || bone >= info.bones) return false;
  const rt = s.animator;
  const posed = rt ? posedMatrices(rt) : null;
  if (posed) {
    // This frame's bone overrides (`../bones.ts`, T32).
    multiply34(out, 0, posed, bone * 12, info.bind, bone * 12);
    return true;
  }
  if (rt && rt.instance && rt.evaluated && rt.ns?.open) {
    const core = rt.ns.core;
    const at = core.matrixOffset(rt.instance) + bone * MATRIX_FLOATS;
    multiply34(out, 0, core.views().matrices, at, info.bind, bone * 12);
    return true;
  }
  const rest = info.restModel;
  for (let k = 0, at = bone * 12; k < 12; k++) out[k] = rest[at + k]!;
  return true;
}

const warnedBones = new Set<string>();

function follow(world: World): void {
  const list = lists.get(world);
  if (!list) return;
  applyBoneOverrides(world); // overrides written this frame first, whichever hook was registered first (T32)
  const attachments = list.attachments;
  for (let i = 0; i < attachments.length; i++) {
    const a = attachments[i]!;
    const t = a.node.transform;
    const s = skeletonFor(world, a);
    const skelTransform = s?.component.node.transform;
    if (!t || !s?.info || !skelTransform) continue;
    const index = s.info.indexOf(a.bone);
    if (index < 0) {
      const key = `${s.path}\u0000${a.bone}`;
      if (!warnedBones.has(key)) {
        warnedBones.add(key);
        console.warn(`[myco] ${a.node.name}: BoneAttachment's bone "${a.bone}" isn't in the skeleton "${s.path}".`);
      }
      continue;
    }
    if (!boneModelMatrix(s, index, bone34)) continue;
    toMat4(boneMat, 0, bone34, 0);
    const node = s.component.node;
    Mat4.copy(skelMat, 0, world.worldMatrix(node.entity), node.entity * 16);
    Mat4.multiplyAffine(tmp, 0, skelMat, 0, boneMat, 0);
    const o = a.offsetRotation, p = a.offsetPosition;
    rot[0] = o.x;
    rot[1] = o.y;
    rot[2] = o.z;
    rot[3] = o.w;
    pos[0] = p.x;
    pos[1] = p.y;
    pos[2] = p.z;
    Mat4.compose(offsetMat, 0, pos, 0, rot, 0, one, 0);
    Mat4.multiplyAffine(worldMat, 0, tmp, 0, offsetMat, 0);
    Mat4.decompose(worldMat, 0, pos, 0, rot, 0, scl, 0);
    // `worldPosition` and `worldRotation` set as their setters do, without their objects (per attachment per frame).
    if (a.follow !== "rotation") setWorldPosition(a.node, pos[0]!, pos[1]!, pos[2]!);
    if (a.follow !== "position") {
      // `Quaternion.normalize`'s arithmetic.
      const l = Math.hypot(rot[0]!, rot[1]!, rot[2]!, rot[3]!) || 1;
      followed.x = rot[0]! / l;
      followed.y = rot[1]! / l;
      followed.z = rot[2]! / l;
      followed.w = rot[3]! / l;
      setWorldRotation(a.node, followed);
    }
  }
}
