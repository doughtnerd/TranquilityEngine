/**
 * @internal The page's half of the core frame in a worker (ADR 0834 decision 7; tasks W1 and W2): the World's rows
 * written on the page, by the same row writers as the page's own core frame (`frame/hooks.ts`' row writer slot, filled
 * by `frame/parts.ts`), into the worker build's **page-side module** (`myco_render_page.wasm`, `CoreMemory`'s build
 * `"page"`, about 80 KB: the staging store, the handles, the logs and the packet writer, with no planner and no device),
 * whose frames end with the worker's packet in place of `plan` (`CoreHostOptions.packets`; `packetFeed.ts`). The page
 * loads no other build of the core for a World drawn in a worker, and plans nothing. `WorkerSurface.ts` loads this
 * module when it starts, once the worker presents.
 *
 * **What runs here, as on the page's core frame (`frame/CoreSurface.ts`):** the World's scan for what the core frame
 * cannot draw yet (`worldScan.ts`), the render host the row writers are given (`CoreRenderHost`), every registered row
 * writer's `sync`, `prepare` and `write` around `frame_begin`, `release` and `releaseWorld`, and the core's reserve for
 * a loader (`reserveObjects`). A part's throw is said once and the frame goes on without that step.
 *
 * **Render features (task C5): the rule.** *A feature runs whole on the page, and only what it says crosses.* Every
 * registered feature (`frame/coreFeatures.ts`) and each built-in drawer's core half (`hooks.ts`,
 * `registerBuiltinDrawer`: skinning, terrain) is built here from this half's render host and runs its `sync`,
 * `beforeFrame`, `release` and `dispose` where the page's own core frame runs them, since it reads the World, which is
 * the page's. What it wants drawn it says in rows (the packet), in bytes and host passes (the uploads of
 * `protocol.ts`, through the ports `coreBuffers`, `workerCalls` and the module's own tapped calls) and in skin palettes;
 * the worker holds no feature code, loads no plugin and calls nothing back. So a drawer that follows the rule draws in a
 * worker with no line written for it, and three things break it: a call into the module that neither a port nor the
 * packet carries, a WebGPU object, and an answer wanted in the frame that asks (an answer comes with a later `framed`).
 * What the core frame has no piece for is said by the "cannot draw yet" table, in the same words as on the page.
 *
 * **What does not run here:** `plan`; the presenter (the worker shows each canvas camera's view on its own present
 * surface, `WorkerCore.ts`); the frame stats part, the warm-up wait and the draws (the page module has no device: no
 * pass timings, no pipelines, no draw log; the worker reads its own frame stats and draws and sends them with each
 * answer, `protocol.ts`).
 *
 * **The bytes** (task W11): the mesh bytes and texture levels the row writers hand the page module (`CoreHost.meshAlloc`
 * and `meshCommit`, the `texture_*` calls) are copied out of it for the worker (`CoreMemory.tap`, `pageUploads.ts`) and
 * ride the next packet sent, applied in the worker before its rows ({@link PageFrame.frame}'s `uploads`). After a device
 * replaced in the worker or a worker started again ({@link PageFrame.deviceReplaced}) the writers hand them over again.
 * A mesh counts as handed over for the writers once the worker's core has taken it (`pageMeshes.ts`, task FX25), and one
 * its device had no memory for is handed over again, a texture too (`pageTextures.ts`, task Q34).
 *
 * **The answers** (task W11): the row writers' `apply` runs when the worker answers a frame ({@link PageFrame.answered}),
 * after the worker's plan's answers (the drawables' `vis_mask`, the LOD groups' `level` and `hidden`) are copied into
 * the page module's own columns, where `frame/visibilityAnswer.ts` reads them: the answer of the frame the worker drew
 * last, one or two page frames before the one the page builds (the frames in flight, `pacing.ts`). What waits for the
 * core's pipelines (a static cell, an HLOD proxy) reads them in the same answers (`pagePipelines.ts`, task FX23).
 *
 * The page-side module holds one staging store (`CoreBusyError`): a second World drawn in a worker waits for the first,
 * as `CoreSurface` does for the browser build, which a World drawn on the page (or a worker that could not start)
 * keeps; the two do not wait for each other.
 *
 * **A page module that threw or trapped** (task FX17; `layouts.md`, "A core instance that threw or trapped"): the module
 * runs nothing between calls, so its death is what a call throws, caught by the step of this half that made it (or
 * found by the next). The half then says so once, lets go of its parts (none asks anything of the dead instance), and
 * starts again on a new instance with the page module's one core kept for it meanwhile (`CoreHost.disposeKeeping`): new
 * row writers, whose first packet is whole and brings the bytes again. The worker, its core and its device live on. The
 * new module hands out the dead one's handles again from the first, so the next packet's uploads begin by freeing what
 * the worker held under them (`PageUploads.succeed`), and that packet says that its rows are another page's
 * (`PACKET_FLAGS.NEW_PAGE`, `packetFeed.ts`). Meanwhile {@link PageFrame.running} is false and the surface
 * builds nothing. The deaths are bounded as the page's own core frame's are (`restartBound.ts`); past the bound this half
 * gives up ({@link PageFrameParts.gaveUp}) and the surface draws on the page, as when its workers ran out.
 */
import type { Component } from "../../../core/Component";
import type { ProjectSettings } from "../../../core/settings";
import type { World } from "../../../core/World";
import type { BuiltinFeatureKey, BuiltinFeatures, RenderFeature } from "../../feature/host";
import type { PixelGrid, RenderFeatureDiagnostics } from "../../RenderSurface";
import { CoreBusyError, CoreHost, type FrameCapacities, type FrameClock, type FrameInputs, type KeptPlace, type MeshWord, type PlanResult } from "../CoreHost";
import type { CoreFeed } from "../feeds";
import { CoreFeatureSet } from "../frame/coreFeatures";
import { CoreRenderHost } from "../frame/CoreRenderHost";
import type {} from "../frame/CoreSurface"; // (`RenderFeatureDiagnostics.coreFrame`)
import { coreFrameHooks, type BuiltinDrawerFactory, type CoreFrameContext, type HookSource, type RowWriter, type RowWriterFactory } from "../frame/hooks";
import { WorldScan, WorldWarnings } from "../frame/worldScan";
import { CLUSTER_PAGE, DIAGNOSTICS, DRAWABLE, LOD_GROUP, STATUS_OK } from "../abi";
import { provideBuffers } from "../coreBuffers";
import { providePipelines } from "../corePipelines";
import { PLAN_STAGES } from "../coreReport";
import { materialsNamed } from "../errorWords";
import { DRAWN_COUNTER_NAMES, DRAWN_COUNTERS } from "../Results";
import { MAX_RESTARTS, RestartBound } from "../restartBound";
import { provideWorkerCalls } from "../workerCalls";
import { PacketFeed, type Packet, type PacketSink } from "./packetFeed";
import { PageBuffers } from "./pageBuffers";
import { PageCalls } from "./pageCalls";
import { PageMeshes } from "./pageMeshes";
import { PagePalettes } from "./pagePalettes";
import { PagePipelines } from "./pagePipelines";
import { PageTextures } from "./pageTextures";
import { PageUploads, type TakenUploads } from "./pageUploads";
import type { FrameAnswers, FromWorker, WorkerClusterStore, WorkerCounters, WorkerReadback } from "./protocol";

type Framed = Extract<FromWorker, { type: "framed" }>;

/** A frame of the page half: its summary, the packet to send (null: none) and the uploads that go with it (null: none). */
export interface PageFrameResult {
  summary: PlanResult;
  packet: Packet | null;
  uploads: TakenUploads | null;
}

/** What the page half is made with: the surface's. */
export interface PageFrameParts {
  readonly settings: ProjectSettings;
  pixelGrid(): PixelGrid;
  /** The World the surface draws, or null before its first sync. */
  world(): World | null;
  /** Where the packets' buffers come from, and whether the worker takes another now. */
  readonly sink: PacketSink;
  /** Settles when the surface is disposed: a start waiting for the page's one core stops waiting then. */
  readonly disposal: Promise<void>;
  /** The page's core died and runs again (the file's header): the frames in flight are of the one before, and a frame is owed. */
  restarted(): void;
  /** The page's core died and will not run again (`why`, a phrase for the console after "the core frame's page half"): this half is done. */
  gaveUp(why: string): void;
}

/** The host's `diagnostics` call, as this half puts its own in its place. */
interface DiagnosticsCall {
  diagnostics(out: number, length: number): number;
}

/** `texture_answer`, which the page-side module has not and this half answers for the worker's core. */
interface TextureAnswerCall {
  texture_answer?(texture: number): number;
}

/** What {@link PageFrame.frame} says of a frame there was no core for. */
const NO_FRAME: PlanResult = { frame: 0, refused: true, fullResync: false, viewCount: 0, passCount: 0, rangeCount: 0, instanceCount: 0, casterCount: 0, movedCount: 0, drawCalls: 0, triangles: 0, stageUs: new Uint32Array(PLAN_STAGES.length), passUs: 0 };

/** The row tables a loader's counts reserve (`ROW_TABLE_IDS`): drawables, meshes, submeshes, materials. */
const TABLE_DRAWABLE = 1, TABLE_MESH = 3, TABLE_SUBMESH = 4, TABLE_MATERIAL = 5;

/** See the file's header. One a surface. */
export class PageFrame {
  /**
   * The page half, started: the page's core (waiting for another surface's to be disposed first), the render host and
   * the row writers. Null when the surface was disposed meanwhile. Rejects when the core cannot be made.
   */
  static async start(parts: PageFrameParts): Promise<PageFrame | null> {
    const hooks = coreFrameHooks();
    const said = new Said();
    const sources = Promise.all(hooks.rowWriters.map((source) => resolve(source, said)));
    const halves = Promise.all((Object.keys(hooks.builtinDrawers) as BuiltinFeatureKey[]).map(async (key) => [key, await resolve(hooks.builtinDrawers[key] as HookSource<BuiltinDrawerFactory>, said)] as const));
    const page = new PageFrame(parts, said);
    const host = await page.take();
    if (!host) return null;
    page.factories = await sources;
    for (const [key, factory] of await halves) if (factory) page.drawers.set(key, factory);
    await page.begin(host);
    return page;
  }

  /** The page's one core for this half, waiting for another surface's to be disposed first; null when this half was let go of meanwhile. */
  private async take(): Promise<CoreHost | null> {
    for (let waited = false; ; ) {
      try {
        const host = await CoreHost.create(this.feeds, { device: "page", wholeFrame: true, packets: true, died: this.hostDied, meshTaken: this.meshTaken, place: this.place ?? undefined });
        this.place = null; // spent on this host
        if (!this.disposed) return host;
        host.dispose();
        return null;
      } catch (err) {
        if (!(err instanceof CoreBusyError)) throw err;
        if (!waited) {
          waited = true;
          console.warn("[myco] Graphics.renderCore.worker is on, and another World's surface has the page's render core module: this World waits for it and starts when that surface is disposed.");
        }
        let disposed = false;
        await Promise.race([err.released, this.parts.disposal.then(() => (disposed = true))]);
        if (disposed) return null;
      }
    }
  }

  /** The page's core: its writers and its frame. Null while it is started again after a death, and once this half is done. */
  private host: CoreHost | null = null;
  /** The page module's one core kept for this half between a core that died and the next. */
  private place: KeptPlace | null = null;
  /** The core's deaths in a row (`restartBound.ts`). */
  private readonly bound = new RestartBound();
  private disposed = false;
  /** Everything on {@link host} is made ({@link begin}): its frames may be built. */
  private begun = false;
  private factories: (RowWriterFactory | null)[] = [];
  /** The built-in drawers' core halves by drawer key (`hooks.ts`, `registerBuiltinDrawer`). */
  private readonly drawers = new Map<BuiltinFeatureKey, BuiltinDrawerFactory>();
  /** Every registered render feature, built from the render host (the file's header, "Render features"). */
  private features: CoreFeatureSet | null = null;
  private renderHost: CoreRenderHost | null = null;
  private readonly cannotDraw = new WorldWarnings();
  private readonly scan: WorldScan;
  private rowWriters: RowWriter[] = [];
  private readonly packets: PacketFeed;
  /** Which meshes the worker's core has taken (`pageMeshes.ts`): what this half's hosts answer a mesh's commit with. */
  private readonly meshes = new PageMeshes();
  private readonly meshTaken = (mesh: number): MeshWord => this.meshes.word(mesh);
  /** Which textures it has (`pageTextures.ts`): what `texture_answer` says on this half's hosts. */
  private readonly textures = new PageTextures();
  /** The last `frame` message sent, and the last one of the page module before this one ({@link named}). */
  private lastSent = 0;
  private lastOfBefore = 0;
  /** The bytes the row writers handed the page module, and the buffers' calls, for the next packet sent (`pageUploads.ts`). */
  private uploads = new PageUploads(this.meshes, this.textures);
  /** The calls only a core has, for the worker's (`pageCalls.ts`), the port `workerCalls(host)` answers for this half's hosts. */
  private readonly calls = new PageCalls(this.uploads);
  /** The host's buffers in the worker (`pageBuffers.ts`), the port `coreBuffers(host)` answers for this half's host. */
  private buffers: PageBuffers | null = null;
  /** The skeletons' joints of this half's host, for the worker's core (`pagePalettes.ts`). */
  private palettes: PagePalettes | null = null;
  /** Which frames' pipelines the worker's core has made (`pagePipelines.ts`), the port `corePipelines(host)` answers for this half's hosts. */
  private readonly pipelines = new PagePipelines();
  /** A view of each answers buffer the worker handed back, while the buffer lives: its bytes and its words. */
  private readonly answerBytes = new WeakMap<ArrayBuffer, Uint8Array>();
  private readonly answerWords = new WeakMap<ArrayBuffer, Uint32Array>();
  /** The drawables' words of each answers buffer, as many as the last answer copied: made again when that count changes. */
  private readonly answerRows = new WeakMap<ArrayBuffer, Uint32Array>();
  /** The summary the row writers' `apply` is given for a frame the worker answered. */
  private readonly answeredSummary: PlanResult = { frame: 0, refused: false, fullResync: false, viewCount: 0, passCount: 0, rangeCount: 0, instanceCount: 0, casterCount: 0, movedCount: 0, drawCalls: 0, triangles: 0, stageUs: new Uint32Array(PLAN_STAGES.length), passUs: 0 };
  /** The worker's count of refused calls, as it last answered ({@link callsRefused}). */
  private refusals = 0;
  /** What the worker's core counted of what it drew, as it last answered (null before): the answer's own record, valid for several answers more (`reuse.ts`) and taken anew by each. */
  private counters: WorkerCounters | null = null;
  /** The page module's own `diagnostics`, while {@link answerRefusals}' stands in its place. */
  private moduleDiagnostics: DiagnosticsCall["diagnostics"] | null = null;

  /** The feed the page core runs each frame: the row writers' steps around `frame_begin` and `plan`. */
  private readonly writers: CoreFeed = {
    part: null,
    prepare: (_host: CoreHost, capacities: FrameCapacities, settings: FrameInputs) => {
      const writers = this.rowWriters;
      for (let i = 0; i < writers.length; i++) {
        const w = writers[i]!;
        if (!w.prepare) continue;
        try {
          w.prepare(capacities, settings);
        } catch (err) {
          this.threw(w, "row writer's prepare", err);
        }
      }
    },
    write: () => {
      const writers = this.rowWriters;
      for (let i = 0; i < writers.length; i++) {
        const w = writers[i]!;
        if (!w.write) continue;
        try {
          w.write();
        } catch (err) {
          this.threw(w, "row writer's write", err);
        }
      }
    },
    apply: (_host: CoreHost, summary: PlanResult) => {
      const writers = this.rowWriters;
      for (let i = 0; i < writers.length; i++) {
        const w = writers[i]!;
        if (!w.apply) continue;
        try {
          w.apply(summary);
        } catch (err) {
          this.threw(w, "row writer's apply", err);
        }
      }
    },
    detach: () => {},
  };
  /** The row writers' feed, then the packet's, last: it packs after every write. */
  private readonly feeds: CoreFeed[];

  private constructor(
    private readonly parts: PageFrameParts,
    private readonly said: Said,
  ) {
    this.scan = new WorldScan(this.cannotDraw);
    this.packets = new PacketFeed(parts.sink);
    this.feeds = [this.writers, this.packets];
  }

  /** Whether the page's core is there: not while it is started again after a death, nor once this half is done. */
  get running(): boolean {
    return this.host !== null && this.begun;
  }

  /** Everything this half makes on `host`, its page's core. The features' code loads meanwhile: no frame is built until it has. */
  private async begin(host: CoreHost): Promise<void> {
    this.host = host;
    host.memory.tap = this.uploads; // before any writer hands the module a byte
    // before any writer asks for the host's buffers: theirs are the worker's (`coreBuffers.ts`)
    const buffers = (this.buffers = new PageBuffers(host, this.uploads));
    provideBuffers(host, buffers);
    this.palettes = new PagePalettes(host, buffers);
    provideWorkerCalls(host, this.calls); // nor has the page module what only a core has (`workerCalls.ts`)
    providePipelines(host, this.pipelines); // (nor is a pipeline made here)
    this.answerRefusals(host);
    (host.memory.call as TextureAnswerCall).texture_answer = this.textures.answer; // (nor has the page module that call)
    const parts = this.parts;
    const drawer = <K extends BuiltinFeatureKey>(key: K): ((options: BuiltinFeatures[K]) => RenderFeature) | null => {
      const factory = this.drawers.get(key) as BuiltinDrawerFactory<K> | undefined;
      return factory ? (options) => factory(context, options) : null;
    };
    const renderHost = (this.renderHost = new CoreRenderHost({ core: host, settings: parts.settings, cannotDraw: this.cannotDraw, pixelGrid: parts.pixelGrid, world: parts.world, drawer }));
    const context: CoreFrameContext = { host, renderHost, cannotDraw: this.cannotDraw, settings: parts.settings, pixelGrid: parts.pixelGrid };
    const features = await CoreFeatureSet.load({ host: renderHost, cannotDraw: this.cannotDraw });
    if (this.host !== host) return features.dispose(); // (let go of meanwhile, or dead and started again)
    this.features = features;
    this.begun = true;
    for (const factory of this.factories) {
      if (!factory) continue;
      try {
        this.rowWriters.push(factory(context));
      } catch (err) {
        this.threw(factory, "hook's factory", err);
      }
    }
  }

  /** What a part threw, said once for the part; on a dead core it is the core's death, which {@link recover} says. */
  private threw(part: object, step: string, err: unknown): void {
    if (this.host?.memory.dead) return;
    this.said.once(part, step, err);
  }

  /** A step's catch, and its first question: whether the page's core is dead, which is then taken up ({@link recover}). */
  private died(): boolean {
    const host = this.host;
    if (!host?.dead) return false;
    this.recover(host);
    return true;
  }

  private readonly hostDied = (): void => void this.died();

  /**
   * The page's core `host` is dead (the file's header, "A page module that threw or trapped"): said, this half's parts
   * let go of, with the page module's one core kept for this half, and started again on a new instance; or, one death
   * too many in a row, given up.
   */
  private recover(host: CoreHost): void {
    const death = host.memory.death, again = this.bound.failed();
    if (again) {
      console.warn(
        `[myco] Graphics.renderCore.worker is on, and the core frame's page half threw or trapped (${death?.why}): its module instance is dead. It starts again on a new instance, and the worker draws this World again from its rows after a few frames not drawn (restart ${this.bound.inARow} of ${MAX_RESTARTS} in a row).`,
        death,
      );
    }
    // What the worker still holds under the dead module's handles goes before the next module hands them out again.
    const uploads = new PageUploads(this.meshes, this.textures);
    uploads.succeed(this.uploads);
    this.calls.succeed(uploads); // (before the dead module's parts are let go of: what they free then is freed already)
    this.letGo(again);
    this.uploads = uploads;
    this.meshes.clear();
    this.textures.clear();
    this.lastOfBefore = this.lastSent;
    this.packets.startAgain();
    if (again) void this.restart();
    else this.parts.gaveUp(`threw or trapped again (${death?.why}), after ${MAX_RESTARTS} restarts in a row`);
  }

  private async restart(): Promise<void> {
    try {
      const host = await this.take();
      if (!host) return;
      await this.begin(host);
      if (this.host !== host) return; // (it died again meanwhile, or this half was let go of)
    } catch (err) {
      if (this.disposed) return;
      this.letGo(false);
      this.parts.gaveUp(`threw or trapped, and could not be started again (${String(err)})`);
      return;
    }
    this.parts.restarted();
  }

  /** The frame's step 8 (`RenderSurface.sync`): the scan, the features phase by phase, then every row writer's `sync`. */
  sync(world: World): void {
    if (!this.running || this.died()) return;
    try {
      this.syncRows(world);
    } catch (err) {
      if (!this.died()) throw err;
    }
  }

  private syncRows(world: World): void {
    this.scan.sync(world);
    this.features?.sync(world);
    const writers = this.rowWriters;
    for (let i = 0; i < writers.length; i++) {
      const w = writers[i]!;
      try {
        w.sync(world);
      } catch (err) {
        this.threw(w, "row writer's sync", err);
      }
    }
  }

  /**
   * The page's frame: the row writers' rows, packed for the worker (null when there is no packet to send: the frame
   * was refused, the worker holds as many as it may, or the packet did not fit), and the frame's summary (its number
   * and whether it was refused: the page plans nothing). The packet is the feed's object, filled again by the next frame.
   * With a packet, `uploads` are the bytes handed the page module since the last packet, to post with it (their lists
   * are handed over); without one they wait for the next. A frame the page's core died in, or was not there for, is
   * refused with no packet.
   */
  frame(clock: FrameClock): PageFrameResult {
    const result = this.result, host = this.host;
    result.summary = NO_FRAME;
    result.packet = result.uploads = null;
    if (!host || !this.begun || this.died()) return result;
    try {
      this.features?.beforeFrame();
      const summary = host.frame(clock);
      const packet = this.packets.collect(host, summary);
      if (packet) this.palettes?.send(this.uploads);
      result.uploads = packet ? this.uploads.take() : null;
      result.packet = packet;
      result.summary = summary;
    } catch (err) {
      if (!this.died()) throw err;
      return result;
    }
    if (result.packet) this.bound.drew();
    return result;
  }

  private readonly result: PageFrameResult = { summary: null as unknown as PlanResult, packet: null, uploads: null };

  /** The worker missed a packet (it dropped one, or one was lost): the next packet brings it whole. */
  resyncNext(): void {
    this.pipelines.missed();
    this.palettes?.again();
    this.packets.resyncNext();
  }

  /**
   * A line the worker's core said with the rows of `frame` message `id` (0: none yet), with the material's file in the
   * place of its row (`errorWords.ts`): this half's writers wrote the rows. A line about the rows of a page module that
   * died keeps its row (task FX25, Q21): the module after it hands the same rows out again, to other materials.
   */
  named(text: string, id: number): string {
    return this.host && id > this.lastOfBefore ? materialsNamed(this.host.memory, text) : text;
  }

  /** The packet {@link frame} last built went to the worker as `frame` message `id`. */
  sent(id: number): void {
    this.lastSent = id;
    this.pipelines.sent(id);
    this.meshes.sent(id);
    this.textures.sent(id);
    this.calls.sent(id);
  }

  /**
   * What the worker's core says in its answer to a frame sent and not given up (`protocol.ts`' `framed`): everything of
   * it that is this half's, but the buffers ({@link answeredBuffers}).
   */
  framed(data: Framed): void {
    this.callsRefused(data.hostRefusals);
    this.counters = data.counters;
    if (data.dropped) return; // (its uploads may not have been applied: nothing is known of them)
    this.calls.passesRan(data.passesRan);
    this.meshesAnswered(data.id, data.refusedMeshes, data.waitingMeshes, data.lostMeshes);
    this.textures.answered(data.id, null, data.waitingTextures, data.lostTextures);
    this.buffersRefused(data.refusedBuffers, data.impossibleBuffers);
    if (data.status === STATUS_OK) this.drew(data.id, data.pipelinesPending);
    // The plan's answers a game reads (W11), into the page module's columns, then the row writers' `apply`.
    this.calls.clusters.kernels(data.id, data.kernelsRefused);
    const clusters = this.calls.clusters.answered(data.id, data.clusters) ? data.clusters : null;
    if (data.answers) this.answered(data.answers, data.frame, data.views, clusters);
  }

  /** The worker applied the uploads of the frames up to message `id`; the meshes its core refuses, waits for and lost as of then (null: none). */
  meshesAnswered(id: number, refused: readonly number[] | null, waits: readonly number[] | null, lost: readonly number[] | null): void {
    this.meshes.answered(id, refused, waits, lost);
  }

  /**
   * Whether a row writer waits for the worker and needs a frame of the page to go on: for a mesh or a texture taken or on
   * its way, or for pipelines (`pageMeshes.ts`, `pageTextures.ts`, `pagePipelines.ts`); or whether the worker's core has
   * no room yet for a buffer, which it tries again in a frame (`pageBuffers.ts`), or for cluster bytes, or refused some,
   * which the page's streaming answers (`pageClusters.ts`). Asked after each answer; no
   * refused mesh counts of itself.
   */
  waiting(): boolean {
    return this.meshes.waits() || this.textures.waits() || this.calls.clusters.waits() || this.pipelines.waiting() || this.buffers?.waits() === true;
  }

  /** The worker drew `frame` message `id` (its `execute_frame` answered well), `pending` pipelines still to be made after it. */
  drew(id: number, pending: number): void {
    this.pipelines.drew(id, pending);
  }

  /**
   * The worker's core is on another device, or a new worker took the old one's place: it holds none of the bytes the
   * writers handed over, so they hand them over again (`CoreHost.deviceReplacedElsewhere`), and the next packet brings
   * the tables whole. A mesh on its way or refused at that moment is handed over again with the rest (`worldRows.ts`).
   */
  deviceReplaced(): void {
    const host = this.host; // (null: a core being started again hands everything over anyway)
    this.meshes.clear();
    this.textures.clear();
    this.calls.again(); // (the registrations: with no host too, whose next writers count on them; the rest is its holders')
    if (host) {
      host.deviceReplacedElsewhere();
      this.buffers?.follow(); // before the next buffer is asked for: what waits for the core before is of dead numbers
    }
    this.pipelines.forget();
    // What the core before counted, until this one's first answer: of its draws there are none yet.
    this.counters = null;
    this.refusals = 0;
    this.palettes?.again();
    this.packets.resyncNext();
  }

  /**
   * The worker answered frame `frame` it planned with `views` view rows: its `answers` copied into the page module's
   * own columns (the drawables' `vis_mask`, the LOD groups' `level` and `hidden`: columns only a plan writes, which no
   * packet carries), then every row writer's `apply`, as after a plan on the page. `clusters`: the worker's cluster store
   * as of that frame, whose marks' columns come the same way (`wanted`, `drawn`).
   */
  answered(answers: FrameAnswers, frame: number, views: number, clusters: WorkerClusterStore | null = null): void {
    const host = this.host;
    if (!answers.planned || !host || !this.begun || this.died()) return;
    this.packets.applied(frame);
    try {
      if (clusters) this.takeMarks(host, answers, clusters);
      this.takeAnswers(host, answers, frame, views);
    } catch (err) {
      if (!this.died()) throw err;
    }
  }

  /**
   * The marks the worker's core read back last, once each: its cluster page rows' `wanted` and `drawn` into this half's,
   * whose streaming goes by them (`frame/clusterRows.ts`). They hold frame numbers: a loop of them boxes nothing.
   */
  private takeMarks(host: CoreHost, answers: FrameAnswers, clusters: WorkerClusterStore): void {
    if (answers.clusterPages === 0 || clusters.marks === this.calls.clusters.marks) return;
    const words = this.wordsOf(answers.buffer), rows = answers.clusterPages, at = Math.ceil((answers.drawables * 4 + answers.groups * 2) / 4);
    const { wanted, drawn } = host.table(CLUSTER_PAGE);
    for (let i = Math.min(rows, wanted.length) - 1; i >= 0; i--) {
      wanted[i] = words[at + i]!;
      drawn[i] = words[at + rows + i]!;
    }
    this.calls.clusters.marked(clusters);
  }

  /** The words of an answers buffer: one view while the buffer lives. */
  private wordsOf(buffer: ArrayBuffer): Uint32Array {
    let words = this.answerWords.get(buffer);
    if (!words) this.answerWords.set(buffer, (words = new Uint32Array(buffer, 0, buffer.byteLength >>> 2)));
    return words;
  }

  private takeAnswers(host: CoreHost, answers: FrameAnswers, frame: number, views: number): void {
    const buffer = answers.buffer;
    const words = this.wordsOf(buffer);
    let bytes = this.answerBytes.get(buffer);
    if (!bytes) this.answerBytes.set(buffer, (bytes = new Uint8Array(buffer)));
    const visMask = host.table(DRAWABLE).visMask;
    const rows = Math.min(answers.drawables, visMask.length, words.length);
    // One typed array copy, not a loop of elements: a loop reads each word as a number, which V8 boxes for a mask
    // over 2^30 until its optimising compiler has compiled the loop, on a thread of its own that a busy machine holds
    // back; the copy boxes nothing in any tier. The view is the buffer's, made again only when the count changes.
    let from = this.answerRows.get(buffer);
    if (!from || from.length !== rows) this.answerRows.set(buffer, (from = words.subarray(0, rows)));
    visMask.set(from);
    const groups = host.table(LOD_GROUP), at = answers.drawables * 4, n = answers.groups;
    const count = Math.min(n, groups.level.length, Math.max(0, (bytes.length - at) >> 1));
    for (let i = 0; i < count; i++) {
      groups.level[i] = bytes[at + i]!;
      groups.hidden[i] = bytes[at + n + i]!;
    }
    const summary = this.answeredSummary;
    summary.frame = frame;
    summary.viewCount = views;
    this.writers.apply(host, summary);
  }

  /**
   * A `framed` answer's buffers: the readbacks the worker's core answered (into the buffers' inbox, for their reader's
   * drain) and the bytes of this half's buffer writes, handed back for its next writes (`pageBuffers.ts`).
   */
  answeredBuffers(readbacks: readonly WorkerReadback[] | null, spares: readonly ArrayBuffer[] | null): void {
    const buffers = this.buffers;
    if (!buffers) return;
    if (spares) buffers.handedBack(spares);
    if (readbacks) buffers.received(readbacks);
  }

  /** The numbers of the buffers the worker's core refuses as of an answer, for now and for good: said on the console (`pageBuffers.ts`). */
  buffersRefused(refused: readonly number[] | null, impossible: readonly number[] | null): void {
    this.buffers?.refused(refused, impossible);
  }

  /**
   * How many of this half's calls the worker's core has refused, by its last answer (task W12b; `framed`'s
   * `hostRefusals`): what `Results.diagnostics().hostRefusals` reads here, as a core's on the page does. The count is
   * the worker's: one started in its place counts from 0.
   */
  callsRefused(count: number): void {
    this.refusals = count;
  }

  /**
   * `host`'s `Diagnostics` record says the worker's counts, until {@link moduleDiagnostics} is put back: of the calls
   * refused, and of what was drawn (`Results.ts`' `DRAWN_COUNTERS`). The page module makes none of the calls a core
   * refuses and draws nothing, and writes 0.
   */
  private answerRefusals(host: CoreHost): void {
    const memory = host.memory, call: DiagnosticsCall = memory.call, own = (this.moduleDiagnostics = call.diagnostics);
    const { offset } = DIAGNOSTICS.fields.hostRefusals;
    call.diagnostics = (out, length) => {
      const written = own(out, length), at = out >>> 0;
      if (written < DIAGNOSTICS.stride) return written; // (a caller of an older record: nothing here)
      memory.sync();
      memory.data.setUint32(at + offset, this.refusals, true);
      const counters = this.counters;
      if (counters) for (const name of DRAWN_COUNTER_NAMES) memory.data.setUint32(at + DRAWN_COUNTERS[name], counters[name], true);
      return written;
    };
  }

  release(c: Component): void {
    for (const w of this.rowWriters) if (w.release) this.step(w, "row writer's release", () => w.release!(c));
    try {
      this.features?.release(c);
      this.renderHost?.release(c);
    } catch (err) {
      if (!this.died()) throw err;
    }
  }

  releaseWorld(): void {
    this.scan.releaseWorld();
    for (const w of this.rowWriters) if (w.releaseWorld) this.step(w, "row writer's releaseWorld", () => w.releaseWorld!());
    this.uploads.worldGone(); // (V7: the core that says what it says once a World is the worker's)
  }

  /** A loader's word that it is about to make `counts` objects (`RenderSurface.reserveObjects`). */
  reserve(counts: { drawables?: number; meshes?: number; submeshes?: number; materials?: number }): void {
    const host = this.host;
    if (!host || this.died()) return; // the next core's first frame's capacities say what is held
    try {
      if (counts.drawables) host.reserve(TABLE_DRAWABLE, counts.drawables);
      if (counts.meshes) host.reserve(TABLE_MESH, counts.meshes);
      if (counts.submeshes) host.reserve(TABLE_SUBMESH, counts.submeshes);
      if (counts.materials) host.reserve(TABLE_MATERIAL, counts.materials);
    } catch (err) {
      if (!this.died()) throw err;
    }
  }

  /**
   * What the page's own core frame puts in a surface's diagnostics (`CoreSurface.diagnostics`): each feature's own part,
   * and `coreFrame`, without the core's report (this half's module draws nothing: `WorkerSurface` has the worker's).
   */
  diagnose(out: RenderFeatureDiagnostics): void {
    const { renderHost, features } = this;
    if (!renderHost || !features) return;
    features.diagnose(out);
    out.coreFrame = { memory: renderHost.memory(), features: features.built(), cannotDraw: this.cannotDraw.saidKeys() };
  }

  /** Lets go of the row writers, the features, the render host and the page's core, in that order. */
  dispose(): void {
    this.disposed = true;
    this.letGo(false);
  }

  /**
   * Everything made on the page's core, then the core, which is always given back: for good, or `keep`, to the next core
   * of this half ({@link place}).
   */
  private letGo(keep: boolean): void {
    const host = this.host;
    try {
      for (const w of this.rowWriters) if (w.dispose) this.step(w, "part's dispose", () => w.dispose!());
      this.rowWriters = [];
      const features = this.features, renderHost = this.renderHost;
      this.features = null;
      this.renderHost = null;
      this.begun = false;
      // features before the host they were built from (as `CoreSurface.ts`)
      if (features) this.step(features, "render features' dispose", () => features.dispose());
      if (renderHost) this.step(renderHost, "render host's dispose", () => renderHost.dispose());
      if (host) {
        if (host.memory.tap === this.uploads) host.memory.tap = null;
        provideBuffers(host, null);
        provideWorkerCalls(host, null);
        // (the module may serve another half after this one)
        if (this.moduleDiagnostics) (host.memory.call as DiagnosticsCall).diagnostics = this.moduleDiagnostics;
        delete (host.memory.call as TextureAnswerCall).texture_answer;
      }
      this.moduleDiagnostics = null;
      this.buffers = null;
      this.palettes = null;
      this.uploads.clear();
    } finally {
      this.host = null;
      if (keep) this.place = host?.disposeKeeping() ?? this.place;
      else {
        host?.dispose();
        const place = this.place;
        this.place = null;
        place?.release();
      }
    }
  }

  /** Runs one part's step; its throw is said once for the part and the frame goes on. */
  private step(part: object, what: string, run: () => void): void {
    try {
      run();
    } catch (err) {
      this.threw(part, what, err);
    }
  }
}

/** What was said once, by part. */
class Said {
  private readonly parts = new Set<object>();

  once(part: object, step: string, err: unknown): void {
    if (this.parts.has(part)) return;
    this.parts.add(part);
    console.error(`[myco] the core frame's ${step} threw: the frame goes on without it. Said once for this part:`, err);
  }
}

/** A slot's source resolved, or null when it threw (said once). */
async function resolve<F>(source: HookSource<F>, said: Said): Promise<F | null> {
  try {
    return await source();
  } catch (err) {
    said.once(source, "hook's module", err);
    return null;
  }
}
