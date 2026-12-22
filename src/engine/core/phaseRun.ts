/**
 * ADR 0616 §1: a run through a load's phases, in order, with its deadlines. Each phase says how far it has come and
 * whether it's complete when asked (`check`); the run asks after each frame its owner draws (`tick`) and when a deadline
 * falls due (its own timer), so a World that stops drawing still gets ready.
 *
 * - A phase that makes no progress (its `done` and `total` stay the same, and so does the `work` it counts, if any)
 *   for `PHASE_STALL_MS` counts as done, with a console warning naming what it was waiting on.
 * - Time the page's thread was held (one frame that makes shaders for seconds) counts against neither rule (ADR 0820):
 *   the run's own timer coming over a second late shows it.
 * - The whole run ends at `deadlineAt` (a `Date.now()` time), with a warning, unless its phase is getting work done
 *   then (a unit was done in the last `PHASE_STALL_MS`): it goes on while that holds (ADR 0819), as a loading screen
 *   waits for shaders that are still compiling, and ends at the latest `LOAD_LIMIT_MS - LOAD_DEADLINE_MS` after the
 *   deadline whatever its phases do.
 *
 * No renderer types: the scene loader runs its asset phases through it, the renderer its readiness phases.
 */
import type { LoadPhase } from "./loadProgress";

/** A phase without progress for this long counts as done. */
export const PHASE_STALL_MS = 5000;
/** A whole load reaches readiness within this long, unless its phase is still getting work done then (ADR 0819). */
export const LOAD_DEADLINE_MS = 15000;
/**
 * A load that is still getting work done at its deadline reaches readiness within this long, whatever its phases do
 * (ADR 0819). A guard against a phase whose work never ends, not a budget: a load that needs it says so in the log.
 */
export const LOAD_LIMIT_MS = 120000;

/** A run's timer this late means the page's thread was held (ADR 0820): no timer runs during a long frame. */
const HELD_MS = 1000;

/** How long past its deadline a run may go on while its phase gets work done. */
const OVERTIME_MS = LOAD_LIMIT_MS - LOAD_DEADLINE_MS;

/** Where a phase stands. */
export interface PhaseState {
  /** Units done and in all (files, pipelines, captures, frames). */
  readonly done: number;
  readonly total: number;
  /** Nothing is left to wait for. */
  readonly complete: boolean;
  /** What it's waiting on, for the warning when a deadline ends it. */
  readonly waitingOn: string;
  /**
   * A count that rises as the phase gets work done its units don't show yet (shaders made while the batch that needs
   * them is still drawing). A rise is progress, and work done, for the stall and deadline rules; it isn't reported.
   */
  readonly work?: number;
}

/** One phase of a run. `check` is first called as the phase begins. */
export interface PhaseStep {
  readonly phase: LoadPhase;
  check(): PhaseState;
}

export interface PhaseRunOptions {
  /** What is getting ready, for warnings (`the load of "scenes/bay.scene.json"`). */
  readonly what: string;
  /** The run ends then (`Date.now()` time), or while its phase gets work done, `LOAD_LIMIT_MS - LOAD_DEADLINE_MS` later at most. */
  readonly deadlineAt: number;
  /** Each change of a phase's units, as it begins and as it progresses. */
  readonly report?: (phase: LoadPhase, done: number, total: number) => void;
  /** False: a phase without progress for PHASE_STALL_MS isn't cut (a scene's assets, which must all be in). Default true. */
  readonly stall?: boolean;
}

/** @internal A run through phases with deadlines (ADR 0616 §1). Call `tick()` once to start it. */
export class PhaseRun {
  /** Resolves once every phase is complete or was ended by a deadline, or the run was cancelled. Never rejects. */
  readonly finished: Promise<void>;
  private resolve!: () => void;
  private index = 0;
  private lastDone = NaN;
  private lastTotal = NaN;
  /** The phase's `work` count at the last look; -1 before its first. */
  private lastWork = -1;
  private progressAt = Date.now();
  /** When a unit was last done, or a phase completed; −∞ until then (a run that has done nothing isn't working). */
  private doneAt = -Infinity;
  /** When the run's timer is due (`Date.now()` time), or −1 with none set. */
  private timerDue = -1;
  /** The run went on past its deadline (said once). */
  private overtime = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private over = false;

  constructor(
    private readonly steps: readonly PhaseStep[],
    private readonly options: PhaseRunOptions,
  ) {
    this.finished = new Promise<void>((resolve) => (this.resolve = resolve));
  }

  /** Whether it has finished. */
  get done(): boolean {
    return this.over;
  }

  /** Look at the phases again: report progress, move past complete phases, apply the deadlines. */
  tick(): void {
    if (this.over) return;
    const now = Date.now();
    const { what, deadlineAt, report } = this.options;
    // ADR 0820: a timer over a second late means the page's thread was held meanwhile (a frame that made shaders).
    // That time isn't the phase standing still: nothing could be done or reported in it.
    if (this.timerDue >= 0 && now - this.timerDue >= HELD_MS) this.progressAt = this.doneAt = now;
    this.timerDue = -1;
    while (this.index < this.steps.length) {
      const step = this.steps[this.index];
      const s = step.check();
      if (s.done !== this.lastDone || s.total !== this.lastTotal) {
        if (s.done > this.lastDone) this.doneAt = now; // a unit done (not the phase's first look)
        this.lastDone = s.done;
        this.lastTotal = s.total;
        this.progressAt = now;
        report?.(step.phase, s.done, s.total);
      }
      if (s.work !== undefined && s.work !== this.lastWork) {
        if (this.lastWork >= 0) this.progressAt = this.doneAt = now; // not the phase's first look
        this.lastWork = s.work;
      }
      if (s.complete) {
        this.next(now);
        continue;
      }
      if (now >= deadlineAt) {
        const waiting = s.waitingOn || "it";
        const deadline = `its ${LOAD_DEADLINE_MS / 1000} s deadline`;
        if (now >= deadlineAt + OVERTIME_MS) {
          console.warn(`[myco] ${what} reached its ${LOAD_LIMIT_MS / 1000} s limit in the ${step.phase} phase, still waiting on ${waiting}; it counts as ready.`);
          this.finish();
          return;
        }
        if (now - this.doneAt >= PHASE_STALL_MS) {
          const later = this.overtime ? ` and stopped getting work done ${((now - deadlineAt) / 1000).toFixed(1)} s later` : "";
          console.warn(`[myco] ${what} reached ${deadline} in the ${step.phase} phase${later}, still waiting on ${waiting}; it counts as ready.`);
          this.finish();
          return;
        }
        // ADR 0819: still getting work done. Said once, with what it waits on: a load this slow is worth knowing about.
        if (!this.overtime) {
          this.overtime = true;
          console.info(`[myco] ${what} is past ${deadline} in the ${step.phase} phase and goes on while it gets work done (waiting on ${waiting}).`);
        }
      }
      if (this.options.stall !== false && now - this.progressAt >= PHASE_STALL_MS) {
        console.warn(`[myco] ${what}: the ${step.phase} phase made no progress for ${PHASE_STALL_MS / 1000} s, waiting on ${s.waitingOn || "it"}; it counts as done.`);
        this.next(now);
        continue;
      }
      break;
    }
    if (this.index >= this.steps.length) {
      if (this.overtime) console.info(`[myco] ${what} was ready ${((now - deadlineAt) / 1000).toFixed(1)} s past its ${LOAD_DEADLINE_MS / 1000} s deadline.`);
      this.finish();
      return;
    }
    // Look again when the next deadline falls due, even if no frame is drawn meanwhile.
    if (this.timer !== null) clearTimeout(this.timer);
    // Past the deadline: when its work would count as stopped, or the limit.
    const deadlineDue = now < deadlineAt ? deadlineAt : Math.min(this.doneAt + PHASE_STALL_MS, deadlineAt + OVERTIME_MS);
    const due = Math.min(this.options.stall !== false ? this.progressAt + PHASE_STALL_MS : Infinity, deadlineDue);
    if (!Number.isFinite(due)) return; // nothing falls due: the work's own progress ticks it
    this.timerDue = Math.max(due, now);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, Math.max(0, due - now));
  }

  /** Stop now (the renderer was disposed): `finished` resolves. */
  cancel(): void {
    this.finish();
  }

  private next(now: number): void {
    this.index++;
    this.lastDone = this.lastTotal = NaN;
    this.lastWork = -1;
    this.progressAt = now;
    this.doneAt = now; // a phase completed: the next gets a stall's time to show work, past the deadline too
  }

  private finish(): void {
    if (this.over) return;
    this.over = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.resolve();
  }
}

/**
 * @internal Wait for `work` as one phase of a run: its units from `state`, complete when `work` settles. Ends early
 * by the run's deadlines (`work` then goes on unwatched). Rejects with `work`'s error if it failed before then.
 * `changed` gets the function to call when `state` changes, so progress is reported as it happens.
 */
export async function phaseOf(
  phase: LoadPhase,
  work: Promise<unknown>,
  state: () => { done: number; total: number; waitingOn: string },
  options: PhaseRunOptions,
  changed?: (tick: () => void) => void,
): Promise<void> {
  let settled = false;
  let failed: { err: unknown } | null = null;
  const run = new PhaseRun([{ phase, check: () => ({ ...state(), complete: settled }) }], options);
  changed?.(() => run.tick());
  void work.then(
    () => {
      settled = true;
      run.tick();
    },
    (err: unknown) => {
      settled = true;
      failed = { err };
      run.tick();
    },
  );
  run.tick();
  await run.finished;
  if (failed) throw (failed as { err: unknown }).err;
}

/** @internal Ticks every run given to it after each frame; cancels them on dispose. */
export class PhaseRuns {
  private readonly runs = new Set<PhaseRun>();

  /** Start `run` and keep ticking it until it finishes. */
  start(run: PhaseRun): Promise<void> {
    this.runs.add(run);
    void run.finished.then(() => this.runs.delete(run));
    run.tick();
    return run.finished;
  }

  /** Whether a run is in progress. */
  get active(): boolean {
    return this.runs.size > 0;
  }

  tick(): void {
    for (const run of [...this.runs]) run.tick();
  }

  cancel(): void {
    for (const run of [...this.runs]) run.cancel();
    this.runs.clear();
  }
}
