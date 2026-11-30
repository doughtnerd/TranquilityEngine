/**
 * @internal A World's behaviour lifecycle (ADR 0007, 0011, 0018, 0026, 0303; split out of World in 0528): the one
 * place a component's state changes (awake on first activation, then onEnable / onDisable on transitions), the
 * start() queue, the per-frame hook lists in execution order, engine-scheduled waits, behaviour messages, and the
 * rules every hook call shares (the edit-mode gate, errors and rejected promises logged, who is running noted).
 *
 * It reads the World's tree only through `LifecycleHost`; the World owns nodes, components and the frame.
 */
import { Component, GameBehavior, type FrameHook, type PendingWait } from "./Component";
import { removeItem } from "./removeItem";
import { _running } from "./runningScript";
import type { TimeState } from "./World";

/** What the lifecycle reads from its World's tree. */
export interface LifecycleHost {
  /** Whether node `e` is active in the hierarchy and in the World (under its root). */
  isNodeLive(e: number): boolean;
  /** Whether node `e` is in a subtree being edited (ADR 0026). */
  inEditMode(e: number): boolean;
  /** A component became active or inactive (the World's `structureVersion` moves). */
  activeChanged(): void;
  /** Each node's place in a depth-first walk of the tree (parents before children, siblings in order), up to date. */
  treeOrder(): Int32Array;
}

export const FRAME_HOOKS: readonly FrameHook[] = ["fixedUpdate", "update", "lateUpdate"];

export class BehaviourLifecycle {
  /** Pending `wait.*` promises (ADR 0018); `Waits` adds to it through `World._waits`. */
  waits: PendingWait[] = [];
  private readonly hookLists: Record<FrameHook, GameBehavior[]> = { fixedUpdate: [], update: [], lateUpdate: [] };
  private pendingStart: GameBehavior[] = [];
  /** The hook lists and start queue need sorting again (a behaviour was added, or the tree changed). */
  private unsorted = false;
  private suspendDepth = 0;
  /** Components whose state changed inside a batch, brought up to date when it ends. */
  private readonly deferred = new Set<Component>();

  constructor(private readonly host: LifecycleHost) {}

  /** The tree's order changed (a node added, moved or removed): hooks are sorted again before they next run. */
  orderChanged(): void {
    this.unsorted = true;
  }

  /** A component was just attached: list a behaviour's frame hooks. `refresh` brings its state up afterwards. */
  track(c: Component): void {
    if (!(c instanceof GameBehavior)) return;
    for (const hook of FRAME_HOOKS) if (typeof (c as unknown as Record<string, unknown>)[hook] === "function") this.hookLists[hook].push(c);
    this.unsorted = true;
  }

  /**
   * Bring a component's lifecycle state up to date: awake on first activation, then onEnable/onDisable on
   * transitions. Inside a batch the change waits for its end (and is made then, in tree order).
   */
  refresh(c: Component): void {
    if (c._destroyed) return;
    if (this.suspendDepth > 0) {
      this.deferred.add(c);
      return;
    }
    const e = c._node.entity;
    const nodeActive = this.host.isNodeLive(e);
    if (!c._awoken) {
      if (!nodeActive) return; // Unity semantics: awake waits until the node is first active.
      c._awoken = true;
      if (c instanceof GameBehavior && c.awake) this.invoke(c, "awake");
      if (c._destroyed) return;
    }
    const active = nodeActive && c._enabled;
    if (active === c._active) return;
    this.host.activeChanged();
    if (active) {
      c._active = true;
      if (!this.host.inEditMode(e) || c._activatesInEditMode) c._onActivate();
      if (c instanceof GameBehavior) {
        if (c.onEnable) this.invoke(c, "onEnable");
        if (!c._started && !this.pendingStart.includes(c)) {
          this.pendingStart.push(c);
          this.unsorted = true;
        }
      }
    } else {
      this.deactivate(c);
      if (c instanceof GameBehavior) this.cancelAsync(c);
    }
  }

  /** Defer state changes made inside `fn` until it returns (also when it throws), then make them in tree order. */
  batch<T>(fn: () => T): T {
    this.suspendDepth++;
    try {
      return fn();
    } finally {
      this.suspendDepth--;
      if (this.suspendDepth === 0 && this.deferred.size) {
        const list = [...this.deferred];
        this.deferred.clear();
        const order = this.host.treeOrder();
        list.sort((a, b) => order[a._node.entity] - order[b._node.entity] || a._seq - b._seq);
        for (const c of list) this.refresh(c);
      }
    }
  }

  /** A component is being removed: onDisable if it was active, then a behaviour's onDestroy (if it woke), and it leaves the lists. */
  removing(c: Component): void {
    if (c._active) this.deactivate(c);
    if (c instanceof GameBehavior) {
      if (c._awoken && c.onDestroy) this.invoke(c, "onDestroy");
      this.cancelAsync(c);
      this.untrack(c);
    }
  }

  /** A script reload replaces `old` (ADR 0125): it stops as if disabled (its waits and async flows end with it). */
  retiring(old: Component): void {
    if (old._active) this.deactivate(old);
    if (old instanceof GameBehavior) this.cancelAsync(old);
  }

  /** `next` takes `old`'s place in the hook lists and the batch; `refresh(next)` then starts it where `old` was. */
  replaced(old: Component, next: Component): void {
    if (old instanceof GameBehavior) this.untrack(old);
    this.track(next);
    if (this.deferred.delete(old)) this.deferred.add(next);
  }

  /**
   * Step 3: call start() on behaviours enabled since the last frame. With `deadline` (a `performance.now()` time, ADR
   * 0548's activation), it stops once that has passed, keeps the rest for the next call, and also runs the starts of
   * behaviours those starts enabled. Returns whether none is left.
   */
  runPendingStarts(deadline?: number): boolean {
    if (!this.pendingStart.length) return true;
    this.sortIfUnsorted();
    const list = this.pendingStart;
    this.pendingStart = [];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b._destroyed || !b._active || b._started) continue;
      b._started = true;
      if (b.start) this.invoke(b, "start");
      if (deadline !== undefined && i + 1 < list.length && performance.now() >= deadline) {
        this.pendingStart = [...list.slice(i + 1), ...this.pendingStart];
        return false;
      }
    }
    if (deadline !== undefined && this.pendingStart.length) return performance.now() < deadline ? this.runPendingStarts(deadline) : false;
    return this.pendingStart.length === 0;
  }

  /** Call `hook` (no arguments) on every active behaviour that defines it, in execution order (ADR 0548's World callbacks). */
  broadcast(behaviours: readonly GameBehavior[], hook: "onWorldPause" | "onWorldResume"): void {
    for (const b of behaviours) if (b._active && !b._destroyed && typeof b[hook] === "function") this.invoke(b, hook);
  }

  /** Run one per-frame hook on all active, started behaviours. */
  runHook(hook: FrameHook): void {
    this.sortIfUnsorted();
    const list = this.hookLists[hook];
    const n = list.length; // behaviours added during this pass wait for the next one
    for (let i = 0; i < n; i++) {
      const b = list[i];
      if (b._active && b._started && !b._destroyed) this.invoke(b, hook);
    }
  }

  /** Resolve engine-scheduled waits for a phase (ADR 0018). */
  resolveWaits(phase: "update" | "fixed", t: TimeState): void {
    if (!this.waits.length) return;
    const keep: PendingWait[] = [];
    const ready: PendingWait[] = [];
    for (const w of this.waits) {
      if (w.owner._destroyed || !w.owner._active) continue; // cancelled
      let done: boolean;
      if (phase === "fixed") done = w.kind === "fixed" && t.fixedStepCount > w.target;
      else if (w.kind === "seconds") done = t.time >= w.target;
      else if (w.kind === "realtime") done = t.realtimeSinceStartup >= w.target;
      else if (w.kind === "frame") done = t.frameCount > w.target;
      else if (w.kind === "until") done = safePredicate(w);
      else done = false;
      (done ? ready : keep).push(w);
    }
    this.waits = keep;
    for (const w of ready) w.resolve();
  }

  /**
   * Deliver a behaviour message (ADR 0303): call method `name` with `args` on each node's active GameBehaviors that
   * define it, each node once (repeats and destroyed nodes skipped), its components snapshotted first.
   */
  sendMessage(nodes: Iterable<{ readonly entity: number; readonly isValid: boolean }>, componentsOf: (e: number) => readonly Component[], name: string, args: readonly unknown[]): void {
    const seen = new Set<number>();
    for (const node of nodes) {
      if (seen.has(node.entity) || !node.isValid) continue;
      seen.add(node.entity);
      for (const c of [...componentsOf(node.entity)]) {
        if (c instanceof GameBehavior && c.isActiveAndEnabled && typeof (c as unknown as Record<string, unknown>)[name] === "function") this.invoke(c, name, args);
      }
    }
  }

  /** The active-to-inactive transition every path shares: the built-in deactivation (not in edit mode) and onDisable. */
  private deactivate(c: Component): void {
    c._active = false;
    if (!this.host.inEditMode(c._node.entity) || c._activatesInEditMode) c._onDeactivate();
    if (c instanceof GameBehavior && c.onDisable) this.invoke(c, "onDisable");
  }

  private untrack(b: GameBehavior): void {
    for (const hook of FRAME_HOOKS) removeItem(this.hookLists[hook], b);
    removeItem(this.pendingStart, b);
  }

  /** Call one hook on one behaviour: the edit-mode gate, error and async rules every hook shares. */
  private invoke(b: GameBehavior, hook: string, args: readonly unknown[] = []): void {
    if (this.host.inEditMode(b._node.entity)) return; // scripts don't run in a scene being edited (ADR 0026)
    // ADR 0435: note who runs, for services that say who asked (restored after, so a nested message hook unwinds).
    const outerBehaviour = _running.behaviour, outerHook = _running.hook;
    _running.behaviour = b;
    _running.hook = hook;
    try {
      const result = ((b as unknown as Record<string, unknown>)[hook] as (...a: unknown[]) => unknown).apply(b, args as unknown[]);
      if (result instanceof Promise) {
        result.catch((err) => console.error(`[myco] ${b.constructor.name}.${String(hook)} rejected:`, err));
      }
    } catch (err) {
      console.error(`[myco] ${b.constructor.name}.${String(hook)} threw:`, err);
    } finally {
      _running.behaviour = outerBehaviour;
      _running.hook = outerHook;
    }
  }

  private cancelAsync(b: GameBehavior): void {
    if (this.waits.length) this.waits = this.waits.filter((w) => w.owner !== b);
    if (b._abort) {
      b._abort.abort();
      b._abort = null;
    }
  }

  private sortIfUnsorted(): void {
    if (!this.unsorted) return;
    const order = this.host.treeOrder();
    const cmp = (a: GameBehavior, b: GameBehavior) =>
      ((a.constructor as typeof GameBehavior).executionOrder - (b.constructor as typeof GameBehavior).executionOrder) ||
      order[a._node.entity] - order[b._node.entity] ||
      a._seq - b._seq;
    for (const hook of FRAME_HOOKS) this.hookLists[hook].sort(cmp);
    this.pendingStart.sort(cmp);
    this.unsorted = false;
  }
}

function safePredicate(w: PendingWait): boolean {
  try {
    return !!w.predicate?.();
  } catch (err) {
    console.error("[myco] wait.until predicate threw:", err);
    return true;
  }
}
