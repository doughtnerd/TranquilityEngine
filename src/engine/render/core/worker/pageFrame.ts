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
 * **What does not run here:** `plan`, so no row writer's `apply`: the plan's answers (the visibility answer scripts
 * read, `frame/visibilityAnswer.ts`) are the worker's and do not come back yet (when they do, they ride the `framed` answer); the
 * presenter (the worker shows each canvas camera's view on its own present surface, `WorkerCore.ts`); the frame stats
 * part, the warm-up wait and the draws (the page module has no device: no pass timings, no pipelines, no draw log; the
 * worker reads its own frame stats and sends them with each answer, task W4′, `protocol.ts`); the render features (`coreFeatures.ts`: what they draw goes through the
 * render host's device-side services, which the worker does not receive yet: said once on the console). Mesh bytes
 * (`CoreHost.meshAlloc`, `meshCommit`) stay on the page, which has no device to take them: the worker's geometry pass
 * (C7b) needs them sent (not yet: they ride neither the packet nor a message).
 *
 * The page-side module holds one staging store (`CoreBusyError`): a second World drawn in a worker waits for the first,
 * as `CoreSurface` does for the browser build, which a World drawn on the page (or a worker that could not start)
 * keeps; the two do not wait for each other. Mesh bytes and texture levels stay on the page (the module has no
 * texture calls, so `frame/materialTextures.ts` sends none): the worker's geometry and textures need them sent (see
 * the task's report).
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
import { PacketFeed, type Packet, type PacketSink } from "./packetFeed";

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
      console.warn("[myco] Graphics.renderCore.worker is on: the core frame's worker build draws the World's rows only; its render features (particles, sprites, UI and the rest) and mesh bytes do not reach the worker yet (task W2).");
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
   */
  frame(clock: FrameClock): { summary: PlanResult; packet: Packet | null } {
    const summary = this.host.frame(clock);
    this.result.summary = summary;
    this.result.packet = this.packets.collect(this.host, summary);
    return this.result;
  }

  private readonly result: { summary: PlanResult; packet: Packet | null } = { summary: null as unknown as PlanResult, packet: null };

  /** The worker missed a packet (it dropped one, or one was lost): the next packet brings it whole. */
  resyncNext(): void {
    this.packets.resyncNext();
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
