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
 * core frame, `CoreSurface`, adopting the same canvas, which input already listens to); `started` is the fallback's. A
 * worker that fails once it has the canvas is replaced (below, "A worker that dies or hangs").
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
 * (`gpuMs`, `passMs`, `drawListsMs`, `drawCalls`, `triangles`, `clusterInstances`, `clusters`, `clusterTriangles`; `pipelinesMade` and `shadersMade` summed over the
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
 * **A frame owed.** A page frame that waited, a resize, or a frame the worker dropped owes the World a frame: when the
 * worker's answer (or the resize) comes, the surface asks for one animation frame, and redraws the World there
 * (`World.redraw`) only if the engine's own frame did not build first, so a paused World still shows its last change and
 * its new size. So does an answer while a row writer waits for the worker (`PageFrame.waiting`: a static cell or an HLOD
 * proxy, for its mesh and then its pipelines), since the writers look in a frame only, or while the worker's core has
 * no room for a buffer, which it tries again in a frame only.
 *
 * **Frames owed end** (task FX29; `owedFrames.ts`): of its own, the surface asks for at most 120 in a row while the
 * worker does not draw them (its core or its device failed the frame, or the present surface is refused, which the
 * worker tries again in a frame only), the page cannot build them, or something goes on waiting, and for one on each of at most three devices in a row lost
 * soon after a frame. Then it stops, once said on the console a reason; the World's next frame of its own, a new size
 * or a new worker begins again, with a whole packet where one was not drawn. A World that draws every frame never
 * comes near it.
 *
 * **Visibility:** while the page is hidden nothing is built, and the worker is told (`visibility`), so it stops
 * drawing; both resume when the page is shown.
 *
 * **A lost device in the worker** (task W5′; `protocol.ts` step 7): the worker's `device` messages are followed by
 * `Graphics.deviceState` and the surface's device report (`workerDevice.ts`), so they read as on the page's core frame.
 * On a loss the frames in flight are dropped (`PagePacer.dropInFlight`) and nothing is built until the worker says the
 * device is ready again; then the next packet brings the worker's tables whole (a full resync: frames the worker
 * answered meanwhile applied nothing) and a frame is owed. `"unavailable"`, after the owner's three requests, is gone
 * for good, as on the page: nothing more is built, and the worker is not replaced for it.
 *
 * **A worker that dies or hangs** (task W5′) is replaced: its `error` or `messageerror` event, a `failed` once it
 * presents, or {@link HANG_MS} of the page's clock (over at least {@link HANG_MIN_FRAMES} page frames) without room and without an answer while the page is shown
 * (`pacing.ts`), each says once on the console what happened and that a new worker takes its place. The old worker is
 * terminated, the frames in flight dropped (ids go on: none is ever sent twice), `Graphics.deviceState` reads `"lost"`
 * until the new worker presents, and the new worker starts as the first did, on a canvas laid over the page's
 * (`canvasStandIn.ts` says why the page canvas itself is never swapped: input listens to it); its first packet is whole
 * (the World's whole state), and a frame is owed. At most {@link MAX_RESTARTS} restarts in a row (the count starts
 * again once a worker answered {@link HEALTHY_FRAMES} frames); when the last fails, the page's own core frame
 * (`WorkerSurfaceOptions.fallback`) draws on a canvas laid over the page canvas, which keeps its listeners, with one
 * console warning. The page's own core frame is also the fallback when the first worker cannot start, on the page
 * canvas itself.
 *
 * **A page half whose module dies** (task FX17; `pageFrame.ts` says how it starts again) is this surface's to wait for:
 * nothing is built meanwhile, the worker lives on with the frame it shows, `Graphics.deviceState` stays `"ready"` (no
 * device is lost), and once the half runs again the frames in flight are dropped and a frame is owed. When its restarts
 * ran out, the page's own core frame draws, as when the workers' did.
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
import { deviceReportOf, followDeviceOwner, type FollowedSurface } from "../../deviceState";
import { ViewportHandle, type EditorViewport } from "../../editorViewport";
import type { SurfaceHandle } from "../../feature/surfaceHandle";
import { Graphics } from "../../Graphics";
import { renderSpace } from "../../renderOrigin";
import type { RenderPolicyPort } from "../../renderPolicy";
import { appliedPixelRatio, noRenderDiagnostics, type ObjectCounts, type PixelGrid, type ReadinessReport, type RenderDiagnostics, type RenderDraw, type RenderSurface } from "../../RenderSurface";
import { internalSize } from "../../upscaling";
import { surfaceOf } from "../../webSurface";
import type { CoreDevice } from "../CoreMemory";
import { coreReport, type CoreReport } from "../coreReport";
import { HEALTHY_FRAMES, MAX_RESTARTS } from "../restartBound";
import { CanvasStandIn } from "./canvasStandIn";
import { MOST_ASKED, OwedFrames } from "./owedFrames";
import type { PacketSink } from "./packetFeed";
import { MAX_FRAMES_IN_FLIGHT, PagePacer } from "./pacing";
import type { PageFrame } from "./pageFrame";
import { isFromWorker, WORKER_PROTOCOL, type FromWorker, type ToWorker } from "./protocol";
import { WorkerDevice } from "./workerDevice";

/** The worker's answer to a frame. */
type Framed = Extract<FromWorker, { type: "framed" }>;

/**
 * A worker surface's own part of its diagnostics (`RenderDiagnostics.features.coreWorker`): the worker's last answer and
 * the pacing. `counters`, `stagesUs` and `passUs` (`coreReport.ts`) are the worker core's as of that answer; absent
 * before the first. A worker started in place of another has answered nothing yet: until it does they are absent again,
 * and what is of the last frame (`views` to `status`, the worker's times) reads as before the first. What is counted
 * since the surface started goes on, with `presented` and its age.
 */
export interface CoreWorkerDiagnostics extends Partial<CoreReport> {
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
  /** Workers started in place of one that died or hung, since the surface started (task W5′). */
  readonly restarts: number;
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
  /** A message from the worker that could not be read (a `Worker`'s; optional for a stand-in that never has one). */
  onmessageerror?: ((event: unknown) => void) | null;
}

/** How a worker surface is made. */
export interface WorkerSurfaceOptions {
  /**
   * The surface drawn on the page when the worker cannot start, or once its restarts ran out, made on `canvas`, a
   * canvas never handed to a worker, already in the page: this surface's own (the one input listens to) when the first
   * worker could not start, one laid over it after (`canvasStandIn.ts`). `createRenderSurface` gives the page's core
   * frame (`CoreSurface`, adopting the canvas).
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
/**
 * `STATUS_OK`; what the worker says of a frame it did not run (`WorkerCore.NOT_RUN`); and of one drawn while the core
 * refuses its canvas or its size (`WorkerCore.NOT_SHOWN`).
 */
const OK = 0, NOT_RUN = -1, NOT_SHOWN = 8;
/** What is of a worker's last frame in {@link CoreWorkerDiagnostics}, of a worker that has answered none. */
const NO_ANSWER = { views: 0, ranges: 0, instances: 0, status: NOT_RUN, workerMs: 0, queuedMs: 0, gpuDoneMs: 0 };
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
  /** The surface's own redraw is running ({@link owe}); how many frames it asked for in a row; why it stopped, as said. */
  private asking = false;
  /** A frame of the World's own built no packet: the surface's next redraw leaves the World a frame to try again itself. */
  private ownTried = false;
  private readonly asked = new OwedFrames();
  private readonly stopsSaid = new Set<string>();
  /** The page's clock when the last frame was sent, and how long after it the worker's device was lost. */
  private sentAt = -Infinity;
  private lostAfterMs = Infinity;
  /** The page half, once started. */
  private page: PageFrame | null = null;
  /** The page's own surface, when the worker could not start. */
  private fallen: RenderSurface | null = null;
  /** What `start` waits for next. */
  private answer: ((answer: StartAnswer) => void) | null = null;
  private readonly pool: ArrayBuffer[] = [];
  /** A frame message's transfer list, filled again for each. */
  private readonly transfer: Transferable[] = [];
  /** The answers buffers the worker handed back, for the next frames to hand it (W11). */
  private readonly answerPool: ArrayBuffer[] = [];
  /** The worker's draws of the last frame it answered, from its draw log (the null build's; W11): `diagnostics().draws`. */
  private draws: readonly RenderDraw[] | null = null;
  /** The worker's statuses already said (`frameFailed`). */
  private readonly failuresSaid = new Set<number>();
  /** The page canvas and the canvases drawn in its place after a restart (`canvasStandIn.ts`). */
  private readonly stand: CanvasStandIn;
  /** The worker's GPU device as `Graphics.deviceState` follows it (`workerDevice.ts`). */
  private readonly followed = new WorkerDevice();
  /** Where this surface stands among those followed: starting, until its page half runs (`deviceState.ts`). */
  private readonly standing: FollowedSurface;
  /** The worker's device is not ready (lost, or gone for good): nothing is built. */
  private deviceHeld = false;
  /** A new worker is being started in place of one that died or hung. */
  private restarting = false;
  /** Restarts in a row (back to 0 once a worker answered `HEALTHY_FRAMES` frames), restarts in all, and the current worker's answers. */
  private attempts = 0;
  private restarts = 0;
  private healthy = 0;
  /** The worker plan's counts and the core's stats from its last answer; the pipelines and shaders made summed over the answers since the last frame built. */
  private drawCalls = 0;
  private triangles = 0;
  /** How much smaller than it is shown the worker drew its last planned frame (`drawnScale.ts`). */
  private drawnScale = 1;
  private gpuMs = NaN;
  private passMs: Record<string, number> | null = null;
  private drawListsMs = 0;
  private pipelinesMade = 0;
  private shadersMade = 0;
  /** What the worker's core counted of what it drew, as last answered (`protocol.ts`' `WorkerCounters`), and where its plan's time went; null before. */
  private counters: Framed["counters"] | null = null;
  private stagesUs: Framed["stagesUs"] | null = null;
  private passUs = 0;
  private readonly answered = { frames: 0, resyncs: 0, ...NO_ANSWER };
  private syncBegan = -1;
  private syncMs = 0;
  private frameMs = 0;
  private readonly disposal: Promise<void>;
  private settleDisposal!: () => void;
  /** The project's background as last parsed into the clock's clear colour (`settings.display.backgroundColor`). */
  private background = "";
  /** The frame's clock; its clear colour rides in the packet's `FrameSettings`, which the worker's core takes whole. */
  private readonly frameClock = { frame: 0, dt: 0, time: 0, fade: 0, origin: [0, 0, 0], clearColor: new Float32Array(3) };
  /** The World's real time at the frame built before, for the fade clock; -1 before the first. */
  private lastRealtime = -1;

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
    this.stand = new CanvasStandIn(this.canvas);
    this.cssSize = new CanvasCssSize(this.canvas);
    this.fill = kind === "editor";
    this.device = options.device ?? "gpu";
    this.clock = options.clock ?? domPageClock();
    this.standing = followDeviceOwner(this, this.followed, true);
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
    const failed = await this.launch();
    if (this.disposed) return false;
    if (failed !== null && !this.transferred) return this.fallBack(failed);
    try {
      if (failed !== null) {
        // It failed once it had the canvas: a new worker takes its place, as for one that dies later.
        this.restarting = true;
        try {
          await this.relaunch(`failed after it was given the canvas (${failed})`);
        } finally {
          this.restarting = false;
        }
        if (this.disposed) return false;
        if (this.fallen) return await this.fallen.started;
      }
      const { PageFrame } = await pageModule;
      const page = await PageFrame.start({ settings: this.settings, pixelGrid: () => this.pixelGrid(), world: () => this.owner, sink: this.sink, disposal: this.disposal, restarted: () => this.pageRestarted(), gaveUp: (why) => this.fallBackLate(`page half ${why}`) });
      if (this.disposed || this.fallen) {
        page?.dispose();
        return this.fallen ? await this.fallen.started : false;
      }
      this.page = page;
      if (page) this.standing.draws();
      return page !== null;
    } catch (err) {
      console.error("[myco] Graphics.renderCore.worker is on, and the core frame could not start in its worker for this World: it draws nothing.", err);
      this.stopWorker();
      this.followed.set("unavailable"); // nothing will be drawn: what a game reads where no other surface is followed
      return false;
    }
  }

  /**
   * Makes a worker, starts it and gives it a canvas never handed over (the page's own the first time, one laid over it
   * after a restart: `canvasStandIn.ts`). Null once it presents; otherwise why not (`transferred` says whether a canvas
   * went to it). The worker is `this.worker` from the moment it is made.
   */
  private async launch(): Promise<string | null> {
    let worker: WorkerLike;
    try {
      worker = (this.options.spawn ?? spawnCoreWorker)();
    } catch (err) {
      return `the worker could not be made: ${String(err)}`;
    }
    this.worker = worker;
    worker.onmessage = (event) => this.message(worker, event.data);
    worker.onerror = (event) => this.workerError(worker, `its script failed: ${String((event as { message?: unknown })?.message ?? event)}`);
    worker.onmessageerror = () => this.workerError(worker, "a message from it could not be read");
    worker.postMessage({ type: "start", protocol: WORKER_PROTOCOL, device: this.device });
    const ready = await this.next(START_WAIT_MS);
    if (this.disposed) return "the surface was disposed";
    if (ready.type !== "ready") return ready.type === "failed" || ready.type === "gone" ? ready.reason : `it answered "${ready.type}" before "ready"`;
    if (ready.protocol !== WORKER_PROTOCOL) return `it speaks protocol ${ready.protocol} and this page ${WORKER_PROTOCOL}`;
    // From here the canvas is the worker's: nobody else can ever draw on it.
    const canvas = this.stand.fresh(this.bufferWidth, this.bufferHeight);
    let offscreen: OffscreenCanvas;
    try {
      offscreen = canvas.transferControlToOffscreen();
    } catch (err) {
      return `its canvas could not be handed to it: ${String(err)}`;
    }
    this.stand.handedOver();
    this.transferred = true;
    this.sentWidth = this.bufferWidth;
    this.sentHeight = this.bufferHeight;
    worker.postMessage({ type: "canvas", canvas: offscreen, width: this.sentWidth, height: this.sentHeight }, [offscreen]);
    const presenting = await this.next(START_WAIT_MS);
    if (this.disposed) return "the surface was disposed";
    if (presenting.type !== "presenting") return presenting.type === "failed" || presenting.type === "gone" ? presenting.reason : `it answered "${presenting.type}"`;
    this.presenting = true;
    this.healthy = 0;
    if (this.clock.hidden()) this.visibility(); // a page hidden while the worker started: it draws nothing until shown
    return null;
  }

  /**
   * Starts new workers in place of the current one, which died or hung (`reason`, for the console), until one presents
   * or {@link MAX_RESTARTS} in a row failed; then the page draws (the file's header, "A worker that dies or hangs").
   */
  private async relaunch(reason: string): Promise<void> {
    for (;;) {
      if (this.disposed || this.fallen) return;
      if (this.attempts >= MAX_RESTARTS) {
        this.fallBackLate(`worker ${reason}, after ${MAX_RESTARTS} restarts in a row`);
        return;
      }
      this.attempts++;
      this.restarts++;
      console.warn(`[myco] Graphics.renderCore.worker is on, and the core frame's worker ${reason}: a new worker takes its place (restart ${this.attempts} of ${MAX_RESTARTS} in a row).`);
      this.killWorker();
      this.followed.set("lost");
      this.followed.nextWorker();
      this.deviceHeld = false;
      const failed = await this.launch();
      if (this.disposed) return;
      if (failed === null) {
        this.followed.set("ready");
        this.page?.deviceReplaced(); // the new worker's core holds nothing: its first packet brings the World whole, and its bytes
        this.asked.again(); // (the restarts in a row are bounded above)
        this.owe();
        return;
      }
      reason = `could not be started again (${failed})`;
    }
  }

  /** The worker died or hung (`reason`, for the console): a new one takes its place, unless one is already starting. */
  private restart(reason: string): void {
    if (this.disposed || this.fallen || this.restarting) return;
    this.restarting = true;
    void this.relaunch(reason).finally(() => (this.restarting = false));
  }

  /**
   * Terminates the worker at once, without asking it to let go (it is dead or hung), drops what it had in flight and
   * forgets what it answered: the next one has answered nothing.
   */
  private killWorker(): void {
    const worker = this.worker;
    this.worker = null;
    this.presenting = false;
    this.pacer.dropInFlight();
    this.forgetAnswers();
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
  }

  /**
   * What the surface keeps of a worker's last answer, as before the first. Not what is counted over the surface's
   * workers (`frames`, `resyncs`; the pipelines and shaders made since the last frame built, which were made), nor the
   * statuses already said on the console.
   */
  private forgetAnswers(): void {
    Object.assign(this.answered, NO_ANSWER);
    this.counters = null;
    this.stagesUs = null;
    this.passUs = 0;
    this.draws = null;
    this.drawCalls = 0;
    this.triangles = 0;
    this.drawnScale = 1;
    this.gpuMs = NaN;
    this.passMs = null;
    this.drawListsMs = 0;
  }

  /**
   * The worker's restarts, or the page half's, ran out (`what`: which, and its last failure): said once, and the page's
   * own core frame draws from now on, on a canvas laid over the page canvas (which input still listens to). The page
   * half lets go of the page's one core first, for the fallback to take.
   */
  private fallBackLate(what: string): void {
    if (this.disposed || this.fallen) return;
    console.warn(`[myco] Graphics.renderCore.worker is on, and the core frame's ${what}: this World's core frame draws on the page instead.`);
    this.killWorker();
    this.followed.dispose(); // the fallback's own device is followed from now on
    this.page?.dispose();
    this.page = null;
    this.stopListening();
    const canvas = this.stand.fresh(this.bufferWidth, this.bufferHeight);
    canvas.style.objectFit = "";
    this.fallen = this.options.fallback(canvas);
  }

  /**
   * The page half's core died and runs again (`pageFrame.ts`): the frames in flight were the one before's (their answers
   * name its rows), its first packet is whole, and the World is owed that frame.
   */
  private pageRestarted(): void {
    this.pacer.dropInFlight();
    this.asked.again(); // (its restarts in a row are bounded there)
    this.owe();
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
    this.followed.dispose(); // the fallback's own device is followed from now on
    // The fallback sizes and observes the canvas itself: the page canvas, never handed over.
    this.resizeObserver.disconnect();
    this.cssSize.dispose();
    this.stopListening();
    this.canvas.style.objectFit = "";
    const fallen = (this.fallen = this.options.fallback(this.canvas));
    return fallen.started;
  }

  /** A line the worker's core warns of, on the page's console: with a material's file for its row while the page half that wrote it is there. */
  private warned(data: Extract<FromWorker, { type: "warned" }>): void {
    console.warn(this.page?.named(data.text, data.id) ?? data.text);
  }

  /** A message from `worker`. */
  private message(worker: WorkerLike, data: unknown): void {
    if (!isFromWorker(data)) return;
    if (data.type === "disposed") {
      worker.terminate();
      return;
    }
    if (data.type === "warned") {
      this.warned(data);
      return;
    }
    if (worker !== this.worker) return;
    if (data.type === "framed") {
      this.framed(data);
      return;
    }
    if (data.type === "device") {
      this.deviceMessage(data);
      return;
    }
    if (this.answer) {
      this.answer(data);
      return;
    }
    if (data.type === "failed") this.restart(`failed once it presented (${data.reason})`);
  }

  /** The worker's script threw outside a message or failed to load, or a message from it could not be read (`reason`). */
  private workerError(worker: WorkerLike, reason: string): void {
    if (worker !== this.worker) return;
    if (this.answer) this.answer({ type: "gone", reason });
    else this.restart(`stopped: ${reason}`);
  }

  /**
   * The worker's device owner counted a failure or changed state (`protocol.ts` step 7): followed by
   * `Graphics.deviceState`; a loss drops the frames in flight and holds building until the worker says ready, which
   * resyncs and owes a frame (the file's header, "A lost device in the worker").
   */
  private deviceMessage(data: Extract<FromWorker, { type: "device" }>): void {
    this.followed.told(data);
    if (data.state === "ready") {
      if (!this.deviceHeld) return;
      this.deviceHeld = false;
      // The frames answered while the device was lost applied nothing, and the core on the replacement holds no bytes.
      this.page?.deviceReplaced();
      if (this.asked.deviceReplaced(this.lostAfterMs)) this.owe();
      else this.stopped(`its GPU device was lost soon after a frame, ${MAX_RESTARTS + 1} times in a row`, "Nothing new is shown");
      return;
    }
    if (!this.deviceHeld) {
      this.pacer.dropInFlight();
      this.lostAfterMs = this.clock.now() - this.sentAt;
    }
    this.deviceHeld = true; // lost: until ready; unavailable: for good, as on the page
  }

  /** The worker drew a frame and the GPU has done its work: there is room again (the pacing rule). */
  private framed(data: Extract<FromWorker, { type: "framed" }>): void {
    if (this.pool.length < POOLED) this.pool.push(data.buffer);
    const answers = data.answers;
    if (answers && this.answerPool.length < POOLED) this.answerPool.push(answers.buffer);
    // The page's buffer writes, handed back for its next writes (W12a), whatever became of the frame.
    if (data.spares) this.page?.answeredBuffers(null, data.spares);
    if (!this.pacer.answered(data.id)) return; // not a frame in flight (or one dropped): changes nothing
    // The readbacks the worker's core answered, for their readers' drain (`pageBuffers.ts`), before the row writers'
    // `apply`, which may drain them.
    if (data.readbacks) this.page?.answeredBuffers(data.readbacks, null);
    this.page?.framed(data);
    const drew = data.status === OK && !data.dropped;
    if (data.draws) this.draws = data.draws;
    if (++this.healthy >= HEALTHY_FRAMES) this.attempts = 0; // a worker that lasted: its restart no longer counts
    const status = data.status, a = this.answered;
    a.workerMs = data.workerMs;
    a.queuedMs = data.queuedMs;
    a.gpuDoneMs = data.gpuDoneMs;
    this.gpuMs = data.gpuMs;
    this.copyPasses(data.passMs);
    this.drawListsMs = data.drawListsMs;
    this.pipelinesMade += data.pipelinesMade;
    this.shadersMade += data.shadersMade;
    this.counters = data.counters;
    this.stagesUs = data.stagesUs;
    this.passUs = data.passUs;
    const lost = data.dropped || status === NOT_RUN; // its rows are in no picture yet
    const waits = this.page?.waiting() === true;
    if (drew && (data.pipelinesPending > 0 || !waits)) this.asked.again();
    if (this.owed || ((!drew || waits) && this.asked.more())) this.owe();
    else if (!drew) this.stopped(`after ${MOST_ASKED} in a row the worker still does not draw them (its last answer: ${data.dropped ? "the packet refused" : `status ${status}`})`, "What changed last is not shown");
    else if (waits) this.stopped(`after ${MOST_ASKED} in a row the worker still has not taken a mesh, a texture, a cluster page or a buffer`, "What is drawn from it is not shown");
    a.frames++;
    if (lost) {
      a.resyncs++;
      this.page?.resyncNext();
    } else if (status !== OK && status !== NOT_SHOWN) this.frameFailed(status); // (the worker said why it cannot show it)
    a.status = status;
    a.views = data.views;
    a.ranges = data.ranges;
    a.instances = data.instances;
    this.drawCalls = data.drawCalls;
    this.triangles = data.triangles;
    if (data.views > 0) this.drawnScale = data.scale;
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
    return this.page !== null && this.page.running && this.presenting && !this.deviceHeld && this.worker !== null && this.pacer.room() && !this.clock.hidden() && this.drawable();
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
      if (!this.owed || !world || this.disposed || !this.room()) return;
      if (this.ownTried) {
        // The World's own frame was tried since: the next animation frame, unless the World draws there again.
        this.ownTried = false;
        this.owe();
        return;
      }
      this.asking = true;
      try {
        world.redraw(this);
      } finally {
        this.asking = false;
      }
    });
  }

  /** The surface asks for no more frames of its own (`owedFrames.ts`): said once for each `loss`, what the user does not see meanwhile. */
  private stopped(why: string, loss: string): void {
    if (this.stopsSaid.has(loss)) return;
    this.stopsSaid.add(loss);
    console.warn(`[myco] the core frame in a worker stops asking for frames for a World that asks for none itself (paused, or drawn on demand): ${why}. ${loss} until the World draws a frame of its own (a step, an edit, play) or is resized, which tries again. Said once for this reason.`);
  }

  /** The page was hidden or shown: the worker is told (it draws nothing while hidden); shown, an owed frame is asked for. */
  private visibility(): void {
    const worker = this.worker;
    if (!worker || !this.presenting) return;
    const visible = !this.clock.hidden();
    worker.postMessage({ type: "visibility", visible });
    this.pacer.clearStalls(); // the worker draws nothing while hidden: no hang is counted across it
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

  /** Tells the worker to let go, and terminates it once it has (or after {@link DISPOSE_WAIT_MS}). */
  private stopWorker(): void {
    const worker = this.worker;
    if (!worker) return;
    this.worker = null;
    this.presenting = false;
    worker.postMessage({ type: "dispose" });
    const timer = setTimeout(() => worker.terminate(), DISPOSE_WAIT_MS);
    worker.onmessage = (event) => {
      if (!isFromWorker(event.data)) return;
      if (event.data.type === "warned") this.warned(event.data);
      if (event.data.type !== "disposed") return;
      clearTimeout(timer);
      worker.terminate();
    };
    worker.onerror = null;
    worker.onmessageerror = null;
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
    this.stand.place(); // a canvas laid over the page's follows its box
    this.bufferWidth = Math.max(1, Math.round(size.width * this.pixelRatio));
    this.bufferHeight = Math.max(1, Math.round(size.height * this.pixelRatio));
    if (this.fallen) return; // the page's own surface sizes the canvas it draws on
    if (!this.transferred) {
      if (this.canvas.width !== this.bufferWidth) this.canvas.width = this.bufferWidth;
      if (this.canvas.height !== this.bufferHeight) this.canvas.height = this.bufferHeight;
    } else if (this.presenting && (this.bufferWidth !== this.sentWidth || this.bufferHeight !== this.sentHeight)) {
      // The worker's buffer takes the new size with the next frame (the file's header, "Resize"): one is owed.
      this.asked.again();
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
    this.stand.follow(); // a canvas laid over the page's stays on its box, whatever layout did since the last frame
    if (this.fallen) return this.fallen.sync(world);
    this.claim(world);
    this.building = false;
    const page = this.page;
    if (!page || !this.presenting || this.deviceHeld) return;
    const clock = this.clock;
    const began = clock.now();
    if (Graphics._version !== this.appliedQuality) this.applyQuality();
    // The pacing rule (`pacing.ts`): no room, no work; the World's changes wait in the World for the next packet.
    if (!this.pacer.room()) {
      const shown = !clock.hidden();
      this.pacer.waited(shown);
      this.owed = true;
      this.asked.again(); // the World's own frame, sent late by the surface
      // No answer for as long as a hang takes, shown, over enough page frames: the worker is replaced (the file's header).
      if (shown && this.pacer.hung) this.restart(`did not answer its frames for ${Math.round(this.pacer.stalledMs / 1000)} s (${this.pacer.stalls} page frames)`);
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
    // The core's own count of its frames, as `CoreSurface` gives it and for its reasons: not the World's
    // `time.frameCount`, which stands still while the World is drawn and not stepped.
    clock.frame = (clock.frame + 1) >>> 0;
    clock.dt = time.deltaTime;
    clock.time = time.time;
    // The fade clock (K68), as `CoreSurface` makes it and for its reasons: the World's real time, a 60th of a second for
    // a frame it did not move in. The packet's settings carry it to the worker's core, which fades by it (protocol 15).
    const real = time.realtimeSinceStartup;
    if (this.lastRealtime >= 0 && real > this.lastRealtime) clock.fade += real - this.lastRealtime;
    else clock.fade += 1 / 60;
    this.lastRealtime = real;
    clock.origin[0] = origin.x;
    clock.origin[1] = origin.y;
    clock.origin[2] = origin.z;
    const began = this.clock.now();
    const { summary, packet, uploads } = page.frame(clock);
    const planned = this.clock.now();
    if (packet) {
      const buffer = packet.buffer;
      // The size the frame's views were built for (this frame's pixel grid): the worker sizes its buffer to it (W9′).
      const width = this.bufferWidth, height = this.bufferHeight;
      // The bytes the frame's rows name ride with it (W11), and a buffer for its answers: all transferred.
      const answers = this.answerPool.pop() ?? null;
      const transfer = this.transfer;
      transfer.length = 0;
      transfer.push(buffer);
      if (answers) transfer.push(answers);
      const carried = uploads?.transfer;
      if (carried) for (let i = 0; i < carried.length; i++) transfer.push(carried[i]!);
      const id = this.pacer.sent();
      page.sent(id);
      worker.postMessage({ type: "frame", id, buffer, length: packet.length, width, height, uploads: uploads?.uploads ?? null, answers, spares: uploads?.spares ?? null }, transfer);
      this.sentWidth = width;
      this.sentHeight = height;
      this.owed = false;
      this.asked.sent(this.asking);
      this.sentAt = this.clock.now();
    } else if (page.running) {
      // Nothing to send (the page's core refused the frame, or its packet did not fit): a try of its own, counted as one.
      this.asked.sent(this.asking);
      if (!this.asking) this.ownTried = true;
      if (this.asked.more()) this.owe();
      else this.stopped(`${MOST_ASKED} in a row could not be built on the page (its core had no memory for them, or a part of it threw: said above)`, "What changed last is not shown");
    } // (else it died in this frame: the frame is owed once it runs again, `pageRestarted`)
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
    s.scale = this.drawnScale;
    s.internalWidth = internalSize((s.outputWidth = this.sentWidth), s.scale);
    s.internalHeight = internalSize((s.outputHeight = this.sentHeight), s.scale);
    s.drawCalls = this.drawCalls;
    s.triangles = this.triangles;
    s.gpuMs = this.gpuMs;
    s.passMs = this.passMs;
    s.drawListsMs = this.drawListsMs;
    s.pipelinesMade = this.pipelinesMade;
    s.shadersMade = this.shadersMade;
    const drawn = this.counters; // (none before a worker's first answer: 0, not the last worker's)
    s.clusterInstances = drawn ? drawn.clusterInstances : 0;
    s.clusters = drawn ? drawn.clusters : 0;
    s.clusterTriangles = drawn ? drawn.clusterTriangles : 0;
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
    this.resizeObserver.disconnect();
    this.cssSize.dispose();
    this.stopListening();
    this.followed.dispose();
    if (this.fallen) {
      this.fallen.dispose(); // it removes the canvas it draws on
      this.fallen = null;
    }
    this.page?.dispose();
    this.page = null;
    this.stopWorker();
    this.stand.remove(); // the page canvas, and a canvas laid over it
  }

  diagnostics(): RenderDiagnostics {
    if (this.fallen) return this.fallen.diagnostics();
    const tier = Graphics.tier;
    const quality = { tier: tier.name, pixelRatio: this.pixelRatio, shadows: tier.shadows !== "off", shadowMapSize: SHADOW_MAP_SIZE[tier.shadows], msaa: tier.antialias === "msaa" };
    const out: RenderDiagnostics = { ...noRenderDiagnostics(), started: this.page !== null && this.presenting, quality };
    if (this.transferred) {
      const p = this.pacer;
      const report = this.counters && this.stagesUs ? coreReport(this.counters, this.stagesUs, this.passUs) : null;
      out.features.coreWorker = { ...report, ...this.answered, maxInFlight: p.most, inFlight: p.inFlight, waits: p.waits, presented: p.presented, presentedAgeMs: p.presentedAgeMs, restarts: this.restarts };
    }
    this.page?.diagnose(out.features);
    if (this.draws) out.draws = this.draws;
    const device = deviceReportOf(this);
    if (device) out.device = device;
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
