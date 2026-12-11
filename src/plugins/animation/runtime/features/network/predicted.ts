// `animation.PredictedRootMotion`'s work (ADR 0370's hybrid model; T33). Root-motion one-shots played in a slot move a
// predicted character by their clip's extracted root curve, sampled per tick from the play's start tick, through the
// CharacterController's `move` (the physics plugin's kinematic sweeps against the current world) or, with
// `rootMotion: "transform"`, the Transform. No physics stepping and no graph replay: the delta for tick T depends only
// on the play (clip, start tick, section, speed) and T, so a server and its owning client get the same numbers, and a
// re-simulated tick gets them again.
//
// - The curve's delta is in the character's frame and units: it moves the node scaled by its world scale (`rootDeltaToWorld`).
// - Tick T moves the root from clip time `start + (T − 1 − startTick)·dt·speed` to `start + (T − startTick)·dt·speed`
//   (clamped to the section's end): the start tick itself doesn't move, so it doesn't matter whether gameplay asked
//   for the play before or after this system ran in that tick.
// - It runs on servers for their `"predicted"` ghosts each fixed step, and on the owning client once per predicted tick
//   (the step's pass, catch-up and re-simulated ticks); the core's root delta isn't applied to those as well (D92).
// - Looping sections give no predicted root motion (one-shots only); a stop ends it at the stop's tick.
import { Quat, Quaternion, Vector3 } from "../../../../../engine/core/math";
import type { Component } from "../../../../../engine/core/Component";
import { getComponentClass } from "../../../../../engine/core/registry";
import type { AnimationFrame } from "../../stages/frame";
import { animatorListOf, clipEntry, type AnimatorRuntime } from "../instances";
import { setWorldPosition, setWorldRotation, worldRotationInto } from "../ik/worldPose";
import { movedByPredictedRootMotion, sessionOf } from "./ghosts";
import { rootDelta, type RootDelta } from "./rootCurve";
import { existingNetAnimator, resolveTrack, trackEnd, type SlotTrack } from "./state";

interface CharacterControllerLike extends Component {
  move(motion: { x: number; y: number; z: number }): unknown;
}

const delta: RootDelta = { x: 0, y: 0, z: 0, yaw: 0 };
/** The node's world rotation, the move in world space and the turn (reused: one character at a time). */
const heading = new Quaternion();
const world = new Vector3();
const turn = { x: 0, y: 0, z: 0, w: 1 };

/**
 * Moves `rt`'s node by `d`. The numbers are `rootDeltaToWorld`'s (`../playback/rootMotion.ts`) and the Transform
 * accessors', read and written without their objects (`../ik/worldPose.ts`): this runs per predicted character per tick.
 */
function move(rt: AnimatorRuntime, d: RootDelta): void {
  const node = rt.animator.node;
  const transform = node.transform;
  if (!transform) return;
  worldRotationInto(node, heading);
  // `rootDeltaToWorld`: scaled by the world scale (`Transform.worldScale`'s column lengths), turned by the rotation.
  const m = node.world.worldMatrix(node.entity), o = node.entity * 16;
  world.set(d.x * Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!), d.y * Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!), d.z * Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!));
  Quat.rotate(heading, world);
  const type = rt.animator.rootMotion === "characterController" ? getComponentClass("engine.CharacterController") : undefined;
  const cc = type ? (node.getComponent(type as unknown as abstract new () => Component) as CharacterControllerLike | null) : null;
  if (cc) cc.move(world);
  else setWorldPosition(node, m[o + 12]! + world.x, m[o + 13]! + world.y, m[o + 14]! + world.z);
  if (d.yaw !== 0) {
    turn.y = Math.sin(d.yaw / 2);
    turn.w = Math.cos(d.yaw / 2);
    setWorldRotation(node, heading.multiply(turn).normalize());
  }
}

/** `runPredictedRootMotion`'s tick and character for `moveBySlot` (a hoisted `Map.forEach` callback: no iterator per character). */
const step = { tick: 0, dt: 0, rt: null as unknown as AnimatorRuntime };

function moveBySlot(t: SlotTrack): void {
  const { tick, dt, rt } = step;
  if (tick <= t.tick || t.loop || (t.stopTick >= 0 && tick > t.stopTick) || !resolveTrack(t, rt.animator)) return;
  const curve = clipEntry(rt, t.clip).info;
  if (!curve?.rootCurve) return;
  const end = trackEnd(t, rt);
  const t0 = Math.min(end, t.start + (tick - 1 - t.tick) * dt * t.speed);
  const t1 = Math.min(end, t.start + (tick - t.tick) * dt * t.speed);
  if (!(t1 > t0)) return;
  move(rt, rootDelta(curve as { rootCurve: Float32Array; sampleRate: number }, t0, t1, delta));
}

/** @internal Moves `frame`'s predicted characters by their slot plays' root curves for one tick. */
export function runPredictedRootMotion(frame: AnimationFrame): void {
  const session = sessionOf(frame.world);
  if (!session) return;
  // On a client, once per predicted tick: in the step's pass when prediction runs one, and in catch-up and re-simulation.
  if (session.isClient && session.replayTick === null && !session.predictedRun()?.run) return;
  const tick = session.simulatedTick;
  const dt = frame.world.time.fixedDeltaTime;
  const animatorList = animatorListOf(frame.world);
  for (let ai = 0; ai < animatorList.length; ai++) {
    const rt = animatorList[ai]!;
    if (rt.detached) continue;
    const na = existingNetAnimator(rt);
    if (!na || !na.slots.size || !movedByPredictedRootMotion(rt, session)) continue;
    step.tick = tick;
    step.dt = dt;
    step.rt = rt;
    na.slots.forEach(moveBySlot);
  }
}
