/**
 * What the engine asks of a renderer (ADR 0032, 0075, 0128): one World's drawing surface. Babylon.js
 * (`babylon/BabylonSurface`) is the only implementation today; `createRenderSurface` picks it.
 * Internal: game code never sees it, and no renderer type appears here or in anything it returns
 * (ADR 0010), so another renderer can implement it without touching the engine or the editor.
 *
 * Three parts: the runtime core the Engine drives each frame, one diagnostics snapshot (tests,
 * play mode's Stats), and the editor's viewport handle (`editorViewport.ts`), which games never ask for.
 */
import type { SurfaceHandle } from "./feature/surfaceHandle";
import type { WarmContent } from "../scene/warmUp";
import type { Component } from "../core/Component";
import type { World } from "../core/World";
import type { GameObject } from "../core/GameObject";
import type { Camera } from "./components";
import type { EditorViewport } from "./editorViewport";
import type { PostEffects, ToneMappingName } from "./postEffects";
import type { LoadPhase } from "../core/loadProgress";
import type { DeviceReport } from "./deviceState";

/** @internal How a surface's readiness phases report their units (ADR 0616 §1). */
export type ReadinessReport = (phase: LoadPhase, done: number, total: number) => void;

/** @internal Particle preview controls (ADR 0057). */
export interface ParticlePreviewSettings {
  playing: boolean;
  speed: number;
  simulateAll: boolean;
}

/** @internal Particle counts, for tests and the editor (ADR 0057). */
export interface ParticleStats {
  systems: number;
  emitters: number;
  particles: number;
  batches: number;
  previewed: { time: number; count: number } | null;
  /** Systems their effect types culled last frame (ADR 0671), by reason. */
  culled: { distance: number; offscreen: number; instances: number };
}

/** @internal What the last frame drew and the GPU resources the surface holds (play mode's Stats). */
export interface RenderStats {
  readonly drawCalls: number;
  readonly triangles: number;
  readonly lines: number;
  readonly points: number;
  readonly geometries: number;
  readonly textures: number;
  readonly programs: number;
  /**
   * ADR 0781 §7: what cluster meshes drew, summed over the frame's views (camera and shadow, as `triangles`), read back
   * from the GPU a few frames late; 0 without cluster meshes. Visible cluster instances (one in two views counts twice),
   * visible clusters, and the triangles those clusters drew.
   */
  readonly clusterInstances: number;
  readonly clusters: number;
  readonly clusterTriangles: number;
  /**
   * ADR 0784 §11: the global distance field's counters, read back a few frames late and only while something reads the
   * diagnostics (0 without a field): instances in it, those whose mesh has no field, bricks merged in the frame and left
   * pending, and mesh-field atlas bytes in use.
   */
  readonly fieldInstances: number;
  readonly fieldInstancesWithoutField: number;
  readonly fieldBricksMerged: number;
  readonly fieldBricksPending: number;
  readonly fieldAtlasBytes: number;
  /**
   * ADR 0782 §8 (wave 3, T19): the sun's virtual shadow maps' page counters, summed over the frame's views and read back
   * a few frames late (0 without them: WebGL2, or a tier without virtual shadows): pages requested, resident, drawn into
   * the static pool, composed with movers, and requests given no page (they read coarser); and the level bias the pool
   * pressure adds (`vsm/pressure.ts`).
   */
  readonly vsmPagesRequested: number;
  readonly vsmPagesResident: number;
  readonly vsmPagesDrawn: number;
  readonly vsmPagesComposed: number;
  readonly vsmPageFailures: number;
  readonly vsmLodBias: number;
  /**
   * ADR 0783 §10 (T25): the many-lights pass's counters, summed over the views that ran it and read back a few frames
   * late (0 without it: WebGL2, a tier with many lights off or without TAA). `sampledLights` is the light table's rows;
   * grid indices stored, cells cut at the per-cell cap and by a full pool; samples picked; rays by the source that
   * answered them (screen blocked or clear, virtual map, distance field, unknown and lit) and rays shared as duplicates;
   * virtual-map pages the samples asked for; the mean visible-list length; pixels whose history was rejected; and the
   * frames reference mode has accumulated (0 out of it).
   */
  readonly sampledLights: number;
  readonly lightGridIndices: number;
  readonly lightCappedCells: number;
  readonly lightPoolOverflowCells: number;
  readonly lightSamples: number;
  readonly lightRaysScreenBlocked: number;
  readonly lightRaysScreenClear: number;
  readonly lightRaysVirtualMap: number;
  readonly lightRaysDistanceField: number;
  readonly lightRaysUnknown: number;
  readonly lightRaysDuplicate: number;
  readonly lightPagesRequested: number;
  readonly lightListLength: number;
  readonly lightHistoryResets: number;
  readonly lightReferenceFrames: number;
}

/** @internal A material as a drawn mesh uses it, in the engine's material terms (ADR 0044, 0084). */
export interface DrawnMaterial {
  /** Unlit shading (no lights). */
  unlit: boolean;
  /** Physical clearcoat strength, 0 when off. */
  clearcoat: number;
  /** Physical transmission, 0 when off. */
  transmission: number;
}

/**
 * @internal What render features add to the diagnostics (ADR 0154), by feature name: an entry for each
 * loaded feature that reports something, none for one that is off or hasn't loaded. Open: a feature's
 * module declares its entry's type by merging into this interface (the Particles plugin's `particles`,
 * the Sky plugin's `sky`, the Water plugin's `water`), so the core names none of them.
 */
export interface RenderFeatureDiagnostics {
  [feature: string]: unknown;
  /** The core 2D lighting rig's (ADR 0399, 0413): 2D lights, shadowed ones (and those over the tier's cap), casters, layer batches (and merges past the cap), blend styles in use, and light and shadow textures per camera. */
  lights2D?: { lights: number; shadowed: number; unshadowed: number; casters: number; batches: number; merged: number; styles: number; textures: number };
}

/**
 * @internal A renderer's state as engine facts (ADR 0128), for tests and the editor. A snapshot:
 * computed when asked, never kept up to date. Nothing in it is a renderer object or name. The core
 * part is the renderer's own; `features` is what its render features report (ADR 0154).
 */
export interface RenderDiagnostics {
  /** The renderer has started; before then every other field reports nothing (`noRenderDiagnostics()`). */
  started: boolean;
  /** The graphics tier as applied (ADR 0050). */
  quality: { tier: string; pixelRatio: number; shadows: boolean; shadowMapSize: number; msaa: boolean };
  lighting: { cascades: boolean; environment: string; environmentLoaded: boolean; skybox: boolean };
  /** Post-processing (ADR 0051, 0056): what the first camera ran, and how many canvas cameras composed effects. */
  post: { composed: boolean; loaded: boolean; toneMapping: ToneMappingName; effects: PostEffects | null; composedCameras: number };
  probes: { captured: number; probes: number; reflecting: number };
  /** The render texture assets made so far (ADR 0109), by path. */
  renderTextures: Record<string, { width: number; height: number; format: string }>;
  stats: RenderStats;
  /** The cameras that drew the last frame: to the canvas (depth order), into a render texture, or the editor's preview inset. */
  cameras: { camera: Camera; target: "canvas" | "texture" | "preview" }[];
  /**
   * What the render features drew (visible, loaded; ADR 0276): each node once per feature that drew it, by
   * feature name (`meshes`, `sprites`, `tilemaps`, `water`, `ui`…), with the materials it was drawn with
   * (MeshRenderers report theirs; others none).
   */
  drawn: { node: GameObject; feature: string; materials: DrawnMaterial[] }[];
  /**
   * The draws the render core recorded in the last frame (ADR 0827, `api-and-models.md` §10.3), in call order. Present
   * only on a surface whose core draws through the recording device (`render-null`'s draw log); absent on a GPU, which
   * keeps no log, and while Babylon draws the frame.
   */
  draws?: readonly RenderDraw[];
  /** Each loaded render feature's own part, by feature name (ADR 0154). */
  features: RenderFeatureDiagnostics;
  /**
   * The surface's graphics device (ADR 0833 point 5): its state, its failures and the browser's message for its last
   * loss, which `Graphics.deviceState` leaves out. Absent where the renderer does not follow its device.
   */
  device?: DeviceReport;
}

/**
 * @internal One draw of the render core's draw log (ADR 0827, `api-and-models.md` §10.3): the pass it was drawn in and
 * the pipeline it was drawn with, by their labels (`<pass>/<feature>/<asset-or-view>`), and the batch's instances (the
 * range of the frame's instance buffer it drew).
 */
export interface RenderDraw {
  readonly pass: string;
  readonly pipeline: string;
  readonly firstInstance: number;
  readonly instances: number;
}

/**
 * @internal The diagnostics of a surface that has drawn nothing (ADR 0154): one before its renderer has
 * started, and the test surface. A fresh object each call.
 */
export function noRenderDiagnostics(): RenderDiagnostics {
  return {
    started: false,
    quality: { tier: "", pixelRatio: 1, shadows: false, shadowMapSize: 0, msaa: false },
    lighting: { cascades: false, environment: "", environmentLoaded: false, skybox: false },
    post: { composed: false, loaded: false, toneMapping: "none", effects: null, composedCameras: 0 },
    probes: { captured: 0, probes: 0, reflecting: 0 },
    renderTextures: {},
    stats: { drawCalls: 0, triangles: 0, lines: 0, points: 0, geometries: 0, textures: 0, programs: 0, clusterInstances: 0, clusters: 0, clusterTriangles: 0, fieldInstances: 0, fieldInstancesWithoutField: 0, fieldBricksMerged: 0, fieldBricksPending: 0, fieldAtlasBytes: 0, vsmPagesRequested: 0, vsmPagesResident: 0, vsmPagesDrawn: 0, vsmPagesComposed: 0, vsmPageFailures: 0, vsmLodBias: 0, sampledLights: 0, lightGridIndices: 0, lightCappedCells: 0, lightPoolOverflowCells: 0, lightSamples: 0, lightRaysScreenBlocked: 0, lightRaysScreenClear: 0, lightRaysVirtualMap: 0, lightRaysDistanceField: 0, lightRaysUnknown: 0, lightRaysDuplicate: 0, lightPagesRequested: 0, lightListLength: 0, lightHistoryResets: 0, lightReferenceFrames: 0 },
    cameras: [],
    drawn: [],
    features: {},
  };
}

/**
 * @internal The device-pixel grid a view draws on (ADR 0108, 0154): the canvas's CSS size and the pixel
 * ratio the surface applied to it (drawing-buffer pixels per CSS pixel: the screen's ratio, capped, times
 * the tier's render scale, `appliedPixelRatio`). Pixel-perfect zoom and snapping count pixels on it.
 */
export interface PixelGrid {
  /** CSS pixels, like the canvas's `clientWidth` and `clientHeight`. */
  readonly width: number;
  readonly height: number;
  /** Drawing-buffer pixels per CSS pixel. */
  readonly pixelRatio: number;
}

/** @internal The highest screen pixel ratio a World's drawing buffer follows (ADR 0050). */
export const MAX_PIXEL_RATIO = 2;

/**
 * @internal The pixel ratio a drawing buffer is made at (ADR 0050, 0154): the screen's ratio (the
 * window's, without an argument), capped at `MAX_PIXEL_RATIO`, times the tier's `renderScale`. The
 * one formula for a World's surface, its test stand-in and the editor's previews.
 */
export function appliedPixelRatio(renderScale = 1, devicePixelRatio = typeof window !== "undefined" ? window.devicePixelRatio : 1): number {
  const dpr = devicePixelRatio > 0 && Number.isFinite(devicePixelRatio) ? devicePixelRatio : 1;
  return Math.min(dpr, MAX_PIXEL_RATIO) * renderScale;
}

/**
 * @internal How many objects of each kind a loader is about to make (`RenderSurface.reserveObjects`): `drawables` for
 * mesh renderers and the like, `meshes` and `submeshes` for a parsed model's, `materials` for its materials. A count
 * left out is none.
 */
export interface ObjectCounts {
  readonly drawables?: number;
  readonly meshes?: number;
  readonly submeshes?: number;
  readonly materials?: number;
}

/** @internal One World's drawing surface (ADR 0032, 0075, 0128). */
export interface RenderSurface {
  /** What the World draws on (the web host's page canvas, `webSurface.ts`); input listens to it. */
  readonly surface: SurfaceHandle;
  /**
   * The device-pixel grid of this view (ADR 0154): the canvas's CSS size (`clientWidth` x
   * `clientHeight`, kept up to date without forcing a layout per call, `CanvasCssSize`) and the pixel
   * ratio applied to it. The camera's maths reads it many times a frame.
   */
  pixelGrid(): PixelGrid;
  /**
   * Resolves once the renderer has started (true) or failed to (false); frames before then draw
   * nothing. The desktop editor shows its window after this, so the scene view opens drawn (ADR 0082).
   */
  readonly started: Promise<boolean>;
  /** Step 8 of the frame: mirror the World's render components into the renderer. */
  sync(world: World): void;
  /** Draw the World's cameras, then its UI. */
  render(world: World): void;
  /** Free the renderer objects of a removed component. */
  release(c: Component): void;
  /** Forget the World this surface draws, so another may claim it. */
  releaseWorld(): void;
  dispose(): void;
  /** Load textures ahead of time so sprites don't pop in. */
  preloadTextures(paths: string[], onProgress?: (p: number) => void): Promise<void>;
  /** A loaded texture asset's authored size in pixels (ADR 0119), or null while it isn't loaded (2D shadow casters' sprite outlines, ADR 0413). */
  textureSize?(path: string): readonly [number, number] | null;
  /**
   * Draw a warm set's meshes, particle effects and world-space UI once, hidden, in every pass the frame
   * would put them in, so their shader pipelines exist before they're shown (ADR 0080). Resolves once
   * they're drawn, or at once while the surface isn't drawing frames (they're drawn when it starts).
   * `onProgress` gets the warm-up's units done and in all as they change (ADR 0616's shaders phase).
   */
  warmUp(set: WarmContent, onProgress?: (done: number, total: number) => void): Promise<void>;
  /**
   * ADR 0616 §1: after a load's swap, resolves once the World is ready: the warm-up has drained (`shaders`), probes have
   * captured and the environment and sky have settled (`lighting`), and a frame drew that compiled and skipped nothing
   * (`frame`). Each phase that makes no progress for 5 s counts as done; it resolves by `deadlineAt` (`Date.now()`
   * time) whatever happens. Never rejects. Absent: the World is ready at the swap.
   */
  loadReadiness?(world: World, report: ReadinessReport, deadlineAt: number): Promise<void>;
  /**
   * ADR 0616/0615: after activation's `start()` calls, warm what they made that no warm-up drew yet, and resolve after a
   * drawn frame that compiled nothing, with the same deadlines. Absent: at once.
   */
  activationReadiness?(world: World, deadlineAt: number): Promise<void>;
  /**
   * ADR 0821 (gap 17): asked by the Engine when the graphics settings changed, before a frame of a World in play. A
   * promise when the change needs shaders or pipelines this surface hasn't made (another quality tier, after frames
   * were drawn): it resolves once they're made and a frame drew that compiled and skipped nothing, with a load's
   * deadlines (`deadlineAt`, a `Date.now()` time), and never rejects. The World doesn't step until then, and the
   * surface keeps showing its last picture where it can. Null: nothing to wait for (also on a second ask for the same
   * change). Absent: the surface never has.
   */
  settingsReadiness?(world: World, deadlineAt: number): Promise<void> | null;
  /**
   * A loader's word, before it makes objects, that it is about to make some (ADR 0827; task B15): where a render core
   * runs for this surface, it calls `count(source)` for how many and reserves that many rows in its tables at once, so
   * the frame that creates them is not refused for lack of room. Where none runs (every `Graphics.renderCore` switch
   * off, the default) `count` is never called, so a load does no counting, and nothing is loaded for it. `count` reads
   * `source` (what the loader is making: a file, a parsed model) and should be a function made once, not a closure per
   * call. The counts in `scene/modelRows.ts` are the ones the core's row writers make.
   */
  reserveObjects?<T>(count: (source: T) => ObjectCounts, source: T): void;
  /** @internal Editor play mode: log shader variants compiled after loading, naming their prefab (ADR 0080). */
  _setVariantReport?(on: boolean): void;
  /** The renderer's state now, as engine facts (tests, play mode's Stats). */
  diagnostics(): RenderDiagnostics;
  /** The editor's handle on this surface's viewport (ADR 0128), made on first ask; asking loads the editor tools. */
  editorViewport(): EditorViewport;
}

/** @internal */
declare module "../core/World" {
  /** @internal A World's surface is the renderer's (ADR 0509): the core's port names only what the World calls. */
  interface WorldSurface extends RenderSurface {}
}
