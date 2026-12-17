/**
 * ADR 0615: a World's lifecycle. One instance per World owns:
 * - its state (`held`, `activating`, `playing`, `paused`, `unloading`, `destroyed`) and the transition rules;
 * - `holdPending` (`WorldConfig.start: "held"`, or a `hold` load still preparing);
 * - the loads in flight (replacing loads: last wins; `unload()` cancels them all), and with them `loading`, `ready`,
 *   `loadProgress` and `whenReady()`.
 *
 * Transitions take effect at the end of the World's frame (now, between frames), and a transition asked for while
 * listeners run waits for them to return. Loading never changes whether the World steps: only `playing` steps.
 *
 * It knows its World only through `LifecycleHost`, and the modules that follow lifecycles (the network session, the
 * audio plugin, the view allocator) through observers (`_observeWorldLifecycle`) and World services: core imports
 * none of them.
 */
import type { LoadProgress } from "./loadProgress";

export const WORLD_STATES = ["held", "activating", "playing", "paused", "unloading", "destroyed"] as const;
/** What a World does (ADR 0615): whether it steps, starts content and sounds. */
export type WorldState = (typeof WORLD_STATES)[number];

/** One change of a World's state or loading flags (`WorldHandle.onChange`). */
export interface WorldChange {
  readonly state: WorldState;
  /** The state before; the same as `state` when only a flag changed. */
  readonly previous: WorldState;
  readonly loading: boolean;
  readonly ready: boolean;
  readonly holdPending: boolean;
}

/** A load or wait ended because its World was unloaded. */
export class WorldUnloadedError extends Error {
  constructor(world: string, what = "It") {
    super(`${what} ended: World "${world}" was unloaded.`);
    this.name = "WorldUnloadedError";
  }
}

/** An `AbortError`, as `fetch` and `AbortSignal` give. */
function abortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/** What the lifecycle needs of its World. */
export interface LifecycleHost {
  readonly name: string;
  /** Tagged `server`: can't be paused or held (it would drop every client). */
  readonly isServer: boolean;
  /** Run `op` at the end of the World's frame, or now between frames. */
  atFrameEnd(op: () => void): void;
  /** Behaviours' `onWorldPause` / `onWorldResume`, at those transitions. */
  broadcast(hook: "onWorldPause" | "onWorldResume"): void;
  /** Entering `playing`: the fixed-step accumulator is zeroed (time starts afresh). */
  enteringPlaying(): void;
  /** After each change: observers, World services, handle listeners. */
  changed(change: WorldChange): void;
}

/** One load the lifecycle tracks (`SceneManager.load`). */
export interface LoadTicket {
  readonly path: string;
  readonly additive: boolean;
  /** It enters `held` at its swap. */
  readonly hold: boolean;
  /** Why it was cancelled (replaced, aborted, its World unloaded), or null. */
  readonly cancelled: Error | null;
  /** Its last reported progress, or null before the first report. */
  readonly progress: LoadProgress | null;
  /** Why it failed or was cancelled once it has settled; null while in flight and when it got ready. */
  readonly error: unknown;
  /** Throws the cancellation, if any: a load calls it after each wait and before its swap. */
  throwIfCancelled(): void;
}

class Ticket implements LoadTicket {
  cancelled: Error | null = null;
  swapped = false;
  error: unknown = null;
  /** Its last reported progress. */
  progress: LoadProgress | null = null;
  private dropSignal: (() => void) | null = null;
  constructor(
    readonly path: string,
    readonly additive: boolean,
    readonly hold: boolean,
    signal: AbortSignal | undefined,
  ) {
    if (signal) {
      const onAbort = () => this.cancel(abortError(`The load of "${path}" was aborted.`));
      signal.addEventListener("abort", onAbort, { once: true });
      this.dropSignal = () => signal.removeEventListener("abort", onAbort);
    }
  }
  cancel(err: Error): void {
    if (this.swapped) return; // past its swap, there's nothing left to cancel
    this.cancelled ??= err;
  }
  throwIfCancelled(): void {
    if (this.cancelled) throw this.cancelled;
  }
  done(): void {
    this.dropSignal?.();
    this.dropSignal = null;
  }
}

interface Waiter {
  resolve(): void;
  reject(err: unknown): void;
}

/** Options from the World's config (`WorldConfig.start`, `activationBudgetMs`). */
export interface LifecycleOptions {
  start?: "playing" | "held";
  activationBudgetMs?: number;
}

const DEFAULT_ACTIVATION_BUDGET_MS = 4;

/** @internal A World's lifecycle (ADR 0615). */
export class WorldLifecycle {
  private current: WorldState = "playing";
  /** The state once every queued transition has applied: calls are checked against it. */
  private target: WorldState = "playing";
  /** Where `resume()` goes: a World paused while held resumes held. */
  private resumeTo: "playing" | "held" = "playing";
  private startHeld = false;
  private budgetMs = DEFAULT_ACTIVATION_BUDGET_MS;
  private readonly inflight = new Set<Ticket>();
  private latest: Ticket | null = null;
  /** The newest replacing load begun: if it failed, the World doesn't have the scene it asked for, whatever came after. */
  private latestReplacing: Ticket | null = null;
  private replacing: Ticket | null = null;
  /** The newest holding load begun, kept after it settles (`lastHoldingLoad`). */
  private latestHolding: Ticket | null = null;
  private waiters: Waiter[] = [];
  private activation: { promise: Promise<void>; resolve(): void; reject(err: unknown): void } | null = null;
  /** How deep `emit` is nested (a listener that changes a loading flag emits inside the change it was told of). */
  private emitting = 0;
  private readonly afterEmit: (() => void)[] = [];
  private lastFlags = "";

  /**
   * ADR 0616: resolves when a load that has swapped in is ready (the renderer's readiness phases); null: ready at the
   * swap (headless Worlds, and until a renderer sets it).
   */
  readiness: ((ticket: LoadTicket) => Promise<void>) | null = null;
  /** ADR 0616/0615: after activation's `start()` calls, resolves when what they made is ready; null: at once. */
  activationReadiness: (() => Promise<void>) | null = null;

  constructor(private readonly host: LifecycleHost) {}

  /** The World's config: whether its first replacing load holds, and activation's budget. */
  configure(options: LifecycleOptions): void {
    if (options.start === "held") {
      if (this.host.isServer) throw new Error(`World "${this.host.name}" is a server World: it can't start held, because holding it would drop every client (ADR 0615).`);
      this.startHeld = true;
    }
    if (options.activationBudgetMs !== undefined) this.budgetMs = options.activationBudgetMs;
  }

  get state(): WorldState {
    return this.current;
  }
  /** Only a playing World steps its systems, scripts and physics. */
  get steps(): boolean {
    return this.current === "playing";
  }
  get alive(): boolean {
    return this.target !== "unloading" && this.target !== "destroyed";
  }
  get loading(): boolean {
    return this.inflight.size > 0;
  }
  get ready(): boolean {
    return this.inflight.size === 0 && !this.failure;
  }
  /**
   * Why the World isn't ready once its loads have settled: the newest replacing load's failure (a later additive load
   * that succeeded doesn't hide it), else the newest load's; null when neither failed.
   */
  private get failure(): unknown {
    return this.latestReplacing?.error || this.latest?.error || null;
  }
  /** The loads in flight, oldest first (the warm recorder times each against its own scene). */
  get loads(): readonly LoadTicket[] {
    return [...this.inflight];
  }
  get holdPending(): boolean {
    if (this.startHeld) return true;
    for (const t of this.inflight) if (t.hold && !t.swapped) return true;
    return false;
  }
  /** A holding load is in flight and hasn't swapped yet: what it instantiates enters `held` with it. */
  get holdingLoad(): boolean {
    for (const t of this.inflight) if (t.hold && !t.swapped) return true;
    return false;
  }
  /**
   * The newest holding load begun (the one that brings a `start: "held"` World its first scene, or a `hold` load), in
   * flight or settled, or null before one: its `error` says whether it failed. Kept after it settles, so a watcher that
   * polls (the lobby's match World, ADR 0662) can't miss a failure that changed no loading flag.
   */
  get lastHoldingLoad(): LoadTicket | null {
    return this.latestHolding;
  }
  /**
   * The newest replacing load's progress while one is in flight (it decides what the World becomes), else the newest
   * additive load's: an additive load beside a replacing one neither resets the bar nor ends it early.
   */
  get loadProgress(): LoadProgress | null {
    let replacing: Ticket | null = null, any: Ticket | null = null;
    for (const t of this.inflight) {
      any = t;
      if (!t.additive) replacing = t;
    }
    return (replacing ?? any)?.progress ?? null;
  }
  /** How many milliseconds of a frame activation's `start()` calls may take. */
  get activationBudgetMs(): number {
    return this.budgetMs;
  }

  // --- Transitions -------------------------------------------------------------------------------------------

  /** The audio fade the last `pause()` asked for, in milliseconds, or null for the default ramp. */
  get audioFadeMs(): number | null {
    return this.fadeMs;
  }
  private fadeMs: number | null = null;

  pause(options: { audioFadeMs?: number } = {}): void {
    this.mustBeAlive("pause()");
    if (this.host.isServer) throw new Error(`World "${this.host.name}" is a server World: pausing it would drop every client, so it can't be paused (ADR 0615).`);
    const t = this.target;
    if (t === "paused") return;
    if (t === "activating") this.illegal("pause()", "held, playing or paused", "Await activate() first.");
    this.resumeTo = t === "held" ? "held" : "playing";
    this.fadeMs = options.audioFadeMs !== undefined && Number.isFinite(options.audioFadeMs) && options.audioFadeMs >= 0 ? options.audioFadeMs : null;
    this.transition("paused", () => this.host.broadcast("onWorldPause"));
  }

  resume(): void {
    this.mustBeAlive("resume()");
    if (this.target !== "paused") return;
    const to = this.resumeTo;
    this.transition(to, () => {
      if (to === "playing") this.host.enteringPlaying();
      this.host.broadcast("onWorldResume");
    });
  }

  activate(): Promise<void> {
    this.mustBeAlive("activate()");
    const t = this.target;
    if (t === "playing") return Promise.resolve();
    if (t === "activating") return this.activation!.promise;
    if (t === "paused") this.illegal("activate()", "held", "Call resume() first.");
    let resolve!: () => void, reject!: (err: unknown) => void;
    const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)));
    this.activation = { promise, resolve, reject };
    this.transition("activating");
    return promise;
  }

  /**
   * @internal ADR 0786 §1.7: `WorldPartition.prepare(…, { hold: true })` holds a playing World (it stops stepping, keeps
   * drawing and streaming) until the cells around a teleport are active; `activate()` then resumes it. True when it
   * holds now; false for a server World (it can't hold) or one that isn't playing (paused, held, activating, unloading).
   */
  holdForStreaming(): boolean {
    if (!this.alive || this.host.isServer || this.target !== "playing") return false;
    this.transition("held");
    return true;
  }

  /** @internal The World: activation's `start()` calls ran and what they made is ready. */
  activated(): void {
    if (this.target !== "activating") return;
    const a = this.activation;
    this.activation = null;
    this.transition("playing", () => this.host.enteringPlaying(), () => a?.resolve());
  }

  /** `unload()`: from now on the World is gone to callers; its pending loads and waits end. */
  unload(): void {
    if (!this.alive) return;
    this.endEverything();
    this.transition("unloading");
  }

  /** @internal Its Engine tore it down (or was disposed): destroyed at once. */
  destroyed(): void {
    if (this.current === "destroyed") return;
    this.endEverything();
    const previous = this.current;
    this.current = this.target = "destroyed";
    this.emit(previous);
  }

  // --- Loads -------------------------------------------------------------------------------------------------

  /** A load begins (`SceneManager.load`). Throws when the World can't load now or the options can't go together. */
  beginLoad(path: string, options: { additive?: boolean; hold?: boolean; signal?: AbortSignal } = {}): LoadTicket {
    const call = `load("${path}")`;
    this.mustBeAlive(call);
    if (this.target === "activating") this.illegal(call, "held, playing or paused", "Await activate() first.");
    const additive = !!options.additive;
    if (options.hold && additive) throw new Error(`${call} with { additive: true, hold: true }: only a replacing load can hold World "${this.host.name}".`);
    if (options.hold && this.host.isServer) throw new Error(`${call} with { hold: true }: World "${this.host.name}" is a server World, and holding it would drop every client (ADR 0615).`);
    if (options.signal?.aborted) throw abortError(`The load of "${path}" was aborted before it began.`);
    const ticket = new Ticket(path, additive, !additive && (!!options.hold || this.startHeld), options.signal);
    if (!additive) {
      this.replacing?.cancel(abortError(`The load of "${this.replacing.path}" was replaced by a load of "${path}".`));
      this.replacing = ticket;
      this.latestReplacing = ticket;
    }
    if (ticket.hold) this.latestHolding = ticket;
    this.inflight.add(ticket);
    this.latest = ticket;
    this.emitFlags();
    return ticket;
  }

  /** The load's preparation reported progress. */
  progress(ticket: LoadTicket, progress: LoadProgress): void {
    (ticket as Ticket).progress = progress;
  }

  /** The load swapped its scene in (at the end of a frame). A holding load enters `held` now. */
  swapped(ticket: LoadTicket): void {
    const t = ticket as Ticket;
    t.swapped = true;
    if (!t.additive) {
      if (this.replacing === t) this.replacing = null;
      this.startHeld = false;
    }
    if (!t.hold) return;
    if (this.target === "paused") this.resumeTo = "held";
    else if (this.target === "playing") this.transition("held");
  }

  /** The load is over: ready (`error` undefined), failed or cancelled. */
  settle(ticket: LoadTicket, error?: unknown): void {
    const t = ticket as Ticket;
    if (!this.inflight.delete(t)) return;
    t.error = error ?? null;
    t.done();
    if (this.replacing === t) this.replacing = null;
    if (this.inflight.size === 0) {
      const waiters = this.waiters;
      this.waiters = [];
      const failed = this.failure;
      for (const w of waiters) failed ? w.reject(failed) : w.resolve();
    }
    this.emitFlags();
  }

  /**
   * Resolves when no load is pending and the latest is ready; at once if nothing is loading. Rejects if the newest
   * replacing load failed (even when a later additive load succeeded) or the newest load did.
   */
  whenReady(): Promise<void> {
    if (!this.alive) return Promise.reject(new WorldUnloadedError(this.host.name, "whenReady()"));
    if (this.inflight.size === 0) {
      const failed = this.failure;
      return failed ? Promise.reject(failed) : Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  // --- Internals ---------------------------------------------------------------------------------------------

  private endEverything(): void {
    const err = new WorldUnloadedError(this.host.name, "The load");
    for (const t of this.inflight) t.cancel(err);
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w.reject(new WorldUnloadedError(this.host.name, "whenReady()"));
    const a = this.activation;
    this.activation = null;
    a?.reject(new WorldUnloadedError(this.host.name, "activate()"));
  }

  private mustBeAlive(call: string): void {
    if (!this.alive) throw new Error(`World "${this.host.name}" has been unloaded; ${call} can't be used on it.`);
  }

  private illegal(call: string, needs: string, hint: string): never {
    throw new Error(`World "${this.host.name}" is ${this.target}; ${call} needs ${needs}. ${hint}`);
  }

  /** Queue a transition to `to` (at the end of the frame, after listeners if they're running). */
  private transition(to: WorldState, during?: () => void, after?: () => void): void {
    this.target = to;
    const apply = () => {
      if (this.current === "destroyed" || this.current === to) {
        after?.();
        return;
      }
      const previous = this.current;
      this.current = to;
      during?.();
      this.emit(previous);
      after?.();
    };
    if (this.emitting > 0) this.afterEmit.push(() => this.host.atFrameEnd(apply));
    else this.host.atFrameEnd(apply);
  }

  private emitFlags(): void {
    this.emit(this.current);
  }

  private emit(previous: WorldState): void {
    const change: WorldChange = { state: this.current, previous, loading: this.loading, ready: this.ready, holdPending: this.holdPending };
    const flags = `${change.state}|${change.loading}|${change.ready}|${change.holdPending}`;
    if (previous === change.state && flags === this.lastFlags) return; // nothing a listener could see changed
    this.lastFlags = flags;
    this.emitting++;
    try {
      this.host.changed(change);
    } finally {
      this.emitting--;
    }
    // Transitions asked for meanwhile apply once the outermost change's listeners have all returned.
    if (this.emitting === 0) while (this.afterEmit.length) this.afterEmit.shift()!();
  }
}

/** Follows every World's lifecycle: the network session and the view allocator (ADR 0615). */
export interface WorldLifecycleObserver<W = unknown> {
  /** After each change of a World's state or loading flags. */
  onChange?(world: W, change: WorldChange): void;
  /**
   * Each Engine frame, for a World that doesn't step (held, activating, paused): the network pump. Runs before
   * activation's slice and the readiness redraw.
   */
  idleFrame?(world: W, dt: number): void;
}

const observers: WorldLifecycleObserver[] = [];

/** @internal Follow every World's lifecycle. Returns the removal. */
export function _observeWorldLifecycle<W>(observer: WorldLifecycleObserver<W>): () => void {
  observers.push(observer as WorldLifecycleObserver);
  return () => {
    const i = observers.indexOf(observer as WorldLifecycleObserver);
    if (i >= 0) observers.splice(i, 1);
  };
}

/**
 * @internal For the World that tells them: call `tell` for each observer, in the order added (ADR 0635). One removed
 * meanwhile (by an earlier observer) isn't told, the others aren't skipped, and one added meanwhile waits for the next.
 */
export function _forEachWorldLifecycleObserver(tell: (observer: WorldLifecycleObserver) => void): void {
  for (const o of [...observers]) if (observers.includes(o)) tell(o);
}
