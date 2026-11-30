// A take indexed for replay (ADR 0348 "Replay", 0386, 0566): each instance's plays, releases and handle requests, what
// the take's mix requests touch, and the state at a seek time (the instances alive there and their parameters, the
// globals, the generator state to restart from), worked out from the nearest keyframe and the requests after it. Pure.
import type { Take } from "../../engine/audio/take/reader";
import type { TakeKeyframe, TakeRequest } from "../../engine/audio/take/types";
import { fresh, handleOp, liveOf, type HandleOp, type Live } from "./replayInstance";

type Play = Extract<TakeRequest, { kind: "play" }>;

/** What is alive at a seek time, before anything is started. */
export interface SeekState {
  /** The instances alive, by take instance, with their parameters, release, pauses and fade up to the time. */
  readonly alive: ReadonlyMap<number, Live>;
  /** Those alive at the keyframe already (their picks were made before it). */
  readonly beforeKeyframe: ReadonlySet<number>;
  readonly globals: Record<string, number>;
  /** The generator state to restart from, or null to let it run on. */
  readonly seed: number | null;
}

const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

export class TakeIndex {
  private readonly plays = new Map<number, Play[]>();
  private readonly releases = new Map<number, number[]>();
  /** ADR 0386: each instance's pauses, resumes and fades, in take order. */
  private readonly handleOps = new Map<number, HandleOp[]>();
  /** The buses the take's mix requests set. */
  readonly mixBuses = new Set<string>();
  /** Whether the take starts or stops snapshots. */
  readonly hasSnapshots: boolean;
  /** Whether the take sets the master volume. */
  readonly hasMaster: boolean;

  constructor(private readonly take: Take) {
    let snapshots = false;
    let master = false;
    for (const q of take.requests) {
      if (q.kind === "play") push(this.plays, q.instance, q);
      else if (q.kind === "release") push(this.releases, q.instance, q.t);
      else if (q.kind === "pause" || q.kind === "resume" || q.kind === "fade") push(this.handleOps, q.instance, q);
      else if (q.kind === "mix") {
        if (q.op === "busVolume" || q.op === "busFade") this.mixBuses.add(q.target);
        else if (q.op === "masterVolume") master = true;
        else snapshots = true;
      }
    }
    this.hasSnapshots = snapshots;
    this.hasMaster = master;
  }

  /**
   * The state at take time `t`: from the nearest keyframe (its instances and globals) and the requests after it, what is
   * alive and its parameters, and each alive instance's pauses and fades since it started. Requests at `t` itself are
   * left for the next dispatch.
   */
  stateAt(t: number): SeekState {
    const seek = this.take.seek(t);
    const kf = seek.keyframe;
    const alive = new Map<number, Live>();
    const before = new Set<number>();
    const globals: Record<string, number> = { ...(kf?.globals ?? {}) };
    if (kf) {
      for (const k of kf.instances) {
        const play = this.playOf(k.instance, k.started, kf.t);
        const released = (this.releases.get(k.instance) ?? []).some((r) => r >= (play?.t ?? k.started) && r < kf.t);
        alive.set(k.instance, fresh(k.instance, k.path, k.emitter, k.started, play?.options ?? {}, { ...k.parameters }, released));
        before.add(k.instance);
      }
    }
    for (const q of seek.requests) {
      if (q.kind === "play") {
        alive.delete(q.instance);
        before.delete(q.instance);
        alive.set(q.instance, liveOf(q));
      } else if (q.kind === "stop") alive.delete(q.instance);
      else if (q.kind === "release") {
        const l = alive.get(q.instance);
        if (l) l.released = true;
      } else if (q.kind === "param") {
        if (q.instance === null) globals[q.name] = q.value;
        else {
          const l = alive.get(q.instance);
          if (l) l.parameters[q.name] = q.value;
        }
      }
    }
    // ADR 0386: each alive instance's pauses and fades since it started, up to `t` (those at `t` the next dispatch issues).
    for (const l of alive.values()) for (const q of this.handleOps.get(l.instance) ?? []) if (q.t >= l.started - 1e-9 && q.t < t) handleOp(l, q);
    return { alive, beforeKeyframe: before, globals, seed: this.seedAt(kf) };
  }

  /**
   * The generator state to restart from at keyframe `kf`: the state it recorded; at the take's start (no keyframe, or the
   * first at 0) META's `seed`, the state when the take began. Null for a take whose picks were unseeded, and for a later
   * keyframe that recorded none (a take from before keyframes carried it): the generator then runs on.
   */
  private seedAt(kf: TakeKeyframe | null): number | null {
    if (this.take.meta.seeded === false) return null;
    if (kf?.random !== undefined) return kf.random;
    return !kf || kf.t <= 0 ? this.take.meta.seed : null;
  }

  /** The PLAY that started keyframe instance `instance` (started at `started`, alive at `kfT`). */
  private playOf(instance: number, started: number, kfT: number): Play | null {
    const list = this.plays.get(instance);
    if (!list) return null;
    let best: Play | null = null;
    for (const p of list) if (p.t <= kfT + 1e-9 && (Math.abs(p.t - started) < 1e-6 || !best || p.t > best.t)) best = p;
    return best;
  }
}
