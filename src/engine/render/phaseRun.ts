/**
 * ADR 0547 §1: a run through a load's phases, in order, with its deadlines. Each phase says how far it has come and
 * whether it's complete when asked (`check`); the run asks after each frame its owner draws (`tick`) and when a deadline
 * falls due (its own timer), so a World that stops drawing still gets ready.
 *
 * - A phase that makes no progress (its `done` and `total` stay the same) for `PHASE_STALL_MS` counts as done, with a
 *   console warning naming what it was waiting on.
 * - The whole run ends by `deadlineAt` (a `Date.now()` time) whatever its phases do, with a warning.
 *
 * No renderer types: the scene loader runs its asset phases through it, the renderer its readiness phases.
 */
import type { LoadPhase } from "../core/loadProgress";

/** A phase without progress for this long counts as done. */
export const PHASE_STALL_MS = 5000;
/** A whole load reaches readiness within this long, whatever its phases do. */
export const LOAD_DEADLINE_MS = 15000;

/** Where a phase stands. */
export interface PhaseState {
  /** Units done and in all (files, pipelines, captures, frames). */
  readonly done: number;
  readonly total: number;
  /** Nothing is left to wait for. */
  readonly complete: boolean;
  /** What it's waiting on, for the warning when a deadline ends it. */
  readonly waitingOn: string;
}

/** One phase of a run. `check` is first called as the phase begins. */
export interface PhaseStep {
  readonly phase: LoadPhase;
  check(): PhaseState;
}

export interface PhaseRunOptions {
  /** What is getting ready, for warnings (`the load of "scenes/bay.scene.json"`). */
  readonly what: string;
  /** The run ends by then (`Date.now()` time). */
  readonly deadlineAt: number;
  /** Each change of a phase's units, as it begins and as it progresses. */
  readonly report?: (phase: LoadPhase, done: number, total: number) => void;
  /** False: a phase without progress for PHASE_STALL_MS isn't cut (a scene's assets, which must all be in). Default true. */
  readonly stall?: boolean;
}

/** @internal A run through phases with deadlines (ADR 0547 §1). Call `tick()` once to start it. */
export class PhaseRun {
  /** Resolves once every phase is complete or was ended by a deadline, or the run was cancelled. Never rejects. */
  readonly finished: Promise<void>;
  private resolve!: () => void;
  private index = 0;
  private lastDone = NaN;
  private lastTotal = NaN;
  private progressAt = Date.now();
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
    while (this.index < this.steps.length) {
      const step = this.steps[this.index];
      const s = step.check();
      if (s.done !== this.lastDone || s.total !== this.lastTotal) {
        this.lastDone = s.done;
        this.lastTotal = s.total;
        this.progressAt = now;
        report?.(step.phase, s.done, s.total);
      }
      if (s.complete) {
        this.next(now);
        continue;
      }
      if (now >= deadlineAt) {
        console.warn(`[myco] ${what} reached its ${LOAD_DEADLINE_MS / 1000} s deadline in the ${step.phase} phase, still waiting on ${s.waitingOn || "it"}; it counts as ready.`);
        this.finish();
        return;
      }
      if (this.options.stall !== false && now - this.progressAt >= PHASE_STALL_MS) {
        console.warn(`[myco] ${what}: the ${step.phase} phase made no progress for ${PHASE_STALL_MS / 1000} s, waiting on ${s.waitingOn || "it"}; it counts as done.`);
        this.next(now);
        continue;
      }
      break;
    }
    if (this.index >= this.steps.length) {
      this.finish();
      return;
    }
    // Look again when the next deadline falls due, even if no frame is drawn meanwhile.
    if (this.timer !== null) clearTimeout(this.timer);
    const due = Math.min(this.options.stall !== false ? this.progressAt + PHASE_STALL_MS : Infinity, deadlineAt);
    if (!Number.isFinite(due)) return; // nothing falls due: the work's own progress ticks it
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
    this.progressAt = now;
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
