// Take replay (ADR 0348 "Replay"): re-issue what a game asked of audio, at the times it asked, against the *current*
// project, so edits are heard in context.
//
// `TakeReplay` is the scheduling model: a clock-driven playhead over a `Take` (play, pause, seek, a loop range, rate 1)
// that hands each request to a `ReplayTarget` (`replayTarget.ts`) when the playhead passes it (PLAY, STOP, RELEASE,
// PARAM, MIX, TRIGGER; MARK is only drawn), moves the listener and every emitter each frame along the recorded poses,
// and on a seek stops everything and starts the instances alive at the seek time, each part-way, as far in as it had
// played (the play's `offset`). Edits made while replaying reach instances started afterwards (the engine's hot-reload
// rule); `restartInstances` restarts the ones playing so they pick up the edit.
//
// It composes focused parts (ADR 0566): the take indexed per instance and the state at a seek time (`takeIndex.ts`),
// the poses (`takePoses.ts`), one instance's state and part-way start (`replayInstance.ts`), lines and says with their
// pick comparison (`replayDialogue.ts`). Here: the clock, the routing of each request kind, and the mix. The Studio's
// runtime adapter is `studioReplayTarget.ts`.
//
// Pure apart from the target's calls; the clock and the target are injected, so the model is tested with a fake clock.
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import type { Take } from "../../engine/audio/take/reader";
import { LISTENER_EMITTER, type TakePlayOptions, type TakeRequest } from "../../engine/audio/take/types";
import { ReplayDialogue, type PickDifference } from "./replayDialogue";
import { handleOp, liveOf, startLive, type Live } from "./replayInstance";
import type { ReplayClock, ReplayHandle, ReplayPose, ReplayTarget } from "./replayTarget";
import { TakeIndex } from "./takeIndex";
import { TakePoses } from "./takePoses";

/** A part of the take played over and over. */
export interface LoopRange {
  readonly from: number;
  readonly to: number;
}

/** An instance the replay has started (or reconstructed on a seek), as the screens read it. */
export interface ReplayInstance {
  /** The take's instance id. */
  readonly instance: number;
  readonly path: string;
  readonly emitter: number | null;
  /** When the game started it, take seconds. */
  readonly started: number;
  readonly options: TakePlayOptions;
  /** Its parameters as the take has them now. */
  readonly parameters: Readonly<Record<string, number>>;
  readonly released: boolean;
  /** Null when the runtime refused it. */
  readonly handle: ReplayHandle | null;
}

/** Shortest loop range, seconds. */
export const MIN_LOOP = 0.05;
/** The fade of stops a seek, pause or restart makes, seconds. */
export const REPLAY_STOP_FADE = 0.05;

export const UNSEEDED_NOTE = "The Studio's audio runtime couldn't be reseeded from this take (it isn't running): random picks may differ from the game's.";

const toggled = (set: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> => {
  const next = new Set(set);
  if (on) next.add(key);
  else next.delete(key);
  return next;
};

export class TakeReplay {
  /** The playhead, take seconds. */
  readonly time = signal(0);
  readonly playing = signal(false);
  readonly loop = signal<LoopRange | null>(null);
  /** What the replay can't do faithfully right now (an unseeded runtime), or null. */
  readonly note = signal<string | null>(null);
  /**
   * ADR 0355 §6, the Take toolbar's **Replay recorded picks**: false (default) re-decides each say against the current
   * project, with the generator restarted from its recorded state; true plays the recorded lines by key instead.
   */
  readonly replayRecordedPicks = signal(false);
  /** ADR 0355 §6: the says whose replay picked differently from the recording, by take instance. */
  readonly pickDifferences: ReadonlySignal<ReadonlyMap<number, PickDifference>>;
  private readonly version = signal(0);
  /** The instances started and not stopped, by start time. */
  readonly instances: ReadonlySignal<readonly ReplayInstance[]> = computed(() => {
    void this.version.value;
    return [...this.live.values()].sort((a, b) => a.started - b.started || a.instance - b.instance).map((l) => ({ ...l, parameters: { ...l.parameters } }));
  });

  private readonly live = new Map<number, Live>();
  private readonly index: TakeIndex;
  private readonly poses: TakePoses;
  private readonly dialogue: ReplayDialogue;
  private readonly mixBuses: ReadonlySet<string>;
  private readonly hasSnapshots: boolean;
  private readonly hasMaster: boolean;
  private masterBefore: number | null = null;
  private globals: Record<string, number> = {};
  /** Requests before this take time have been issued. */
  private cursor = 0;
  private anchor = { clock: 0, time: 0 };
  private disposed = false;

  constructor(readonly take: Take, private readonly target: ReplayTarget, private readonly clock: ReplayClock) {
    this.index = new TakeIndex(take);
    this.poses = new TakePoses(take.requests);
    this.dialogue = new ReplayDialogue(target, this.replayRecordedPicks);
    this.pickDifferences = this.dialogue.pickDifferences;
    this.mixBuses = this.index.mixBuses;
    this.hasSnapshots = this.index.hasSnapshots;
    this.hasMaster = this.index.hasMaster;
  }

  get duration(): number {
    return this.take.duration;
  }

  /** The global parameters as the take has set them up to the playhead (after a seek: from its keyframe on). */
  get globalValues(): Readonly<Record<string, number>> {
    return { ...this.globals };
  }

  /** The instance the take calls `instance`, while it is started. */
  instance(instance: number): ReplayInstance | null {
    return this.instances.peek().find((i) => i.instance === instance) ?? null;
  }

  /**
   * Where `emitter` is at take time `t`: the recorded poses interpolated (held across a gap it stood still in, before
   * the first pose and after the last); null for an emitter the take never posed.
   */
  poseAt(emitter: number, t: number): ReplayPose | null {
    return this.poses.at(emitter, t);
  }

  /** Start playing from the playhead (from the start, or the loop's, when it is at the end). */
  play(): void {
    if (this.disposed || this.playing.peek()) return;
    const loop = this.loop.peek();
    let t = this.time.peek();
    if (t >= this.duration - 1e-6 || (loop && (t < loop.from || t >= loop.to))) t = loop ? loop.from : 0;
    this.reconstruct(t);
    this.anchor = { clock: this.clock.now(), time: t };
    this.time.value = t;
    this.playing.value = true;
  }

  /** Stop playing; the playhead stays. Sounds stop (with a short fade). */
  pause(): void {
    if (!this.playing.peek()) return;
    this.advance();
    this.playing.value = false;
    this.stopAll();
  }

  toggle(): void {
    if (this.playing.peek()) this.pause();
    else this.play();
  }

  /** Move the playhead to `t` (clamped to the take). While playing, the instances alive there start again. */
  seek(t: number): void {
    if (this.disposed) return;
    const at = Math.min(this.duration, Math.max(0, Number.isFinite(t) ? t : 0));
    this.time.value = at;
    if (this.playing.peek()) {
      this.reconstruct(at);
      this.anchor = { clock: this.clock.now(), time: at };
    } else {
      this.stopAll();
      this.cursor = at;
    }
    this.placeEmitters(at);
  }

  /** Play `range` over and over (null: play to the end and stop). A range shorter than `MIN_LOOP` is refused. */
  setLoop(range: LoopRange | null): boolean {
    if (range) {
      const from = Math.max(0, Math.min(range.from, range.to));
      const to = Math.min(this.duration, Math.max(range.from, range.to));
      if (!(to - from >= MIN_LOOP)) return false;
      this.loop.value = { from, to };
      const t = this.time.peek();
      if (this.playing.peek() && (t < from || t >= to)) this.seek(from);
    } else this.loop.value = null;
    return true;
  }

  /** Paths muted on the Take screen's lanes (their instances don't sound; the take keeps them). */
  readonly muted = signal<ReadonlySet<string>>(new Set());
  /** Paths soloed: while any is, only soloed paths sound. */
  readonly soloed = signal<ReadonlySet<string>>(new Set());

  /** Whether instances of `path` sound under the lanes' mute and solo. */
  audible(path: string): boolean {
    const solo = this.soloed.peek();
    return !this.muted.peek().has(path) && (solo.size === 0 || solo.has(path));
  }

  /** Mute or unmute a path's lane; its playing instances stop or start at once (spec 4.5.4 "one lane per sequence with mute/solo"). */
  setMuted(path: string, on: boolean): void {
    this.muted.value = toggled(this.muted.peek(), path, on);
    this.applyAudible();
  }

  /** Solo or unsolo a path's lane. */
  setSoloed(path: string, on: boolean): void {
    this.soloed.value = toggled(this.soloed.peek(), path, on);
    this.applyAudible();
  }

  /**
   * While playing: stop the instances that went silent, start (from where they are) the ones that became audible. An
   * instance whose sound ended on its own (the take records no stop for that) stays ended.
   */
  private applyAudible(): void {
    if (!this.playing.peek()) return;
    const t = this.time.peek();
    let changed = false;
    for (const l of this.live.values()) {
      const on = this.audible(l.path);
      if (!on && l.handle) {
        l.handle.stop(REPLAY_STOP_FADE);
        l.handle = null;
        changed = true;
      } else if (on && l.handle === null) {
        l.handle = this.start(l, t);
        changed = true;
      }
    }
    if (changed) this.version.value++;
  }

  /** Restart the instances playing now with the current project (an edit reaches them); returns how many. */
  restartInstances(): number {
    let n = 0;
    const t = this.time.peek();
    for (const l of this.live.values()) {
      if (!l.handle?.playing) continue;
      l.handle.stop(REPLAY_STOP_FADE);
      l.handle = this.start(l, t);
      n++;
    }
    if (n > 0) this.version.value++;
    return n;
  }

  /** Each frame: move the playhead by the clock, issue what it passed, move the listener and emitters. */
  tick(): void {
    if (this.disposed) return;
    if (this.playing.peek()) this.advance();
    this.placeEmitters(this.time.peek());
  }

  /** Close: stop everything and put back what the take changed in the mix. */
  dispose(): void {
    if (this.disposed) return;
    this.stopAll();
    this.playing.value = false;
    for (const bus of this.mixBuses) this.target.busVolume(bus, 1, 0);
    if (this.hasSnapshots) this.target.clearSnapshot(0);
    if (this.masterBefore !== null) this.target.masterVolume(this.masterBefore);
    this.target.dispose?.();
    this.disposed = true;
  }

  // --- the clock ------------------------------------------------------------------------------------------------------

  private advance(): void {
    const now = this.clock.now();
    let t = this.anchor.time + Math.max(0, now - this.anchor.clock);
    for (let guard = 0; guard < 64; guard++) {
      const loop = this.loop.peek();
      const end = loop ? loop.to : this.duration;
      if (t < end) break;
      this.dispatch(end);
      if (!loop) {
        this.time.value = this.duration;
        this.playing.value = false;
        this.stopAll();
        return;
      }
      const len = loop.to - loop.from;
      const over = (t - end) % len;
      this.reconstruct(loop.from);
      this.anchor = { clock: now - over, time: loop.from };
      t = loop.from + over;
    }
    this.dispatch(t);
    this.time.value = t;
  }

  /** Issue the requests in `[cursor, to)`. */
  private dispatch(to: number): void {
    if (to <= this.cursor) return;
    let changed = false;
    for (const q of this.take.requestsBetween(this.cursor, to)) changed = this.apply(q) || changed;
    this.cursor = to;
    if (changed) this.version.value++;
  }

  /** One request, as the game made it; true when the started instances changed. */
  private apply(q: TakeRequest): boolean {
    switch (q.kind) {
      case "play": {
        const old = this.live.get(q.instance);
        if (old && Math.abs(old.started - q.t) < 1e-9 && old.path === q.path) return false; // started by the keyframe already
        old?.handle?.stop(0);
        const l = liveOf(q);
        l.handle = this.start(l, q.t);
        this.live.set(q.instance, l);
        return true;
      }
      case "line":
        this.dialogue.line(q);
        return false;
      case "language":
        this.target.language?.(q.audio, q.subtitles);
        return false;
      case "say":
        this.dialogue.say(q);
        return false;
      case "sayState":
        this.dialogue.sayState(q);
        return false;
      case "stop": {
        if (this.dialogue.stop(q.instance, q.fade)) return false;
        const l = this.live.get(q.instance);
        if (!l) return false;
        l.handle?.stop(q.fade);
        this.live.delete(q.instance);
        return true;
      }
      case "release": {
        const l = this.live.get(q.instance);
        if (!l || l.released) return false;
        l.released = true;
        l.handle?.release();
        return true;
      }
      case "pause":
      case "resume":
      case "fade": {
        const l = this.live.get(q.instance);
        if (!l || !handleOp(l, q)) return false;
        if (q.kind === "pause") l.handle?.pause?.();
        else if (q.kind === "resume") l.handle?.resume?.();
        else l.handle?.fade?.(q.to, q.seconds);
        return true;
      }
      case "param": {
        if (q.instance === null) {
          this.globals[q.name] = q.value;
          this.target.setGlobal(q.name, q.value);
          return false;
        }
        const l = this.live.get(q.instance);
        if (!l) return false;
        l.parameters[q.name] = q.value;
        l.handle?.setParameter(q.name, q.value);
        return true;
      }
      case "mix":
        this.mix(q.op, q.target, q.value, q.seconds);
        return false;
      case "trigger":
        this.live.get(q.instance)?.handle?.trigger(q.name);
        return false;
      default:
        return false; // marks are drawn; poses are read each frame
    }
  }

  private mix(op: Extract<TakeRequest, { kind: "mix" }>["op"], target: string, value: number, seconds: number): void {
    switch (op) {
      case "busVolume":
        return this.target.busVolume(target, value, 0);
      case "busFade":
        return this.target.busVolume(target, value, Math.max(0, seconds));
      case "snapshotStart":
        if (value === HANDLE_START) return this.target.startSnapshot(target, ownFade(seconds));
        return this.target.snapshot(target, Math.max(0, seconds));
      case "snapshotStop":
        if (target !== "") return this.target.stopSnapshot(target, ownFade(seconds));
        return this.target.clearSnapshot(Math.max(0, seconds));
      case "masterVolume":
        if (this.masterBefore === null) this.masterBefore = this.target.masterVolume();
        this.target.masterVolume(value);
    }
  }

  /** `l` started at `t` where its emitter is then, unless its lane is silent. */
  private start(l: Live, t: number): ReplayHandle | null {
    if (!this.audible(l.path)) return null;
    const pose = l.emitter === null ? null : this.poses.at(l.emitter, t);
    return startLive(this.target, l, t, pose?.position ?? null);
  }

  private stopAll(): void {
    this.dialogue.stopAll(REPLAY_STOP_FADE);
    for (const l of this.live.values()) l.handle?.stop(REPLAY_STOP_FADE);
    if (this.live.size > 0) {
      this.live.clear();
      this.version.value++;
    }
  }

  private placeEmitters(t: number): void {
    const ears = this.poses.at(LISTENER_EMITTER, t);
    if (ears) this.target.listener(ears);
    for (const l of this.live.values()) {
      if (l.emitter === null || !l.handle?.playing) continue;
      const pose = this.poses.at(l.emitter, t);
      if (pose) l.handle.position = pose.position;
    }
  }

  // --- seeking --------------------------------------------------------------------------------------------------------

  /**
   * Bring the runtime to take time `t`: stop everything, then from the state the take index works out there (what is
   * alive and its parameters, the globals) set the globals and the mix as the requests before `t` left it, and start the
   * alive instances. Requests at `t` itself are issued by the next dispatch.
   */
  private reconstruct(t: number): void {
    this.stopAll();
    const state = this.index.stateAt(t);
    this.globals = { ...state.globals };
    for (const [name, value] of Object.entries(state.globals)) this.target.setGlobal(name, value);
    this.mixAt(t);
    // The keyframe's instances first (the game made their picks before the keyframe), then the World's pick generator
    // restarts from the state the keyframe recorded, then the plays after it pick as the game's did.
    const begin = (l: Live) => {
      l.handle = this.start(l, t);
      this.live.set(l.instance, l);
    };
    for (const l of state.alive.values()) if (state.beforeKeyframe.has(l.instance)) begin(l);
    if (state.seed !== null && !this.target.seed(state.seed)) this.note.value = UNSEEDED_NOTE;
    for (const l of state.alive.values()) if (!state.beforeKeyframe.has(l.instance)) begin(l);
    this.cursor = t;
    this.version.value++;
  }

  /** The mix as the requests before `t` left it: each bus's last volume or fade (what is left of it), the snapshots game code had on, master. */
  private mixAt(t: number): void {
    const buses = new Map<string, { value: number; remaining: number }>();
    /** The snapshots on at `t`, in the order they started, with what is left of each one's fade in. */
    const snapshots = new Map<string, number>();
    let master: number | null = null;
    for (const q of this.take.requestsBetween(0, t)) {
      if (q.kind !== "mix") continue;
      const remaining = Math.max(0, q.t + q.seconds - t);
      if (q.op === "busVolume") buses.set(q.target, { value: q.value, remaining: 0 });
      else if (q.op === "busFade") buses.set(q.target, { value: q.value, remaining });
      else if (q.op === "snapshotStart") {
        if (q.value !== HANDLE_START) snapshots.clear(); // the shorthand fades the others out
        snapshots.delete(q.target);
        snapshots.set(q.target, remaining);
      } else if (q.op === "snapshotStop") {
        if (q.target === "") snapshots.clear();
        else snapshots.delete(q.target);
      } else master = q.value;
    }
    for (const bus of this.mixBuses) {
      const b = buses.get(bus);
      this.target.busVolume(bus, b ? b.value : 1, b ? b.remaining : 0);
    }
    let first = true;
    for (const [name, remaining] of snapshots) {
      // The first through the shorthand (it fades out what the replay had on), the rest beside it.
      if (first) this.target.snapshot(name, remaining);
      else this.target.startSnapshot(name, remaining);
      first = false;
    }
    if (first && this.hasSnapshots) this.target.clearSnapshot(0);
    if (this.hasMaster) {
      if (this.masterBefore === null) this.masterBefore = this.target.masterVolume();
      this.target.masterVolume(master ?? this.masterBefore);
    }
  }
}

/** A `snapshotStart`'s `value` for `Audio.snapshot(name).start()` (the others stay on); the shorthand records 1. */
const HANDLE_START = 2;

/** A handle's recorded fade: -1 (none given) is the snapshot's own fade time. */
function ownFade(seconds: number): number | undefined {
  return seconds < 0 ? undefined : seconds;
}
