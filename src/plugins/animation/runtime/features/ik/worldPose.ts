// A node's world rotation read, and its world position and rotation written, without allocating (ADR 0370; the
// per-frame host paths: BoneAttachments' follow, predicted root motion, motion-warp node targets). The numbers are
// `Transform.worldRotation`'s getter and `worldPosition`/`worldRotation` setters' to the bit: the same f32 matrix
// decomposition and inverse, the same arithmetic in the same order, the result into the node's local position and
// rotation. Those accessors make a Vector3 or Quaternion (and the setters' parent case more) on every call; these reuse
// module scratch. A pure library over the World's matrices and the node's Transform.
import { Mat4, Quaternion, type QuatLike } from "../../../../../engine/core/math";
import type { GameObject } from "../../../../../engine/core/GameObject";

/** The decomposition and inverse scratch, typed as `Transform`'s own (f64 position and inverse, f32 rotation and scale), so the numbers carry the same rounding. */
const dp = new Float64Array(3);
const dq = new Float32Array(4);
const ds = new Float32Array(3);
const inv = new Float64Array(16);
const local = new Quaternion();

/**
 * @internal `node`'s world rotation (`Transform.worldRotation`'s numbers) into `out`; returns `out`. Without a Transform
 * the matrix is still the World's (the identity for a node that never had one).
 */
export function worldRotationInto(node: GameObject, out: Quaternion): Quaternion {
  const e = node.entity;
  Mat4.decompose(node.world.worldMatrix64(e), e * 16, dp, 0, dq, 0, ds, 0);
  return out.set(dq[0]!, dq[1]!, dq[2]!, dq[3]!);
}

/** @internal `node.transform.worldPosition = (x, y, z)`, without its objects. Nothing without a Transform. */
export function setWorldPosition(node: GameObject, x: number, y: number, z: number): void {
  const t = node.transform;
  if (!t) return;
  const world = node.world;
  const parent = world.parentEntity(node.entity);
  if (parent < 0) {
    t.position.set(x, y, z);
    return;
  }
  // As the setter: a singular parent leaves the inverse scratch as it was.
  Mat4.invert(inv, 0, world.worldMatrix64(parent), parent * 16);
  t.position.set(inv[0]! * x + inv[4]! * y + inv[8]! * z + inv[12]!, inv[1]! * x + inv[5]! * y + inv[9]! * z + inv[13]!, inv[2]! * x + inv[6]! * y + inv[10]! * z + inv[14]!);
}

/** @internal `node.transform.worldRotation = q`, without its objects. Nothing without a Transform. */
export function setWorldRotation(node: GameObject, q: QuatLike): void {
  const t = node.transform;
  if (!t) return;
  const world = node.world;
  const parent = world.parentEntity(node.entity);
  if (parent < 0) {
    t.rotation.copy(q);
    return;
  }
  // local = inverse(parent) * world (a parent without a Transform has its own parent's world matrix).
  Mat4.decompose(world.worldMatrix64(parent), parent * 16, dp, 0, dq, 0, ds, 0);
  t.rotation.copy(local.set(-dq[0]!, -dq[1]!, -dq[2]!, dq[3]!).multiply(q).normalize());
}
