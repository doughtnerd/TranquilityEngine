/**
 * @internal The core frame in a worker, the page's surface (ADR 0834 decision 7; task W1; `core-frame.md` "The worker
 * (w), from f1"): a World's `RenderSurface` whose frame the render core draws and presents in a dedicated worker
 * (`coreWorker.ts`), on the page canvas transferred to it as an `OffscreenCanvas`. `createRenderSurface` makes it for a
 * game World made while `Graphics.renderCore.frame` and `Graphics.renderCore.worker` are both on.
 *
 * **Light at module scope,** like `CoreSurface`: the page half (`pageFrame.ts`, the core's host and the row writers)
 * is imported when the surface starts, and the worker's module is fetched only when the worker is made, so a page with
 * the switch off loads nothing of the worker but this file's code.
 *
 * **Starting** (`started`; the messages are `protocol.ts`'s): the worker is made and told to start (its module, its
 * GPU device and its core); once it is `ready`, the canvas is transferred to it and sized (`presenting`); then the page
 * half starts. Resolves true once the worker presents and the page half has its core; false, with one console error,
 * when either fails after the canvas went to the worker.
 *
 * **A worker that cannot start** (it cannot be made, its module fails to load, it answers `failed` or another protocol
 * before `ready`, or it does not answer within {@link START_WAIT_MS}): the canvas is still the page's, so the surface
 * says so once on the console and hands everything to its fallback (`WorkerSurfaceOptions.fallback`: the page's own
 * core frame, `CoreSurface`, made on the same canvas, which input already listens to); `started` is the fallback's.
 *
 * **A frame**: `sync` runs the page half's scan and row writers; `render` runs the page core's frame, whose last feed
 * packs the frame's rows (`packetFeed.ts`), and posts the packet to the worker, which draws and presents it
 * (`WorkerCore.ts`). **Paced** (task W4′; the rule is `pacing.ts`'s): a page frame builds only when the worker holds
 * fewer than `MAX_FRAMES_IN_FLIGHT` unanswered frames; one without room does no work (the next packet carries what the
 * World changed meanwhile, nothing dropped and nothing queued), nor does one while the page is hidden or the canvas has
 * no size. A packet the worker answers it dropped, or a frame it could not run, makes the next packet whole. A status
 * `execute_frame` answered in the worker that is a failure is said once a status for the surface's life.
 *
 * **`Graphics.frameStats`**, under the keys the page's core frame fills (`frame/frameStats.ts`, `CoreSurface`): the
 * page's own CPU time (`cpuMs`, `syncMs`, `prepareMs` the page core's pack, `passesMs` the post, `submitMs` 0,
 * `frameMs` between frames built), the size the frame was built for, and from the worker's answers the core's stats
 * (`gpuMs`, `passMs`, `drawListsMs`, `drawCalls`, `triangles`; `pipelinesMade` and `shadersMade` summed over the
 * answers since the last frame built). What pacing adds (frames in flight, waits, the presented frame's id and age, the
 * worker's CPU time `workerMs` and its waits) is the surface's diagnostics (`CoreWorkerDiagnostics`): ADR 0832 decision
 * 9 gives the worker's frame stats a record of their own before any is a public `FrameStats` key.
 *
 * **Resize** (task W9′): the canvas keeps its CSS size on the page (it is still the page's element: it takes input and
 * is laid out); its drawing buffer is the worker's. The size travels with each frame (the size the page built its views
 * for), and the worker sizes the canvas and its present surface in the same task as that frame's draw, so a buffer is
 * never shown resized and not drawn into (no flash of black). Between the page's layout and that frame's presentation
 * the browser scales the last frame into the new box; the canvas's `object-fit: cover` keeps that scale uniform (cropped,
 * not stretched) for the frame or two it lasts. A resize, and the device pixel ratio changing, ask for a frame (below).
 *
 * **A frame owed.** A page frame that waited, or a resize, owes the World a frame: when the worker's answer (or the
 * resize) comes, the surface asks for one animation frame, and redraws the World there (`World.redraw`) only if the
 * engine's own frame did not build first, so a paused World still shows its last change and its new size.
 *
 * **Visibility:** while the page is hidden nothing is built, and the worker is told (`visibility`), so it stops
 * drawing; both resume when the page is shown.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { Component } from "../../../core/Component";
import { parseHex } from "../../../core/colorSpace";
import { SHADOW_MAP_SIZE } from "../../../core/graphics";
import type { ProjectSettings } from "../../../core/settings";
import type { World, WorldKind } from "../../../core/World";
import type { WarmContent } from "../../../scene/warmUp";
import { CanvasCssSize } from "../../canvasCssSize";
import { fitCanvas } from "../../canvasFit";
import { ViewportHandle, type EditorViewport } from "../../editorViewport";
import type { SurfaceHandle } from "../../feature/surfaceHandle";
import { Graphics } from "../../Graphics";
import { renderSpace } from "../../renderOrigin";
import type { RenderPolicyPort } from "../../renderPolicy";
import { appliedPixelRatio, noRenderDiagnostics, type ObjectCounts, type PixelGrid, type ReadinessReport, type RenderDiagnostics, type RenderSurface } from "../../RenderSurface";
import { surfaceOf } from "../../webSurface";
import type { CoreDevice } from "../CoreMemory";
import type { PacketSink } from "./packetFeed";
import { MAX_FRAMES_IN_FLIGHT, PagePacer } from "./pacing";
import type { PageFrame } from "./pageFrame";
import { isFromWorker, WORKER_PROTOCOL, type FromWorker, type ToWorker } from "./protocol";

/** A worker surface's own part of its diagnostics (`RenderDiagnostics.features.coreWorker`): the worker's last answer and the pacing. */
export interface CoreWorkerDiagnostics {
  /** Packets the worker took (answered), since the surface started. */
  readonly frames: number;
  /** Of those, packets the worker's core refused whole, and frames it could not run: each made the next packet whole. */
  readonly resyncs: number;
  /** The worker's plan of its last frame: view rows, pass ranges, instance entries (`PlanSummary`). */
  readonly views: number;
  readonly ranges: number;
  readonly instances: number;
  /** What `execute_frame` answered in the worker for its last frame (`STATUS_*`; -1: not run). */
  readonly status: number;
  /** The pacing rule's bound (`pacing.ts`), the frames sent and not answered now, and the page frames that found no room. */
  readonly maxInFlight: number;
  readonly inFlight: number;
  readonly waits: number;
  /** The id of the last frame the worker answered, and its age: ms of the page's clock from its post to its answer. */
  readonly presented: number;
  readonly presentedAgeMs: number;
  /** The worker's times of that frame, ms: its draw's CPU time, its wait before the draw, and the GPU's after it (`protocol.ts`). */
  readonly workerMs: number;
  readonly queuedMs: number;
  readonly gpuDoneMs: number;
}

declare module "../../RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** A worker surface's own part (ADR 0834 decision 7, task W1): see `CoreWorkerDiagnostics`. */
    coreWorker?: CoreWorkerDiagnostics;
  }
}

/** What the surface needs of a `Worker`: a test gives a fake one. */
export interface WorkerLike {
  postMessage(message: ToWorker, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/** How a worker surface is made. */
export interface WorkerSurfaceOptions {
  /**
   * The surface drawn on the page when the worker cannot start, made on `canvas`, this surface's own (not transferred,
   * and already the one input listens to): `createRenderSurface` gives the page's core frame (`CoreSurface`).
   */
  readonly fallback: (canvas: HTMLCanvasElement) => RenderSurface;
  /** Makes the worker. Default: the engine's worker module (`coreWorker.ts`). */
  readonly spawn?: () => WorkerLike;
  /** The worker core's backend (`CoreMemory.ts`'s `CoreDevice`): `"gpu"` (the default), or `"null"` for unit tests. */
  readonly device?: CoreDevice;
  /** The page's clock and what it watches (`PageClock`). Default: the page's own ({@link domPageClock}). */
  readonly clock?: PageClock;
}

/** The page's time, its animation frames, and the two things of the page the surface follows: whether it is hidden, and its device pixel ratio. */
export interface PageClock {
  /** Ms (`performance.now()`). */
  now(): number;
  /** Runs `run` at the page's next animation frame (`requestAnimationFrame`). */
  nextFrame(run: () => void): void;
  /** Whether the page is hidden (`document.hidden`). */
  hidden(): boolean;
  /** Calls `listener` when the page is hidden or shown; returns what stops it. */
  onVisibility(listener: () => void): () => void;
  /** The screen's pixels per CSS pixel (`devicePixelRatio`). */
  pixelRatio(): number;
  /** Calls `listener` when the device pixel ratio changes (the page zoomed, the window moved to another screen); returns what stops it. */
  onPixelRatio(listener: () => void): () => void;
}

/** The page's own clock: `performance`, `requestAnimationFrame`, `document`'s visibility and a `matchMedia` query on the current pixel ratio. */
export function domPageClock(): PageClock {
  return {
    now: () => performance.now(),
    nextFrame: (run) => void requestAnimationFrame(() => run()),
    hidden: () => typeof document !== "undefined" && document.hidden === true,
    onVisibility: (listener) => {
      if (typeof document === "undefined" || typeof document.addEventListener !== "function") return () => {};
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    pixelRatio: () => (typeof window !== "undefined" ? window.devicePixelRatio : 1),
    onPixelRatio: (listener) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
      // A query matches one ratio: when it stops matching, the ratio changed, and the next query is on the new one.
      let query: MediaQueryList | null = null;
      const watch = (): void => {
        query?.removeEventListener("change", changed);
        query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        query.addEventListener("change", changed);
      };
      const changed = (): void => {
        watch();
        listener();
      };
      watch();
      return () => query?.removeEventListener("change", changed);
    },
  };
}

/** How long the worker has to say it is ready (its module, a GPU device, the core) before the page draws instead. */
const START_WAIT_MS = 20_000;
/** How long a disposed worker has to let go of its device before it is terminated anyway. */
const DISPOSE_WAIT_MS = 1_000;
/** `STATUS_OK`, and what the worker says of a frame it did not run (`WorkerCore.NOT_RUN`). */
const OK = 0, NOT_RUN = -1;
/** Packet buffers kept for reuse. */
const POOLED = MAX_FRAMES_IN_FLIGHT + 1;
/** A game World in the worker has no renderer policy to steer. */
const NO_POLICY: RenderPolicyPort = { setPolicy() {} };

/** An answer `start` waits for: the worker's, or why none came. */
type StartAnswer = FromWorker | { readonly type: "gone"; readonly reason: string };

/** The engine's worker module, made as Vite finds it (`new Worker(new URL(...), { type: "module" })`). */
function spawnCoreWorker(): WorkerLike {
  return new Worker(new URL("./coreWorker.ts", import.meta.url), { type: "module", name: "myco-render-core" }) as unknown as WorkerLike;
}

/** See the file's header. */
export class WorkerSurface implements RenderSurface {
  readonly surface: SurfaceHandle;
  readonly started: Promise<boolean>;

  private readonly canvas: HTMLCanvasElement;
  private readonly resizeObserver: ResizeObserver;
  private readonly cssSize: CanvasCssSize;
  private readonly fill: boolean;
  private readonly device: CoreDevice;
  private disposed = false;
  private appliedQuality = -1;
  private pixelRatio = 1;
  private grid: PixelGrid = { width: 0, height: 0, pixelRatio: 1 };
  private owner: World | null = null;
  private viewport: ViewportHandle | null = null;

  /** The worker, while it lives. */
  private worker: WorkerLike | null = null;
  /** The canvas went to the worker (`transferControlToOffscreen`): its drawing buffer is the worker's. */
  private transferred = false;
  /** The worker presents: frames and resizes go to it. */
  private presenting = false;
  /** The drawing buffer's size, and the size the last frame sent was built for. */
  private bufferWidth = 0;
  private bufferHeight = 0;
  private sentWidth = 0;
  private sentHeight = 0;
  /** The page's clock, and what stops its listeners. */
  private readonly clock: PageClock;
  private readonly unlisten: (() => void)[] = [];
  /** The pacing rule's page half (`pacing.ts`). */
  private readonly pacer: PagePacer;
  /** This page frame's `sync` found room: its `render` builds and sends. */
  private building = false;
  /** The World is owed a frame (a frame waited, or the canvas was resized), and an animation frame is asked for it. */
  private owed = false;
  private owedAsked = false;
  /** The page half, once started. */
  private page: PageFrame | null = null;
  /** The page's own surface, when the worker could not start. */
  private fallen: RenderSurface | null = null;
  /** What `start` waits for next. */
  private answer: ((answer: StartAnswer) => void) | null = null;
  private readonly pool: ArrayBuffer[] = [];
  /** The worker's statuses already said (`frameFailed`). */
  private readonly failuresSaid = new Set<number>();
  /** "The worker failed" was said after it started presenting. */
  private brokenSaid = false;
  /** The worker plan's counts and the core's stats from its last answer; the pipelines and shaders made summed over the answers since the last frame built. */
  private drawCalls = 0;
  private triangles = 0;
  private gpuMs = NaN;
  private passMs: Record<string, number> | null = null;
  private drawListsMs = 0;
  private pipelinesMade = 0;
  private shadersMade = 0;
  private readonly answered = { frames: 0, resyncs: 0, views: 0, ranges: 0, instances: 0, status: NOT_RUN, workerMs: 0, queuedMs: 0, gpuDoneMs: 0 };
  private syncBegan = -1;
  private syncMs = 0;
  private frameMs = 0;
  private readonly disposal: Promise<void>;
  private settleDisposal!: () => void;
  /** The project's background as last parsed into the clock's clear colour (`settings.display.backgroundColor`). */
  private background = "";
  /** The frame's clock; its clear colour rides in the packet's `FrameSettings`, which the worker's core takes whole. */
  private readonly frameClock = { frame: 0, dt: 0, time: 0, origin: [0, 0, 0], clearColor: new Float32Array(3) };

  /** Where the page half's packets take their buffers, and whether the worker takes another now. */
  private readonly sink: PacketSink = {
    sending: () => this.presenting && this.pacer.room(),
    mostInFlight: MAX_FRAMES_IN_FLIGHT,
    buffer: (length: number) => {
      const pool = this.pool;
      for (let i = pool.length - 1; i >= 0; i--) {
        if (pool[i]!.byteLength < length) continue;
        const buffer = pool[i]!;
        pool[i] = pool[pool.length - 1]!;
        pool.pop();
        return buffer;
      }
      return new ArrayBuffer(Math.ceil(length / 65536) * 65536);
    },
  };

  constructor(
    private readonly container: HTMLElement,
    private readonly settings: ProjectSettings,
    kind: WorldKind = "runtime",
    private readonly options: WorkerSurfaceOptions,
  ) {
    this.canvas = document.createElement("canvas");
    this.surface = surfaceOf(this.canvas);
    this.canvas.tabIndex = 0;
    this.canvas.style.display = "block";
    this.canvas.style.outline = "none";
    this.canvas.style.touchAction = "none";
    // While the browser shows the last frame in a box resized before the worker's frame at the new size arrives: scaled
    // uniformly and cropped, never stretched (the file's header, "Resize"). Equal aspects otherwise: no effect.
    this.canvas.style.objectFit = "cover";
    container.appendChild(this.canvas);
    this.cssSize = new CanvasCssSize(this.canvas);
    this.fill = kind === "editor";
    this.device = options.device ?? "gpu";
    this.clock = options.clock ?? domPageClock();
    this.pacer = new PagePacer(() => this.clock.now(), MAX_FRAMES_IN_FLIGHT);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.unlisten.push(this.clock.onPixelRatio(() => this.applyQuality()));
    this.unlisten.push(this.clock.onVisibility(() => this.visibility()));
    this.applyQuality();
    this.disposal = new Promise((done) => (this.settleDisposal = done));
    this.started = this.start();
  }

  /** See the file's header, "Starting". */
  private async start(): Promise<boolean> {
    // The page half's code loads while the worker starts.
    const pageModule = import("./pageFrame");
    let worker: WorkerLike;
    try {
      worker = (this.options.spawn ?? spawnCoreWorker)();
    } catch (err) {
      return this.fallBack(`the worker could not be made: ${String(err)}`);
    }
    this.worker = worker;
    worker.onmessage = (event) => this.message(worker, event.data);
    worker.onerror = (event) => this.workerError(worker, event);
    worker.postMessage({ type: "start", protocol: WORKER_PROTOCOL, device: this.device });
    const ready = await this.next(START_WAIT_MS);
    if (this.disposed) return false;
    if (ready.type !== "ready") return this.fallBack(ready.type === "failed" ? ready.reason : ready.type === "gone" ? ready.reason : `it answered "${ready.type}" before "ready"`);
    if (ready.protocol !== WORKER_PROTOCOL) return this.fallBack(`it speaks protocol ${ready.protocol} and this page ${WORKER_PROTOCOL}`);
    try {
      // From here the canvas is the worker's: no fallback can draw on it.
      const offscreen = this.canvas.transferControlToOffscreen();
      this.transferred = true;
      this.sentWidth = this.bufferWidth;
      this.sentHeight = this.bufferHeight;
      worker.postMessage({ type: "canvas", canvas: offscreen, width: this.sentWidth, height: this.sentHeight }, [offscreen]);
      const presenting = await this.next(START_WAIT_MS);
      if (this.disposed) return false;
      if (presenting.type !== "presenting") {
        this.broken(presenting.type === "failed" || presenting.type === "gone" ? presenting.reason : `it answered "${presenting.type}"`);
        return false;
      }
      this.presenting = true;
      if (this.clock.hidden()) this.visibility(); // a page hidden while the worker started: it draws nothing until shown
      const { PageFrame } = await pageModule;
      const page = await PageFrame.start({ settings: this.settings, pixelGrid: () => this.pixelGrid(), world: () => this.owner, sink: this.sink, disposal: this.disposal });
      if (this.disposed) {
        page?.dispose();
        return false;
      }
      this.page = page;
      return page !== null;
    } catch (err) {
      console.error("[myco] Graphics.renderCore.worker is on, and the core frame could not start in its worker for this World: it draws nothing.", err);
      this.stopWorker();
      return false;
    }
  }

  /** The worker's next answer to `start`, or why none came (within `waitMs`; 0: no limit). */
  private next(waitMs: number): Promise<StartAnswer> {
    return new Promise((done) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      this.answer = (answer) => {
        if (timer !== null) clearTimeout(timer);
        this.answer = null;
        done(answer);
      };
      if (waitMs > 0) timer = setTimeout(() => this.answer?.({ type: "gone", reason: `it did not answer within ${waitMs / 1000} s` }), waitMs);
    });
  }

  /** The worker could not start: said once, and the page's own surface draws on the canvas from now on. */
  private fallBack(reason: string): Promise<boolean> {
    console.warn(`[myco] Graphics.renderCore.worker is on, and the core frame's worker could not start (${reason}): this World's core frame draws on the page instead.`);
    this.stopWorker();
    // The fallback sizes and observes the canvas itself.
    this.resizeObserver.disconnect();
    this.cssSize.dispose();
    this.stopListening();
    this.canvas.style.objectFit = "";
    const fallen = (this.fallen = this.options.fallback(this.canvas));
    return fallen.started;
  }

  /** A message from `worker`. */
  private message(worker: WorkerLike, data: unknown): void {
    if (!isFromWorker(data)) return;
    if (data.type === "disposed") {
      worker.terminate();
      return;
    }
    if (worker !== this.worker) return;
    if (data.type === "framed") {
      this.framed(data);
      return;
    }
    if (this.answer) {
      this.answer(data);
      return;
    }
    if (data.type === "failed") this.broken(data.reason);
  }

  /** The worker's script threw outside a message, or failed to load. */
  private workerError(worker: WorkerLike, event: unknown): void {
    if (worker !== this.worker) return;
    const reason = `its script failed: ${String((event as { message?: unknown })?.message ?? event)}`;
    if (this.answer) this.answer({ type: "gone", reason });
    else this.broken(reason);
  }

  /** The worker drew a frame and the GPU has done its work: there is room again (the pacing rule). */
  private framed(data: Extract<FromWorker, { type: "framed" }>): void {
    if (this.pool.length < POOLED) this.pool.push(data.buffer);
    if (!this.pacer.answered(data.id)) return; // not a frame in flight: changes nothing
    const status = data.status, a = this.answered;
    a.workerMs = data.workerMs;
    a.queuedMs = data.queuedMs;
    a.gpuDoneMs = data.gpuDoneMs;
    this.gpuMs = data.gpuMs;
    this.copyPasses(data.passMs);
    this.drawListsMs = data.drawListsMs;
    this.pipelinesMade += data.pipelinesMade;
    this.shadersMade += data.shadersMade;
    if (this.owed) this.owe();
    a.frames++;
    if (data.dropped || status === NOT_RUN) {
      a.resyncs++;
      this.page?.resyncNext();
    } else if (status !== OK) this.frameFailed(status);
    a.status = status;
    a.views = data.views;
    a.ranges = data.ranges;
    a.instances = data.instances;
    this.drawCalls = data.drawCalls;
    this.triangles = data.triangles;
  }

  /** The worker's pass times into the surface's one record (a name keeps its key, as `FrameStats.passMs` promises). */
  private copyPasses(from: Readonly<Record<string, number>> | null): void {
    if (!from) return;
    const into = (this.passMs ??= {});
    for (const name in into) into[name] = 0;
    for (const name in from) into[name] = from[name]!;
  }

  /** Whether a frame built now would be sent: the worker presents and has room, the page is shown and the canvas has a size. */
  private room(): boolean {
    return this.page !== null && this.presenting && this.worker !== null && this.pacer.room() && !this.clock.hidden() && this.drawable();
  }

  /** The canvas is laid out with a size (not `display: none`, not zero-sized): a frame for it has views to draw. */
  private drawable(): boolean {
    const size = this.cssSize.get();
    return size.width > 0 && size.height > 0;
  }

  /**
   * The World is owed a frame (the file's header, "A frame owed"): one animation frame is asked for, which redraws the
   * World if nothing built a frame before it and there is room then. Without room it waits for the worker's next answer,
   * which asks again.
   */
  private owe(): void {
    this.owed = true;
    if (this.owedAsked || this.disposed) return;
    this.owedAsked = true;
    this.clock.nextFrame(() => {
      this.owedAsked = false;
      const world = this.owner;
      if (this.owed && world && !this.disposed && this.room()) world.redraw(this);
    });
  }

  /** The page was hidden or shown: the worker is told (it draws nothing while hidden); shown, an owed frame is asked for. */
  private visibility(): void {
    const worker = this.worker;
    if (!worker || !this.presenting) return;
    const visible = !this.clock.hidden();
    worker.postMessage({ type: "visibility", visible });
    if (visible && this.owed) this.owe();
  }

  private stopListening(): void {
    for (const stop of this.unlisten.splice(0)) stop();
  }

  /** The worker answered `status`, a failure, for a frame: said once a status. */
  private frameFailed(status: number): void {
    if (this.failuresSaid.has(status)) return;
    this.failuresSaid.add(status);
    console.error(`[myco] the core frame was not drawn in its worker: execute_frame returned status ${status}. Said once for this status on this surface.`);
  }

  /** The worker failed once it had the canvas: said once; the World draws nothing (a restart is task W5′'s). */
  private broken(reason: string): void {
    if (this.brokenSaid) return;
    this.brokenSaid = true;
    console.error(`[myco] Graphics.renderCore.worker is on, and the core frame's worker failed after it was given the canvas (${reason}): this World draws nothing.`);
    this.presenting = false;
  }

  /** Tells the worker to let go, and terminates it once it has (or after {@link DISPOSE_WAIT_MS}). */
  private stopWorker(): void {
    const worker = this.worker;
    if (!worker) return;
    this.worker = null;
    this.presenting = false;
    worker.postMessage({ type: "dispose" });
    const timer = setTimeout(() => worker.terminate(), DISPOSE_WAIT_MS);
    worker.onmessage = (event) => {
      if (!isFromWorker(event.data) || event.data.type !== "disposed") return;
      clearTimeout(timer);
      worker.terminate();
    };
    worker.onerror = null;
  }

  /** Fit the canvas to the container and size its drawing buffer: the canvas's own before the transfer, the worker's after. */
  private resize(): void {
    const { width, height, scaleMode } = this.settings.display;
    const cw = this.container.clientWidth || width;
    const ch = this.container.clientHeight || height;
    const size = this.fill ? { width: Math.floor(cw), height: Math.floor(ch) } : fitCanvas(scaleMode ?? "fit", width, height, cw, ch);
    this.canvas.style.width = `${size.width}px`;
    this.canvas.style.height = `${size.height}px`;
    this.cssSize.invalidate();
    this.bufferWidth = Math.max(1, Math.round(size.width * this.pixelRatio));
    this.bufferHeight = Math.max(1, Math.round(size.height * this.pixelRatio));
    if (!this.transferred) {
      if (this.canvas.width !== this.bufferWidth) this.canvas.width = this.bufferWidth;
      if (this.canvas.height !== this.bufferHeight) this.canvas.height = this.bufferHeight;
    } else if (this.presenting && (this.bufferWidth !== this.sentWidth || this.bufferHeight !== this.sentHeight)) {
      // The worker's buffer takes the new size with the next frame (the file's header, "Resize"): one is owed.
      this.owe();
    }
  }

  /** The tier's render scale (ADR 0050) and the screen's pixel ratio, as the page's surfaces apply them. */
  private applyQuality(): void {
    this.appliedQuality = Graphics._version;
    this.pixelRatio = appliedPixelRatio(Graphics.tier.renderScale, this.clock.pixelRatio());
    this.resize();
  }

  pixelGrid(): PixelGrid {
    if (this.fallen) return this.fallen.pixelGrid();
    const size = this.cssSize.get();
    const g = this.grid;
    if (g.width !== size.width || g.height !== size.height || g.pixelRatio !== this.pixelRatio) this.grid = { width: size.width, height: size.height, pixelRatio: this.pixelRatio };
    return this.grid;
  }

  private claim(world: World): void {
    this.owner ??= world;
    if (this.owner !== world) throw new Error(`This render surface draws World "${this.owner.name}"; World "${world.name}" needs its own (ADR 0032).`);
  }

  sync(world: World): void {
    if (this.fallen) return this.fallen.sync(world);
    this.claim(world);
    this.building = false;
    const page = this.page;
    if (!page || !this.presenting) return;
    const clock = this.clock;
    const began = clock.now();
    if (Graphics._version !== this.appliedQuality) this.applyQuality();
    // The pacing rule (`pacing.ts`): no room, no work; the World's changes wait in the World for the next packet.
    if (!this.pacer.room()) {
      this.pacer.waited();
      this.owed = true;
      return;
    }
    if (!this.room()) return; // hidden, or a canvas without a size: nothing to show
    this.building = true;
    page.sync(world);
    this.frameMs = this.syncBegan >= 0 ? began - this.syncBegan : 0;
    this.syncBegan = began;
    this.syncMs = clock.now() - began;
  }

  render(world: World): void {
    if (this.fallen) return this.fallen.render(world);
    this.claim(world);
    const page = this.page, worker = this.worker;
    if (!this.building || !page || !worker || !this.presenting) return;
    this.building = false;
    // The project's background (as `CoreSurface` does), parsed again only when it changes.
    const background = this.settings.display.backgroundColor;
    if (background !== this.background) {
      this.background = background;
      const rgb = parseHex(background);
      const into = this.frameClock.clearColor;
      into[0] = rgb?.[0] ?? 0;
      into[1] = rgb?.[1] ?? 0;
      into[2] = rgb?.[2] ?? 0;
    }
    const clock = this.frameClock, time = world.time, origin = renderSpace(world).frame;
    clock.frame = time.frameCount;
    clock.dt = time.deltaTime;
    clock.time = time.time;
    clock.origin[0] = origin.x;
    clock.origin[1] = origin.y;
    clock.origin[2] = origin.z;
    const began = this.clock.now();
    const { summary, packet } = page.frame(clock);
    const planned = this.clock.now();
    if (packet) {
      const buffer = packet.buffer;
      // The size the frame's views were built for (this frame's pixel grid): the worker sizes its buffer to it (W9′).
      const width = this.bufferWidth, height = this.bufferHeight;
      worker.postMessage({ type: "frame", id: this.pacer.sent(), buffer, length: packet.length, width, height }, [buffer]);
      this.sentWidth = width;
      this.sentHeight = height;
      this.owed = false;
    }
    if (summary.refused) return; // a refused frame leaves the stats as they were
    // The surface's keys, as `CoreSurface` fills them: the page's plan and packet are "prepare", the post "passes"; the
    // core's own stats are the worker's last answer's (the file's header).
    const s = Graphics._frameStats, done = this.clock.now();
    s.syncMs = this.syncMs;
    s.syncParts = "";
    s.prepareMs = planned - began;
    s.passesMs = done - planned;
    s.submitMs = 0;
    s.cpuMs = this.syncMs + (done - began);
    s.frameMs = this.frameMs;
    s.internalWidth = s.outputWidth = this.sentWidth;
    s.internalHeight = s.outputHeight = this.sentHeight;
    s.scale = 1;
    s.drawCalls = this.drawCalls;
    s.triangles = this.triangles;
    s.gpuMs = this.gpuMs;
    s.passMs = this.passMs;
    s.drawListsMs = this.drawListsMs;
    s.pipelinesMade = this.pipelinesMade;
    s.shadersMade = this.shadersMade;
    this.pipelinesMade = this.shadersMade = 0;
    s.coreSeamMs = 0;
    s.backend = "webgpu";
  }

  release(c: Component): void {
    if (this.fallen) return this.fallen.release(c);
    this.page?.release(c);
  }

  releaseWorld(): void {
    if (this.fallen) return this.fallen.releaseWorld();
    this.owner = null;
    this.page?.releaseWorld();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.settleDisposal();
    this.answer?.({ type: "gone", reason: "the surface was disposed" });
    if (this.fallen) {
      this.fallen.dispose(); // it removes the canvas
      this.fallen = null;
      return;
    }
    this.resizeObserver.disconnect();
    this.cssSize.dispose();
    this.stopListening();
    this.page?.dispose();
    this.page = null;
    this.stopWorker();
    this.canvas.remove();
  }

  diagnostics(): RenderDiagnostics {
    if (this.fallen) return this.fallen.diagnostics();
    const tier = Graphics.tier;
    const quality = { tier: tier.name, pixelRatio: this.pixelRatio, shadows: tier.shadows !== "off", shadowMapSize: SHADOW_MAP_SIZE[tier.shadows], msaa: tier.antialias === "msaa" };
    const out: RenderDiagnostics = { ...noRenderDiagnostics(), started: this.page !== null && this.presenting, quality };
    if (this.transferred) {
      const p = this.pacer;
      out.features.coreWorker = { ...this.answered, maxInFlight: p.most, inFlight: p.inFlight, waits: p.waits, presented: p.presented, presentedAgeMs: p.presentedAgeMs };
    }
    return out;
  }

  editorViewport(): EditorViewport {
    if (this.fallen) return this.fallen.editorViewport();
    return (this.viewport ??= new ViewportHandle(() => null, NO_POLICY));
  }

  async warmUp(set: WarmContent, onProgress?: (done: number, total: number) => void): Promise<void> {
    await this.started;
    // The worker's pipelines are made as its frames ask for them: no warm-up reaches it yet (W2).
    if (this.fallen) await this.fallen.warmUp(set, onProgress);
  }

  async loadReadiness(world: World, report: ReadinessReport, deadlineAt: number): Promise<void> {
    await this.started;
    await this.fallen?.loadReadiness?.(world, report, deadlineAt);
  }

  async activationReadiness(world: World, deadlineAt: number): Promise<void> {
    await this.started;
    await this.fallen?.activationReadiness?.(world, deadlineAt);
  }

  settingsReadiness(world: World, deadlineAt: number): Promise<void> | null {
    return this.fallen?.settingsReadiness?.(world, deadlineAt) ?? null;
  }

  reserveObjects<T>(count: (source: T) => ObjectCounts, source: T): void {
    if (this.fallen) return this.fallen.reserveObjects?.(count, source);
    this.page?.reserve(count(source)); // not started: its first frame's capacities say what is held
  }

  async preloadTextures(paths: string[], onProgress?: (p: number) => void): Promise<void> {
    await this.started;
    if (this.fallen) return this.fallen.preloadTextures(paths, onProgress);
    onProgress?.(1);
  }
}
