// Server Worlds compute bone matrices only for the bones gameplay reads (ADR 0370 "Networking"; T70, closing T33's
// note): a skeleton a BoneAttachment follows (a hit volume, a socket) keeps its pose on the server (`ghosts.ts`'s
// `gameplayOnly`), and of that pose only the followed bones and their ancestors get model-space and skinning matrices
// (the core's eval mask, `AnimationCore.setEvalMask`); the other rows are never written there. Clients and offline
// Worlds compute every bone. Sampling and the graph still run for the whole skeleton (the mask only skips the matrix
// pass); a decode that skips unmasked bones is a later optimisation.
//
// The mask is a core mask asset (one weight per bone: 1 for a followed bone), acquired per (skeleton, bone set) and
// re-set when the followed set or the instance changes.
import { netSession } from "../../../../../engine/net/session";
import { followedBonesInto } from "../attachments/follow";
import type { AnimatorRuntime } from "../instances";

interface Applied {
  readonly instance: number;
  readonly key: string;
  readonly handle: number;
  /** What the key was made from, compared each frame instead of making the key again. */
  readonly path: string;
  readonly boneCount: number;
  readonly bones: readonly number[];
}

const applied = new WeakMap<AnimatorRuntime, Applied>();
const NO_BONES: readonly number[] = [];
/** The followed bones read each frame (one Animator at a time; `applied` keeps a copy when they change). */
const followedScratch: number[] = [];

function sameBones(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** @internal Before `rt`'s evaluate: its eval mask is the followed bones on a server, every bone elsewhere. */
export function syncServerBones(rt: AnimatorRuntime): void {
  const ns = rt.ns;
  if (!ns?.open || !rt.instance) return;
  const s = rt.skeleton;
  const info = s?.info ?? null;
  const bones = s && info && netSession(rt.world)?.isServer ? followedBonesInto(rt.world, s, followedScratch) : NO_BONES;
  const masked = bones.length > 0 && info !== null;
  const was = applied.get(rt);
  // The same key as last time: the same skeleton path, bone count and followed bones (or none, either way).
  const same = was
    ? was.instance === rt.instance && (masked ? was.key !== "" && was.path === s!.path && was.boneCount === info.bones && sameBones(was.bones, bones) : was.key === "")
    : !masked;
  if (same) return;
  const key = masked ? `${s!.path}\u0000${info.bones}\u0000${bones.join(",")}` : "";
  if (was?.handle) ns.release(was.handle);
  let handle = 0;
  if (masked) {
    const weights = new Float32Array(info.bones);
    for (const b of bones) weights[b] = 1;
    handle = ns.acquire(`evalMask:${key}`, "mask", { kind: "mask", weights });
  }
  ns.core.setEvalMask(rt.instance, handle);
  applied.set(rt, { instance: rt.instance, key, handle, path: masked ? s!.path : "", boneCount: masked ? info.bones : 0, bones: masked ? bones.slice() : NO_BONES });
}
