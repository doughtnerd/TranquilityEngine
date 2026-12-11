// Root motion into the scene (ADR 0370, 0372; T17). The core reports each instance's root delta per step in the
// character's frame at the step's start (D35): a translation and a turn about +Y. Every mode pushes it to the
// `RootMotion` buffer; then, by `Animator.rootMotion`:
//
// - `none`: nothing more (the clip's root movement stays in the pose, as Unity's `applyRootMotion = false`);
// - `transform`: the Animator's node moves by the delta, turned into world space by its world scale and rotation
//   (`rootDeltaToWorld`: a character scaled 2× covers twice the ground per stride, as its scaled pose does, so its
//   feet don't slide; ADR 0638);
// - `characterController` (physics on): `CharacterController.move` with that world delta (it slides and stops at
//   obstacles), and the turn on the Transform;
// - `rigidBody` (physics on): a kinematic body's Transform moves (the physics push turns that into a velocity-aware
//   kinematic move before the step); a dynamic body gets the delta as its planar velocity (keeping its vertical speed,
//   so gravity still acts) and the turn as its angular velocity about +Y.
//
// Without the physics plugin, the last two warn once and do nothing beyond the buffer. They belong in fixed mode (the
// move lands before the physics push); in normal mode they still apply, a frame's motion at a time.
import { getComponentClass } from "../../../../../engine/core/registry";
import { Quat, Quaternion, Vector3, type QuatLike, type Vec3Like } from "../../../../../engine/core/math";
import { setWorldPosition, setWorldRotation, worldRotationInto } from "../ik/worldPose";
import type { Component } from "../../../../../engine/core/Component";
import type { GameObject } from "../../../../../engine/core/GameObject";
import type { AnimatorRuntime } from "../instances";
import { onceWarner } from "../../../../../engine/core/onceWarnings";

let physicsActive = false;

/** @internal Set by the playback registration seam on each activation (ADR 0374: read at activation). */
export function setRootMotionPhysics(active: boolean): void {
  physicsActive = active;
}

/**
 * @internal The network feature (T33) says which Animators' root deltas the scene doesn't take: ghosts in networked
 * Worlds, whose node replication or `animation.PredictedRootMotion` moves (the `RootMotion` buffer still gets them).
 */
export const rootMotionHooks: { suppressed?(rt: AnimatorRuntime): boolean } = {};

const warnOnce = onceWarner();

/** The physics component `id` on `node`, when the physics plugin is on and registered it. */
function physicsComponent(node: GameObject, id: string): Component | null {
  if (!physicsActive) return null;
  const type = getComponentClass(id);
  return type ? node.getComponent(type as unknown as abstract new () => Component) : null;
}

interface CharacterControllerLike extends Component {
  move(motion: { x: number; y: number; z: number }): unknown;
}

interface RigidBodyLike extends Component {
  bodyType: string;
  velocity: Vector3;
  angularVelocity: Vector3;
}

/** Scratch for one Animator at a time: its world rotation, the move in world space, the turned heading, velocities. */
const heading = new Quaternion();
const world = new Vector3();
const velocity = new Vector3();
const angular = new Vector3();

/**
 * A root translation in the character's frame (the node's own axes and units) turned into a world-space move, into
 * `world`: scaled by the node's world scale (`Transform.worldScale`'s column lengths), then turned by its world rotation
 * (`heading`, read first; Unity scales root motion by the character's scale too). The predicted root motion of
 * networked characters (`../network/predicted.ts`) does the same arithmetic.
 */
function rootDeltaToWorld(node: GameObject, x: number, y: number, z: number): void {
  worldRotationInto(node, heading);
  const m = node.world.worldMatrix(node.entity), o = node.entity * 16;
  world.set(x * Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!), y * Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!), z * Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!));
  Quat.rotate(heading, world);
}

/** `transform.worldPosition = transform.worldPosition + world`, without its objects. */
function moveByWorld(node: GameObject): void {
  const m = node.world.worldMatrix(node.entity), o = node.entity * 16;
  setWorldPosition(node, m[o + 12]! + world.x, m[o + 13]! + world.y, m[o + 14]! + world.z);
}

/**
 * @internal Applies one step's root delta (`t` translation, `q` rotation, in the character's frame) to `rt`'s node by
 * its `rootMotion` mode. `dt` is the step's seconds (a dynamic body's velocity). Allocates nothing on the host side.
 */
export function applyRootDelta(rt: AnimatorRuntime, t: Vec3Like, q: QuatLike, dt: number): void {
  const mode = rt.animator.rootMotion;
  if (mode === "none" || rootMotionHooks.suppressed?.(rt)) return;
  const node = rt.animator.node;
  if (!node.transform) return;
  rootDeltaToWorld(node, t.x, t.y, t.z);
  if (mode === "transform") {
    moveByWorld(node);
    setWorldRotation(node, heading.multiply(q).normalize());
    return;
  }
  if (mode === "characterController") {
    const cc = physicsComponent(node, "engine.CharacterController") as CharacterControllerLike | null;
    if (!cc) {
      warnOnce(`cc:${node.name}`, `[myco] ${node.name}: Animator root motion "characterController" needs the physics plugin and a CharacterController on the node; only the RootMotion buffer gets it.`);
      return;
    }
    cc.move(world);
    setWorldRotation(node, heading.multiply(q).normalize());
    return;
  }
  const rb = physicsComponent(node, "engine.RigidBody") as RigidBodyLike | null;
  if (!rb) {
    warnOnce(`rb:${node.name}`, `[myco] ${node.name}: Animator root motion "rigidBody" needs the physics plugin and a RigidBody on the node; only the RootMotion buffer gets it.`);
    return;
  }
  if (rb.bodyType === "kinematic") {
    moveByWorld(node);
    setWorldRotation(node, heading.multiply(q).normalize());
    return;
  }
  if (dt <= 0) return;
  rb.velocity = velocity.set(world.x / dt, rb.velocity.y, world.z / dt);
  const yaw = 2 * Math.atan2(q.y, q.w);
  rb.angularVelocity = angular.set(0, (yaw / dt) * (180 / Math.PI), 0);
}
