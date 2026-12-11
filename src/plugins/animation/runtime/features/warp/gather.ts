// `animation.Gather`'s warp sub-step (ADR 0372; T40t): each Animator's motion-warp requests (`../warp.ts`) as
// `WARP_TARGET` commands for its graph instance, in world space (the character frame's space). Runs after the ik
// sub-step, so the character frame it reads is this frame's.
import { GameObject } from "../../../../../engine/core/GameObject";
import { Mat4 } from "../../../../../engine/core/math";
import type { AnimationFrame } from "../../stages/frame";
import { WARP_CLEAR, WARP_TARGET } from "../../wasm/wire/rig";
import { graphMeta } from "../graph/runtime";
import { animatorListOf, type AnimatorRuntime } from "../instances";
import type { CharacterFrame } from "../ik/frame";
import { rigState } from "../ik/state";
import { existingWarpState, type WarpGoal, type WarpRequest } from "./state";
import { onceWarner } from "../../../../../engine/core/onceWarnings";

const warnOnce = onceWarner();

/** `resolve`'s answer: position xyz, rotation xyzw (reused: read at once). */
const resolved = new Float64Array(7);
/** `Transform.worldRotation`'s decomposition (f32, so the same bits), reused. */
const decomposed = { p: new Float32Array(3), q: new Float32Array(4), s: new Float32Array(3) };
/** The `WARP_TARGET` command's values (reused: the writer copies them at once). */
const command = { instance: 0, node: 0, px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0, rw: 1, flags: 0 };

/**
 * The target's world position and rotation into `resolved` (a node's: `worldPosition`'s and `worldRotation`'s numbers,
 * from its world matrix without their objects); false for a destroyed node.
 */
function resolve(goal: Exclude<WarpGoal, null>, character: CharacterFrame): boolean {
  const out = resolved;
  if (goal instanceof GameObject) {
    if (!goal.isValid || !goal.transform) return false;
    const e = goal.entity;
    const m = goal.world.worldMatrix(e), o = e * 16;
    out[0] = m[o + 12]!;
    out[1] = m[o + 13]!;
    out[2] = m[o + 14]!;
    Mat4.decompose(m, o, decomposed.p, 0, decomposed.q, 0, decomposed.s, 0);
    for (let k = 0; k < 4; k++) out[3 + k] = decomposed.q[k]!;
    return true;
  }
  if (goal.position) {
    out[0] = goal.position.x;
    out[1] = goal.position.y;
    out[2] = goal.position.z;
  } else for (let k = 0; k < 3; k++) out[k] = character.position[k]!;
  if (goal.rotation) {
    out[3] = goal.rotation.x;
    out[4] = goal.rotation.y;
    out[5] = goal.rotation.z;
    out[6] = goal.rotation.w;
  } else for (let k = 0; k < 4; k++) out[3 + k] = character.rotation[k]!;
  return true;
}

/** Whether `req` was last sent for `instance` with these numbers (as f32: what the command carries); if not, records them. */
function unchanged(req: WarpRequest, instance: number): boolean {
  const sent = req.sent;
  let same = req.sentInstance === instance;
  for (let k = 0; k < 7; k++) {
    const f = Math.fround(resolved[k]!);
    if (sent[k] !== f) same = false;
    sent[k] = f;
  }
  req.sentInstance = instance;
  return same;
}

/** `gatherWarps`' Animator and frame for `sendRequest` (a hoisted `Map.forEach` callback: no closure per Animator). */
const context = { frame: null as unknown as AnimationFrame, rt: null as unknown as AnimatorRuntime, requests: null as unknown as Map<string, WarpRequest>, nodes: null as unknown as ReadonlyMap<string, number>, character: null as unknown as CharacterFrame };

function sendRequest(req: WarpRequest, window: string): void {
  const { frame, rt, requests, nodes } = context;
  const node = nodes.get(window);
  if (node === undefined) {
    warnOnce(`warp:${rt.animator.graph}:${window}`, `[myco] ${rt.animator.node.name}: the graph "${rt.animator.graph}" has no motion-warp window "${window}"; Animator.warp ignored.`);
    requests.delete(window);
    return;
  }
  command.instance = rt.instance;
  command.node = node;
  if (req.target === null) {
    command.px = command.py = command.pz = 0;
    command.rx = command.ry = command.rz = 0;
    command.rw = 1;
    command.flags = WARP_CLEAR;
    frame.core.commands.put(WARP_TARGET, command);
    requests.delete(window);
    return;
  }
  if (!resolve(req.target, context.character)) return;
  for (let k = 0; k < 7; k++) if (!Number.isFinite(resolved[k]!)) return;
  if (unchanged(req, rt.instance)) return;
  command.px = resolved[0]!;
  command.py = resolved[1]!;
  command.pz = resolved[2]!;
  command.rx = resolved[3]!;
  command.ry = resolved[4]!;
  command.rz = resolved[5]!;
  command.rw = resolved[6]!;
  command.flags = 0;
  frame.core.commands.put(WARP_TARGET, command);
}

/** @internal */
export function gatherWarps(frame: AnimationFrame): void {
  const animatorList = animatorListOf(frame.world);
  for (let ai = 0; ai < animatorList.length; ai++) {
    const rt = animatorList[ai]!;
    if (rt.detached) continue;
    if (rt.instance === 0 || rt.ns !== frame.core || (rt.animator.updateMode === "fixed") !== frame.fixed) continue;
    const requests = existingWarpState(rt.animator);
    if (!requests?.size) continue;
    const meta = graphMeta(rt.animator);
    if (!meta) continue; // still loading (or no graph): the requests wait
    const s = rigState(rt.animator);
    if (s.instance !== rt.instance) s.frame.readNode(rt.skeleton?.component.node ?? rt.animator.node);
    context.frame = frame;
    context.rt = rt;
    context.requests = requests;
    context.nodes = meta.warps;
    context.character = s.frame;
    requests.forEach(sendRequest);
  }
}
