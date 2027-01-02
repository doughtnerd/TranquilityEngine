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
 * report of the assets handed to the core (`Assets.memory()`), the features built, what was said it cannot draw, and the
 * core's counters and its plan's times (`coreReport.ts`).
 *
 * **A lost device** is the core's alone (ADR 0834 decision 8): while the owner's state is not `"ready"` no frame runs;
 * when a replacement is ready the core is attached to it and the present surface made again. An
 * attach to a device that is there, which the core refuses or which throws with the core alive, is a failure as the
 * core's death is (below), at the first start too: said with its cause, and the core started again on another device.
 * A device the core did not take is never given it again.
 *
 * **A core that threw or trapped** (task FX13; `layouts.md`, "A core instance that threw or trapped"): the core's module
 * instance is dead (`CoreMemory.ts`), and the surface treats it as a renderer fault that takes the device with it, as a
 * lost device is taken. Found where a step of the surface catches what a core call threw, or at the next frame's start
 * (`CoreHost.dead`, one read of the memory), the surface: warns, with the module's panic text where it wrote one; lets
 * go of everything built on that core (the parts, the features, the render host, the host: none is asked to give
 * anything back to the dead instance, whose memory goes with it) and so frees the page's one core; **destroys the GPU
 * device**, which frees every GPU object the dead instance made on it at once and sends the owner down its loss path
 * (`Graphics.deviceState` reads lost, then ready: what a game sees of the restart); then takes a new instance of the
 * module on a new host, attaches it to the replacement device and makes the parts again, as at the start. The row
 * writers are new, so the World is drawn again from its rows after a few frames not drawn; what the surface said it
 * cannot draw is not said again. The page's one core stays this surface's meanwhile (`CoreHost.disposeKeeping`): one
 * that waits for it goes on waiting. A core that dies as it is started, an attach to the device that never ends among
 * them (`CoreHost.attachDevice` ends it), and a device lost before the core is attached to it, are failures as the first
 * was, at the first start too: past {@link MAX_RESTARTS} in a row (`restartBound.ts`) the surface says so as an error
 * and draws nothing more, never a core restarted every frame; whoever waits then gets the core.
 *
 * **`Graphics.deviceState`** follows the newest surface that draws (`deviceState.ts` has the rule). This one says that it
 * is starting, that it waits for the core, that it draws (once its parts are made; a restart does not take that back),
 * and that it draws nothing more: `"unavailable"`, read where no other surface is followed.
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
import { deviceReportOf, followDevice, followDeviceOwner, type FollowedSurface } from "../../deviceState";
import { ViewportHandle, type EditorViewport } from "../../editorViewport";
import type { BuiltinFeatureKey, BuiltinFeatures, RenderFeature } from "../../feature/host";
import type { SurfaceHandle } from "../../feature/surfaceHandle";
import { Graphics } from "../../Graphics";
import { renderSpace } from "../../renderOrigin";
import type { RenderPolicyPort } from "../../renderPolicy";
import { appliedPixelRatio, noRenderDiagnostics, type ObjectCounts, type PixelGrid, type ReadinessReport, type RenderDiagnostics, type RenderSurface } from "../../RenderSurface";
import { internalSize } from "../../upscaling";
import { surfaceOf } from "../../webSurface";
import type { AssetMemory } from "../assets";
import type { CoreDevice, CoreHost, FrameCapacities, FrameInputs, KeptPlace, PlanResult } from "../CoreHost";
import type { CoreDeadError } from "../CoreMemory";
import type { CoreReport } from "../coreReport";
import { drawnScale } from "../drawnScale";
import type { CoreFeed } from "../feeds";
import type { DeviceProvider } from "../gpu/DeviceOwner";
import { lossUnderAttach } from "../gpu/lossUnderAttach";
import { MAX_RESTARTS, RestartBound } from "../restartBound";
import type { CannotDraw } from "./cannotDraw";
import type { CoreFeatureSet } from "./coreFeatures";
import type { CoreRenderHost } from "./CoreRenderHost";
import type { BuiltinDrawerFactory, CoreFrameContext, CoreFramePart, DrawsPart, FrameStatsPart, HookSource, Presenter, RowWriter, WarmWait, WarmWaitFactory } from "./hooks";
import type { WorldScan } from "./worldScan";

/**
 * The core frame's own part of a surface's diagnostics (`RenderDiagnostics.features.coreFrame`). `counters`, `stagesUs`
 * and `passUs` (`coreReport.ts`) are the core's last frame's; absent where the core is in a worker, whose surface has
 * them in its own part (`CoreWorkerDiagnostics`).
 */
export interface CoreFrameDiagnostics extends Partial<CoreReport> {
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

/** What a surface's starts are made from, loaded once (`CoreSurface.start`): the classes, and the hooks' factories once their code is in. */
interface CoreKit {
  readonly CoreHost: typeof import("../CoreHost").CoreHost;
  readonly CoreBusyError: typeof import("../CoreHost").CoreBusyError;
  readonly CoreRenderHost: typeof import("./CoreRenderHost").CoreRenderHost;
  readonly CoreFeatureSet: typeof import("./coreFeatures").CoreFeatureSet;
  readonly WorldScan: typeof import("./worldScan").WorldScan;
  readonly WorldWarnings: typeof import("./worldScan").WorldWarnings;
  readonly parts: Promise<
    [
      (((context: CoreFrameContext) => RowWriter) | null)[],
      ((context: CoreFrameContext) => Presenter) | null,
      ((context: CoreFrameContext) => FrameStatsPart) | null,
      WarmWaitFactory | null,
      ((context: CoreFrameContext) => DrawsPart) | null,
    ]
  >;
  /** The built-in drawers' core halves by drawer key (`hooks.ts`, `registerBuiltinDrawer`): each source resolved, a key whose source threw left out. */
  readonly drawers: Promise<ReadonlyMap<BuiltinFeatureKey, BuiltinDrawerFactory>>;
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

/** A start's device was lost under the core's attach to it, and nothing else went wrong. */
class DeviceLostError extends Error {
  constructor() {
    super("the GPU device was lost as the render core was attached to it");
  }
}

/**
 * The core, alive, did not take a device that is there: the attach threw or answered a status (`how`), to the
 * replacement of a lost device (`replacement`) or to the one a start began with. `cause`: what it threw.
 */
class AttachFault extends Error {
  constructor(
    readonly replacement: boolean,
    readonly how: string,
    override readonly cause: unknown = null,
  ) {
    super(`the render core could not be attached to the ${replacement ? "replacement " : ""}GPU device: the attach ${how}`);
  }
}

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
  /** The same, as the surface made it: kept through a core started again, so what was said is not said again. */
  private warnings: InstanceType<CoreKit["WorldWarnings"]> | null = null;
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
  private readonly partsSaid = new WeakSet<object>(); // weak: a part let go of with a dead core is not kept, nor the core's memory through it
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
  /** What a start makes the core and its parts from, kept for the starts after a death ({@link bring}). */
  private kit: CoreKit | null = null;
  /** The page's one core kept for this surface between a core that failed and the next; null otherwise. */
  private place: KeptPlace | null = null;
  /** The surface's device as `Graphics.deviceState` follows it: the owner's, or none to be had. */
  private followed: (Pick<FollowedSurface, "release"> & Partial<FollowedSurface>) | null = null;
  /** The generation of the owner's device the core being made is attached to (`DeviceProvider.generation`). */
  private attachedTo = 0;
  /** The core did not take the device now in use while its parts were being made: {@link bring}'s to take up. */
  private reattachFault: AttachFault | null = null;
  /** The core's failures in a row, and whether one is being recovered from. */
  private readonly bound = new RestartBound();
  private restarting = false;
  /** {@link bring} is at work: the core is being made, or its parts. */
  private building = false;
  /** Settles when the surface is disposed: a start waiting for the core stops waiting then. */
  private readonly disposal: Promise<void>;
  private settleDisposal!: () => void;
  private readonly clock = { frame: 0, dt: 0, time: 0, fade: 0, origin: [0, 0, 0], clearColor: new Float32Array(3) };
  /** The World's real time at the frame before, for the fade clock ({@link renderFrame}); -1 before the first. */
  private lastRealtime = -1;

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
      const parts = Promise.all([
        Promise.all(hooks.rowWriters.map((s) => this.resolve(s))),
        this.resolve(hooks.presenter),
        this.resolve(hooks.frameStats),
        this.resolve(hooks.warmWait),
        this.resolve(hooks.draws),
      ]);
      // The drawers' halves load with them: a render feature asks for its drawer as it is built.
      const drawers = Promise.all(
        (Object.keys(hooks.builtinDrawers) as BuiltinFeatureKey[]).map(async (key) => [key, await this.resolve<BuiltinDrawerFactory>(hooks.builtinDrawers[key] as HookSource<BuiltinDrawerFactory>)] as const),
      ).then((made) => new Map(made.flatMap(([key, factory]) => (factory ? [[key, factory] as const] : []))));
      this.kit = { CoreHost, CoreBusyError, CoreRenderHost, CoreFeatureSet, WorldScan, WorldWarnings, parts, drawers };
      if (this.device === "gpu") {
        try {
          this.provider = await createDeviceProvider();
        } catch (err) {
          if (!this.disposed) {
            console.error("[myco] Graphics.renderCore.frame is on, and WebGPU gave no device for the core frame: this World draws nothing.", err);
            const none = (this.followed = followDevice(this));
            none.set("unavailable");
          }
          return false;
        }
        if (this.disposed) return this.stop();
        this.followed = followDeviceOwner(this, this.provider, true);
        this.provider.onStateChange((state) => this.deviceState(state));
      }
      return await this.bring(this.kit);
    } catch (err) {
      if (!this.disposed) console.error("[myco] Graphics.renderCore.frame is on, and the render core could not start for this World: it draws nothing.", err);
      return this.stop();
    }
  }

  /**
   * The core made and everything on it, from `kit`: at the start, and again after a death of the core (the file's
   * header, "A core that threw or trapped"). A core that dies as it is made, and a device lost before the core is
   * attached to it, are failures as a death in a frame is ({@link failed}): counted in the same bound, and the core made
   * again. True once it is attached and its parts are made; false when the surface was disposed meanwhile or this was
   * one failure too many (said), with everything let go of. Throws what stopped it otherwise: the caller says it and
   * stops the surface.
   */
  private async bring(kit: CoreKit): Promise<boolean> {
    this.building = true;
    try {
      for (;;) {
        this.attachedTo = this.provider?.generation ?? 0;
        this.reattachFault = null;
        try {
          if (!(await this.assemble(kit))) return false;
          const fault = this.faultMeanwhile();
          if (fault && !this.host?.dead) throw fault;
          if (!this.host?.dead) {
            this.restarting = false;
            return true;
          }
        } catch (err) {
          if (this.disposed) return this.stop();
          if (!this.host?.dead) {
            if (err instanceof AttachFault) {
              // The device is there and the core did not take it: never the same one again (task FX25).
              if (!this.failed(null, err)) return false;
              await this.dropDevice();
              if (this.disposed) return this.stop();
              continue;
            }
            // Nothing of the core's: the device went under it (its state, or by now another device's), or it is final.
            const provider = this.provider;
            if (!provider || provider.state === "unavailable" || (provider.state === "ready" && provider.generation === this.attachedTo)) throw err;
            // What was thrown may be another fault that only coincides with the loss: it is said with it (task FX20).
            if (!this.failed(null, err instanceof DeviceLostError ? null : err)) return false;
            continue;
          }
        }
        const host = this.host!;
        if (!this.failed(host.memory.death)) return false;
        await this.dropDevice();
        if (this.disposed) return this.stop();
      }
    } finally {
      this.building = false;
    }
  }

  /** {@link reattachFault}, read anew: it is written while {@link assemble} waits. */
  private faultMeanwhile(): AttachFault | null {
    return this.reattachFault;
  }

  private async assemble(kit: CoreKit): Promise<boolean> {
    const { CoreHost, CoreBusyError } = kit;
    // One core a page (the file's header, "One core a page"): while another surface has it, wait for that one's end.
    let taken: CoreHost | null = null;
    for (let waited = false; !taken; ) {
      try {
        taken = await CoreHost.create([this.feed], { device: this.device, wholeFrame: true, died: this.hostDied, place: this.place ?? undefined });
      } catch (err) {
        if (!(err instanceof CoreBusyError)) throw err;
        if (!waited) {
          waited = true;
          this.followed?.waits?.();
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
    this.place = null; // spent on this host
    const provider = this.provider;
    if (provider) {
      // The device in use, or the replacement of one lost meanwhile (as this surface waited for the core).
      await provider.provide();
      if (this.disposed) return this.stop();
      const generation = (this.attachedTo = provider.generation);
      let status: number = NO_DEVICE, thrown: { readonly err: unknown } | null = null;
      try {
        status = await provider.attachCore((device, queue) => core.attachDevice(device, queue));
      } catch (err) {
        if (core.dead) throw err; // its death's
        thrown = { err };
      }
      if (this.disposed) return this.stop();
      // A device lost under the attach: whatever it answered is of a device that is gone. `provide` waits for the next.
      if (status !== OK) {
        await lossUnderAttach(provider, generation);
        if (this.disposed) return this.stop();
        try {
          await provider.provide();
        } catch (err) {
          throw thrown ? thrown.err : err; // (none comes: what stopped the start is said)
        }
      }
      if (this.disposed) return this.stop();
      if (provider.state !== "ready" || provider.generation !== generation) throw thrown ? thrown.err : new DeviceLostError();
      if (thrown) throw new AttachFault(false, `threw ${String(thrown.err)}`, thrown.err);
      if (status !== OK) throw new AttachFault(false, `returned ${this.statusName(status)}`);
    } else {
      const status = core.attachNullDevice();
      if (status !== OK) throw new Error(`the core's device attach returned ${this.statusName(status)}`);
    }
    this.attached = true;

    // Said once for each World the surface draws: forgotten with the scan when the surface lets its World go. Kept
    // through a core started again, so what was said is not said again.
    const cannotDraw = (this.warnings ??= new kit.WorldWarnings());
    this.cannotDraw = cannotDraw;
    // The moment Babylon's renderer makes its feature host and hands it to the render features.
    // A built-in drawer's core half, given this surface's context: read by the render host when a feature asks for its
    // drawer, which is after the halves' code is in (the features are loaded below, once `kit.drawers` resolved).
    let drawers: ReadonlyMap<BuiltinFeatureKey, BuiltinDrawerFactory> | null = null;
    const drawer = <K extends BuiltinFeatureKey>(key: K): ((options: BuiltinFeatures[K]) => RenderFeature) | null => {
      const factory = drawers?.get(key) as BuiltinDrawerFactory<K> | undefined;
      return factory ? (options) => factory(context, options) : null;
    };
    const renderHost = (this.renderHost = new kit.CoreRenderHost({ core, settings: this.settings, cannotDraw, pixelGrid: () => this.pixelGrid(), world: () => this.owner, drawer }));
    this.scan ??= new kit.WorldScan(cannotDraw);
    const context: CoreFrameContext = { host: core, renderHost, cannotDraw, settings: this.settings, pixelGrid: () => this.pixelGrid() };
    const [[rowWriters, presenter, frameStats, warmWait, draws], features] = await Promise.all([
      kit.parts,
      kit.drawers.then((resolved) => {
        drawers = resolved;
        return kit.CoreFeatureSet.load({ host: renderHost, cannotDraw, core });
      }),
    ]);
    if (this.disposed || this.host !== core) {
      features.dispose();
      return this.disposed ? this.stop() : false;
    }
    this.features = features;
    this.rowWriters = rowWriters.flatMap((f) => this.make(f, context) ?? []);
    this.presenter = this.make(presenter, context);
    this.frameStats = this.make(frameStats, context);
    // (a load waits for the light the writers bring, too: `RowWriter.settled`)
    this.warmWait = this.make(warmWait && ((c) => warmWait(c, () => this.rowWriters.every((w) => w.settled?.() ?? true))), context);
    this.draws = this.make(draws, context);
    // A device lost while the parts' code loaded: its replacement's attach (`followDevice`) attaches the canvas.
    if (this.attached) this.attachPresent();
    this.applyQuality();
    this.followed?.draws?.();
    return true;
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
    // What a part throws on a dead core, or as it is let go of with one, is the core's death: said once, by `recover`.
    if (this.host?.dead || (this.restarting && this.host === null)) return;
    if (this.partsSaid.has(part)) return;
    this.partsSaid.add(part);
    console.error(`[myco] the core frame's ${step} threw: the frame goes on without it. Said once for this part:`, err);
  }

  /**
   * A step's catch: whether `err` is the core's death (its module instance threw or trapped), which is then handled
   * here ({@link recover}). False: the error is the caller's to throw on.
   */
  private died(err: unknown): boolean {
    const host = this.host;
    if (host?.dead) {
      this.recover(host);
      return true;
    }
    // Thrown by something of a core already let go of, while the next is made.
    return this.restarting && err instanceof Error && err.name === "CoreDeadError";
  }

  /**
   * The core `host` is dead (the file's header, "A core that threw or trapped"): said, everything built on it let go
   * of, and unless this was one death too many in a row, the device replaced and the core started again.
   */
  private recover(host: CoreHost): void {
    // While the core is being made, its death is `bring`'s to take up, wherever it is found.
    if (this.building || this.host !== host) return;
    if (this.failed(host.memory.death)) void this.restart();
  }

  /** What the core's host calls when another surface asks for the page's one core and finds this one's dead: taken up here, and the core stays this surface's. */
  private readonly hostDied = (): void => {
    const host = this.host;
    if (host?.dead) this.recover(host);
  };

  /**
   * The core failed: it died (`death`), or its device was lost before it was attached (null). Said, counted in a row, and
   * everything built on it let go of: with the page's one core **kept for this surface** while it is started again
   * (true), so that no surface waiting for it takes it (task FX17), or, one failure too many, for good (false). `beside`:
   * what a start threw while its device was lost, which need not be the loss's doing; null for nothing but the loss.
   * An {@link AttachFault}: neither a death nor a loss (tasks FX23 and FX25); the caller drops the device the core did
   * not take ({@link dropDevice}) before the next start.
   */
  private failed(death: CoreDeadError | null, beside: unknown = null): boolean {
    this.restarting = true; // what the parts throw as they are let go of is this failure's
    const again = this.bound.failed(), count = this.bound.inARow;
    const fault = beside instanceof AttachFault ? beside : null;
    const what = death
      ? `the render core threw or trapped${again ? "" : " again"} (${death.why})`
      : fault
        ? fault.message
        : `the GPU device was lost as the render core was started on it${beside ? `, and the start threw ${String(beside)}` : ""}`;
    const cause = death ?? (fault ? fault.cause : beside), causes = cause ? [cause] : [];
    if (!again) {
      console.error(`[myco] ${what}, ${count} times in a row: the core frame is not started again, and this World draws nothing more.`, ...causes);
      this.stop();
      this.restarting = false;
      return false;
    }
    const next = fault ? ". The core frame starts again on another device, and" : death ? `: its module instance is dead. The core frame starts again on a new instance${this.provider ? " and a new GPU device" : ""}, and` : ": it starts again on the next device, and";
    console.warn(`[myco] ${what}${next} draws this World again from its rows after a few frames not drawn (restart ${count} of ${MAX_RESTARTS} in a row).`, ...causes);
    this.dropCore(true);
    return true;
  }

  /** The core started again after a death in a frame: the device replaced first (a GPU's), then {@link bring}. What stops it ends the surface's drawing, said as an error. */
  private async restart(): Promise<void> {
    try {
      if (this.provider) await this.dropDevice();
      if (this.disposed) return;
      if (!this.kit) throw new Error("the surface never loaded the core's code");
      await this.bring(this.kit);
    } catch (err) {
      if (this.disposed) return;
      console.error("[myco] the render core could not be started again after it failed: this World draws nothing more.", err);
      this.stop();
      this.restarting = false;
    }
  }

  /**
   * Destroys the device a dead core was on, and waits for its replacement. The dead instance's buffers, textures and
   * pipelines are on a device that lives, and nothing can ask that instance to free them: the device goes with the
   * instance (a renderer fault is taken as a lost device), which frees them at once, and the owner's loss path brings
   * the replacement the new core is attached to. Rejects when none comes.
   */
  private async dropDevice(): Promise<void> {
    const provider = this.provider;
    if (!provider) return;
    const grant = provider.grant;
    if (grant) {
      grant.device.destroy();
      await grant.device.lost; // the owner hears of it first, so `provide` below waits for the replacement
    }
    await provider.provide();
  }

  /** The owner's device changed state: frames stop while it is lost, and the core follows a replacement. */
  private deviceState(state: DeviceProvider["state"]): void {
    try {
      this.followDevice(state);
    } catch (err) {
      if (!this.died(err)) throw err;
    }
  }

  private followDevice(state: DeviceProvider["state"]): void {
    this.reattachFault = null; // of a device before this one, or of the one just lost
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
    if (!this.renderHost) return; // the core is being attached for the first time: `assemble` takes the replacement up
    const generation = provider.generation;
    void provider.attachCore((device, queue) => host.attachDevice(device, queue)).then(
      (status) => {
        // Of a device lost again meanwhile: the owner's next "ready" attaches the core to the next.
        if (this.disposed || this.host !== host || provider.state !== "ready" || provider.generation !== generation) return;
        if (status !== OK) return void this.reattachFailed(host, provider, generation, new AttachFault(true, `returned ${this.statusName(status)}`));
        this.attached = true;
        if (!this.features) return; // the parts are being made: `assemble` attaches the canvas at its end
        try {
          this.attachPresent();
        } catch (err) {
          if (!this.died(err)) throw err;
        }
      },
      // The attach threw in the core, which is then dead: no frame runs to find that (the core is not attached), so it
      // is taken up here. Or with the core alive: below.
      (err: unknown) => {
        if (this.disposed || this.host !== host) return;
        if (host.dead) return this.recover(host);
        void this.reattachFailed(host, provider, generation, new AttachFault(true, `threw ${String(err)}`, err));
      },
    );
  }

  /**
   * `host`, alive, did not take the replacement device of `generation` (`fault`; tasks FX23 and FX25). Of a device lost
   * again under the attach, the owner's next "ready" tries again. Of one still there no "ready" is to come, so the core
   * is started again on another device; while its parts are being made {@link bring} takes that up, once they are.
   */
  private async reattachFailed(host: CoreHost, provider: DeviceProvider, generation: number, fault: AttachFault): Promise<void> {
    await lossUnderAttach(provider, generation);
    await provider.provide().catch(() => {}); // (none comes: its state says so)
    if (this.disposed || this.host !== host || provider.state !== "ready" || provider.generation !== generation) return;
    if (host.dead) return this.recover(host);
    if (this.building) this.reattachFault = fault;
    else if (this.failed(null, fault)) void this.restart();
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
    try {
      this.configurePresent();
    } catch (err) {
      if (!this.died(err)) throw err;
    }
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
    const host = this.host;
    if (!host) return;
    // A death no step caught (a part's own catch took the throw, or the module panicked in a callback): found here,
    // attached or not (the panic may be the attach's own).
    if (host.dead) return this.recover(host);
    if (!this.attached) return;
    try {
      this.syncRows(world);
    } catch (err) {
      if (!this.died(err)) throw err;
    }
  }

  private syncRows(world: World): void {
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
    if (!host) return;
    if (host.dead) return this.recover(host);
    if (!this.attached) return;
    try {
      this.renderFrame(world, host);
    } catch (err) {
      // What a core call threw: the frame is not drawn, and the core is started again (the file's header).
      if (!this.died(err)) throw err;
    }
  }

  private renderFrame(world: World, host: CoreHost): void {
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
    // The core's own count of its frames, not the World's `time.frameCount`: a World is drawn and not stepped while its
    // surface gets ready for changed settings, while it is held or activating (`World._idleFrame`) and when an edit
    // redraws it paused, and its count stands still. The core plans each kind once a number and takes the number before
    // for the frame before (a kept pyramid, a skin's last palette), so no two frames may have the same one.
    clock.frame = (clock.frame + 1) >>> 0;
    clock.dt = time.deltaTime;
    clock.time = time.time;
    // The fade clock (K68): the World's real time, so a crossfade takes its seconds paused and at any time scale, and
    // a 60th of a second for a frame real time did not move in (a World drawn and not stepped). The surface's own,
    // counted once a frame drawn. The visibility service (`visibility/service.ts`), which a World with an `LODGroup`
    // has on this path too, keeps a clock of the same kind, but cannot give this one: its `tick` comes with each gather,
    // which once the core answers for the World is made only when something reads the service (K74), and adds the 60th
    // only once a renderer selected a view of it, which nothing does on this path.
    // Here and not in a method, and an add in each arm, not one of a chosen value: a fraction handed across a call that
    // is not inlined, or that meets another at a join, is a heap number a frame (`babylon/meshes.ts` and
    // `CoreMemory.allocation.test.ts` found so).
    const real = time.realtimeSinceStartup;
    if (this.lastRealtime >= 0 && real > this.lastRealtime) clock.fade += real - this.lastRealtime;
    else clock.fade += 1 / 60;
    this.lastRealtime = real;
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
    else if (status === OK) this.bound.drew();
    const stats = this.frameStats;
    if (stats) {
      try {
        stats.frame(Graphics._frameStats, summary, status);
      } catch (err) {
        this.said(stats, "frame stats'", err);
      }
    }
    if (summary.refused) return; // a refused frame leaves the stats as they were
    this.warmWait?.drew?.();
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
    s.scale = drawnScale(host, summary.viewCount);
    s.internalWidth = internalSize((s.outputWidth = this.bufferWidth), s.scale);
    s.internalHeight = internalSize((s.outputHeight = this.bufferHeight), s.scale);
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
    try {
      this.features?.release(c);
      this.renderHost?.release(c);
    } catch (err) {
      if (!this.died(err)) throw err;
    }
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

  /**
   * Lets go of the parts, the core (whose place whoever waits for it then takes) and the device, in that order. A
   * surface that is not disposed draws nothing more from here, and `Graphics.deviceState` is told so. False: what a start
   * that ends here returns.
   */
  private stop(): false {
    try {
      this.dropCore(false);
    } finally {
      this.scan = null;
      const place = this.place, provider = this.provider, followed = this.followed;
      this.place = null;
      this.provider = null;
      if (!this.disposed) followed?.drawsNoMore?.();
      place?.release();
      provider?.dispose();
      if (this.disposed) followed?.release();
    }
    return false;
  }

  /**
   * Lets go of everything built on the core, then of the core: the present surface, the parts, the features, the render
   * host, the host. **The host is always disposed** (which gives the page's one core back), whatever a step before it
   * throws: a part's throw is said once and the rest still goes. A dead core is asked nothing: what it held went with
   * its instance. `keep`: the page's one core stays this surface's, which is about to make the next ({@link place}).
   */
  private dropCore(keep: boolean): void {
    const host = this.host;
    try {
      const surface = this.presentSurface;
      this.presentSurface = 0;
      if (host && surface !== 0) {
        const presenter = this.presenter;
        if (presenter?.released) {
          try {
            presenter.released(surface);
          } catch (err) {
            this.said(presenter, "presenter's released", err);
          }
        }
        try {
          host.presentRelease(surface);
        } catch (err) {
          this.said(host, "present surface's release", err);
        }
      }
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
      const features = this.features, renderHost = this.renderHost;
      this.features = null;
      this.renderHost = null;
      if (features) {
        try {
          features.dispose();
        } catch (err) {
          this.said(features, "render features' dispose", err);
        }
      }
      if (renderHost) {
        try {
          renderHost.dispose();
        } catch (err) {
          this.said(renderHost, "render host's dispose", err);
        }
      }
    } finally {
      this.attached = false;
      this.host = null;
      if (keep) this.place = host?.disposeKeeping() ?? this.place;
      else host?.dispose();
    }
  }

  diagnostics(): RenderDiagnostics {
    const tier = Graphics.tier;
    const quality = { tier: tier.name, pixelRatio: this.pixelRatio, shadows: tier.shadows !== "off", shadowMapSize: SHADOW_MAP_SIZE[tier.shadows], msaa: tier.antialias === "msaa" };
    const out: RenderDiagnostics = { ...noRenderDiagnostics(), started: this.host !== null, quality };
    try {
      // (the log keeps its last frame's: that one was on a device since lost while the core waits for the next)
      const draws = this.deviceReady() ? this.draws?.draws() : undefined;
      if (draws) out.draws = draws;
      const renderHost = this.renderHost, features = this.features;
      if (renderHost && features) {
        features.diagnose(out.features);
        out.features.coreFrame = { memory: renderHost.memory(), features: features.built(), cannotDraw: this.cannotDraw?.saidKeys() ?? [], ...this.host?.report() };
      }
    } catch (err) {
      if (!this.died(err)) throw err; // a dead core has no draws and no memory to report
      out.started = false;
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
    try {
      if (counts.drawables) host.reserve(TABLE_DRAWABLE, counts.drawables);
      if (counts.meshes) host.reserve(TABLE_MESH, counts.meshes);
      if (counts.submeshes) host.reserve(TABLE_SUBMESH, counts.submeshes);
      if (counts.materials) host.reserve(TABLE_MATERIAL, counts.materials);
    } catch (err) {
      // a dead core reserves nothing: the next one's first frame says what is held
      if (!this.died(err)) throw err;
    }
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
