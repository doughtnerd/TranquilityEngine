// Take replay's lines and says (ADR 0354 §10, 0355 §6, 0566): a line plays again by key; a say is said again with its
// recorded arguments, the generator restarted from the state it had then, and a pick that differs from the recording is
// noted ("picked X, recorded Y"); with **Replay recorded picks** the recorded line plays by key instead.
import { signal, type ReadonlySignal } from "@preact/signals";
import type { TakeRequest } from "../../engine/audio/take/types";
import type { ReplayLineHandle, ReplayTarget } from "./replayTarget";

/** ADR 0355 §6: a say whose replay picked differently from the recording ("picked X, recorded Y"). */
export interface PickDifference {
  /** The take's instance id. */
  readonly instance: number;
  readonly event: string;
  /** Take seconds. */
  readonly t: number;
  /** What the replay picked (null: nothing). */
  readonly picked: string | null;
  /** What the game picked (null: nothing). */
  readonly recorded: string | null;
}

type Line = Extract<TakeRequest, { kind: "line" }>;
type Say = Extract<TakeRequest, { kind: "say" }>;
type SayState = Extract<TakeRequest, { kind: "sayState" }>;

/** A recorded pick's line key; null for none. */
const pickedKey = (p: { key: string } | { none: string } | null): string | null => (p !== null && "key" in p ? p.key : null);

export class ReplayDialogue {
  /** The says whose replay picked differently from the recording, by take instance. */
  readonly pickDifferences = signal<ReadonlyMap<number, PickDifference>>(new Map());
  /** Lines and says replay started, by take instance (their stops and state changes reach them here). */
  private readonly lines = new Map<number, { handle: ReplayLineHandle | null; event: string | null }>();

  constructor(
    private readonly target: ReplayTarget,
    /** Whether says play their recorded lines by key instead of deciding again. */
    private readonly recordedPicks: ReadonlySignal<boolean>,
  ) {}

  line(q: Line): void {
    this.lines.set(q.instance, { handle: this.target.line?.(q.key, { ...q.options }) ?? null, event: null });
  }

  /** A say as the game asked it. */
  say(q: Say): void {
    const { channel, whenBusy, ...play } = q.options;
    if (this.recordedPicks.value) {
      const key = pickedKey(q.picked);
      this.lines.set(q.instance, { handle: key !== null && q.state !== "refused" ? this.target.line?.(key, play) ?? null : null, event: q.event });
      return;
    }
    if (q.random !== undefined) this.target.seed(q.random);
    const args: Record<string, string> = {};
    // A value recorded as `*` matched only wildcards (a value that wasn't a label): left out, it reads its default instead.
    for (const [k, v] of Object.entries(q.args)) if (v !== "*") args[k] = v;
    const handle = this.target.say?.(q.event, { ...play, args, ...(channel !== undefined ? { channel } : {}), ...(whenBusy !== undefined ? { whenBusy } : {}) }) ?? null;
    this.lines.set(q.instance, { handle, event: q.event });
    if (q.state === "queued") return; // compared when it starts (`sayState`)
    const picked = handle && handle.state !== "ended" && handle.key !== "" ? handle.key : null;
    this.notePick(q.instance, q.event, q.t, picked, pickedKey(q.picked));
  }

  /** A queued say decided when it started: compare that pick (the replayed one may still wait: then nothing yet). */
  sayState(q: SayState): void {
    const l = this.lines.get(q.instance);
    if (!l || l.event === null || this.recordedPicks.value) return;
    if (q.state === "playing" && l.handle && l.handle.key !== "") this.notePick(q.instance, l.event, q.t, l.handle.key, pickedKey(q.picked));
  }

  /** Stop the line or say the take calls `instance`; false when it isn't one. */
  stop(instance: number, fade: number): boolean {
    const line = this.lines.get(instance);
    if (!line) return false;
    line.handle?.stop(fade);
    this.lines.delete(instance);
    return true;
  }

  stopAll(fade: number): void {
    for (const l of this.lines.values()) l.handle?.stop(fade);
    this.lines.clear();
  }

  private notePick(instance: number, event: string, t: number, picked: string | null, recorded: string | null): void {
    const before = this.pickDifferences.value;
    if (picked === recorded) {
      if (!before.has(instance)) return;
      const next = new Map(before);
      next.delete(instance);
      this.pickDifferences.value = next;
      return;
    }
    this.pickDifferences.value = new Map(before).set(instance, { instance, event, t, picked, recorded });
  }
}
