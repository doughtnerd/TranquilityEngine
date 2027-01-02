/**
 * @internal The worker's half of the core frame in a worker (ADR 0834 decision 7; task W1): the render core, its GPU
 * device and the present surface on the transferred canvas, all in the worker; `execute_frame` run here, once a packet
 * from the page. The messages and their order are `protocol.ts`'s; this class is the worker's logic with the worker
 * itself left out (`coreWorker.ts` wires it to the worker's global scope), so a unit test drives it as the page would,
 * over the core's null-device build.
 *
 * **Starting** (`start`): the core's module, a device of the worker's own (`gpu/DeviceOwner.ts`: `navigator.gpu` is
 * there in a dedicated worker), the core (`CoreHost.create`, a whole-frame host with no feed: nothing in the worker
 * writes rows) attached to it. Then `ready`, or `failed` with the reason. **The canvas** (`canvas`): the core's present
 * surface on it (`present_surface_attach`, then `present_surface_configure` at its size), then `presenting`.
 *
 * **A frame** (`frame`), one a packet, in arrival order, drawn on the worker's own animation frame and never while the
 * last one is on the GPU (task W4′, the pacing rule: `pacing.ts`'s `WorkerPacer`): the canvas and the present surface
 * sized to the frame's own size first, in the same task as its draw, so the browser never shows a buffer resized but not
 * drawn into (W9′); the packet's `Capacities` and `FrameSettings` copied into the arguments area and `frame_begin`
 * called with them (the packet's frame, and where the worker's `prev_world` copy happens, R36), the packet copied into
 * the frame arena the page's capacities sized (the page packed it into an arena of the same size), `packet_apply`,
 * `plan`, then each canvas camera's view row given the present surface (what `frame/present.ts` does on the page: the
 * page's rows carry 0 there), and `execute_frame` on the present surface. The results ring is read after each frame by
 * the frame stats' writer the page's core frame uses (`FrameStatsWriter`, from the passes) and acknowledged. `framed`
 * answers once the GPU has done the frame's work (`GPUQueue.onSubmittedWorkDone`; at once for a frame that submitted
 * nothing), with the frame's id, `execute_frame`'s status (-1 for a frame the core refused), its times and stats, and
 * hands the buffer back. **Hidden** (`visibility`): nothing is drawn until the page is shown again.
 *
 * **Buffers and readbacks** (CM3, seam S0b; `workerBuffers.ts`): a frame's `buffer` uploads are applied with its other
 * uploads, before the packet; after the draw the readbacks the core answered are drained into the frame's `framed`
 * (each in a buffer of its own, transferred) and the frame's `readback` uploads are asked for. Skipped, like the
 * uploads, while the core has no device.
 *
 * **The calls only a core has** (CM3 task W12b): the page's registrations, host passes, cluster bytes and occluders,
 * each applied by a file of its own (`workerRegistry.ts`, `workerPasses.ts`, `workerClusters.ts`, `workerOccluders.ts`)
 * at the step the page's own path makes its call: the first two before the packet, the others between `frame_begin` and
 * `plan`. What the core refuses of them is said on the page's console and counted (`workerRefusals.ts`).
 *
 * **A lost device** (task W5′): the worker's device owner is the page's own module (`gpu/DeviceOwner.ts`: the same
 * loss path, the same three requests, the same `"unavailable"` after them), and the worker tells the page each failure
 * it counts and each state it takes (`device`, `protocol.ts` step 7). While the device is lost no packet is applied:
 * each frame is answered `dropped` with `STATUS_NO_DEVICE`, and the page brings the worker whole once it is ready. When
 * the replacement is ready the core is attached to it and the present surface made again on the same canvas (what
 * `CoreSurface` does on the page); only then does the worker say `"ready"`. **Refused there:** a present surface the
 * core will not make or size is said once and asked for again on later frames, as `CoreSurface` does (the frames of the
 * wait draw nothing onto the canvas); a core that will not attach has nothing to draw on until the next loss, so the
 * worker says `failed` and the page starts another. A worker replaced whole is the page's (`WorkerSurface.ts`).
 *
 * **A core that threw or trapped** (task FX13; `layouts.md`, "A core instance that threw or trapped"): the core's
 * module instance is dead (`CoreMemory.ts`), and a worker has one. Found in the catch of the step whose core call threw
 * (the start, the canvas, a resize, a frame, the device's states), or at the next frame's start for a panic in a
 * callback the browser ran, the worker lets go of the core without asking it anything, destroys its device (which frees
 * every GPU object the dead instance made) and says `failed`, with the module's panic text where it wrote one
 * (`coreDied`). The page then puts a new worker in this one's place, on the path a worker that failed or stopped
 * already takes (`WorkerSurface.ts`: at most three in a row, then the page draws); the frame the death was in is not
 * answered, and counts there as one of the frames lost with the worker.
 *
 * **The device's GPU** is the worker's `navigator.gpu` for the `"gpu"` build; a `Gpu` given to the constructor is used
 * instead, by either build (the null build attaches its recording device each time the owner has a device), so a
 * headless run follows a stand-in GPU's devices through the owner's real loss path.
 *
 * Calls the module's `frame_begin`, `arena_ptr`, `packet_apply` and `results_ack` through `CoreHost.memory.call`:
 * `CoreHost.beginFrame` writes its records from the page's own objects, and the worker's records are the packet's.
 */
import { CAPACITIES, CLUSTER_PAGE, DRAWABLE, FRAME_FLAGS, FRAME_SETTINGS, LOD_GROUP, PACKET_FLAGS, PACKET_HEADER, PACKET_SECTION, STATUS_BAD_ARGUMENT, STATUS_NO_DEVICE, STATUS_NOT_INITIALISED, STATUS_NOT_READY, STATUS_OK, VIEW, VIEW_KIND_CAMERA, VIEW_KIND_PREVIEW } from "../abi";
import { createFrameStats } from "../../frameStats";
import { kernelRefused } from "../clusterKernels";
import { CoreHost, type PlanResult } from "../CoreHost";
import type { CoreDevice } from "../CoreMemory";
import { FRAME_RECORDS_MOST } from "../frameRecords";
import { PLAN_STAGES, type CoreCounters } from "../coreReport";
import { drawnScale } from "../drawnScale";
import { DrawLog } from "../DrawLog";
import { FrameStatsWriter } from "../FrameStatsWriter";
import { createDeviceProvider, type DeviceFailure, type DeviceProvider, type DeviceState } from "../gpu/DeviceOwner";
import { lossUnderAttach } from "../gpu/lossUnderAttach";
import type { Gpu } from "../gpu/webgpu";
import { MAX_RESTARTS } from "../restartBound";
import { DRAWN_COUNTER_NAMES } from "../Results";
import type { RingVisitor } from "../rings";
import { WorkerPacer, workerClock, type WorkerClock } from "./pacing";
import { WORKER_PROTOCOL, type ClusterStats, type FrameAnswers, type FromWorker, type ToWorker, type Upload, type WorkerCounters, type WorkerDraw } from "./protocol";
import { RING, ReusedList } from "./reuse";
import { WorkerAssets } from "./workerAssets";
import { WorkerBuffers, type WorkerBufferAnswer } from "./workerBuffers";
import { ClusterAnswer, WorkerClusters } from "./workerClusters";
import { WorkerOccluders } from "./workerOccluders";
import { WorkerPalettes } from "./workerPalettes";
import { WorkerPasses } from "./workerPasses";
import { WorkerRefusals } from "./workerRefusals";
import { WorkerRegistry } from "./workerRegistry";

/** A `frame` message, as the pacer holds it until its animation frame. */
type FrameMessage = Extract<ToWorker, { type: "frame" }>;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
/** A `framed` answer, as the worker fills it. */
type Answer = Mutable<Extract<FromWorker, { type: "framed" }>>;

function blankAnswer(): Answer {
  return {
    type: "framed",
    id: 0,
    frame: 0,
    status: 0,
    dropped: false,
    views: 0,
    ranges: 0,
    instances: 0,
    drawCalls: 0,
    triangles: 0,
    scale: 1,
    queuedMs: 0,
    workerMs: 0,
    gpuDoneMs: 0,
    gpuMs: 0,
    passMs: null,
    drawListsMs: 0,
    pipelinesMade: 0,
    shadersMade: 0,
    pipelinesPending: 0,
    buffer: new ArrayBuffer(0),
    answers: null,
    draws: null,
    readbacks: null,
    spares: null,
    refusedMeshes: null,
    waitingMeshes: null,
    lostMeshes: null,
    waitingTextures: null,
    lostTextures: null,
    refusedBuffers: null,
    impossibleBuffers: null,
    hostRefusals: 0,
    counters: blankCounters(),
    stagesUs: PLAN_STAGES.map(() => 0),
    passUs: 0,
    passesRan: null,
    clusters: null,
    kernelsRefused: false,
  };
}

function blankCounters(): Mutable<WorkerCounters> {
  return { gpuCulledInstances: 0, indirectDraws: 0, skinnedVertices: 0, terrainPatches: 0, terrainTiles: 0, clusterShadowInstances: 0, clusterShadowLayers: 0, environmentSettled: 0, probeCapture: 0, meshesHeld: 0, texturesLive: 0, clusterInstances: 0, clusters: 0, clusterTriangles: 0 };
}

function copyCounters(from: CoreCounters, into: Mutable<CoreCounters>): void {
  for (let i = 0; i < DRAWN_COUNTER_NAMES.length; i++) into[DRAWN_COUNTER_NAMES[i]!] = from[DRAWN_COUNTER_NAMES[i]!];
  into.meshesHeld = from.meshesHeld;
  into.texturesLive = from.texturesLive;
}

function copyStages(from: ArrayLike<number>, into: number[]): void {
  for (let i = 0; i < into.length; i++) into[i] = from[i]!;
}

function copyClusterStats(from: ClusterStats, into: Mutable<ClusterStats>): void {
  into.clusterInstances = from.clusterInstances;
  into.clusters = from.clusters;
  into.clusterTriangles = from.clusterTriangles;
}

/** Where a packet's flags are ({@link PACKET_FLAGS}). */
const PACKET_FLAGS_AT = PACKET_HEADER.fields.flags.offset;
/** Where the page's `Capacities` and `FrameSettings` are in a packet (`render_core::scene::packet::CAPACITIES_AT`, `SETTINGS_AT`). */
const PACKET_CAPACITIES_AT = PACKET_HEADER.stride + PACKET_SECTION.stride;
const PACKET_SETTINGS_AT = PACKET_CAPACITIES_AT + CAPACITIES.stride;
/** The shortest packet: its header and frame section. The frame's records, where it has any, start here. */
const PACKET_FRAME_END = PACKET_SETTINGS_AT + FRAME_SETTINGS.stride;
/** What `framed` says of a frame `execute_frame` did not run for. */
export const NOT_RUN = -1;
/**
 * What `framed` says of a frame the core drew while it refuses the present surface or its size: nobody saw it, so the
 * page asks for another, up to its bound (Q43), which is what tries the surface again. No status `execute_frame` answers.
 */
export const NOT_SHOWN = STATUS_NOT_READY;

/** The most frames the worker waits between tries of a present surface the core keeps refusing (`CoreSurface.ts`' own). */
const PRESENT_BACKOFF_MAX = 64;

/** The little-endian u32 at `at` of `bytes` (the packet's byte order). */
function u32At(bytes: Uint8Array, at: number): number {
  return (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
}

/** `count` bytes of `from` at `start` into `to` at `at`, without a view of either (a record of a few hundred bytes). */
function copyBytes(from: Uint8Array, start: number, count: number, to: Uint8Array, at: number): void {
  for (let i = 0; i < count; i++) to[at + i] = from[start + i]!;
}

/** How the worker answers the page: `postMessage` of the worker's global scope, or a test's. */
export type PostToPage = (message: FromWorker, transfer?: Transferable[]) => void;

/** See the file's header. One a worker. */
export class WorkerCore {
  private host: CoreHost | null = null;
  private provider: DeviceProvider | null = null;
  /** The core has a device to draw on: false before the attach and while the owner's device is lost. */
  private attached = false;
  /** The canvas the page sent (null for the null build, which presents to none). */
  private canvas: OffscreenCanvas | null = null;
  /** The canvas was sent: the present surface is (re)made on it after a device is replaced. */
  private presenting = false;
  /** The present surface's handle; 0 while none. */
  private surface = 0;
  /** Frames until the present surface's refused attach or configure is asked for again; -1: nothing to ask again. */
  private presentRetryIn = -1;
  /** The wait after the next refusal, in frames: doubled by each, 1 again once the core took a size. */
  private presentBackoff = 1;
  /** A refused present surface was said (once a worker). */
  private presentSaid = false;
  private width = 0;
  private height = 0;
  private disposed = false;
  /** The `start` running, which a `canvas` or `dispose` arriving meanwhile waits for. */
  private starting: Promise<boolean> | null = null;
  /** The device's queue, whose completed work paces the frames (null on the null device). */
  private queue: unknown = null;
  /** The frames, drawn one an animation frame and never while one is on the GPU (`pacing.ts`). */
  private readonly pacer: WorkerPacer<FrameMessage>;
  /** The frame stats the core answers, read from the results ring as the page's core frame reads them. */
  private readonly statsWriter = new FrameStatsWriter("passes");
  private readonly stats = createFrameStats();
  /** The last `frame` message whose packet was handed to the core (0: none): whose rows the core's errors name (`protocol.ts`' `warned`). */
  private applied = 0;
  /** `Diagnostics.shaders_made` at the last frame read (a running count). */
  private shadersSeen = 0;
  /**
   * Whether the device the core is on refused a cluster kernel's pipeline (`protocol.ts`' `kernelsRefused`): until the
   * core is on another, which {@link kernelsOn} (`CoreHost.deviceAttaches` at the last frame read) tells.
   */
  private kernelsRefused = false;
  private kernelsOn = 0;
  /** The results ring's records, to the frame stats and to {@link kernelsRefused}. Made once. */
  private readonly visit: RingVisitor = (opcode, data, at) => {
    if (kernelRefused(opcode, data, at)) this.kernelsRefused = true;
    this.statsWriter.visit(opcode, data, at);
  };
  /** A line for the page's console (`protocol.ts`' `warned`). */
  private readonly warn = (text: string): void => this.post({ type: "warned", text, id: this.applied });
  /** What the core refused of the page's calls (task W12b, `workerRefusals.ts`). */
  private readonly refusals = new WorkerRefusals(this.warn);
  /** The page's buffers on the core's device, and the readbacks asked of them (CM3, seam S0b; `workerBuffers.ts`). */
  private readonly buffers = new WorkerBuffers(this.refusals);
  /** The page's cluster meshes' records and pages in the core's store (W12b, `workerClusters.ts`). */
  private readonly clusters = new WorkerClusters(this.refusals);
  /** The page's occluders in the core's occlusion stage (W12b, `workerOccluders.ts`). */
  private readonly occluders = new WorkerOccluders(this.refusals);
  /** The page's mesh bytes and texture levels given the core, and its handles in the rows mapped (W11, `workerAssets.ts`). */
  private readonly assets = new WorkerAssets(this.buffers.handles, this.refusals, this.clusters.tokens);
  /** The page's shaders, plugins and features registered with the core (W12b, `workerRegistry.ts`). */
  private readonly registry = new WorkerRegistry(this.refusals);
  /** The page's host passes declared in the core over those buffers (W12b, `workerPasses.ts`). */
  private readonly passes = new WorkerPasses(this.buffers.handles, this.refusals);
  /** The page's skin palettes, in the core's own arena (W12b, `workerPalettes.ts`). */
  private readonly palettes = new WorkerPalettes(this.buffers.done);
  /** The null build's draw log, whose draws each answer carries (null on the GPU build, which keeps none). */
  private drawLog: DrawLog | null = null;
  /** A view of each packet buffer received, while it lives (`run`). */
  private readonly packetViews = new WeakMap<ArrayBuffer, Uint8Array>();

  /**
   * @param post how the worker answers the page
   * @param clock the worker's time, animation frames and GPU completion (`pacing.ts`'s `workerClock()`: the worker's own)
   * @param gpu where the device's owner requests its devices (the file's header, "The device's GPU"): the worker's
   *   `navigator.gpu` for the `"gpu"` build when not given
   */
  constructor(
    private readonly post: PostToPage,
    private readonly clock: WorkerClock = workerClock(),
    private readonly gpu?: Gpu,
  ) {
    this.pacer = new WorkerPacer(clock, (frame, arrivedAt) => this.frame(frame, arrivedAt));
  }

  /** Takes one message from the page. Messages are handled in arrival order; a `canvas` waits for `start`. */
  handle(message: ToWorker): Promise<void> | void {
    switch (message.type) {
      case "start":
        this.starting ??= this.start(message.protocol, message.device);
        return void this.starting;
      case "canvas":
        return this.attachCanvas(message.canvas, message.width, message.height);
      case "resize":
        return this.resize(message.width, message.height);
      case "frame":
        if (this.disposed) return this.answerUnrun(message, STATUS_NOT_INITIALISED);
        return this.pacer.take(message);
      case "visibility":
        return this.pacer.visibility(message.visible);
      case "dispose":
        return this.dispose();
    }
  }

  /** Step 1 of `protocol.ts`: the module, the device and the core. True when `ready` was sent. */
  private async start(protocol: number, device: CoreDevice): Promise<boolean> {
    if (protocol !== WORKER_PROTOCOL) return this.fail("start", `the page speaks protocol ${protocol} and this worker ${WORKER_PROTOCOL}`);
    let host: CoreHost | null = null;
    try {
      if (device === "gpu" || this.gpu) {
        this.provider = await createDeviceProvider(this.gpu);
        if (this.disposed) return false;
      }
      host = this.host = await CoreHost.create([], { device, wholeFrame: true, warn: this.warn });
      if (this.disposed) return false;
      this.drawLog = host.device === "null" ? new DrawLog(host) : null;
      const core = host;
      const provider = this.provider;
      const status = provider ? await this.firstAttach(core, provider) : core.attachNullDevice();
      if (this.disposed) return false;
      if (status !== STATUS_OK) return this.fail("start", `the core's device attach returned status ${status}`);
      this.attached = true;
      if (provider) {
        // A loss is told to failure listeners before state listeners (the owner's order): the page hears it so too.
        provider.onFailure((failure) => this.deviceFailed(failure));
        provider.onStateChange((state) => this.deviceState(state));
      }
      this.post({ type: "ready", protocol: WORKER_PROTOCOL });
      return true;
    } catch (err) {
      if (this.coreDied()) return false;
      return this.fail("start", String((err as Error)?.stack ?? err));
    }
  }

  /**
   * The core attached to the owner's device before anything here listens to its losses: the attach's status, of a device
   * still there. One lost meanwhile, from the moment the owner hands it over (task FX20), goes back to the owner for the
   * next, {@link MAX_RESTARTS} times (task FX17); rejects past them, when the owner has no more, and with what the attach
   * threw where the core died of it or the device stayed.
   */
  private async firstAttach(core: CoreHost, provider: DeviceProvider): Promise<number> {
    for (let losses = 0; losses <= MAX_RESTARTS; losses++) {
      await provider.provide();
      if (this.disposed) return STATUS_NOT_INITIALISED;
      const generation = provider.generation;
      let status: number = STATUS_NO_DEVICE, thrown: { readonly err: unknown } | null = null;
      try {
        status = await provider.attachCore(this.attachTo(core));
      } catch (err) {
        // The owner had no device to give any more (lost as `provide` handed it over), or the attach threw on one that
        // went under it. A dead core's throw is its death's, and one on a device that stays is final: below.
        if (core.dead) throw err;
        thrown = { err };
      }
      if (status !== STATUS_OK && !this.disposed) await lossUnderAttach(provider, generation);
      if (status !== STATUS_OK && !this.disposed) await provider.provide(); // a device lost under the attach: the next
      if (thrown && !this.disposed && provider.state === "ready" && provider.generation === generation) throw thrown.err;
      if (this.disposed || (provider.state === "ready" && provider.generation === generation)) return status;
    }
    throw new Error(`the GPU device was lost as the core was attached to it, ${MAX_RESTARTS + 1} times in a row`);
  }

  /**
   * A catch's question, and a frame's first (task FX13; the file's header, "A core that threw or trapped"): whether the
   * core's module instance is dead. If so the worker lets go of it without asking it anything, destroys its device
   * (which frees what the dead instance made on it) and says `failed` once, with the module's panic text where it wrote
   * one: the page puts a new worker in this one's place, as for any worker that fails.
   */
  private coreDied(): boolean {
    const host = this.host;
    if (!host?.dead) return false;
    const why = host.memory.death?.why;
    this.host = null;
    this.surface = 0;
    this.attached = false;
    this.presentRetryIn = -1;
    this.queue = null;
    this.gpuWaitEnd?.();
    host.dispose();
    const provider = this.provider;
    this.provider = null;
    provider?.dispose();
    this.post({ type: "failed", stage: this.presenting ? "present" : "start", reason: `the render core threw or trapped (${why}): its module instance is dead` });
    return true;
  }

  /** Step 3: the canvas as the core's present surface, sized. */
  private async attachCanvas(canvas: OffscreenCanvas | null, width: number, height: number): Promise<void> {
    if (!(await this.starting) || this.disposed) return;
    this.canvas = canvas;
    this.presenting = true;
    this.width = width;
    this.height = height;
    let attached: boolean;
    try {
      attached = this.attachPresent();
    } catch (err) {
      if (this.coreDied()) return;
      throw err;
    }
    if (!attached) {
      this.fail("present", "the core could not make a present surface on the canvas (present_surface_attach returned 0)");
      return;
    }
    this.post({ type: "presenting" });
  }

  /** The present surface on the canvas, sized; false when the core refused to make it. */
  private attachPresent(): boolean {
    const host = this.host;
    if (!host) return false;
    this.presentRetryIn = -1;
    const surface = host.presentAttach(this.canvas ?? undefined);
    this.surface = surface;
    if (surface === 0) return false;
    this.configure();
    return true;
  }

  private resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    try {
      this.configure();
    } catch (err) {
      if (!this.coreDied()) throw err;
    }
  }

  /** Sizes the canvas's drawing buffer and the present surface to the page's last size. */
  private configure(): void {
    const host = this.host, surface = this.surface;
    const width = Math.max(1, this.width >>> 0), height = Math.max(1, this.height >>> 0);
    const canvas = this.canvas;
    if (canvas) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
    if (!host || surface === 0) return;
    this.presentRetryIn = -1;
    const status = host.presentConfigure(surface, width, height);
    if (status === STATUS_OK) this.presentBackoff = 1;
    else if (status !== STATUS_NO_DEVICE) this.presentRefused(`present_surface_configure returned status ${status}`); // (a loss: the re-attach configures again)
  }

  /** The core refused the present surface or its size (`what`): said once, and asked for again after `presentBackoff` frames. */
  private presentRefused(what: string): void {
    this.presentRetryIn = this.presentBackoff;
    this.presentBackoff = Math.min(this.presentBackoff * 2, PRESENT_BACKOFF_MAX);
    if (this.presentSaid) return;
    this.presentSaid = true;
    console.error(`[myco] the core frame's worker cannot present to its canvas yet: ${what}. The canvas stays as it is; the worker tries again on later frames. Said once a worker.`);
  }

  /** A frame's step, before its draw: a present surface refused earlier asked for again once its wait is over. */
  private retryPresent(): void {
    if (this.presentRetryIn < 0 || !this.attached || --this.presentRetryIn > 0) return;
    if (this.surface !== 0) this.configure();
    else if (!this.attachPresent()) this.presentRefused("present_surface_attach returned no surface (0)");
  }

  /** The core's memory as bytes: made again only when the memory grew. */
  private heap: Uint8Array | null = null;

  private heapOf(host: CoreHost): Uint8Array {
    const buffer = host.memory.memory.buffer;
    if (this.heap?.buffer !== buffer) this.heap = new Uint8Array(buffer);
    return this.heap;
  }

  /** What the core last counted of what it drew, for each `framed` ({@link acknowledge}). */
  private readonly counters = blankCounters();
  /** Where the time of the core's last plan went, for each `framed` ({@link acknowledge}). */
  private readonly plan = { stagesUs: PLAN_STAGES.map(() => 0), passUs: 0 };

  /** What `run` found, for the `framed` answer: one object, filled again each frame. */
  private readonly ran = { frame: 0, code: 0, dropped: false, executed: false, views: 0, ranges: 0, instances: 0, drawCalls: 0, triangles: 0, scale: 1, drawListsMs: 0, pipelinesMade: 0, shadersMade: 0, pipelinesPending: 0 };

  /**
   * Step 5, at the frame's animation frame (`WorkerPacer`): one packet, one frame of the core (the file's header, "A
   * frame"). Returns what resolves once the GPU has done the frame's work and the answer is posted; null when the
   * answer was posted at once (nothing was submitted).
   */
  private frame(message: FrameMessage, arrivedAt: number): Promise<void> | null {
    // A death no call of a frame saw (the module panicked in a callback the browser ran) is found here; one a call of
    // this frame throws, in the catch. Either way the frame is not answered: the page replaces the worker on `failed`,
    // and counts the frames it had with this one as lost, as with a worker that stopped.
    if (this.host?.dead && this.coreDied()) return null;
    try {
      return this.drawFrame(message, arrivedAt);
    } catch (err) {
      if (this.coreDied()) return null;
      throw err;
    }
  }

  private drawFrame(message: FrameMessage, arrivedAt: number): Promise<void> | null {
    const clock = this.clock;
    const began = clock.now();
    const r = this.ran;
    r.dropped = r.executed = false;
    r.views = r.ranges = r.instances = r.drawCalls = r.triangles = r.drawListsMs = r.pipelinesMade = r.shadersMade = r.pipelinesPending = 0;
    r.scale = 1;
    // The frame's own size, given the canvas and the present surface in this task, just before the draw (W9′).
    if (message.width > 0 && message.height > 0 && (message.width !== this.width || message.height !== this.height)) this.resize(message.width, message.height);
    this.retryPresent();
    // The readbacks' buffers the page is done with, for the readbacks to come (W12a).
    this.buffers.given(message.spares);
    r.code = this.run(message.id, message.buffer, message.length, message.uploads);
    this.takeAnswers(message);
    // The readbacks answered by now, and this frame's asked for after its draw (while the core has a device); the
    // frame's write buffers handed back either way.
    this.bufferAnswer = this.host && this.attached && !this.disposed ? this.buffers.after(this.host, message.uploads) : this.buffers.skipped();
    const drawn = clock.now();
    const queuedMs = began - arrivedAt, workerMs = drawn - began;
    const done = r.executed ? clock.workDone(this.queue) : null;
    if (!done) {
      this.answer(message, queuedMs, workerMs, 0);
      return null;
    }
    // The answer's numbers are taken now: the next frame refills `ran` and the stats.
    return this.postWhenDone(this.answerOf(message, queuedMs, workerMs), done, drawn);
  }

  /**
   * Posts `answer` once the GPU says the frame's work is `done` (or the device is lost meanwhile). A method of its own:
   * its closures' context is made only for a frame that waits (V8 makes a function's context as the function starts,
   * so in `frame` it would be made every frame).
   */
  private postWhenDone(answer: Answer, done: Promise<void>, drawn: number): Promise<void> {
    const clock = this.clock;
    const post = (): void => {
      this.gpuWaitEnd = null;
      answer.gpuDoneMs = clock.now() - drawn;
      if (!this.disposed) this.post(answer, this.transferOf(answer));
    };
    // A device lost meanwhile ends the wait too (its queue may never say it is done): `deviceState`.
    return new Promise<void>((end) => {
      this.gpuWaitEnd = end;
      done.then(end, end);
    }).then(post);
  }

  /** Ends the wait for the GPU of the frame on it, when there is one. */
  private gpuWaitEnd: (() => void) | null = null;

  /**
   * The `framed` answer for `message` from what `run` found: one of {@link RING} answer objects, each filled again
   * {@link RING} answers later (`reuse.ts`: `postMessage` clones it as it is posted; an in-process stand-in reads it
   * later). Its `passMs` is the stats' own record, read by the clone as the answer is posted; an in-process reader
   * reads it before the next frame.
   */
  private answerOf(message: FrameMessage, queuedMs: number, workerMs: number): Answer {
    const r = this.ran, s = this.stats;
    const slot = this.answerRing[this.answerAt]!;
    this.answerAt = (this.answerAt + 1) % RING;
    const a = slot.answer;
    a.id = message.id;
    a.frame = r.frame;
    a.status = r.code;
    a.dropped = r.dropped;
    a.views = r.views;
    a.ranges = r.ranges;
    a.instances = r.instances;
    a.drawCalls = r.drawCalls;
    a.triangles = r.triangles;
    a.scale = r.scale;
    a.queuedMs = queuedMs;
    a.workerMs = workerMs;
    a.gpuDoneMs = 0;
    a.gpuMs = s.gpuMs;
    // The stats' one record, as it is: `postMessage` reads its values as it clones the answer (a copy here would box
    // each pass's time every frame).
    a.passMs = s.passMs;
    a.drawListsMs = r.drawListsMs;
    a.pipelinesMade = r.pipelinesMade;
    a.shadersMade = r.shadersMade;
    a.pipelinesPending = r.pipelinesPending;
    a.buffer = message.buffer;
    a.answers = null;
    const taken = this.taken;
    if (taken.buffer) {
      const into = slot.answers;
      into.buffer = taken.buffer;
      into.planned = taken.planned;
      into.drawables = taken.drawables;
      into.groups = taken.groups;
      into.clusterPages = taken.clusterPages;
      a.answers = into;
    }
    a.draws = this.draws;
    a.readbacks = this.bufferAnswer.readbacks;
    a.spares = this.bufferAnswer.spares;
    this.assets.refusedMeshes(slot.refused);
    a.refusedMeshes = slot.refused.posted();
    this.assets.waitingMeshes(slot.waitingMeshes);
    a.waitingMeshes = slot.waitingMeshes.posted();
    this.assets.lostMeshes(slot.lostMeshes);
    a.lostMeshes = slot.lostMeshes.posted();
    this.assets.waitingTextures(slot.waitingTextures);
    a.waitingTextures = slot.waitingTextures.posted();
    this.assets.lostTextures(slot.lostTextures);
    a.lostTextures = slot.lostTextures.posted();
    this.buffers.refusedBuffers(slot.refusedBuffers, slot.impossibleBuffers);
    a.refusedBuffers = slot.refusedBuffers.posted();
    a.impossibleBuffers = slot.impossibleBuffers.posted();
    a.hostRefusals = this.refusals.count;
    copyCounters(this.counters, slot.counters);
    copyClusterStats(this.counters, slot.counters);
    copyStages(this.plan.stagesUs, slot.stagesUs);
    a.passUs = this.plan.passUs;
    this.passes.ran(this.host, slot.passesRan);
    a.passesRan = slot.passesRan.posted();
    a.clusters = this.clusters.answer(slot.clusters);
    a.kernelsRefused = this.kernelsRefused;
    // What it transfers: the packet's buffer, the answers' when it has one, each readback's and each spare's.
    const transfer = slot.transfer;
    transfer.clear();
    transfer.push(a.buffer);
    if (a.answers) transfer.push(a.answers.buffer);
    const readbacks = a.readbacks, spares = a.spares;
    if (readbacks) for (let i = 0; i < readbacks.length; i++) transfer.push(readbacks[i]!.bytes);
    if (spares) for (let i = 0; i < spares.length; i++) transfer.push(spares[i]!);
    slot.list = transfer.posted()!;
    return a;
  }

  /** What `answer` (an object of {@link answerRing}) transfers. */
  private transferOf(answer: Answer): Transferable[] {
    for (let i = 0; i < RING; i++) if (this.answerRing[i]!.answer === answer) return this.answerRing[i]!.list;
    return [answer.buffer];
  }

  /** The answer objects, with the list each transfers (the file's notes on {@link answerOf}). */
  private readonly answerRing = Array.from({ length: RING }, blankAnswer).map((answer) => ({
    answer,
    counters: answer.counters as Mutable<WorkerCounters>,
    stagesUs: answer.stagesUs as number[],
    passesRan: new ReusedList<number>(),
    clusters: new ClusterAnswer(),
    answers: { buffer: new ArrayBuffer(0), planned: false, drawables: 0, groups: 0, clusterPages: 0 } as Mutable<FrameAnswers>,
    refused: new ReusedList<number>(),
    waitingMeshes: new ReusedList<number>(),
    lostMeshes: new ReusedList<number>(),
    waitingTextures: new ReusedList<number>(),
    lostTextures: new ReusedList<number>(),
    refusedBuffers: new ReusedList<number>(),
    impossibleBuffers: new ReusedList<number>(),
    transfer: new ReusedList<Transferable>(),
    list: [] as Transferable[],
  }));
  private answerAt = 0;
  /** The frame's readbacks and handed-back write buffers, for its answer (`workerBuffers.ts`). */
  private bufferAnswer: WorkerBufferAnswer = { readbacks: null, spares: null };

  private answer(message: FrameMessage, queuedMs: number, workerMs: number, gpuDoneMs: number): void {
    const answer = this.answerOf(message, queuedMs, workerMs);
    answer.gpuDoneMs = gpuDoneMs;
    this.post(answer, this.transferOf(answer));
  }

  /** The planned frame's answers for its `framed` (`protocol.ts`' `FrameAnswers`), filled by {@link takeAnswers}; a null buffer: none. */
  private readonly taken: { buffer: ArrayBuffer | null; planned: boolean; drawables: number; groups: number; clusterPages: number } = { buffer: null, planned: false, drawables: 0, groups: 0, clusterPages: 0 };
  /** The frame's draws from the draw log (the null build's), made by {@link takeAnswers}; null: none kept. */
  private draws: readonly WorkerDraw[] | null = null;
  /** The frame `run` planned (and did not refuse): its answers are read. */
  private planned = false;

  /**
   * The answers a game reads of the frame just run (`protocol.ts`' `FrameAnswers`): the drawables' `vis_mask` and the LOD
   * groups' `level` and `hidden` as the plan left them, and the cluster pages' `wanted` and `drawn` as the marks read
   * back in it did, into the buffer the page handed with the frame (one made when it handed none, or one too small), and the draw log's draws (the null build only).
   */
  private takeAnswers(message: FrameMessage): void {
    const host = this.host;
    const given = message.answers;
    const taken = this.taken;
    this.draws = null;
    if (!host || !this.planned) {
      taken.buffer = given;
      taken.planned = false;
      taken.drawables = taken.groups = taken.clusterPages = 0;
      return;
    }
    this.clusters.look(host);
    const visMask = host.table(DRAWABLE).visMask, groups = host.table(LOD_GROUP);
    const drawables = visMask.length, count = groups.level.length;
    const marked = this.clusters.any && this.clusters.marks !== 0 ? host.table(CLUSTER_PAGE) : null, pages = marked?.wanted.length ?? 0;
    const at = drawables * 4, pagesAt = Math.ceil((at + count * 2) / 4);
    const length = (pagesAt + 2 * pages) * 4;
    const buffer = given && given.byteLength >= length ? given : new ArrayBuffer(Math.max(64, Math.ceil(length * 1.5 / 8) * 8));
    const words = this.answerWords(buffer), bytes = this.answerBytes!;
    words.set(visMask);
    bytes.set(groups.level, at);
    bytes.set(groups.hidden, at + count);
    if (marked) {
      words.set(marked.wanted, pagesAt);
      words.set(marked.drawn, pagesAt + pages);
    }
    taken.buffer = buffer;
    taken.planned = true;
    taken.drawables = drawables;
    taken.groups = count;
    taken.clusterPages = pages;
    this.draws = this.drawLog?.last() ?? null;
  }

  /** Views of the last answers buffer (each transfer brings a new object: one pair a buffer, made when it arrives). */
  private answerBuffer: ArrayBuffer | null = null;
  private answerWordsView: Uint32Array | null = null;
  private answerBytes: Uint8Array | null = null;

  private answerWords(buffer: ArrayBuffer): Uint32Array {
    if (this.answerBuffer !== buffer) {
      this.answerBuffer = buffer;
      this.answerWordsView = new Uint32Array(buffer, 0, buffer.byteLength >>> 2);
      this.answerBytes = new Uint8Array(buffer);
    }
    return this.answerWordsView!;
  }

  /** A frame that arrived after the disposal: answered at once, not run. */
  private answerUnrun(message: FrameMessage, status: number): void {
    const r = this.ran;
    r.dropped = r.executed = false;
    r.views = r.ranges = r.instances = r.drawCalls = r.triangles = r.drawListsMs = r.pipelinesMade = r.shadersMade = r.pipelinesPending = 0;
    r.scale = 1;
    r.frame = message.length >= PACKET_HEADER.stride ? u32At(new Uint8Array(message.buffer, 0, PACKET_HEADER.stride), PACKET_HEADER.fields.frame.offset) : 0;
    r.code = status;
    this.planned = false;
    this.takeAnswers(message);
    this.buffers.given(message.spares);
    this.bufferAnswer = this.buffers.skipped();
    this.answer(message, 0, 0, 0);
  }

  /** The frame `buffer`'s packet describes, drawn: `execute_frame`'s status (and `ran`'s other fields filled). */
  private run(id: number, buffer: ArrayBuffer, length: number, uploads: readonly Upload[] | null): number {
    const host = this.host;
    const r = this.ran;
    this.planned = false;
    // A view of the packet's bytes: made for each buffer a transfer brings (a new `ArrayBuffer` object each time, in a
    // browser: the one object a frame makes of its own there), kept while the same buffer comes back with the same
    // length (in process).
    const wanted = Math.min(length >>> 0, buffer.byteLength);
    let bytes = this.packetViews.get(buffer);
    if (!bytes || bytes.length !== wanted) this.packetViews.set(buffer, (bytes = new Uint8Array(buffer, 0, wanted)));
    r.frame = bytes.length >= PACKET_HEADER.stride ? u32At(bytes, PACKET_HEADER.fields.frame.offset) : 0;
    if (!host || this.disposed) return STATUS_NOT_INITIALISED;
    // The page's World went before this frame (V7): said to the core with or without a device, as the page says it once.
    if (uploads) for (let i = 0; i < uploads.length; i++) if (uploads[i]!.kind === "worldGone") host.forgetErrors();
    // Another page module's first rows (FX25, D34): what was said once of a row was of another object's.
    if (bytes.length >= PACKET_FRAME_END && u32At(bytes, PACKET_FLAGS_AT) & PACKET_FLAGS.NEW_PAGE) host.forgetErrors();
    // What the core holds without a device ends without one (W12b): a free dropped here would never be said again.
    this.passes.take(host, uploads);
    this.clusters.take(host, uploads);
    this.occluders.take(uploads);
    if (!this.attached) {
      r.dropped = true; // not applied: the page brings the tables whole once the device is ready (the file's header)
      return STATUS_NO_DEVICE;
    }
    // The bytes the packet's rows name, before its rows (W11, `workerAssets.ts`). Dropped while no device: the page hands
    // them over again when one is ready.
    this.registry.apply(host, uploads);
    this.assets.apply(host, uploads);
    this.buffers.apply(host, uploads);
    this.passes.apply(host); // (over the buffers just made)
    if (bytes.length < PACKET_FRAME_END) return STATUS_BAD_ARGUMENT;
    const memory = host.memory;
    const call = memory.call;
    // The packet's two records, laid out in the arguments area as `CoreHost.beginFrame` lays out its own.
    const at = call.args_ptr() >>> 0;
    const settingsAt = at + Math.ceil(CAPACITIES.stride / 8) * 8;
    let heap = this.heapOf(host);
    copyBytes(bytes, PACKET_CAPACITIES_AT, CAPACITIES.stride, heap, at);
    // (and the frame records behind the settings, where the core reads them)
    const records = u32At(bytes, PACKET_SETTINGS_AT + FRAME_SETTINGS.fields.frameRecordBytes.offset);
    if (records > FRAME_RECORDS_MOST || PACKET_FRAME_END + records > bytes.length) return STATUS_BAD_ARGUMENT;
    copyBytes(bytes, PACKET_SETTINGS_AT, FRAME_SETTINGS.stride + records, heap, settingsAt);
    this.assets.mapSettings(host, settingsAt, records);
    if (call.frame_begin(at, settingsAt) !== STATUS_OK) {
      this.acknowledge(host, host.plan()); // a refused frame is planned as refused (R35), which closes it
      r.dropped = true; // the packet's rows never reached the tables
      return NOT_RUN;
    }
    this.palettes.apply(host, uploads); // (into the arena `frame_begin` sized by the page's joints)
    // The frame arena is the page's size: the page packed into one as large (`packetFeed.ts`).
    const arena = call.arena_ptr() >>> 0;
    const room = u32At(bytes, PACKET_CAPACITIES_AT + CAPACITIES.fields.arenaBytes.offset);
    const droppedBefore = host.diagnostics().packetsDropped;
    if (arena !== 0 && room >= bytes.length) {
      heap = this.heapOf(host); // `frame_begin` may have grown the memory
      heap.set(bytes, arena);
      this.applied = id;
      call.packet_apply(arena, bytes.length);
    }
    r.dropped = arena === 0 || room < bytes.length || host.diagnostics().packetsDropped !== droppedBefore;
    // The cluster bytes and the occluders, where the core has begun the frame and before it plans it (W12b).
    this.clusters.apply(host);
    this.occluders.apply(host);
    // The page's handles in the rows, as the core's (W11): every row when the packet was a resync.
    const flags = u32At(bytes, PACKET_SETTINGS_AT + FRAME_SETTINGS.fields.flags.offset);
    this.assets.mapRows(host, (flags & FRAME_FLAGS.FULL_RESYNC) !== 0);
    // The frame the host runs, which its draw log reads its newest draws by (`DrawLog.ts`).
    host.settings.frame = r.frame;
    const summary = host.plan();
    if (summary.refused) {
      this.acknowledge(host, summary);
      return NOT_RUN;
    }
    this.planned = true;
    r.views = summary.viewCount;
    r.ranges = summary.rangeCount;
    r.instances = summary.instanceCount;
    r.scale = drawnScale(host, summary.viewCount);
    this.showViews(host, summary.viewCount);
    const code = host.executeFrame(this.surface);
    r.executed = true;
    this.acknowledge(host, summary);
    if (code === STATUS_OK) {
      r.drawCalls = summary.drawCalls;
      r.triangles = summary.triangles;
    }
    return code === STATUS_OK && this.presentRetryIn >= 0 ? NOT_SHOWN : code;
  }

  /** Every canvas camera's view row (kinds camera and preview) is shown on the present surface, as `frame/present.ts` has it. */
  private showViews(host: CoreHost, count: number): void {
    const { kind, presentSurface } = host.table(VIEW);
    if (!kind || !presentSurface) return;
    const surface = this.surface;
    const rows = Math.min(count, kind.length, presentSurface.length);
    for (let row = 0; row < rows; row++) {
      const k = kind[row];
      if (k === VIEW_KIND_CAMERA || k === VIEW_KIND_PREVIEW) presentSurface[row] = surface;
    }
  }

  /**
   * Reads the results ring's records into the frame stats the core answers (as `frame/frameStats.ts` does on the page:
   * the passes' GPU times, the pipelines made, the plan's list time; the shaders made from the diagnostics' running
   * count, and the pipelines still to be made, which this frame's draws asked for among others) and into
   * {@link kernelsRefused}, then acknowledges them, with where the plan's time went. A refused frame's stats are left
   * as they were.
   */
  private acknowledge(host: CoreHost, summary: PlanResult): void {
    const writer = this.statsWriter, stats = this.stats, r = this.ran;
    copyStages(summary.stageUs, this.plan.stagesUs);
    this.plan.passUs = summary.passUs;
    writer.begin();
    if (host.deviceAttaches !== this.kernelsOn) {
      // (what the device before refused says nothing of this one)
      this.kernelsOn = host.deviceAttaches;
      this.kernelsRefused = false;
    }
    const read = host.readResults(this.visit);
    writer.finish(stats, summary);
    if (read) host.memory.call.results_ack(read);
    if (summary.refused) return;
    r.drawListsMs = stats.drawListsMs;
    r.pipelinesMade = stats.pipelinesMade;
    const counts = host.diagnostics(), made = counts.shadersMade;
    r.pipelinesPending = counts.pipelinesSettled ? 0 : 1;
    r.shadersMade = (made - this.shadersSeen) >>> 0;
    this.shadersSeen = made;
    copyCounters(counts, this.counters);
    copyClusterStats(stats, this.counters);
  }

  /** How the owner's device is given to `core`: the browser build's `device_attach_web`, or the null build's recording device. */
  private attachTo(core: CoreHost): (device: unknown, queue: unknown) => Promise<number> {
    return (device, queue) => {
      this.queue = queue;
      return core.device === "gpu" ? core.attachDevice(device, queue) : Promise.resolve(core.attachNullDevice());
    };
  }

  /** The device's owner counted a failure: the page is told, with the owner's state as it is now. */
  private deviceFailed(failure: DeviceFailure): void {
    const provider = this.provider;
    if (!provider || this.disposed) return;
    const state = provider.state;
    if (state === "disposed") return;
    // A loss is told before the owner's state moves to "lost": it is lost from here. Ready but not yet re-attached is lost too.
    const now = failure.kind === "lost" || (state === "ready" && !this.attached) ? "lost" : state;
    this.post({ type: "device", state: now, failures: provider.failures, failure: { kind: failure.kind, message: failure.message } });
  }

  /** Tells the page the device's state (`"ready"` only once the core draws on it again). */
  private sayDevice(state: "ready" | "lost" | "unavailable"): void {
    const provider = this.provider;
    if (!provider || this.disposed) return;
    this.post({ type: "device", state, failures: provider.failures, failure: null });
  }

  /** The device's owner changed state: frames stop while it is lost, and the core follows a replacement. */
  private deviceState(state: DeviceState): void {
    try {
      this.followDevice(state);
    } catch (err) {
      if (!this.coreDied()) throw err;
    }
  }

  private followDevice(state: DeviceState): void {
    const host = this.host, provider = this.provider;
    if (state !== "ready") {
      this.attached = false;
      const surface = this.surface;
      this.surface = 0;
      this.presentRetryIn = -1; // the re-attach makes it
      if (surface !== 0) host?.presentRelease(surface);
      this.queue = null; // the lost device's queue paces nothing more
      this.gpuWaitEnd?.();
      if (state !== "disposed") this.sayDevice(state);
      return;
    }
    if (!host || !provider || this.disposed) return;
    const generation = provider.generation;
    void provider.attachCore(this.attachTo(host)).then(
      (status) => {
        // (of a device lost again meanwhile: the owner's next "ready" attaches the core to the next)
        if (this.disposed || this.host !== host || provider.state !== "ready" || provider.generation !== generation) return;
        if (status !== STATUS_OK) return void this.reattachFailed(host, provider, generation, `returned status ${status}`);
        this.attached = true;
        // The core draws, whatever becomes of the present surface: the page's frames are what asks for it again.
        try {
          if (this.presenting && !this.attachPresent()) this.presentRefused("present_surface_attach returned no surface (0) on the replacement GPU device");
        } catch (err) {
          if (this.coreDied()) return;
          throw err;
        }
        this.sayDevice("ready");
      },
      (err: unknown) => {
        if (this.disposed || this.host !== host) return;
        if (this.coreDied()) return; // the attach threw in the core
        void this.reattachFailed(host, provider, generation, `failed: ${String(err)}`);
      },
    );
  }

  /**
   * `host` did not take the device of `generation`. Lost again before or under the attach: the owner's next "ready" tries
   * again. Still there: the core has no device to draw on though the owner has one, and nothing here would try again, so
   * the page starts another worker.
   */
  private async reattachFailed(host: CoreHost, provider: DeviceProvider, generation: number, what: string): Promise<void> {
    await lossUnderAttach(provider, generation);
    if (this.disposed || this.host !== host || provider.state !== "ready" || provider.generation !== generation) return;
    this.fail(this.presenting ? "present" : "start", `the render core's attach to the replacement GPU device ${what}`);
  }

  /** Lets go of the present surface, the core and the device, then says `disposed`. */
  private async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.pacer.stop(); // the frames waiting are not drawn: their buffers go with the worker
    await this.starting?.catch(() => false);
    const host = this.host;
    if (host && this.surface !== 0) host.presentRelease(this.surface);
    this.surface = 0;
    this.host = null;
    this.attached = false;
    host?.dispose();
    this.provider?.dispose();
    this.provider = null;
    this.canvas = null;
    this.post({ type: "disposed" });
  }

  /** Says `failed` and lets go of what was made. False: what a failed start returns. */
  private fail(stage: "start" | "present", reason: string): false {
    this.post({ type: "failed", stage, reason });
    if (stage === "start") {
      this.host?.dispose();
      this.host = null;
      this.provider?.dispose();
      this.provider = null;
      this.attached = false;
    }
    return false;
  }
}
