// A graph instance's state machines as the host follows them (ADR 0372, 0549): each machine's current and previous
// state with host-clock seconds in each, from the core's state-entered records. Top machines start in their entry
// state (the core doesn't report it; the first `flushStarted` does); entering a state restarts the machines nested in
// it at their entry (D50) and stops those nested in the state left. `stateInfo` is `Animator.state()`.
import type { AnimatorStateInfo } from "../../types";
import { DEBUG_NONE, reportMachine, reportNode, type DebugReport } from "../debug/report";
import type { MachineMeta } from "./asset";

interface MachineClock {
  /** Local state index; -1 while the machine doesn't run (a nested machine whose state isn't active). */
  current: number;
  previous: number;
  /** Seconds in the current state (host clock), and in the previous one when it was left. */
  time: number;
  previousTime: number;
}

/** A machine (named by its layer, or its node id when nested) entered `to` from `from` (null: its first entry): an `AnimatorStateChanges` record's fields. */
export type StateEntered = (layer: string, from: string | null, to: string) => void;

const EMPTY_STATE: AnimatorStateInfo = Object.freeze({ name: "", time: 0, normalizedTime: 0, weight: 0, transitioningTo: null });

/** @internal A state info a host stage owns and has filled in place each frame (`stateInfo`'s `out`). */
export type AnimatorStateOut = { -readonly [K in keyof AnimatorStateInfo]: AnimatorStateInfo[K] };

function fill(out: AnimatorStateOut, name: string, time: number, normalizedTime: number, weight: number, transitioningTo: string | null): AnimatorStateOut {
  out.name = name;
  out.time = time;
  out.normalizedTime = normalizedTime;
  out.weight = weight;
  out.transitioningTo = transitioningTo;
  return out;
}

/** @internal `out` set to the empty state (no state on the layer), and returned. */
export function emptyInto(out: AnimatorStateOut): AnimatorStateOut {
  return fill(out, "", 0, 0, 0, null);
}

export class MachineClocks {
  private readonly clocks: MachineClock[];
  /** Machines started at their entry state whose first entry hasn't been reported yet. */
  private started: number[];

  constructor(
    private readonly machines: readonly MachineMeta[],
    private readonly report: StateEntered,
  ) {
    this.clocks = machines.map((m) => ({ current: m.parent ? -1 : m.entry, previous: -1, time: 0, previousTime: 0 }));
    this.started = machines.flatMap((m, i) => (m.parent ? [] : [i]));
  }

  /** Machine `m`'s current state, or -1. */
  current(m: number): number {
    return this.clocks[m]?.current ?? -1;
  }

  /** Reports the first entries of machines started at creation (before any later change of the frame). */
  flushStarted(): void {
    if (!this.started.length) return;
    const started = this.started;
    this.started = [];
    for (const m of started) {
      const entry = this.machines[m]!.entry;
      this.push(m, -1, entry);
      this.restartNested(m, entry);
    }
  }

  /** Machine `machine` entered `state` (the core's record); false for a machine the graph doesn't have. */
  entered(machine: number, state: number): boolean {
    const clock = this.clocks[machine];
    if (!clock || !this.machines[machine]) return false;
    const from = clock.current;
    clock.previous = from;
    clock.previousTime = clock.time;
    clock.current = state;
    clock.time = 0;
    this.push(machine, from, state);
    if (from >= 0 && from !== state) this.stopNested(machine, from);
    this.restartNested(machine, state);
    return true;
  }

  /** Running machines' clocks move on by `dt` seconds. */
  advance(dt: number): void {
    const clocks = this.clocks;
    for (let i = 0; i < clocks.length; i++) {
      const c = clocks[i]!;
      if (c.current >= 0) c.time += dt;
    }
  }

  /**
   * `Animator.state()` of machine `m`, from the clocks and this frame's debug report (`report`, null when none could be
   * read): a new object, or with `out`, written into `out` (returned) so a stage reading it every frame allocates nothing.
   */
  stateInfo(m: number, report: DebugReport | null, out?: AnimatorStateOut): AnimatorStateInfo {
    const clock = this.clocks[m];
    const mm = this.machines[m];
    if (!clock || !mm || clock.current < 0) return out ? emptyInto(out) : EMPTY_STATE;
    const rec = report ? reportMachine(report, m) : undefined;
    const blending = rec !== undefined && rec.active !== DEBUG_NONE && rec.duration > 0 && rec.elapsed < rec.duration && clock.previous >= 0;
    if (blending) {
      const root = mm.roots[clock.previous] ?? -1;
      const name = mm.states[clock.previous] ?? "";
      const time = clock.previousTime + rec.elapsed;
      const normalizedTime = reportNode(report!, root)?.normalized ?? 0;
      const weight = 1 - rec.elapsed / rec.duration;
      const to = mm.states[clock.current] ?? null;
      if (out) return fill(out, name, time, normalizedTime, weight, to);
      return { name, time, normalizedTime, weight, transitioningTo: to };
    }
    const name = mm.states[clock.current] ?? "";
    const time = rec ? rec.stateTime : clock.time;
    const normalizedTime = rec ? rec.normalized : 0;
    if (out) return fill(out, name, time, normalizedTime, 1, null);
    return { name, time, normalizedTime, weight: 1, transitioningTo: null };
  }

  private push(machine: number, from: number, state: number): void {
    const meta = this.machines[machine]!;
    this.report(meta.layer ?? meta.node, from >= 0 ? (meta.states[from] ?? null) : null, meta.states[state] ?? "");
  }

  /** Machines nested in `machine`'s `state` restart at their entry (re-initialised on entry, D50). */
  private restartNested(machine: number, state: number): void {
    const machines = this.machines;
    for (let i = 0; i < machines.length; i++) {
      const m = machines[i]!;
      if (m.parent?.machine !== machine || m.parent.state !== state) continue;
      const clock = this.clocks[i]!;
      clock.previous = -1;
      clock.current = m.entry;
      clock.time = 0;
      this.push(i, -1, m.entry);
      this.restartNested(i, m.entry);
    }
  }

  /** Machines nested in `machine`'s `state`, which was left, stop running (no state until it's entered again). */
  private stopNested(machine: number, state: number): void {
    const machines = this.machines;
    for (let i = 0; i < machines.length; i++) {
      const m = machines[i]!;
      if (m.parent?.machine !== machine || m.parent.state !== state) continue;
      const clock = this.clocks[i]!;
      const was = clock.current;
      clock.current = clock.previous = -1;
      clock.time = clock.previousTime = 0;
      if (was >= 0) this.stopNested(i, was);
    }
  }
}
