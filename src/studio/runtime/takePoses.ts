// Take replay's poses (ADR 0348 "Replay", 0566): where the listener and each emitter were at a take time, from the poses
// the recorder wrote (`TAKE_POSE_INTERVAL`, changes only), interpolated. Pure.
import { lastAtOrBefore } from "../../engine/core/sortedSearch";
import { TAKE_POSE_INTERVAL, type TakeRequest } from "../../engine/audio/take/types";
import type { ReplayPose, Vec3 } from "./replayTarget";

type Pose = Extract<TakeRequest, { kind: "pose" }>;

interface PoseTrack {
  readonly times: Float64Array;
  readonly poses: readonly Pose[];
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const lerpVec = (a: Vec3, b: Vec3, k: number): Vec3 => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k) });
const normal = (v: Vec3): Vec3 => {
  const n = Math.hypot(v.x, v.y, v.z);
  return n > 1e-9 ? { x: v.x / n, y: v.y / n, z: v.z / n } : v;
};

function poseOf(p: Pose): ReplayPose {
  return { position: p.position, ...(p.forward ? { forward: p.forward } : {}) };
}

/** Each emitter's recorded poses, in take order. */
export class TakePoses {
  private readonly tracks = new Map<number, PoseTrack>();

  constructor(requests: Iterable<TakeRequest>) {
    const poses = new Map<number, Pose[]>();
    for (const q of requests) {
      if (q.kind !== "pose") continue;
      let list = poses.get(q.emitter);
      if (!list) poses.set(q.emitter, (list = []));
      list.push(q);
    }
    for (const [emitter, list] of poses) this.tracks.set(emitter, { times: Float64Array.from(list, (p) => p.t), poses: list });
  }

  /**
   * Where `emitter` is at take time `t`: the recorded poses interpolated. Poses are written when they change, so across
   * a longer gap than one pose interval the emitter stood still: it holds the earlier pose until one interval before the
   * next. Held before the first pose and after the last; null for an emitter the take never posed.
   */
  at(emitter: number, t: number): ReplayPose | null {
    const track = this.tracks.get(emitter);
    if (!track || track.poses.length === 0) return null;
    const i = lastAtOrBefore(track.times, t);
    if (i < 0) return poseOf(track.poses[0]!);
    if (i >= track.poses.length - 1) return poseOf(track.poses[i]!);
    const a = track.poses[i]!, b = track.poses[i + 1]!;
    const gap = b.t - a.t;
    const start = gap > TAKE_POSE_INTERVAL * 1.5 ? b.t - TAKE_POSE_INTERVAL : a.t;
    if (t <= start) return poseOf(a);
    const k = Math.min(1, (t - start) / Math.max(1e-9, b.t - start));
    const forward = a.forward && b.forward ? normal(lerpVec(a.forward, b.forward, k)) : (b.forward ?? a.forward);
    return { position: lerpVec(a.position, b.position, k), ...(forward ? { forward } : {}) };
  }
}
