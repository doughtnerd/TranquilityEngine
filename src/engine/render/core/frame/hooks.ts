/**
 * @internal The core frame's hooks (ADR 0834; `docs/plans/2026-12-core-frame.md` section 8, seam T12): the slots later
 * tasks plug their part of the frame into, so each task owns whole files of its own and none edits the surface
 * (`CoreSurface.ts`) that calls them.
 *
 * **A slot holds sources.** A source is a function that gives the part's factory, usually by importing the task's own
 * module, so the part's code loads with the core frame and never while `Graphics.renderCore.frame` is off. A surface
 * resolves every source once, while it starts (before `started` resolves), and calls each factory once with its
 * {@link CoreFrameContext}; the part it returns is that surface's for its life. A slot left empty is a no-op: the surface
 * does what the slot's comment says it does without it.
 *
 * **A task's registration is one line** in the list at the bottom of this file, which the coordinator adds at the
 * task's merge, for example `registerRowWriter(() => import("./worldRows").then((m) => m.worldRows)); // F3`.
 *
 * **When each runs**, in a frame of a surface that has started (`CoreSurface.ts`):
 *
 * 1. `sync(world)` (the frame's step 8): every row writer's `sync`, in registration order.
 * 2. `render(world)`: the core's frame (`CoreHost.frame`): every row writer's `prepare`, `frame_begin`, every row
 *    writer's `write`, `plan`, then (not refused) every row writer's `apply`;
 * 3. the presenter's `frame` (the cameras in camera order);
 * 4. `execute_frame` on the surface's present surface (`CoreHost.executeFrame`);
 * 5. the frame stats' `frame`, with `execute_frame`'s status, into `Graphics.frameStats`.
 *
 * Outside the frame: the presenter hears of its present surface's size (`configured`, after the attach and at every
 * resize) and its release; the warm-up wait answers the surface's readiness questions; the draws answer
 * `diagnostics().draws`; every part's `dispose` runs when the surface is disposed. A part's throw is said once on the
 * console and the frame goes on without that part's step; nothing falls back to Babylon.
 */
import type { Component } from "../../../core/Component";
import type { LoadPhase } from "../../../core/loadProgress";
import type { ProjectSettings } from "../../../core/settings";
import type { World } from "../../../core/World";
import type { WarmContent } from "../../../scene/warmUp";
import type { MutableFrameStats } from "../../frameStats";
import type { PixelGrid, RenderDraw } from "../../RenderSurface";
import type { CoreHost, FrameCapacities, FrameInputs, PlanResult } from "../CoreHost";
import type { CannotDraw } from "./cannotDraw";
import type { CoreRenderHost } from "./CoreRenderHost";

/** What every part's factory is given: one surface's core and its services. */
export interface CoreFrameContext {
  /** The surface's core: its writers (`drawables`, `meshes`, `transforms`, `palettes`), its tables and its calls. */
  readonly host: CoreHost;
  /** The plugin-facing render host the surface hands its render features (task F2). */
  readonly renderHost: CoreRenderHost;
  /** The surface's "cannot draw yet" warnings (`cannotDraw.ts`): a part that meets such a thing calls `warnOnce`. */
  readonly cannotDraw: CannotDraw;
  /** The project settings the surface was made with. */
  readonly settings: ProjectSettings;
  /** The surface's device-pixel grid now (`RenderSurface.pixelGrid`). */
  pixelGrid(): PixelGrid;
}

/** What every part may do when its surface is disposed (or its core is lost for good). */
export interface CoreFramePart {
  /** Frees what the part holds. Every handle and view it took from the host is dead after it. */
  dispose?(): void;
}

/** Where a slot gets its factory: the task's module, imported when a surface starts. */
export type HookSource<F> = () => F | Promise<F>;

// --- Row writers: tasks F3 (the World's mesh renderers, cameras, LOD groups) and F4 (lights) ------------------------

/**
 * One kind of the World's rows written into the core's tables from the World, without Babylon (F3: mesh renderers,
 * mesh bytes, views from `Camera` components, LOD groups; F4: every light kind into table 14). Empty slot: no row is
 * written and the core plans an empty frame.
 */
export interface RowWriter extends CoreFramePart {
  /**
   * The frame's step 8 (`RenderSurface.sync`): mirror the World's components into rows: make, write and free them
   * through the host's writers. The write window opens at the first write (ruling R55), which may be before
   * `frame_begin`.
   */
  sync(world: World): void;
  /** Before `frame_begin`: raise (never lower) the capacities and counts this writer's rows need this frame. */
  prepare?(capacities: FrameCapacities, settings: FrameInputs): void;
  /** Between `frame_begin` and `plan`: rows written in the frame itself (view rows, pass rows). */
  write?(): void;
  /** After `plan`, for a frame the core did not refuse: read what the plan answered (the visibility answer, counts). */
  apply?(summary: PlanResult): void;
  /** A component the writer may hold rows for was destroyed (`RenderSurface.release`). */
  release?(component: Component): void;
  /** The surface forgets its World (`RenderSurface.releaseWorld`): drop every row of it. */
  releaseWorld?(): void;
}

/** A row writer's factory. */
export type RowWriterFactory = (context: CoreFrameContext) => RowWriter;

// --- Present: task D23 ------------------------------------------------------------------------------------------------

/**
 * Present to the canvas (D23): the surface attaches its canvas as the core's present surface
 * (`CoreHost.presentAttach`) once the device is attached, sizes it (`presentConfigure`) after the attach and at every
 * resize, and releases it when disposed; the presenter hears of each and orders the frame's cameras. Empty slot: the
 * surface still attaches, sizes and releases, and `execute_frame` presents what the core drew, for no camera order.
 */
export interface Presenter extends CoreFramePart {
  /** Present surface `surface` (a handle; never 0) was sized to `width` × `height` drawing-buffer pixels. */
  configured?(surface: number, width: number, height: number): void;
  /** After `plan`, before `execute_frame`: write what presents each canvas camera of `world`, in camera order. */
  frame?(world: World): void;
  /** Present surface `surface` is about to be released (a disposed surface, or a device replaced). */
  released?(surface: number): void;
}

/** The presenter's factory. */
export type PresenterFactory = (context: CoreFrameContext) => Presenter;

// --- Frame stats: task C9 -------------------------------------------------------------------------------------------

/**
 * The core frame's statistics (C9): `Graphics.frameStats` filled with Babylon's keys (`passMs`, `gpuMs` from timestamp
 * queries, `drawCalls`, `triangles`, `pipelinesMade`). Empty slot: the surface leaves the stats as they are.
 */
export interface FrameStatsPart extends CoreFramePart {
  /**
   * After `execute_frame`, every frame the surface ran: `out` is `Graphics._frameStats`, `summary` the frame's plan
   * (`refused` when the core skipped it) and `status` what `execute_frame` returned (not run: -1).
   */
  frame(out: MutableFrameStats, summary: PlanResult, status: number): void;
}

/** The frame stats' factory. */
export type FrameStatsFactory = (context: CoreFrameContext) => FrameStatsPart;

// --- The warm-up wait: task C4b ---------------------------------------------------------------------------------------

/** A readiness phase's report (`RenderSurface`'s `ReadinessReport`). */
export type CoreReadinessReport = (phase: LoadPhase, done: number, total: number) => void;

/**
 * The loading screen's wait for the core's pipelines (C4b: `warm_request`, `warm_progress`): what the surface's
 * `warmUp`, `loadReadiness`, `activationReadiness` and `settingsReadiness` await, each with the contract
 * `RenderSurface` gives it (deadlines, never rejecting). Empty slot: each resolves at once (`settingsReadiness`: null).
 */
export interface WarmWait extends CoreFramePart {
  warmUp(set: WarmContent, onProgress?: (done: number, total: number) => void): Promise<void>;
  loadReadiness(world: World, report: CoreReadinessReport, deadlineAt: number): Promise<void>;
  activationReadiness(world: World, deadlineAt: number): Promise<void>;
  settingsReadiness(world: World, deadlineAt: number): Promise<void> | null;
}

/** The warm-up wait's factory. */
export type WarmWaitFactory = (context: CoreFrameContext) => WarmWait;

// --- Draws: task F10 ------------------------------------------------------------------------------------------------

/**
 * The draws the core recorded in the last frame (F10; ADR 0128's `RenderDiagnostics.draws`): read from the null
 * device's draw log (`draw_log`, `DrawLog.ts`). Empty slot: `diagnostics()` has no `draws`.
 */
export interface DrawsPart extends CoreFramePart {
  /** The last frame's draws in call order, or undefined where the device keeps no log (a GPU). */
  draws(): readonly RenderDraw[] | undefined;
}

/** The draws' factory. */
export type DrawsFactory = (context: CoreFrameContext) => DrawsPart;

// --- The slots ------------------------------------------------------------------------------------------------------

/** Every slot as a surface reads it when it starts ({@link coreFrameHooks}). */
export interface CoreFrameHooks {
  /** In registration order. */
  readonly rowWriters: readonly HookSource<RowWriterFactory>[];
  readonly presenter: HookSource<PresenterFactory> | null;
  readonly frameStats: HookSource<FrameStatsFactory> | null;
  readonly warmWait: HookSource<WarmWaitFactory> | null;
  readonly draws: HookSource<DrawsFactory> | null;
}

const rowWriters: HookSource<RowWriterFactory>[] = [];
const single: { presenter: HookSource<PresenterFactory> | null; frameStats: HookSource<FrameStatsFactory> | null; warmWait: HookSource<WarmWaitFactory> | null; draws: HookSource<DrawsFactory> | null } = {
  presenter: null,
  frameStats: null,
  warmWait: null,
  draws: null,
};

/** Fills the one-part slot `slot`; throws when it is taken (a second task naming the same slot is a wiring mistake). */
function fill<K extends keyof typeof single>(slot: K, source: NonNullable<(typeof single)[K]>): () => void {
  if (single[slot]) throw new Error(`[myco] the core frame's ${slot} slot is taken: one part fills it (hooks.ts).`);
  single[slot] = source;
  return () => {
    if (single[slot] === source) single[slot] = null;
  };
}

/** Adds a row writer (F3, F4), after those added before it. Returns the call that takes it out again. */
export function registerRowWriter(source: HookSource<RowWriterFactory>): () => void {
  rowWriters.push(source);
  return () => {
    const at = rowWriters.indexOf(source);
    if (at >= 0) rowWriters.splice(at, 1);
  };
}

/** Fills the present slot (D23). Returns the call that empties it. */
export function registerPresenter(source: HookSource<PresenterFactory>): () => void {
  return fill("presenter", source);
}

/** Fills the frame stats slot (C9). Returns the call that empties it. */
export function registerFrameStats(source: HookSource<FrameStatsFactory>): () => void {
  return fill("frameStats", source);
}

/** Fills the warm-up wait slot (C4b). Returns the call that empties it. */
export function registerWarmWait(source: HookSource<WarmWaitFactory>): () => void {
  return fill("warmWait", source);
}

/** Fills the draws slot (F10). Returns the call that empties it. */
export function registerDraws(source: HookSource<DrawsFactory>): () => void {
  return fill("draws", source);
}

/** The slots as they are now: what a surface starting now resolves. A surface that started keeps what it resolved. */
export function coreFrameHooks(): CoreFrameHooks {
  return { rowWriters: [...rowWriters], ...single };
}

// --- The tasks' registrations: one line each, added by the coordinator at the task's merge --------------------------
// registerRowWriter(() => import("./worldRows").then((m) => m.worldRows)); // F3
// registerRowWriter(() => import("./lightRows").then((m) => m.lightRows)); // F4
// registerPresenter(() => import("./present").then((m) => m.presenter)); // D23
// registerFrameStats(() => import("./frameStats").then((m) => m.frameStats)); // C9
// registerWarmWait(() => import("./warmWait").then((m) => m.warmWait)); // C4b
// registerDraws(() => import("../DrawLog").then((m) => m.draws)); // F10
