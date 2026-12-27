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
 * **What does not run here:** `plan`; the presenter (the worker shows each canvas camera's view on its own present
 * surface, `WorkerCore.ts`); the frame stats part, the warm-up wait and the draws (the page module has no device: no
 * pass timings, no pipelines, no draw log; the worker reads its own frame stats and draws and sends them with each
 * answer, `protocol.ts`); the render features (`coreFeatures.ts`: what they draw goes through the render host's
 * device-side services, which the worker does not receive yet: said once on the console).
 *
 * **The bytes** (task W11): the mesh bytes and texture levels the row writers hand the page module (`CoreHost.meshAlloc`
 * and `meshCommit`, the `texture_*` calls) are copied out of it for the worker (`CoreMemory.tap`, `pageUploads.ts`) and
 * ride the next packet sent, applied in the worker before its rows ({@link PageFrame.frame}'s `uploads`). After a device
 * replaced in the worker or a worker started again ({@link PageFrame.deviceReplaced}) the writers hand them over again.
 *
 * **The answers** (task W11): the row writers' `apply` runs when the worker answers a frame ({@link PageFrame.answered}),
 * after the worker's plan's answers (the drawables' `vis_mask`, the LOD groups' `level` and `hidden`) are copied into
 * the page module's own columns, where `frame/visibilityAnswer.ts` reads them: the answer of the frame the worker drew
 * last, one or two page frames before the one the page builds (the frames in flight, `pacing.ts`).
 *
 * The page-side module holds one staging store (`CoreBusyError`): a second World drawn in a worker waits for the first,
 * as `CoreSurface` does for the browser build, which a World drawn on the page (or a worker that could not start)
 * keeps; the two do not wait for each other.
 */
import type { Component } from "../../../core/Component";
import type { ProjectSettings } from "../../../core/settings";
import type { World } from "../../../core/World";
import type { PixelGrid } from "../../RenderSurface";
import { CoreBusyError, CoreHost, type FrameCapacities, type FrameClock, type FrameInputs, type PlanResult } from "../CoreHost";
import type { CoreFeed } from "../feeds";
import { CoreRenderHost } from "../frame/CoreRenderHost";
import { coreFrameHooks, type CoreFrameContext, type RowWriter, type RowWriterFactory } from "../frame/hooks";
import { WorldScan, WorldWarnings } from "../frame/worldScan";
import { DRAWABLE, LOD_GROUP } from "../abi";
import { provideBuffers } from "../coreBuffers";
import { PacketFeed, type Packet, type PacketSink } from "./packetFeed";
import { PageBuffers } from "./pageBuffers";
import { PageUploads, type TakenUploads } from "./pageUploads";
import type { FrameAnswers, WorkerReadback } from "./protocol";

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
}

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
    const page = new PageFrame(parts, said);
    let host: CoreHost | null = null;
    for (let waited = false; !host; ) {
      try {
        host = await CoreHost.create(page.feeds, { device: "page", wholeFrame: true, packets: true });
      } catch (err) {
        if (!(err instanceof CoreBusyError)) throw err;
        if (!waited) {
          waited = true;
          console.warn("[myco] Graphics.renderCore.worker is on, and another World's surface has the page's render core module: this World waits for it and starts when that surface is disposed.");
        }
        let disposed = false;
        await Promise.race([err.released, parts.disposal.then(() => (disposed = true))]);
        if (disposed) return null;
      }
    }
    const factories = await sources;
    page.begin(host, factories);
    return page;
  }

  /** The page's core: its writers and its frame. */
  private host!: CoreHost;
  private renderHost: CoreRenderHost | null = null;
  private readonly cannotDraw = new WorldWarnings();
  private readonly scan: WorldScan;
  private rowWriters: RowWriter[] = [];
  private readonly packets: PacketFeed;
  /** The bytes the row writers handed the page module, and the buffers' calls, for the next packet sent (`pageUploads.ts`). */
  private readonly uploads = new PageUploads();
  /** The host's buffers in the worker (`pageBuffers.ts`), the port `coreBuffers(host)` answers for this half's host. */
  private buffers: PageBuffers | null = null;
  /** A view of each answers buffer the worker handed back, while the buffer lives: its bytes and its words. */
  private readonly answerBytes = new WeakMap<ArrayBuffer, Uint8Array>();
  private readonly answerWords = new WeakMap<ArrayBuffer, Uint32Array>();
  /** The drawables' words of each answers buffer, as many as the last answer copied: made again when that count changes. */
  private readonly answerRows = new WeakMap<ArrayBuffer, Uint32Array>();
  /** The summary the row writers' `apply` is given for a frame the worker answered. */
  private readonly answeredSummary: PlanResult = { frame: 0, refused: false, fullResync: false, viewCount: 0, passCount: 0, rangeCount: 0, instanceCount: 0, casterCount: 0, movedCount: 0, drawCalls: 0, triangles: 0, stageUs: new Uint32Array(6) };
  /** "The worker build runs no render feature yet" was said. */
  private featuresSaid = false;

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
          this.said.once(w, "row writer's prepare", err);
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
          this.said.once(w, "row writer's write", err);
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
          this.said.once(w, "row writer's apply", err);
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

  private begin(host: CoreHost, factories: (RowWriterFactory | null)[]): void {
    this.host = host;
    host.memory.tap = this.uploads; // before any writer hands the module a byte
    // before any writer asks for the host's buffers: theirs are the worker's (`coreBuffers.ts`)
    provideBuffers(host, (this.buffers = new PageBuffers(host, this.uploads)));
    const parts = this.parts;
    const renderHost = (this.renderHost = new CoreRenderHost({ core: host, settings: parts.settings, cannotDraw: this.cannotDraw, pixelGrid: parts.pixelGrid, world: parts.world }));
    const context: CoreFrameContext = { host, renderHost, cannotDraw: this.cannotDraw, settings: parts.settings, pixelGrid: parts.pixelGrid };
    for (const factory of factories) {
      if (!factory) continue;
      try {
        this.rowWriters.push(factory(context));
      } catch (err) {
        this.said.once(factory, "hook's factory", err);
      }
    }
  }

  /** The frame's step 8 (`RenderSurface.sync`): the scan, then every row writer's `sync`. */
  sync(world: World): void {
    if (!this.featuresSaid) {
      this.featuresSaid = true;
      console.warn("[myco] Graphics.renderCore.worker is on: the core frame's worker build draws the World's meshes only; its render features (particles, sprites, UI and the rest) do not reach the worker yet (task W2).");
    }
    this.scan.sync(world);
    const writers = this.rowWriters;
    for (let i = 0; i < writers.length; i++) {
      const w = writers[i]!;
      try {
        w.sync(world);
      } catch (err) {
        this.said.once(w, "row writer's sync", err);
      }
    }
  }

  /**
   * The page's frame: the row writers' rows, packed for the worker (null when there is no packet to send: the frame
   * was refused, the worker holds as many as it may, or the packet did not fit), and the frame's summary (its number
   * and whether it was refused: the page plans nothing). The packet is the feed's object, filled again by the next frame.
   * With a packet, `uploads` are the bytes handed the page module since the last packet, to post with it (their lists
   * are handed over); without one they wait for the next.
   */
  frame(clock: FrameClock): PageFrameResult {
    const summary = this.host.frame(clock);
    const result = this.result;
    result.summary = summary;
    result.packet = this.packets.collect(this.host, summary);
    result.uploads = result.packet ? this.uploads.take() : null;
    return result;
  }

  private readonly result: PageFrameResult = { summary: null as unknown as PlanResult, packet: null, uploads: null };

  /** The worker missed a packet (it dropped one, or one was lost): the next packet brings it whole. */
  resyncNext(): void {
    this.packets.resyncNext();
  }

  /**
   * The worker's core is on another device, or a new worker took the old one's place: it holds none of the bytes the
   * writers handed over, so they hand them over again (`CoreHost.deviceReplacedElsewhere`), and the next packet brings
   * the tables whole.
   */
  deviceReplaced(): void {
    this.host.deviceReplacedElsewhere();
    this.packets.resyncNext();
  }

  /**
   * The worker answered frame `frame` it planned with `views` view rows: its `answers` copied into the page module's
   * own columns (the drawables' `vis_mask`, the LOD groups' `level` and `hidden`: columns only a plan writes, which no
   * packet carries), then every row writer's `apply`, as after a plan on the page.
   */
  answered(answers: FrameAnswers, frame: number, views: number): void {
    if (!answers.planned) return;
    const host = this.host, buffer = answers.buffer;
    let words = this.answerWords.get(buffer), bytes = this.answerBytes.get(buffer);
    if (!words || !bytes) {
      words = new Uint32Array(buffer, 0, buffer.byteLength >>> 2);
      bytes = new Uint8Array(buffer);
      this.answerWords.set(buffer, words);
      this.answerBytes.set(buffer, bytes);
    }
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

  release(c: Component): void {
    for (const w of this.rowWriters) if (w.release) this.step(w, "row writer's release", () => w.release!(c));
    this.renderHost?.release(c);
  }

  releaseWorld(): void {
    this.scan.releaseWorld();
    for (const w of this.rowWriters) if (w.releaseWorld) this.step(w, "row writer's releaseWorld", () => w.releaseWorld!());
  }

  /** A loader's word that it is about to make `counts` objects (`RenderSurface.reserveObjects`). */
  reserve(counts: { drawables?: number; meshes?: number; submeshes?: number; materials?: number }): void {
    const host = this.host;
    if (counts.drawables) host.reserve(TABLE_DRAWABLE, counts.drawables);
    if (counts.meshes) host.reserve(TABLE_MESH, counts.meshes);
    if (counts.submeshes) host.reserve(TABLE_SUBMESH, counts.submeshes);
    if (counts.materials) host.reserve(TABLE_MATERIAL, counts.materials);
  }

  /** What the scan said the core frame cannot draw yet, by key, in the order said. */
  cannotDrawSaid(): string[] {
    return this.cannotDraw.saidKeys();
  }

  /** Lets go of the row writers, the render host and the page's core, in that order. */
  dispose(): void {
    for (const w of this.rowWriters) if (w.dispose) this.step(w, "part's dispose", () => w.dispose!());
    this.rowWriters = [];
    this.renderHost?.dispose();
    this.renderHost = null;
    if (this.host.memory.tap === this.uploads) this.host.memory.tap = null;
    provideBuffers(this.host, null);
    this.buffers = null;
    this.uploads.clear();
    this.host.dispose();
  }

  /** Runs one part's step; its throw is said once for the part and the frame goes on. */
  private step(part: object, what: string, run: () => void): void {
    try {
      run();
    } catch (err) {
      this.said.once(part, what, err);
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

/** A row writer slot's source resolved, or null when it threw (said once). */
async function resolve(source: () => RowWriterFactory | Promise<RowWriterFactory>, said: Said): Promise<RowWriterFactory | null> {
  try {
    return await source();
  } catch (err) {
    said.once(source, "hook's module", err);
    return null;
  }
}
