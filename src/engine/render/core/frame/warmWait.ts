/**
 * @internal The core frame's warm-up wait (ADR 0834; task C4b, `frame/hooks.ts`' `WarmWait`): what the core surface's
 * `warmUp`, `loadReadiness`, `activationReadiness` and `settingsReadiness` await, with the contracts `RenderSurface`
 * gives them (ADR 0616 §1, ADR 0821 gap 17). The core makes pipelines asynchronously at its own pace, two a frame
 * (`render_core::pipeline`); this asks it for keys ahead of their first draw (`CoreHost.warmRequest`) and reads how far
 * it is (`CoreHost.warmProgress`'s drain, and the diagnostics' pipeline counts) until the warm-up is drained: every key asked
 * for is ready or failed, nothing else is left to make, and a frame drawn after the ask compiled nothing (`architecture.md`
 * §3.3). A failed pipeline is done: its draws are skipped and counted, and nothing waits for it.
 *
 * **The rules of a wait** are ADR 0616's (`core/phaseRun.ts`): each phase that makes no progress for 5 s counts as
 * done, the whole wait ends by its deadline (unless still getting work done then, as a load's does), and it never
 * rejects: a core that cannot answer (disposed, or a module without the warm-up) has nothing to wait for. The progress
 * is read on a timer of its own ({@link POLL_MS}) while a wait runs, so a wait needs no frame hook and still ends when
 * frames stop.
 *
 * **Phases.** `shaders`: the core's pipelines made since the wait began (ready and failed), of those and the ones still to
 * make, whoever asked for them: a draw of the World's own as well as the warm-up (`Diagnostics`' pipeline counts); complete
 * when drained. Counted by the warm-up's keys alone, a load whose draws had pipelines in the making showed no progress and
 * was called ready after 5 s, with its fallbacks on the screen (K100). A frame drawn while one is pending is work done
 * (`PhaseState.work`): a browser may take more than 5 s over a single one, and only a World that draws gets them made. Then,
 * for a load and a change of the quality, `lighting`: the World's lights are what a frame was lit by, or
 * can't be had (`RowWriter.settled`: its environment map; ADR 0189), as Babylon's `lightingReadiness` waits for them; then
 * `frame`, reported done at once: a frame drew that compiled nothing is part of the drain, and light is settled only
 * once a frame has it.
 *
 * **Keys.** A warm set's pipeline keys are the core frame's passes' (`render_core::pipeline::keys`). No pass has a
 * pipeline yet (the geometry pass's, C7b, are the first), so {@link warmKeys} gives none and `warmUp` resolves at once;
 * a load's readiness asks with no keys, which still waits for the pipelines the passes' own draws asked for and for a
 * frame drawn after the ask.
 */
import { pipelineTierKey } from "../../../core/graphics";
import { PhaseRun, PhaseRuns, LOAD_DEADLINE_MS, type PhaseState, type PhaseStep } from "../../../core/phaseRun";
import type { World } from "../../../core/World";
import type { WarmContent } from "../../../scene/warmUp";
import { Graphics } from "../../Graphics";
import { STATUS_MEMORY_REFUSED, STATUS_OK } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreFrameContext, CoreReadinessReport, WarmWait, WarmWaitFactory } from "./hooks";

/** How often a running wait reads the core's progress (milliseconds). */
const POLL_MS = 50;

/** Keys a `warm_request` call takes: the host's argument block (`args_ptr`) holds 1024 words. */
const KEYS_A_CALL = 1024;

/**
 * The pipeline keys `set` needs, in `render_core::pipeline::keys`' form. None until a pass of the core frame has
 * pipelines: each pass's task adds its keys here (C7b the geometry pass's first; D19 the whole warm set's).
 */
function warmKeys(_set: WarmContent): readonly number[] {
  return [];
}

/** The core's warm-up progress, as the last read found it. */
interface Progress {
  /** The core answered: false for a core that cannot (then there is nothing to wait for). */
  ok: boolean;
  /** The core's pipelines, the warm-up's and its draws': made (or refused by the device), and asked for and not made. */
  made: number;
  pending: number;
  drained: boolean;
}

class CoreWarmWait implements WarmWait {
  private readonly runs = new PhaseRuns();
  private readonly progress: Progress = { ok: false, made: 0, pending: 0, drained: false };
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Keys a refused request left, asked again at each read until the core has room (`STATUS_MEMORY_REFUSED`). */
  private unsent: readonly number[] | null = null;
  /** The tier whose pipelines the core was last asked to wait for (`settingsReadiness`). */
  private tier = pipelineTierKey(Graphics.tier);
  /** Frames drawn while the core had pipelines to make, as of the last read. */
  private worked = 0;
  private disposed = false;

  constructor(
    private readonly host: CoreHost,
    private readonly lit?: () => boolean,
  ) {}

  warmUp(set: WarmContent, onProgress?: (done: number, total: number) => void): Promise<void> {
    const keys = warmKeys(set);
    if (this.disposed || !keys.length || !this.request(keys)) return Promise.resolve();
    const base = this.made();
    const tell = onProgress
      ? (phase: string, done: number, total: number) => {
          if (phase === "shaders") onProgress(done, total);
        }
      : undefined;
    return this.wait({ what: "the core's warm-up", deadlineAt: Date.now() + LOAD_DEADLINE_MS, base, frame: false, ...(tell ? { report: tell } : {}) });
  }

  loadReadiness(world: World, report: CoreReadinessReport, deadlineAt: number): Promise<void> {
    return this.ready(`World "${world.name}"'s scene load`, deadlineAt, true, report);
  }

  activationReadiness(world: World, deadlineAt: number): Promise<void> {
    return this.ready(`World "${world.name}"'s activation`, deadlineAt, false); // (it draws in the light its load waited for)
  }

  settingsReadiness(world: World, deadlineAt: number): Promise<void> | null {
    if (this.disposed) return null;
    const tier = pipelineTierKey(Graphics.tier);
    if (tier === this.tier) return null; // no change, or this one was asked for already
    this.tier = tier;
    return this.ready(`World "${world.name}"'s graphics quality change`, deadlineAt, true);
  }

  drew(): void {
    if (this.timer !== null && this.progress.pending > 0) this.worked++; // (read while a wait runs only)
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.runs.cancel();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A readiness: asks with no keys (a new wait: a frame drawn from now on), then waits for the drain, the light (`lighting`) and its frame. */
  private ready(what: string, deadlineAt: number, lighting: boolean, report?: CoreReadinessReport): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const base = this.made();
    if (!this.request([])) return Promise.resolve();
    return this.wait({ what, deadlineAt, base, frame: true, lighting, ...(report ? { report } : {}) });
  }

  /** The pipelines made so far: where a wait counts its units from. */
  private made(): number {
    return this.read().made;
  }

  private wait(options: { what: string; deadlineAt: number; base: number; frame: boolean; lighting?: boolean; report?: CoreReadinessReport }): Promise<void> {
    const { base } = options;
    const steps: PhaseStep[] = [{ phase: "shaders", check: () => this.shaders(base) }];
    const { lit } = this;
    if (options.lighting && lit) {
      steps.push({
        phase: "lighting",
        check: () => {
          let complete = true; // (a core that is gone has nothing to wait for)
          try {
            complete = lit();
          } catch {}
          return { done: complete ? 1 : 0, total: 1, complete, waitingOn: "the environment map to light a frame" };
        },
      });
    }
    if (options.frame) {
      // The drain the shaders phase waited for includes a frame drawn since the ask that compiled nothing; one that
      // stalled waits no longer here, since the drain is the only word of a clean frame the core gives (one 5 s
      // stall a wait, as the contract has it, not one a phase twice over).
      steps.push({ phase: "frame", check: () => ({ done: 1, total: 1, complete: true, waitingOn: "" }) });
    }
    const run = new PhaseRun(steps, { what: options.what, deadlineAt: options.deadlineAt, ...(options.report ? { report: options.report } : {}) });
    const finished = this.runs.start(run);
    this.schedule();
    return finished;
  }

  /** The shaders phase from the last read: the pipelines made since `base`, of those and the ones to make. */
  private shaders(base: number): PhaseState {
    const p = this.progress;
    if (!p.ok) return { done: 0, total: 0, complete: true, waitingOn: "" };
    const done = Math.max(0, p.made - base); // (a replaced device makes them anew: fewer than before)
    const total = done + p.pending;
    const complete = p.drained && this.unsent === null;
    const waitingOn = p.pending > 0 ? `${p.pending} of the core's pipelines to make` : "the core's pipelines to settle in a drawn frame";
    return { done, total, complete, waitingOn, work: this.worked };
  }

  /** Reads again after {@link POLL_MS} while a wait runs. */
  private schedule(): void {
    if (this.timer !== null || this.disposed || !this.runs.active) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.disposed) return;
      if (this.unsent) this.request(this.unsent);
      this.read();
      this.runs.tick();
      this.schedule();
    }, POLL_MS);
  }

  /**
   * Asks the core for `keys` (none: only a new wait). False when the core cannot warm (nothing to wait for). A refusal
   * for room keeps the keys to ask again at the next read; a key is never made twice however often it is asked.
   */
  private request(keys: readonly number[]): boolean {
    try {
      const memory = this.host.memory;
      const at = memory.call.args_ptr() >>> 0;
      let status = STATUS_OK;
      let from = 0;
      do {
        const n = Math.min(KEYS_A_CALL, keys.length - from);
        memory.sync();
        const words = memory.u32;
        for (let i = 0; i < n; i++) words[(at >>> 2) + i] = keys[from + i]! >>> 0;
        const answer = this.host.warmRequest(at, n);
        if (answer !== STATUS_OK) status = answer;
        from += n;
      } while (from < keys.length);
      this.unsent = status === STATUS_MEMORY_REFUSED ? keys : null;
      if (status !== STATUS_OK && status !== STATUS_MEMORY_REFUSED) return false;
      this.read();
      return this.progress.ok;
    } catch {
      return false;
    }
  }

  /** Reads the core's progress into {@link progress}. */
  private read(): Progress {
    const p = this.progress;
    try {
      const memory = this.host.memory;
      const at = memory.call.args_ptr() >>> 0;
      p.ok = this.host.warmProgress(at) === STATUS_OK;
      if (p.ok) {
        memory.sync();
        const words = memory.u32, i = at >>> 2;
        p.drained = words[i + 3] === 1;
        const counts = this.host.diagnostics();
        p.made = counts.pipelinesDone + counts.pipelinesFailed;
        p.pending = counts.pipelinesPending;
      }
    } catch {
      p.ok = false;
    }
    return p;
  }
}

/** The warm-up wait's factory: one a core surface, for its life (`hooks.ts`' `registerWarmWait`). */
export const warmWait: WarmWaitFactory = (context: CoreFrameContext, lit?: () => boolean) => new CoreWarmWait(context.host, lit);
