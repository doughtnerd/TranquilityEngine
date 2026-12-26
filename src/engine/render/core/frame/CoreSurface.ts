/**
 * @internal The core frame's drawing surface (ADR 0834; `docs/design/0827-render-core/core-frame.md` §2): a World's
 * `RenderSurface` drawn wholly by the render core, on the core's own device, with Babylon.js nowhere on its path.
 * `createRenderSurface` makes it for a game World made while `Graphics.renderCore.frame` is on.
 *
 * **Light at module scope.** Like `BabylonSurface`, this file holds the canvas and its layout and loads the rest when
 * it starts: the core's host and module, the device's owner, the hooks and the render host are imported on demand,
 * so a page with the switch off loads nothing of the core frame but this file's code.
 *
 * **Starting** (`started`): the device's owner (`gpu/DeviceOwner.ts`, every adapter feature and its limits, no guest),
 * followed by `Graphics.deviceState` (`followDeviceOwner`); the core (`CoreHost.create`, a host that serves the whole
 * frame) attached to it (`attachCore`); the canvas attached as the core's present surface; the render host made and
 * the hooks' parts made (`hooks.ts`); every registered render feature built from the render host (`coreFeatures.ts`;
 * an eager one's factory loaded now, a lazy one's on its World's first need). Resolves true once the device and the
 * core are attached; false, with one console error, when the device or the core cannot be had. A `"null"` device
 * (`CoreSurfaceOptions.device`, ADR 0540) runs the core's null-device build instead of a GPU, for unit tests and
 * headless runs.
 *
 * **One core a page.** The core's module holds one core, so one surface of a build has it at a time (`CoreBusyError`):
 * a tile or a prepared surface made beside a World's surface (`boot/viewAllocator.ts`) says once on the console that
 * it waits, waits for the surface that has the core to be disposed, and starts then (`started` resolves then). Several
 * waiting take the core one after another. A surface disposed while it waits never takes the core: `started` resolves
 * false at once.
 *
 * **A frame**: `sync` scans the World for what the core frame cannot draw yet (`worldScan.ts`), syncs the render
 * features phase by phase, then runs the row writers; `render` runs the features' `beforeFrame`, the core's frame
 * (`CoreHost.frame`: the writers prepare, `frame_begin`, write, `plan`, apply), the presenter, `execute_frame` on the
 * present surface, then the frame stats (`hooks.ts` says each step). A frame `execute_frame` did not draw (a status
 * that is a failure) is said once a status for the surface's life, by the ABI's name for it; a frame the device is not
 * there for (attaching, lost and being recovered) says nothing. Each thing the World holds that the core frame
 * does not draw yet is said once on the console, naming its task (`cannotDraw.ts`). Until the geometry and colour
 * passes land (CM1, waves 3 and 4) the frame is the cleared scene colour, tone-mapped and presented; the surface says
 * so once on the console. The surface also writes its own part of `Graphics.frameStats`: where the frame's CPU time
 * went (sync, the plan, the passes) and the drawing buffer's size.
 *
 * **Diagnostics** are the engine's facts for the core frame: started, the tier as applied, the draws part's answer, the
 * device's report, each render feature's own part, and the core frame's own (`features.coreFrame`): the GPU memory
 * report of the assets handed to the core (`Assets.memory()`), the features built and what was said it cannot draw.
 *
 * **A lost device** is the core's alone (ADR 0834 decision 8): while the owner's state is not `"ready"` no frame runs;
 * when a replacement is ready the core is attached to it and the present surface made again (a re-attach that fails is
 * said once on the console, and the surface waits for the owner's next replacement).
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
import { deviceReportOf, followDeviceOwner } from "../../deviceState";
import { ViewportHandle, type EditorViewport } from "../../editorViewport";
import type { SurfaceHandle } from "../../feature/surfaceHandle";
import { Graphics } from "../../Graphics";
import { renderSpace } from "../../renderOrigin";
import type { RenderPolicyPort } from "../../renderPolicy";
import { appliedPixelRatio, noRenderDiagnostics, type ObjectCounts, type PixelGrid, type ReadinessReport, type RenderDiagnostics, type RenderSurface } from "../../RenderSurface";
import { surfaceOf } from "../../webSurface";
import type { AssetMemory } from "../assets";
import type { CoreDevice, CoreHost, FrameCapacities, FrameInputs, PlanResult } from "../CoreHost";
import type { CoreFeed } from "../feeds";
import type { DeviceProvider } from "../gpu/DeviceOwner";
import type { CannotDraw } from "./cannotDraw";
import type { CoreFeatureSet } from "./coreFeatures";
import type { CoreRenderHost } from "./CoreRenderHost";
import type { CoreFrameContext, CoreFramePart, DrawsPart, FrameStatsPart, HookSource, Presenter, RowWriter, WarmWait } from "./hooks";
import type { WorldScan } from "./worldScan";

/** The core frame's own part of a surface's diagnostics (`RenderDiagnostics.features.coreFrame`). */
export interface CoreFrameDiagnostics {
  /** The GPU memory report of the assets handed to the core (`Assets.memory()`, `render/core/assets.ts`). */
  readonly memory: AssetMemory;
  /** The render features built from the core's render host, in registration order. */
  readonly features: readonly string[];
  /** What the surface said the core frame cannot draw yet, by the table's keys (`cannotDraw.ts`), in the order said. */
  readonly cannotDraw: readonly string[];
}

declare module "../../RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** A core-frame surface's own part (ADR 0834, task F2): see `CoreFrameDiagnostics`. */
    coreFrame?: CoreFrameDiagnostics;
  }
}

/** How a core surface is made. */
export interface CoreSurfaceOptions {
  /**
   * The core's backend (`CoreMemory.ts`'s `CoreDevice`): `"gpu"` (the default; what `createRenderSurface` makes) draws
   * on a WebGPU device the surface's owner makes; `"null"` runs the core's null-device build, which draws nothing and
   * logs its draws, for unit tests and headless runs: no device is made or followed.
   */
  readonly device?: CoreDevice;
  /**
   * A canvas to draw on instead of one of the surface's own (task W5′: a worker surface's fallback to the page, which
   * hands over the canvas input already listens to, or one laid over it). It is taken as it is, already placed in the
   * page (appended to the container only when it has no parent), with its tab order and style but the size the
   * surface gives it; it is the surface's from then on, and goes with it.
   */
  readonly canvas?: HTMLCanvasElement;
}

/** The core's status for a call that did what it was asked (`STATUS_OK`). */
const OK = 0;
/** `STATUS_NO_DEVICE` and `STATUS_NOT_READY`: what `execute_frame` answers while the device is attaching or lost. */
const NO_DEVICE = 6, NOT_READY = 8;
/** The most frames a surface waits between tries of a present surface the core keeps refusing. */
const PRESENT_BACKOFF_MAX = 64;
/** What the frame stats are told `execute_frame` returned on a frame it did not run. */
const NOT_RUN = -1;
/** The row tables a loader's counts reserve (`ROW_TABLE_IDS`): drawables, meshes, submeshes, materials. */
const TABLE_DRAWABLE = 1, TABLE_MESH = 3, TABLE_SUBMESH = 4, TABLE_MATERIAL = 5;
/** A game World on the core frame has no renderer policy to steer (the editor's play mode sets none it reads yet). */
const NO_POLICY: RenderPolicyPort = { setPolicy() {} };

/** The core frame's `RenderSurface`: see the file's header. */
export class CoreSurface implements RenderSurface {
  /** What the World draws on: the page canvas this surface owns, as the web host's handle (`webSurface.ts`). */
  readonly surface: SurfaceHandle;
  /** Resolves once the device and the core are attached (true), or could not be (false, said once on the console). */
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

  /** The core, once started; null before, after a failed start and after `dispose`. */
  private host: CoreHost | null = null;
  /** The device's owner (`"gpu"` only). */
  private provider: DeviceProvider | null = null;
  /** The core has a device to draw on: false before the attach and while the owner's device is lost. */
  private attached = false;
  /** The present surface's handle (`CoreHost.presentAttach`); 0 while none (and always until task D23). */
  private presentSurface = 0;
  /** Drawing-buffer pixels the present surface was last sized to. */
  private bufferWidth = 0;
  private bufferHeight = 0;
  private renderHost: CoreRenderHost | null = null;
  private cannotDraw: CannotDraw | null = null;
  /** Every registered render feature, built from the render host (`coreFeatures.ts`). */
  private features: CoreFeatureSet | null = null;
  /** The World's scan for what the core frame cannot draw yet (`worldScan.ts`). */
  private scan: WorldScan | null = null;
  private rowWriters: RowWriter[] = [];
  private presenter: Presenter | null = null;
  private frameStats: FrameStatsPart | null = null;
  private warmWait: WarmWait | null = null;
  private draws: DrawsPart | null = null;
  /** The parts whose throw was already said (`said`). */
  private readonly partsSaid = new Set<object>();
  /** The project's background as last parsed into the clock's clear colour (`settings.display.backgroundColor`). */
  private background = "";
  /** This frame's `sync`: when it began (-1 before the first), what it took, and the time since the frame before's. */
  private syncBegan = -1;
  private syncMs = 0;
  private frameMs = 0;
  /** The `execute_frame` statuses already said for this surface (`frameFailed`). */
  private readonly failuresSaid = new Set<number>();
  /** The ABI's statuses by code, as the console names them (`statusNamesOf`); made when the surface starts. */
  private statusNames: readonly string[] = [];
  /** The present surface's failed attach and configure statuses already said for this surface (`presentFailed`). */
  private readonly presentSaid = new Set<string>();
  /** Frames until a failed attach or configure is tried again (-1: none waits), and the wait after the next failure. */
  private presentRetryIn = -1;
  private presentBackoff = 1;
  /** "A re-attach failed" was said for this surface. */
  private reattachSaid = false;
  /** Settles when the surface is disposed: a start waiting for the core stops waiting then. */
  private readonly disposal: Promise<void>;
  private settleDisposal!: () => void;
  private readonly clock = { frame: 0, dt: 0, time: 0, origin: [0, 0, 0], clearColor: new Float32Array(3) };

  /** The one feed the core's host runs each frame: the row writers' steps around `frame_begin` and `plan`. */
  private readonly feed: CoreFeed = {
    part: null,
    prepare: (_host: CoreHost, capacities: FrameCapacities, settings: FrameInputs) => {
      const writers = this.rowWriters;
      for (let i = 0; i < writers.length; i++) {
        const w = writers[i]!;
        if (!w.prepare) continue;
        try {
          w.prepare(capacities, settings);
        } catch (err) {
          this.said(w, "row writer's prepare", err);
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
          this.said(w, "row writer's write", err);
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
          this.said(w, "row writer's apply", err);
        }
      }
    },
    detach: () => {},
  };

  constructor(
    private readonly container: HTMLElement,
    private readonly settings: ProjectSettings,
    kind: WorldKind = "runtime",
    options: CoreSurfaceOptions = {},
  ) {
    const adopted = options.canvas;
    this.canvas = adopted ?? document.createElement("canvas");
    this.surface = surfaceOf(this.canvas);
    if (!adopted) {
      this.canvas.tabIndex = 0;
      this.canvas.style.display = "block";
      this.canvas.style.outline = "none";
      this.canvas.style.touchAction = "none";
    }
    if (!adopted?.parentNode) container.appendChild(this.canvas);
    this.cssSize = new CanvasCssSize(this.canvas);
    // As Babylon's surface: editor Worlds fill their panel; games keep the reference aspect ratio, letterboxed.
    this.fill = kind === "editor";
    this.device = options.device ?? "gpu";
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.disposal = new Promise((done) => (this.settleDisposal = done));
    this.started = this.start();
  }

  /** See the file's header, "Starting". */
  private async start(): Promise<boolean> {
    let host: CoreHost | null = null;
    try {
      const [{ CoreHost, CoreBusyError }, { createDeviceProvider }, { coreFrameHooks }, { CoreRenderHost }, { CoreFeatureSet }, { WorldScan, WorldWarnings }, abi] = await Promise.all([
        import("../CoreHost"),
        import("../gpu/DeviceOwner"),
        import("./hooks"),
        import("./CoreRenderHost"),
        import("./coreFeatures"),
        import("./worldScan"),
        import("../abi"),
      ]);
      this.statusNames = statusNamesOf(abi);
      const hooks = coreFrameHooks();
      // The parts' code loads while the device and the core are made.
      const sources = Promise.all([
        Promise.all(hooks.rowWriters.map((s) => this.resolve(s))),
        this.resolve(hooks.presenter),
        this.resolve(hooks.frameStats),
        this.resolve(hooks.warmWait),
        this.resolve(hooks.draws),
      ]);
      if (this.device === "gpu") {
        try {
          this.provider = await createDeviceProvider();
        } catch (err) {
          console.error("[myco] Graphics.renderCore.frame is on, and WebGPU gave no device for the core frame: this World draws nothing.", err);
          return false;
        }
        if (this.disposed) return this.stop();
        followDeviceOwner(this, this.provider);
      }
      // One core a page (the file's header, "One core a page"): while another surface has it, wait for that one's end.
      let taken: CoreHost | null = null;
      for (let waited = false; !taken; ) {
        try {
          taken = host = await CoreHost.create([this.feed], { device: this.device, wholeFrame: true });
        } catch (err) {
          if (!(err instanceof CoreBusyError)) throw err;
          if (!waited) {
            waited = true;
            console.warn("[myco] Graphics.renderCore.frame is on, and another World's surface has the render core: a page has one core frame, so this World waits for it and starts when that surface is disposed.");
          }
          await Promise.race([err.released, this.disposal]);
        }
        if (this.disposed) {
          taken?.dispose();
          return this.stop();
        }
      }
      const core = taken;
      this.host = core;
      const provider = this.provider;
      const status = provider ? await provider.attachCore((device, queue) => core.attachDevice(device, queue)) : core.attachNullDevice();
      if (this.disposed) return this.stop();
      if (status !== OK) throw new Error(`the core's device attach returned status ${status}`);
      this.attached = true;
      provider?.onStateChange((state) => this.deviceState(state));

      // Said once for each World the surface draws: forgotten with the scan when the surface lets its World go.
      const cannotDraw = new WorldWarnings();
      this.cannotDraw = cannotDraw;
      // The moment Babylon's renderer makes its feature host and hands it to the render features.
      const renderHost = (this.renderHost = new CoreRenderHost({ core, settings: this.settings, cannotDraw, pixelGrid: () => this.pixelGrid(), world: () => this.owner }));
      this.scan = new WorldScan(cannotDraw);
      const context: CoreFrameContext = { host: core, renderHost, cannotDraw, settings: this.settings, pixelGrid: () => this.pixelGrid() };
      const [[rowWriters, presenter, frameStats, warmWait, draws], features] = await Promise.all([sources, CoreFeatureSet.load({ host: renderHost, cannotDraw })]);
      if (this.disposed) {
        features.dispose();
        return this.stop();
      }
      this.features = features;
      this.rowWriters = rowWriters.flatMap((f) => this.make(f, context) ?? []);
      this.presenter = this.make(presenter, context);
      this.frameStats = this.make(frameStats, context);
      this.warmWait = this.make(warmWait, context);
      this.draws = this.make(draws, context);
      this.attachPresent();
      this.applyQuality();
      return true;
    } catch (err) {
      console.error("[myco] Graphics.renderCore.frame is on, and the render core could not start for this World: it draws nothing.", err);
      if (host && this.host !== host) host.dispose();
      this.stop();
      return false;
    }
  }

  /** A slot's source resolved, or null for an empty slot or one whose source threw (said once). */
  private async resolve<F>(source: HookSource<F> | null): Promise<F | null> {
    if (!source) return null;
    try {
      return await source();
    } catch (err) {
      this.said(source, "hook's module", err);
      return null;
    }
  }

  /** A part made by `factory` for this surface, or null for none or a factory that threw (said once). */
  private make<P extends CoreFramePart>(factory: ((context: CoreFrameContext) => P) | null, context: CoreFrameContext): P | null {
    if (!factory) return null;
    try {
      return factory(context);
    } catch (err) {
      this.said(factory, "hook's factory", err);
      return null;
    }
  }

  /** Says once for `part` that its `step` threw: the frame goes on without that step. */
  private said(part: object, step: string, err: unknown): void {
    if (this.partsSaid.has(part)) return;
    this.partsSaid.add(part);
    console.error(`[myco] the core frame's ${step} threw: the frame goes on without it. Said once for this part:`, err);
  }

  /** The owner's device changed state: frames stop while it is lost, and the core follows a replacement. */
  private deviceState(state: DeviceProvider["state"]): void {
    if (state !== "ready") {
      // The core's present surface went with the device it was made on: released in the core too, which would
      // otherwise keep its entry (and the canvas) beside the one the replacement device's attach makes.
      const presenter = this.presenter, surface = this.presentSurface;
      this.attached = false;
      this.presentSurface = 0;
      if (surface !== 0) this.host?.presentRelease(surface);
      if (surface !== 0 && presenter?.released) {
        try {
          presenter.released(surface);
        } catch (err) {
          this.said(presenter, "presenter's released", err);
        }
      }
      return;
    }
    const host = this.host, provider = this.provider;
    if (!host || !provider || this.disposed) return;
    void provider.attachCore((device, queue) => host.attachDevice(device, queue)).then(
      (status) => {
        if (this.disposed || this.host !== host) return;
        if (status !== OK) {
          if (!this.reattachSaid) {
            this.reattachSaid = true;
            console.error(`[myco] the core frame could not attach the render core to the replacement GPU device: the attach returned ${this.statusName(status)}. This World draws nothing until the next replacement. Said once for this surface.`);
          }
          return;
        }
        this.attached = true;
        this.attachPresent();
      },
      () => {}, // lost again before the attach: the owner's next "ready" tries again
    );
  }

  /**
   * Attaches the canvas as the core's present surface and sizes it. A refused attach (0) is said once and tried again
   * on a later frame (`retryPresent`).
   */
  private attachPresent(): void {
    const host = this.host;
    if (!host) return;
    this.presentRetryIn = -1;
    this.presentSurface = host.presentAttach(this.canvas);
    this.bufferWidth = this.bufferHeight = 0;
    if (this.presentSurface === 0) {
      this.presentFailed("present_surface_attach returned no surface (0)", "attach");
      return;
    }
    this.configurePresent();
  }

  /**
   * Sizes the present surface to the canvas's drawing buffer when it changed. A status other than OK is said once a
   * status, the size is not taken (the presenter does not hear of it), and the configure is tried again on a later
   * frame (`retryPresent`).
   */
  private configurePresent(): void {
    const host = this.host, surface = this.presentSurface;
    const width = this.canvas.width, height = this.canvas.height;
    if (!host || surface === 0 || width === 0 || height === 0) return;
    if (width === this.bufferWidth && height === this.bufferHeight) return;
    this.presentRetryIn = -1;
    const status = host.presentConfigure(surface, width, height);
    if (status !== OK) {
      // A device being lost or recovered is not news (as `frameFailed`): the re-attach configures again.
      if (status === NO_DEVICE && !this.deviceReady()) return;
      this.presentFailed(`present_surface_configure returned ${this.statusName(status)}`, `configure:${status}`);
      return;
    }
    this.presentBackoff = 1;
    this.bufferWidth = width;
    this.bufferHeight = height;
    const presenter = this.presenter;
    if (presenter?.configured) {
      try {
        presenter.configured(surface, width, height);
      } catch (err) {
        this.said(presenter, "presenter's configured", err);
      }
    }
  }

  /**
   * The present surface's attach or configure failed (`what`, as the console says it): said once for `key` on this
   * surface, and tried again after `presentBackoff` frames, which doubles with each failure up to
   * {@link PRESENT_BACKOFF_MAX} (so a surface the core keeps refusing is asked about once a second or so, silently).
   */
  private presentFailed(what: string, key: string): void {
    this.presentRetryIn = this.presentBackoff;
    this.presentBackoff = Math.min(this.presentBackoff * 2, PRESENT_BACKOFF_MAX);
    if (this.presentSaid.has(key)) return;
    this.presentSaid.add(key);
    console.error(`[myco] the core frame cannot present to this World's canvas yet: ${what}. The canvas stays as it is; the surface tries again on later frames. Said once for this status on this surface.`);
  }

  /** A frame's step: the present surface's failed attach or configure tried again once its wait is over. */
  private retryPresent(): void {
    if (this.presentRetryIn < 0 || --this.presentRetryIn > 0) return;
    this.presentRetryIn = -1;
    if (this.presentSurface === 0) this.attachPresent();
    else this.configurePresent();
  }

  /** Fit the canvas to the container (fill it, or keep the reference aspect ratio) and size its drawing buffer. */
  private resize(): void {
    const { width, height, scaleMode } = this.settings.display;
    const cw = this.container.clientWidth || width;
    const ch = this.container.clientHeight || height;
    const size = this.fill ? { width: Math.floor(cw), height: Math.floor(ch) } : fitCanvas(scaleMode ?? "fit", width, height, cw, ch);
    this.canvas.style.width = `${size.width}px`;
    this.canvas.style.height = `${size.height}px`;
    this.cssSize.invalidate();
    const bufferWidth = Math.max(1, Math.round(size.width * this.pixelRatio));
    const bufferHeight = Math.max(1, Math.round(size.height * this.pixelRatio));
    if (this.canvas.width !== bufferWidth) this.canvas.width = bufferWidth;
    if (this.canvas.height !== bufferHeight) this.canvas.height = bufferHeight;
    this.configurePresent();
  }

  /** The tier's render scale (ADR 0050), as Babylon's surface applies it. */
  private applyQuality(): void {
    this.appliedQuality = Graphics._version;
    this.pixelRatio = appliedPixelRatio(Graphics.tier.renderScale);
    this.resize();
  }

  pixelGrid(): PixelGrid {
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
    this.claim(world);
    if (!this.host || !this.attached) return;
    const began = performance.now();
    if (Graphics._version !== this.appliedQuality) this.applyQuality();
    this.retryPresent();
    this.scan?.sync(world);
    this.features?.sync(world);
    const writers = this.rowWriters;
    for (let i = 0; i < writers.length; i++) {
      const w = writers[i]!;
      try {
        w.sync(world);
      } catch (err) {
        this.said(w, "row writer's sync", err);
      }
    }
    this.frameMs = this.syncBegan >= 0 ? began - this.syncBegan : 0;
    this.syncBegan = began;
    this.syncMs = performance.now() - began;
  }

  render(world: World): void {
    this.claim(world);
    const host = this.host;
    if (!host || !this.attached) return;
    // The project's background (Babylon's path: `BabylonRenderer.clearColor`), parsed again only when it changes.
    const background = this.settings.display.backgroundColor;
    if (background !== this.background) {
      this.background = background;
      const rgb = parseHex(background);
      const into = this.clock.clearColor;
      into[0] = rgb?.[0] ?? 0;
      into[1] = rgb?.[1] ?? 0;
      into[2] = rgb?.[2] ?? 0;
    }
    const clock = this.clock, time = world.time, origin = renderSpace(world).frame;
    clock.frame = time.frameCount;
    clock.dt = time.deltaTime;
    clock.time = time.time;
    clock.origin[0] = origin.x;
    clock.origin[1] = origin.y;
    clock.origin[2] = origin.z;
    const renderBegan = performance.now();
    this.features?.beforeFrame();
    const summary = host.frame(clock);
    const planned = performance.now();
    const presenter = this.presenter;
    if (presenter?.frame && !summary.refused) {
      try {
        presenter.frame(world);
      } catch (err) {
        this.said(presenter, "presenter's frame", err);
      }
    }
    const status = summary.refused ? NOT_RUN : host.executeFrame(this.presentSurface);
    if (status !== OK && status !== NOT_RUN) this.frameFailed(status);
    const stats = this.frameStats;
    if (stats) {
      try {
        stats.frame(Graphics._frameStats, summary, status);
      } catch (err) {
        this.said(stats, "frame stats'", err);
      }
    }
    if (summary.refused) return; // a refused frame leaves the stats as they were
    // The surface's own keys (Babylon's frame fills the same, `BabylonRenderer.ts`): where this frame's CPU time went
    // and what it drew into. The plan is "prepare"; the presenter and `execute_frame` (which submits) are "passes".
    const s = Graphics._frameStats, now = performance.now();
    s.syncMs = this.syncMs;
    s.syncParts = "";
    s.prepareMs = planned - renderBegan;
    s.passesMs = now - planned;
    s.submitMs = 0;
    s.cpuMs = this.syncMs + (now - renderBegan);
    s.frameMs = this.frameMs;
    s.internalWidth = s.outputWidth = this.bufferWidth;
    s.internalHeight = s.outputHeight = this.bufferHeight;
    s.scale = 1;
  }

  /** `execute_frame` answered `status`, not OK: said once a status, unless the device is attaching or being recovered. */
  private frameFailed(status: number): void {
    if ((status === NO_DEVICE || status === NOT_READY) && !this.deviceReady()) return;
    if (this.failuresSaid.has(status)) return;
    this.failuresSaid.add(status);
    console.error(`[myco] the core frame was not drawn: execute_frame returned ${this.statusName(status)}. Said once for this status on this surface.`);
  }

  /** A core status as the console names it: the ABI's name and its code (`NotReady (status 8)`). */
  private statusName(status: number): string {
    const name = this.statusNames[status];
    return name ? `${name} (status ${status})` : `status ${status}`;
  }

  /** The core has its device: attached, and the owner's device (a GPU's) ready, not attaching or lost. */
  private deviceReady(): boolean {
    return this.attached && (this.provider === null || this.provider.state === "ready");
  }

  release(c: Component): void {
    const writers = this.rowWriters;
    for (let i = 0; i < writers.length; i++) {
      const w = writers[i]!;
      if (!w.release) continue;
      try {
        w.release(c);
      } catch (err) {
        this.said(w, "row writer's release", err);
      }
    }
    this.features?.release(c);
    this.renderHost?.release(c);
  }

  releaseWorld(): void {
    this.owner = null;
    // The next World claimed is warned for what it holds, from nothing said.
    this.scan?.releaseWorld();
    const writers = this.rowWriters;
    for (let i = 0; i < writers.length; i++) {
      const w = writers[i]!;
      if (!w.releaseWorld) continue;
      try {
        w.releaseWorld();
      } catch (err) {
        this.said(w, "row writer's releaseWorld", err);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.settleDisposal();
    this.resizeObserver.disconnect();
    this.cssSize.dispose();
    this.stop();
    this.canvas.remove();
  }

  /** Lets go of the parts, the core and the device, in that order. False: what a start that ends here returns. */
  private stop(): false {
    const host = this.host;
    if (host && this.presentSurface !== 0) {
      const surface = this.presentSurface;
      if (this.presenter?.released) {
        try {
          this.presenter.released(surface);
        } catch (err) {
          this.said(this.presenter, "presenter's released", err);
        }
      }
      host.presentRelease(surface);
    }
    this.presentSurface = 0;
    const parts: (CoreFramePart | null)[] = [...this.rowWriters, this.presenter, this.frameStats, this.warmWait, this.draws];
    for (const part of parts) {
      if (!part?.dispose) continue;
      try {
        part.dispose();
      } catch (err) {
        this.said(part, "part's dispose", err);
      }
    }
    this.rowWriters = [];
    this.presenter = this.frameStats = this.warmWait = this.draws = null;
    // Features before the host they were built from (ADR 0130's order: reverse registration, then the host).
    this.features?.dispose();
    this.features = null;
    this.scan = null;
    this.renderHost?.dispose();
    this.renderHost = null;
    this.attached = false;
    this.host = null;
    host?.dispose();
    // The owner's disposal ends `Graphics.deviceState`'s following of it (`followDeviceOwner`).
    this.provider?.dispose();
    this.provider = null;
    return false;
  }

  diagnostics(): RenderDiagnostics {
    const tier = Graphics.tier;
    const quality = { tier: tier.name, pixelRatio: this.pixelRatio, shadows: tier.shadows !== "off", shadowMapSize: SHADOW_MAP_SIZE[tier.shadows], msaa: tier.antialias === "msaa" };
    const out: RenderDiagnostics = { ...noRenderDiagnostics(), started: this.host !== null, quality };
    const draws = this.draws?.draws();
    if (draws) out.draws = draws;
    const renderHost = this.renderHost, features = this.features;
    if (renderHost && features) {
      features.diagnose(out.features);
      out.features.coreFrame = { memory: renderHost.memory(), features: features.built(), cannotDraw: this.cannotDraw?.saidKeys() ?? [] };
    }
    const device = deviceReportOf(this);
    if (device) out.device = device;
    return out;
  }

  editorViewport(): EditorViewport {
    // The core frame has no editor tools (the editor moves last, stage (e)): the handle keeps the editor's state and
    // answers nothing, as a headless World's does.
    return (this.viewport ??= new ViewportHandle(() => null, NO_POLICY));
  }

  async warmUp(set: WarmContent, onProgress?: (done: number, total: number) => void): Promise<void> {
    await this.started;
    await this.warmWait?.warmUp(set, onProgress);
  }

  async loadReadiness(world: World, report: ReadinessReport, deadlineAt: number): Promise<void> {
    await this.started;
    await this.warmWait?.loadReadiness(world, report, deadlineAt);
  }

  async activationReadiness(world: World, deadlineAt: number): Promise<void> {
    await this.started;
    await this.warmWait?.activationReadiness(world, deadlineAt);
  }

  settingsReadiness(world: World, deadlineAt: number): Promise<void> | null {
    return this.warmWait?.settingsReadiness(world, deadlineAt) ?? null;
  }

  reserveObjects<T>(count: (source: T) => ObjectCounts, source: T): void {
    const host = this.host;
    if (!host) return; // not started: its first frame's capacities say what is held
    const counts = count(source);
    if (counts.drawables) host.reserve(TABLE_DRAWABLE, counts.drawables);
    if (counts.meshes) host.reserve(TABLE_MESH, counts.meshes);
    if (counts.submeshes) host.reserve(TABLE_SUBMESH, counts.submeshes);
    if (counts.materials) host.reserve(TABLE_MATERIAL, counts.materials);
  }

  async preloadTextures(_paths: string[], onProgress?: (p: number) => void): Promise<void> {
    // The core frame loads no texture yet (material textures come with C15's host half, `frame/materialRows.ts`).
    await this.started;
    onProgress?.(1);
  }
}

/** The ABI's `STATUS_*` constants by code, each named as the Rust side names it: `STATUS_NOT_READY` is `NotReady`. */
function statusNamesOf(abi: Readonly<Record<string, unknown>>): string[] {
  const names: string[] = [];
  for (const [key, value] of Object.entries(abi)) {
    if (!key.startsWith("STATUS_") || typeof value !== "number") continue;
    names[value] = key
      .slice("STATUS_".length)
      .toLowerCase()
      .replace(/(^|_)([a-z])/g, (_m, _sep: string, c: string) => c.toUpperCase());
  }
  return names;
}
