// The zone manager's kernels (ADR 0162 step 5; architecture §5.3, §6; C2b; ADR 0560): one kernel per impulse response
// (an asset or a preset, R10), shared by the zones that use it and prepared through the `ZoneIrService` (the worker
// sends it to the worklet). The budget is one held kernel per core slot; a kernel no slot holds stays resident in LRU
// order while the budget has room, and makes room for a wanted one when it hasn't. A request unanswered after 5 s fails
// the kernel. What holds a kernel (the slots) and what a failure or a preparation changes there stay the manager's: it
// answers through the hooks in `ZoneKernelsDeps`.
import type { ZoneIrService } from "../backend";
import { ZONE_KERNEL_ID_FIRST, ZONE_KERNEL_ID_LAST } from "../wire.generated";

/** @internal [ARCH §5.3]: a kernel not prepared after this long fails the zone, milliseconds. */
export const ZONE_IR_TIMEOUT_MS = 5000;

/** @internal Where a kernel is: asked for (or not yet), prepared, or failed. */
export type ZoneKernelState = "pending" | "ready" | "failed";

/** @internal One kernel main knows of (one per IR key). */
export interface ZoneKernel {
  readonly key: string;
  /** The clip id while held (0 once released or failed). */
  id: number;
  readonly assetUrl?: string;
  readonly preset?: string;
  readonly label: string;
  state: ZoneKernelState;
  frames: number;
  truncated: boolean;
  prepareMs: number;
  requestedAt: number;
  message: string;
  /** Frame number of the last frame a zone in play used it (LRU). */
  lastUsed: number;
}

/** @internal The counters kernels keep (part of the zone manager's `ZoneCounters`). */
export interface ZoneKernelCounters {
  irFailures: number;
  irTruncated: number;
  irPrepares: number;
}

/** @internal What the kernels are built on: the IR service, the budget, and the manager's hooks. */
export interface ZoneKernelsDeps {
  readonly irs: ZoneIrService;
  /** Held kernels at most (one per core slot). */
  readonly budget: number;
  /** The longest IR in seconds. */
  readonly zoneMaxSeconds: number;
  /** The context's rate (kernels are prepared at it). */
  readonly rate: number;
  /** Milliseconds, for the timeout. */
  readonly now: () => number;
  /** An IR asset's URL. */
  readonly url: (path: string) => string;
  readonly counters: ZoneKernelCounters;
  /** A slot holds kernel `id`: it can't be released to make room. */
  held(id: number): boolean;
  /** `k` fails with `message`: whatever holds it lets go. Called before it leaves the budget. */
  failing(k: ZoneKernel, message: string): void;
  /** `k` is prepared (again, after a rebuild): its `frames` are known. */
  prepared(k: ZoneKernel): void;
}

/** @internal The kernels by IR key and by held id (constructed by the zone manager). */
export class ZoneKernels {
  /** The context's rate: kernels are prepared at it. */
  rate: number;
  private readonly byKey = new Map<string, ZoneKernel>();
  private readonly byId = new Map<number, ZoneKernel>();

  constructor(private readonly deps: ZoneKernelsDeps) {
    this.rate = deps.rate;
  }

  /** Hears the IR service's answers (only while the core has zone slots). */
  listen(): void {
    this.deps.irs.onPrepared = (e) => this.onPrepared(e.kernelId, e.frames, e.truncated, e.prepareMs);
    this.deps.irs.onFailed = (e) => this.onFailed(e.kernelId, e.message);
  }

  /**
   * The kernel for a zone's IR (`ir`, an asset path, else `preset`), made on first use. `current` is the zone's kernel
   * so far: an asset that failed before is tried again when a zone's IR changes to it (Failed → Declared).
   */
  forZone(ir: string, preset: string, current: ZoneKernel | null): ZoneKernel {
    const key = ir ? `asset:${ir}` : `preset:${preset}`;
    if (current?.key === key) return current;
    let k = this.byKey.get(key);
    if (!k) {
      k = ir
        ? { key, id: 0, assetUrl: this.deps.url(ir), label: ir, state: "pending", frames: 0, truncated: false, prepareMs: 0, requestedAt: 0, message: "", lastUsed: 0 }
        : { key, id: 0, preset, label: `preset ${preset}`, state: "pending", frames: 0, truncated: false, prepareMs: 0, requestedAt: 0, message: "", lastUsed: 0 };
      this.byKey.set(key, k);
    }
    if (k.state === "failed" && current !== null) {
      k.state = "pending";
      k.message = "";
    }
    return k;
  }

  /** The held kernel with clip id `id`. */
  get(id: number): ZoneKernel | undefined {
    return this.byId.get(id);
  }

  /** A slot used kernel `id` this frame (LRU). */
  touch(id: number, frameNo: number): void {
    const k = this.byId.get(id);
    if (k) k.lastUsed = frameNo;
  }

  /**
   * Asks for the `wanted` kernels (in priority order: active zones, zones with voices, nearby zones) within the budget;
   * LRU kernels outside every slot make room.
   */
  load(wanted: readonly ZoneKernel[], frameNo: number): void {
    for (const k of wanted) k.lastUsed = frameNo;
    for (let n = 0; n < wanted.length; n++) {
      const k = wanted[n]!;
      if (k.id !== 0) continue;
      if (this.byId.size >= this.deps.budget && !this.evictLru(wanted, n)) break;
      this.request(k);
    }
  }

  /** `k` fails with `message`: what holds it lets go, it leaves the budget, and it stays failed until asked for anew. */
  fail(k: ZoneKernel, message: string): void {
    this.deps.counters.irFailures++;
    k.message = message;
    this.deps.failing(k, message);
    this.release(k);
    k.state = "failed";
  }

  /** Kernels asked for longer than `ZONE_IR_TIMEOUT_MS` ago fail. */
  checkTimeouts(): void {
    const t = this.deps.now();
    for (const k of this.byId.values()) {
      if (k.state === "pending" && t - k.requestedAt > ZONE_IR_TIMEOUT_MS) this.fail(k, `timed out after ${ZONE_IR_TIMEOUT_MS / 1000} s`);
    }
  }

  /** Every held kernel is asked for again at `rate` (a new context or core). */
  reprepare(): void {
    const t = this.deps.now();
    for (const k of this.byId.values()) {
      if (k.state === "failed") continue;
      k.state = "pending";
      k.requestedAt = t;
    }
    this.deps.irs.reprepareAll?.(this.rate);
  }

  /**
   * Releases the least recently used kernel that no slot holds and that isn't wanted ahead of `wanted[upTo]`; false if
   * none can go.
   */
  private evictLru(wanted: readonly ZoneKernel[], upTo: number): boolean {
    let victim: ZoneKernel | null = null;
    for (const k of this.byId.values()) {
      if (this.deps.held(k.id)) continue;
      const at = wanted.indexOf(k);
      if (at >= 0 && at < upTo) continue;
      if (!victim || k.lastUsed < victim.lastUsed || (k.lastUsed === victim.lastUsed && wanted.indexOf(victim) >= 0 && at < 0)) victim = k;
    }
    if (!victim) return false;
    this.release(victim);
    return true;
  }

  private request(k: ZoneKernel): void {
    const id = this.allocId();
    if (id === 0) return;
    k.id = id;
    k.state = "pending";
    k.requestedAt = this.deps.now();
    this.byId.set(id, k);
    const maxFrames = Math.max(1, Math.round(this.deps.zoneMaxSeconds * this.rate));
    this.deps.irs.prepare(k.assetUrl !== undefined ? { kernelId: id, assetUrl: k.assetUrl, contextRate: this.rate, maxFrames } : { kernelId: id, preset: k.preset, contextRate: this.rate, maxFrames });
  }

  private allocId(): number {
    for (let id = ZONE_KERNEL_ID_FIRST; id <= ZONE_KERNEL_ID_LAST; id++) if (!this.byId.has(id)) return id;
    return 0;
  }

  /** The kernel leaves the budget (the worker unloads it from the worklet itself). */
  private release(k: ZoneKernel): void {
    if (k.id === 0) return;
    this.byId.delete(k.id);
    this.deps.irs.release(k.id);
    k.id = 0;
    if (k.state !== "failed") k.state = "pending";
  }

  private onPrepared(kernelId: number, frames: number, truncated: boolean, prepareMs: number): void {
    const k = this.byId.get(kernelId);
    if (!k || k.state === "failed") return;
    if (k.state === "pending") {
      this.deps.counters.irPrepares++;
      if (truncated) this.deps.counters.irTruncated++;
    }
    k.state = "ready";
    k.frames = frames;
    k.truncated = truncated;
    if (prepareMs > 0) k.prepareMs = prepareMs;
    this.deps.prepared(k);
  }

  private onFailed(kernelId: number, message: string): void {
    const k = this.byId.get(kernelId);
    if (!k || k.state === "failed") return;
    this.fail(k, message);
  }
}
