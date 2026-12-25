/**
 * Babylon.js renderer, stage 1 of ADR 0075: the engine (WebGPU, WebGL2 fallback: `createEngine.ts`, ADR 0244), cameras, meshes
 * (built-in and imported), sprites and material assets. Loaded on demand by `BabylonSurface`.
 * Internal: game code never sees anything here.
 *
 * The engine node graph is authoritative (ADR 0010): each frame, sync copies world matrices into
 * Babylon objects, which are kept flat (no parenting) with frozen world matrices. The scene is in
 * Babylon's default left-handed mode, +Y up, +Z forward, like the engine (ADR 0164).
 *
 * The Babylon cameras (pose, projection, the frame plan's cameras and views) are `cameraRig.ts`; the render features,
 * as one set the renderer asks things of, are `featureSet.ts` (ADR 0533).
 *
 * Lights, shadows and the environment (stage 2) are in `lighting.ts`; the frame graph that draws each
 * frame, with post-processing (stage 3), is in `frameGraph.ts`.
 *
 * Materials and textures (stage 4: material assets, shader graphs, script Materials, per-renderer
 * properties, probe copies) are built by the scene's `BabylonMaterialLibrary` (`materialLibrary.ts`,
 * ADR 0127) from the renderer-neutral resolution in `render/materialResolution.ts`.
 *
 * Pipeline readiness (the warm-up, re-warms, variant report and held first frames, ADR 0080, 0120) is
 * `pipelineReadiness.ts`, called before and after each frame (ADR 0240).
 *
 * Editor helpers (stage 8) are in `editorViewport.ts` (loaded on demand) over the context below; their
 * overlay is a utility layer the frame graph draws after the view camera. The camera preview inset is
 * one more camera in the frame graph, drawn last.
 *
 * Render features (ADR 0130, 0135, 0140, 0154) draw everything else. The renderer runs them by phase and
 * asks them things only through `BabylonFeature`'s optional hooks (warm items, describing a drawn
 * object, diagnostics, the UI core; ADR 0276: what each drew per node, its shadow casters, whether its
 * content has loaded), so it names no feature, not even sprites or meshes: the UI plugin's
 * feature, for one, hands the frame graph its screen layer, drawn after the game's camera (in the
 * editor, over its overlay).
 */
import type { SurfaceHandle } from "../feature/surfaceHandle";
import "./register";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { HDRCubeTexture } from "@babylonjs/core/Materials/Textures/hdrCubeTexture.js";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Scene } from "@babylonjs/core/scene.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { UtilityLayerRenderer } from "@babylonjs/core/Rendering/utilityLayerRenderer.js";
import { EDITOR_LAYER_MASK, type BabylonEditorContext, type EditorDrawn } from "./editorContext";
import type { BabylonEditorViewport, CorePickingContext } from "./editorViewport";
import { parseHex } from "../../core/colorSpace";
import type { Component } from "../../core/Component";
import type { ProjectSettings } from "../../core/settings";
import type { World } from "../../core/World";
import type { GraphShared } from "./graphMaterial";
import { Camera, Light, ReflectionProbe } from "../components";
import type { UIViewportQueries } from "../../ui/draw/contract";
import { BabylonProbes } from "./probes";
import { ViewVisibility } from "./viewVisibility";
import { BabylonRenderTextures } from "./renderTextures";
import { Refill } from "./refill";
import { authoredTextureSize } from "./authoredTextureSize";
import type { PixelGrid, RenderDiagnostics, RenderFeatureDiagnostics } from "../RenderSurface";
import { Graphics } from "../Graphics";
import { planFrame, type PlannedView } from "../framePlan";
import { ImageHold } from "../imageHold";
import { canvasCover, type CanvasCover } from "./canvasCover";
import { GAME_POLICY, isPlanarDebugView, type PreviewInset, type RenderPolicy } from "../renderPolicy";
import type { PostEffects, ToneMappingName } from "../postEffects";
import type { CameraView } from "./cameraView";
import { BabylonFrame } from "./frameGraph";
import { subsurfaceFrame } from "./skinMaterial";
import { hairPrepassFrame } from "./hairMaterial";
import { BabylonLighting } from "./lighting";
import { BabylonLights2D } from "./lights2D";
import { LIGHTS_2D_QUALITY, tierFrameRate } from "../../core/graphics";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMaterials2D } from "./materials2D";
import { eagerFeature, lazyFeature, type BabylonFeatureHost, type FeatureSyncContext } from "./feature";
import { PLANAR_SPEC, warmPlanarReceivers } from "./planarReceiver"; // also gives every PBR material the planar receiver (ADR 0785 §1.3)
import { SYNC_PHASES, type SyncPhase } from "../renderFeatures";
import { BabylonQuadBatches } from "./quadBatches";
import { BabylonDecals } from "./decals";
import { BabylonDynamicMeshes } from "./dynamicMeshes";
import { PROBES_SPEC, ProbesFeature } from "./features";
import { FOG_SPEC, FogFeature } from "./fog";
import { BabylonPostFeatures, POST_FEATURES_SPEC } from "./postFeatures";
import { unknownLayerMessage } from "../sortOrder";
import { createEngine } from "./createEngine";
import { DrawCounter } from "./drawCounter";
import { GpuPassTimer, type TimedEngine } from "./gpuPassTimer";
import { clusterStatsOf } from "../clusters/counters";
import { PipelineReadiness, type LightingReadiness } from "./pipelineReadiness";
import type { ReadinessReport } from "../RenderSurface";
import { liveWarmContent } from "../liveWarmContent";
import type { WarmContent } from "../../scene/warmUp";
import { _sceneShown, _warmRecorder } from "../../scene/warmRecorder";
import { BabylonCameras } from "./cameraRig";
import { DefaultLayerSweep } from "./layerMasks";
import { setOverdrawView } from "./overdrawView";
import { ClusterDebugView, clusterIdView } from "./clusterDebugView";
import { distanceFieldFrame, sceneDistanceField } from "./distanceFieldTask";
import { giWorldFrame } from "./giWorldTask";
import { setGiDebug } from "./giTask";
import { giDebugMode, GiViewDebug } from "./giViewDebug";
import { fieldDebugMode, GiDebugView } from "./giDebugView";
import { VirtualShadowDebugView, virtualShadowDebugMode } from "./virtualShadowDebugView";
import { takeVirtualShadowFeedMs, virtualShadowCounters } from "./virtualShadowTask";
import { ManyLightsDebugView, manyLightsDebugMode } from "./manyLightsDebugView";
import { PlanarDebugView } from "./planarDebugView";
import { manyLightsCounters, setManyLightsDebug, setManyLightsEnergy } from "./manyLightsTask";
import { benchLightsReference } from "../lights/manyLightsBench";
import { loadPluginFeatures, RenderFeatureSet, type PluginFeature } from "./featureSet";
import { onceWarner } from "../../core/onceWarnings";
import type { CoreHost } from "../core/CoreHost";
import { coreBatchesOf, coreFeedsOf, coreFrameTaken, coreMeshRowsOf, coreViewRowsOf, keepMeshesForPicking, offerCascadeFeed } from "./coreFeeds";
import type { CascadeExpander } from "./shadowCulling";
import { takeCoreSeamMs } from "./shadowPasses";
import type { CascadeSource } from "./coreCascades";
import { MeshBatches } from "./meshBatches";
import { sharedDeviceOf, type SeamHost } from "./sharedDevice";
import { deviceReportOf } from "../deviceState";
import { TABLE_DRAWABLE, TABLE_MATERIAL, TABLE_MESH, TABLE_SUBMESH } from "../core/abi";
import { renderCoreSwitches } from "../core/flags";
import { takeGpuMsRead, takeLightEnergyRead, writeLightStats } from "../frameStats";
import { PartTimes } from "../partTimes";
import { DynamicResolutionFeed } from "../dynamicResolution";
import { renderSpace } from "../renderOrigin";
import { setSceneRenderSpace } from "./sceneRenderSpace";
import { giLightsAnyCamera, giOutputsPending } from "./giMaterial";
import { pipelineLists, useKeptShaderCode } from "./keptShaderCode";
import { gpuPipelineList, type GpuPipelineList } from "../gpuPipelineList";
import { manyLightsOutputsPending } from "./manyLightsMaterial";
import { queueOfMaterial } from "./queues";
import { isBlendedQueue } from "../renderQueue";

/**
 * How long GPU timing keeps running after the last read of `Graphics.frameStats.gpuMs` (ms): longer than the Stats view's
 * refresh (250 ms), so a reader that looks a few times a second keeps it on.
 */
/** ADR 0821, gap 20: a sync this long (ms) names its longest parts in the frame stats. */
const SYNC_PARTS_MS = 8;
/** The renderer's own step after each sync phase (`afterPhase`), as the frame stats name it. */
const AFTER_PHASE: Record<SyncPhase, string> = { content: "cameras and shadow casters", lighting: "lighting", effects: "layers", capture: "probe copies", surfaces: "after surfaces", overlay: "after overlay" };

const GPU_TIMING_LINGER_MS = 1000;

/** ADR 0829: the render core's host module, once a renderer first imported it (`loadCore`); null until a switch asks for it. */
let coreModule: typeof import("../core/CoreHost") | null = null;

/** How many shader effects `engine` has compiled and holds (Babylon keeps them by key). */
function compiledEffects(engine: AbstractEngine): number {
  const effects = (engine as unknown as { _compiledEffects?: Record<string, unknown> })._compiledEffects;
  return effects ? Object.keys(effects).length : 0;
}

/** A hex colour string (ADR 0461; alpha ignored, anything else black) or 0xRRGGBB number as a Babylon colour (gamma space, for clearing). */
function clearColorOf(v: string | number): Color4 {
  if (typeof v === "number") return Color4.FromColor3(Color3.FromInts((v >> 16) & 255, (v >> 8) & 255, v & 255), 1);
  const [r, g, b] = parseHex(v) ?? [0, 0, 0];
  return new Color4(r, g, b, 1);
}

/** @internal Stage 1 Babylon.js renderer (ADR 0075). */
export class BabylonRenderer {
  readonly scene: Scene;
  /** Quad batches for plugin features (the Tilemaps plugin's tiles, ADR 0136). */
  private readonly quads: BabylonQuadBatches;
  /** The 2D lighting rig (ADR 0399): part of the core lighting, beside `lighting`, since it reads the material library's textures. */
  private readonly lights2D: BabylonLights2D;
  /** Decal volumes for plugin features (the Decals plugin's 3D decals, ADR 0395). */
  private readonly decals: BabylonDecals;
  /** Dynamic meshes for plugin features (the Lines plugin's 3D lines and trails, ADR 0396). */
  private readonly dynamicMeshes: BabylonDynamicMeshes;
  /** The World's cameras as Babylon cameras (cameraRig.ts). */
  private readonly cameras: BabylonCameras;
  /** Materials and textures (ADR 0127): every material and texture the scene draws is built and cached there. */
  private readonly materials: BabylonMaterialLibrary;
  /** 2D materials (ADR 0418): sprites', quad batches' and 2D particles' materials, lit by the 2D lighting rig or not. */
  private readonly materials2D: BabylonMaterials2D;
  private readonly warnOnce = onceWarner({ prefix: "[myco] " });
  /** Time and drawing-buffer size, read by every graph material. */
  private readonly graphShared: GraphShared = { time: 0, resolution: [1, 1] }; // `mainLight` is the lighting's, set once it exists
  /** Warm-up, re-warms, the variant report and the held first frames (ADR 0080, 0120, 0240); null for a thumbnail renderer, which never draws through `render`. */
  private readonly readiness: PipelineReadiness | null;
  /** Whether the World's textures and models had all loaded at the last sync (a held first frame and a thumbnail wait for them). */
  private contentLoaded = false;
  /** The lighting rig (ADR 0252): the `lighting` phase's features contribute to it, and it resolves after the phase. */
  private readonly lighting: BabylonLighting;
  private readonly fog: FogFeature;
  /** Reflection probes (stage 6): the probe lookup meshes and water use. */
  private readonly probes: BabylonProbes;
  /** Render texture assets cameras draw into (ADR 0109). */
  private readonly renderTextures: BabylonRenderTextures;
  /**
   * Every render feature (ADR 0130, featureSet.ts): the built-ins (the fog and probes), then plugins' (ADR 0135, 0140).
   * The renderer asks them things through the set (ADR 0154), naming none.
   */
  private readonly features: RenderFeatureSet;
  /** What the renderer worked out for the features this sync. */
  private readonly syncCtx: FeatureSyncContext = { view: null, viewCamera: null, ready: false, probeMeshes: () => this.probeMeshes() };
  /** Meshes drawn with a probe's map last frame (the probes' diagnostics). */
  private reflecting = 0;
  /** The pixel ratio the drawing buffer follows (`resize`), and the surface's device-pixel grid once it gives one. */
  private pixelRatio = 1;
  private gridSource: (() => PixelGrid) | null = null;
  /** What this World's renderer does beyond game rules (ADR 0129); the editor sets it through its viewport handle. */
  private policy: RenderPolicy = { ...GAME_POLICY };
  /** The last frame's plan (ADR 0129), for diagnostics. */
  private lastPlan: PlannedView[] = [];
  private readonly frame: BabylonFrame;
  /** The frame's shadow casters, refilled in place (`fillCasters`); the warm-up adds its batch's to `items`. */
  private readonly casters = new Refill<AbstractMesh>();
  /** ADR 0542 §3: each view's visibility and drawables this frame (viewVisibility.ts). */
  private readonly visibility: ViewVisibility;
  /** What the last frame's first camera ran (the post diagnostics). */
  private lastPost: { composed: boolean; toneMapping: ToneMappingName; effects: PostEffects | null; composedCameras: number } | null = null;
  /** ADR 0781 §5: the scene view's cluster debug views, made the first time one is chosen (null before, and on WebGL2). */
  private clusterDebug: ClusterDebugView | null = null;
  private fieldDebug: GiDebugView | null = null;
  /** ADR 0782 (T18): the scene view's virtual shadow maps debug views, made the first time one is chosen. */
  private vsmDebug: VirtualShadowDebugView | null = null;
  /** ADR 0783 (T24): the scene view's many-lights debug views, made the first time one is chosen. */
  private lightsDebug: ManyLightsDebugView | null = null;
  private giDebug: GiViewDebug | null = null;
  private planarDebug: PlanarDebugView | null = null;
  /** ADR 0785 §1.3, ADR 0698: content warmed (a load's set, an activation's) had a planar probe: warm-ups draw the receivers' variant. */
  private warmsPlanar = false;
  /** ADR 0784 §11: the frame the diagnostics were last read (the Profiler or Stats open): the field's counters are read back only within a second of it. */
  private diagnosticsFrame = -1e9;
  private clearColor: Color4;
  private owner: World | null = null;
  private disposed = false;
  /** The triangles every pass of the last frame drew (shadow passes and all views; `RenderStats.triangles`). */
  private readonly draws = new DrawCounter();
  /** ADR 0780 §3.3: the GPU time of the game's frames, made on the first frame that writes `Graphics.frameStats`. */
  private gpuTime: GpuPassTimer | null = null;
  /** Until when (performance.now, ms) the GPU is timed: `GPU_TIMING_LINGER_MS` after the last read of `frameStats.gpuMs`. */
  private gpuWantedUntil = -1;
  /** Until when the many-lights pass measures its lighting's energy (`Graphics.frameStats.lightEnergy` was read). */
  private energyWantedUntil = -1;
  /** ADR 0780 §2.3: dynamic resolution, fed after each of the game's frames; its scale goes to the next frame's cameras. */
  private readonly resolution = new DynamicResolutionFeed();
  /** When this frame's renderer work began (its sync), and when the previous frame's did; -1 for none (ms). */
  /** ADR 0821 (gap 13): the canvas keeps its last image while the frame graph is rebuilt. */
  private readonly shown = new ImageHold();
  /** ADR 0821 (gap 17): the readiness runs of a quality change somebody waits for; frames are drawn off the canvas meanwhile. */
  private settling = 0;
  /** Gap 17: the canvas's kept picture, shown while frames are drawn off it; null until a game's frame needs one, and where the engine can't. */
  private cover: CanvasCover | null | undefined;
  /** ADR 0821 (gap 19): the device's render pipelines, listed by scene and tier and made ahead; null without WebGPU or a storage, and for thumbnails. */
  private readonly listed: GpuPipelineList | null;
  private frameBegan = -1;
  private readonly syncParts = new PartTimes();
  /** Gap 20: this frame's marks (ms): its render began, its passes began, they ended; and the made counts at the last frame's end. */
  private readonly marks = { render: 0, passes: 0, passed: 0, shaders: 0, pipelines: 0 };
  private lastFrameBegan = -1;
  /** Editor helpers (stage 8), loaded on first use; an editor World loads them at once. */
  private tools: BabylonEditorViewport | null = null;
  private toolsLoading: Promise<BabylonEditorViewport | null> | null = null;
  private overlayLayer: UtilityLayerRenderer | null = null;
  /** Editor: whether the last frame drew the camera preview. */
  private cameraPreviewDrawn = false;
  /** Puts the scene's new meshes on the Default layer (`onDefaultLayer`), looking only at those added since the last sync. */
  private readonly layered: DefaultLayerSweep;

  /** Creates the engine (the engine factory: WebGPU, else, or when it can't start, WebGL2; ADR 0244) and the scene. */
  static async create(surface: SurfaceHandle, settings: ProjectSettings): Promise<BabylonRenderer> {
    // A World's surface: its device is the render core's too while `Graphics.renderCore.cascades` is on (task P7b).
    const engine = await createEngine(surface, { worldSurface: true });
    await useKeptShaderCode(); // ADR 0821 (gap 12): converted shader code from earlier runs, before the first shader
    const renderer = new BabylonRenderer(engine, settings, await loadPluginFeatures());
    if (renderer.coreWanted()) await renderer.loadCore(); // ADR 0829: the core's module, only when a switch asks for it
    return renderer;
  }

  /**
   * ADR 0827, 0829: the render core's host for this renderer's scene, made when `Graphics.renderCore` first wants any
   * part of the core and dropped when it no longer does. Null: none; undefined: its module is loading. With every
   * switch off nothing of the core is imported or run.
   */
  private core: CoreHost | null | undefined = null;
  /** The core could not be made: not asked again until the switches go off. */
  private coreRefused = false;
  /** Another renderer of the page has the core (its module holds one): asked again when that one is disposed. */
  private coreBusy = false;
  private readonly coreClock = { frame: 0, dt: 0, time: 0, origin: [0, 0, 0] };
  /** Milliseconds the core's frames took since the frame's statistics last read them (ADR 0830: part of `drawListsMs`). */
  private coreMs = 0;

  /**
   * Whether a switch is on that this renderer can serve (ADR 0829). `cascades` alone is not one for an engine that
   * doesn't draw on the core's device (made while the switch was off: it waits for the next World): its renderer has no
   * use for the page's one core, and taking it would keep it from the World that can draw its cascades with it.
   */
  private coreWanted(): boolean {
    return renderCoreSwitches.extraction || renderCoreSwitches.casterFeed || (renderCoreSwitches.cascades && sharedDeviceOf(this.engine) !== null);
  }

  private loadCore(): Promise<void> {
    this.core = undefined;
    // The host's module once imported is kept: an import of a module already loaded still settles in a task of its
    // own, which a busy page ran two or three frames later, so a host made again (each time a switch goes on after
    // all were off) waited that long. A kept module, and the host's own loads, which are settled promises by then,
    // make it before the next frame.
    return (coreModule ? Promise.resolve(coreModule) : import("../core/CoreHost").then((m) => (coreModule = m)))
      .then((m) =>
        m.CoreHost.create(coreFeedsOf(this.scene)).then(
          (host) => {
            if (this.disposed || !this.coreWanted()) {
              host.dispose();
              this.core = null;
            } else this.core = host;
          },
          (err: unknown) => {
            if (!(err instanceof m.CoreBusyError)) throw err;
            this.core = null;
            this.coreBusy = true;
            void err.released.then(() => (this.coreBusy = false));
            console.warn("[myco] Graphics.renderCore is on, and another renderer of this page has the render core; this one draws without it until that one is disposed.");
          },
        ),
      )
      .catch((err) => {
        this.core = null;
        this.coreRefused = true;
        console.warn("[myco] Graphics.renderCore is on, and the render core could not start for this renderer; it draws without it:", err);
      });
  }

  /** The core's frame (`CoreHost.frame`: its feeds write the scene's rows, and the core plans), once the views are prepared. */
  private coreFrame(world: World): void {
    // The proof's task P5: with `extraction` on, the mesh feature ran this drawn frame's core frame while it listed its
    // views (it draws from the core's lists, `coreBatchFeed.ts`); its time is in the views' list time. Asked first, in
    // every drawn frame, so that no answer outlives its frame: not the World's frame number, which an edit while paused
    // draws again and again (`World.redraw`), nor a host that was dropped since.
    const taken = coreFrameTaken(this.scene);
    if (!this.coreWanted()) {
      // In an engine that shares its device with the core (made with the cascades switch on, task P7b), the host is
      // kept, idle, while every switch is off: the switch flips at run time (the seam station swaps it every few dozen
      // frames), and a new host would load its geometry and make its pipelines again each time, its frames not ready
      // meanwhile. It runs no frame and draws nothing until a switch is on again.
      if (this.core && !sharedDeviceOf(this.engine)) {
        this.core.dispose();
        this.core = null;
      }
      this.coreRefused = false;
      return;
    }
    // The proof's task P7b: offered once a switch is on, after the mesh feature's feed (its rows come first).
    if (!this.dropCascades && renderCoreSwitches.cascades) this.dropCascades = offerCascadeFeed(this.scene, this.cascadeSource());
    const host = this.core;
    if (!host) {
      if (host === null && !this.coreRefused && !this.coreBusy && !this.disposed) void this.loadCore();
      return;
    }
    if (taken) return;
    const clock = this.coreClock, time = world.time, origin = renderSpace(world).frame;
    clock.frame = time.frameCount;
    clock.dt = time.deltaTime;
    clock.time = time.time;
    clock.origin[0] = origin.x;
    clock.origin[1] = origin.y;
    clock.origin[2] = origin.z;
    // The feeds' writes, `frame_begin` and `plan` are the lists' time moved into the core: reported with it.
    const start = performance.now();
    host.frame(clock);
    this.coreMs += performance.now() - start;
  }

  /** The proof's task P7b: takes back the render core's cascade feed (`coreCascades.ts`), once offered. */
  private dropCascades: (() => void) | null = null;
  /** The number of views of the frame being drawn, for the core's cascades (ADR 0733's one-view rule). */
  private frameViews = 0;

  /**
   * The frame's cascade expander, for the render core's cascades. With `Graphics.renderCore.extraction` on the core's
   * frame runs while the mesh feature lists its views (`listInCore`), before the visibility stage hands the frame its
   * expander (it has none while the features list): the mesh feature's batches are that expander (it is the only
   * feature that gives one), and the batch feed has them (`coreBatchesOf`).
   */
  private readonly cascadeExpander = (): CascadeExpander | null => this.frame.cascades ?? coreBatchesOf(this.scene);

  /** What the render core's cascades ask of the renderer (`coreCascades.ts`). */
  private cascadeSource(): CascadeSource {
    const scene = this.scene;
    return {
      engine: this.engine as AbstractEngine & SeamHost,
      batches: () => {
        const expander = this.cascadeExpander();
        return expander instanceof MeshBatches ? expander : null;
      },
      meshRows: () => coreMeshRowsOf(scene),
      viewRows: () => coreViewRowsOf(scene),
      cascades: () => this.frame.coreCascades(this.lighting.shadows(), this.casters.items, this.frameViews, this.cascadeExpander),
    };
  }

  private constructor(
    readonly engine: AbstractEngine,
    private readonly settings: ProjectSettings,
    plugged: readonly PluginFeature[] = [],
    /** Thumbnails (ADR 0153): not a World's surface; null for every other renderer. */
    private readonly thumbnail: ThumbnailPolicy | null = null,
  ) {
    // A thumbnail renderer shares its engine with every other thumbnail and never draws through `render`: wrapping the
    // engine's draw calls once per thumbnail would stack a wrapper for each, kept after it is disposed.
    if (!thumbnail) this.draws.attach(engine);
    // ADR 0821 (gap 19): on the device before anything is made on it, so every pipeline's shaders and layouts are known.
    this.listed = thumbnail || !engine.isWebGPU ? null : gpuPipelineList((engine as { _device?: unknown })._device, pipelineLists());
    const scene = new Scene(engine);
    scene.autoClear = true;
    this.clearColor = clearColorOf(settings.display.backgroundColor);
    scene.clearColor = this.clearColor;
    this.scene = scene;
    this.layered = new DefaultLayerSweep(scene);

    // Render-texture cookies read the render textures made just below, when a frame first asks.
    this.lighting = new BabylonLighting(scene, { ...(thumbnail ? { studio: thumbnail.studio } : {}), renderTexture: (path) => this.renderTextures.texture(path) });
    this.graphShared.mainLight = this.lighting.mainLight;
    this.frame = new BabylonFrame(scene);
    this.frame.beforeView = (camera, view) => {
      this.lighting.fit(camera);
      // ADR 0542 §3: a feature that follows views by key gets the view; the rest (the sky's box, ADR 0112) the camera.
      this.features.fit(camera, this.visibility.of(view));
    };
    this.probes = new BabylonProbes(scene);
    this.renderTextures = new BabylonRenderTextures(scene);
    this.cameras = new BabylonCameras({ scene, renderTextures: this.renderTextures, pixelGrid: () => this.pixelGrid(), sceneLayers: () => this.policy.sceneLayers, tier: () => Graphics.tier });
    this.materials = new BabylonMaterialLibrary(scene, {
      shared: this.graphShared,
      renderTexture: (path) => this.renderTextures.texture(path),
      editorPicking: () => this.policy.drawPolicy === "perObject", // the editor's picking needs per-object instances
      warn: (key, message) => this.warnOnce(key, message),
    });
    this.materials2D = new BabylonMaterials2D({ scene, library: this.materials, warnOnce: (key, message) => this.warnOnce(key, message) });
    this.quads = new BabylonQuadBatches({
      scene,
      materials2D: this.materials2D,
      texture: (path, onReady) => this.materials.texture(path, "color", () => onReady()),
      sortSettings: () => this.settings.render,
      unknownLayer: (l) => this.warnOnce(`layer|${l}`, unknownLayerMessage(l)),
    });
    this.lights2D = new BabylonLights2D({
      scene,
      texture: (path) => this.materials.texture(path),
      textureSize: (path) => this.textureSize(path),
    });
    this.decals = new BabylonDecals({ scene, materials: this.materials, warnOnce: (key, message) => this.warnOnce(key, message) });
    this.dynamicMeshes = new BabylonDynamicMeshes({ scene, materials: this.materials, warnOnce: (key, message) => this.warnOnce(key, message) });
    this.fog = new FogFeature({ scene, lighting: this.lighting });
    // Order inside a phase is registration order adjusted by the specs' `after` constraints (ADR 0130,
    // 0135, 0140): sprites, tilemaps, then meshes. The `lighting` phase's features (the fog, the Sky
    // plugin's sky) only contribute to the lighting rig, in any order; it resolves after the phase (ADR 0252).
    this.features = new RenderFeatureSet(
      [
        eagerFeature(FOG_SPEC, this.fog),
        eagerFeature(PROBES_SPEC, new ProbesFeature(this.probes, { reflecting: () => this.reflecting })),
        // ADR 0785 §1: planar reflection probes' mirrored views, loaded once the World has one.
        lazyFeature(PLANAR_SPEC, async (cancelled) => {
          const { PlanarReflectionsFeature } = await import("./planarReflections");
          return cancelled() ? null : new PlanarReflectionsFeature(scene);
        }),
        eagerFeature(POST_FEATURES_SPEC, new BabylonPostFeatures({ scene, materials: this.materials, warnOnce: (key, message) => this.warnOnce(key, message) })), // ADR 0785 §4
      ],
      plugged,
      this.featureHost(), // the core services plugin features are built from (ADR 0135, 0154)
    );
    this.visibility = new ViewVisibility({
      engine,
      scene,
      frame: this.frame,
      probes: this.probes,
      features: this.features,
      policy: () => this.policy,
      refillCasters: () => this.fillCasters(), // ADR 0276 `casters`, after `prepareViews`
    });

    // A shared thumbnail engine is never hooked (no async pipelines, no effect clock): thumbnails have no readiness.
    this.readiness = thumbnail
      ? null
      : new PipelineReadiness(engine, scene, {
          materials: this.materials,
          // Under the gather an opaque material draws without probe copies (`meshes.ts`): none to warm.
          probeVariants: (base) => (giLightsAnyCamera(scene) && !isBlendedQueue(queueOfMaterial(base)) ? [] : this.probes.warmHits().map((hit) => this.materials.probeCopy(base, hit))),
          levelsApplied: () => ViewVisibility.applies(this.owner),
          describe: (m) => this.features.describe(m),
          lighting: () => this.lightingReadiness(),
          recorder: () => (this.owner ? _warmRecorder(this.owner) : null), // ADR 0616 §3: misses go under its World's scene
          listed: this.listed,
          // The project, the kind of World (an editor view draws gizmos and overlays a game never does) and the scene.
          sceneKey: () => (this.owner ? `${settings.name}|${this.owner.kind}|${_sceneShown(this.owner) ?? ""}` : null),
        });
  }

  // --- Warm-up (ADR 0080) and readiness (ADR 0616) ----------------------------------------------

  /**
   * Draw `meshes` once, hidden, in every pass the frame puts them in, so their pipelines exist before
   * they're shown. Resolves when they've drawn, or at once while no frames are being drawn (a World's
   * first scene, loaded before the engine starts): they're drawn over the first frames instead.
   * `onProgress` gets its units done and in all (ADR 0616's shaders phase).
   */
  warmUp(set: WarmContent, onProgress?: (done: number, total: number) => void): Promise<void> {
    // Each feature builds its own warm items (ADR 0130); a lazy one that hasn't loaded is loaded first (ADR 0154).
    const { items, later } = this.features.warm(set, () => !this.disposed);
    this.warmsPlanar ||= !!set.planar; // ADR 0785 §1.3: its receivers' variant, while the warm-up draws
    return this.readiness?.warm([...set.meshes, ...items], later, onProgress) ?? Promise.resolve(); // a thumbnail renderer draws nothing hidden
  }

  /** ADR 0616 §1: after a load's swap, ready once the warm-up, lighting and a clean frame are done (`RenderSurface.loadReadiness`). */
  loadReadiness(world: World, report: ReadinessReport, deadlineAt: number): Promise<void> {
    return this.readiness?.ready({ what: `World "${world.name}"'s scene load`, deadlineAt, report, lighting: true, hidden: () => world._surfaceHidden }) ?? Promise.resolve();
  }

  /** ADR 0616/0615: after activation's `start()` calls, warm what they made and wait for a clean frame (`RenderSurface.activationReadiness`). */
  activationReadiness(world: World, deadlineAt: number): Promise<void> {
    const readiness = this.readiness;
    if (!readiness || this.disposed) return Promise.resolve();
    const content = liveWarmContent(world);
    const { items, later } = this.features.warm(content, () => !this.disposed);
    this.warmsPlanar ||= !!content.planar;
    void readiness.warmUnwarmed([...content.meshes, ...items], later);
    return readiness.ready({ what: `World "${world.name}"'s activation`, deadlineAt, lighting: false, hidden: () => world._surfaceHidden });
  }

  /**
   * ADR 0821 (gap 17): after a quality tier changed, resolves once its shaders and pipelines are made and a frame drew
   * clean (`RenderSurface.settingsReadiness`). Until then the canvas keeps the picture it shows.
   */
  settingsReadiness(world: World, deadlineAt: number): Promise<void> | null {
    const run = this.readiness?.settingsReadiness(`World "${world.name}"'s graphics quality change`, deadlineAt);
    if (!run) return null;
    this.settling++;
    return run.then(() => {
      this.settling--;
    });
  }

  /**
   * `RenderSurface.reserveObjects` (ADR 0827, task B15): a loader's count of the objects it is about to make, reserved in
   * the core's tables now. Without a core host (every `Graphics.renderCore` switch off, or its module still loading)
   * nothing: `count` is not called, so the load counts nothing, and the module is not loaded for it.
   */
  reserveObjects<T>(count: (source: T) => { readonly drawables?: number; readonly meshes?: number; readonly submeshes?: number; readonly materials?: number }, source: T): void {
    const host = this.core;
    if (!host) return;
    const counts = count(source);
    if (counts.drawables) host.reserve(TABLE_DRAWABLE, counts.drawables);
    if (counts.meshes) host.reserve(TABLE_MESH, counts.meshes);
    if (counts.submeshes) host.reserve(TABLE_SUBMESH, counts.submeshes);
    if (counts.materials) host.reserve(TABLE_MATERIAL, counts.materials);
  }

  /** ADR 0616's lighting phase, as of the last sync: probe captures and readbacks, the environment map, the features' settling. */
  private lightingReadiness(): LightingReadiness {
    const p = this.probes.readiness();
    const waiting: string[] = [];
    let done = Math.min(p.captured, p.probes);
    const total = p.probes + p.readingBack + 4;
    if (p.captured < p.probes) waiting.push(`${p.probes - p.captured} reflection probe capture(s)`);
    if (p.readingBack) waiting.push(`${p.readingBack} probe diffuse light readback(s)`);
    if (this.lighting.settled()) done++;
    else waiting.push(`the environment map "${this.lighting.state().environment}"`);
    if (this.features.settled()) done++;
    else waiting.push("render features to settle (a sky's bake and its diffuse light)");
    // ADR 0821: surfaces compile dynamic GI and the many-lights pass in from the first frame and read black until
    // each has an output (their kernels compile first), so the load waits for those as it does for a probe's capture.
    const gi = giOutputsPending(this.scene), many = manyLightsOutputsPending(this.scene);
    if (!gi) done++;
    else waiting.push(`dynamic GI's first output for ${gi} camera(s)`);
    if (!many) done++;
    else waiting.push(`the many-lights pass's first output for ${many} camera(s)`);
    return { done, total, captured: this.probes.state(0).captured, waitingOn: waiting.join(", ") };
  }

  /** Editor play mode: log shader variants compiled after loading, naming their node and prefab (ADR 0080, 0154 `describe`). */
  setVariantReport(on: boolean): void {
    this.readiness?.setVariantReport(on);
  }

  // --- Editor (ADR 0022; stage 8) ---------------------------------------------------------------

  /** The editor helpers (the editor viewport's Babylon adapter, ADR 0128), or null while they load (the first call starts loading them). */
  editorTools(): BabylonEditorViewport | null {
    if (!this.disposed) void this.loadEditorTools();
    return this.tools;
  }

  /** Load the editor helpers (once); resolves with them, or null if they couldn't load or the renderer was disposed. */
  loadEditorTools(): Promise<BabylonEditorViewport | null> {
    this.toolsLoading ??= import("./editorViewport")
      .then((m) => {
        if (this.disposed) return null;
        // Manual rendering: the frame graph draws it (frameGraph.ts), straight onto the canvas.
        const layer = new UtilityLayerRenderer(this.scene, true, true);
        layer.utilityLayerScene._useCurrentFrameBuffer = true;
        this.overlayLayer = layer;
        this.frame.overlay = layer;
        this.tools = new m.BabylonEditorViewport(this.editorContext(layer));
        // The editor picks from here on: the render core keeps each mesh's positions for it (task C8b).
        keepMeshesForPicking(this.scene);
        return this.tools;
      })
      .catch((err) => {
        console.error("[myco] the Babylon editor helpers couldn't load:", err);
        this.toolsLoading = null; // try again on the next call, and stop counting as loading (sprite batching)
        return null;
      });
    return this.toolsLoading;
  }

  /** What the editor helpers read (editorContext.ts). */
  private editorContext(overlay: UtilityLayerRenderer): BabylonEditorContext & CorePickingContext {
    const self = this;
    return {
      scene: this.scene,
      overlay,
      canvasSize: () => this.canvasSize(),
      settings: this.settings,
      get editor() {
        return self.policy.sceneView;
      },
      world: () => this.owner,
      viewCameras: () => (this.owner ? this.cameras.viewCameras(this.owner) : []),
      babylonCamera: (c) => this.cameras.babylon(c),
      drawn: () => this.drawn(),
      // Picking asks the render core while this renderer holds the page's host and runs its frames (B10); null
      // otherwise. A host kept idle with every switch off (an engine that shares its device, `frameCore`) holds the
      // rows of its last frame: a node moved since would be picked where it was.
      core: () => (this.coreWanted() ? (this.core ?? null) : null),
      renderer: {
        setClearColor: (color) => this.setClearColor(color),
        ui: () => this.uiState(),
        bakeReflectionProbe: (probe) => this.bakeReflectionProbe(probe),
        lightDirection: (l) => this.lighting.lightDirection(l),
      },
    };
  }

  /** ADR 0129: change some render policy settings (the editor's viewport handle, through the surface). */
  setPolicy(change: Partial<RenderPolicy>): void {
    this.policy = { ...this.policy, ...change }; // the UI reads `interactive()` at its next sync
    this.probes.followEnvironment = this.policy.sceneView; // an edited sky shows in the scene view's probes
  }

  /**
   * The camera preview inset the editor measured (ADR 0240: fractions of the canvas, from its top-left),
   * or null when there's none to draw (no preview, or its camera is gone, disabled or not synced yet).
   */
  private previewRect(): PreviewInset | null {
    const p = this.policy.cameraPreview;
    return p && p.camera.node.isValid && p.camera.isActiveAndEnabled && this.cameras.has(p.camera) ? p.inset : null;
  }

  /** The frame plan's preview input (ADR 0129): the inset from the bottom-left, its aspect ratio, and whether its overlay layer is set. */
  private previewInput(): { camera: Camera; rect: { x: number; y: number; width: number; height: number }; aspect: number; ui: boolean } | null {
    const r = this.previewRect();
    if (!r) return null;
    const y = Math.min(1, Math.max(0, 1 - r.top - r.height));
    return { camera: this.policy.cameraPreview!.camera, rect: { x: r.x, y, width: r.width, height: r.height }, aspect: r.aspect, ui: this.frame.previewUI !== null };
  }

  /** Sets the editor background (editor Worlds) and clear colour. */
  setClearColor(color: string | number): void {
    this.clearColor = clearColorOf(color);
  }

  /** The drawing buffer follows the canvas's CSS size times `pixelRatio`. */
  resize(pixelRatio: number): void {
    this.pixelRatio = pixelRatio;
    this.engine.setHardwareScalingLevel(1 / Math.max(0.01, pixelRatio));
    this.engine.resize();
  }

  /** The surface's device-pixel grid (ADR 0154), which features (the UI) read: the same answer the camera's maths reads. */
  setPixelGrid(source: () => PixelGrid): void {
    this.gridSource = source;
  }

  /** The canvas's CSS size: the surface's cached one (no layout read), else (a thumbnail renderer's) the canvas's own. */
  private canvasSize(): { readonly width: number; readonly height: number } {
    if (this.gridSource) return this.gridSource();
    const canvas = this.engine.getRenderingCanvas();
    return { width: canvas?.clientWidth ?? 0, height: canvas?.clientHeight ?? 0 };
  }

  /** The view's device-pixel grid: the surface's, else (a thumbnail renderer's) the canvas's size, or the reference resolution, at the pixel ratio `resize` applied. */
  private pixelGrid(): PixelGrid {
    if (this.gridSource) return this.gridSource();
    const canvas = this.engine.getRenderingCanvas();
    return { width: canvas?.clientWidth || this.settings.display.width, height: canvas?.clientHeight || this.settings.display.height, pixelRatio: this.pixelRatio };
  }

  // --- Textures ---------------------------------------------------------------------------------

  /** A loaded texture asset's authored size in pixels (ADR 0119), or null while it isn't loaded. */
  textureSize(path: string): readonly [number, number] | null {
    const t = this.materials.loadedTexture(path);
    return t ? authoredTextureSize(path, t) : null;
  }

  /** Load textures ahead of time so sprites don't pop in. */
  async preloadTextures(paths: string[], onProgress?: (p: number) => void): Promise<void> {
    let done = 0;
    await Promise.all(
      paths.map((p) =>
        this.materials
          .loadTexture(p)
          .catch((err) => console.error(`[myco] failed to load texture "${p}":`, err))
          .finally(() => onProgress?.(++done / paths.length)),
      ),
    );
  }

  // --- Frame ------------------------------------------------------------------------------------

  /** Step 8: mirror the World's cameras, meshes and sprites into Babylon. */
  sync(world: World): void {
    this.claim(world);
    this.frameBegan = performance.now(); // ADR 0780 §3.3: the renderer's frame work starts with its sync
    const ctx = this.syncCtx;
    ctx.ready = false;
    // The main view before the content phase too: the terrain chooses its patches and grows its details from it there,
    // and without it drew only its coarsest patch and no details outside the editor (whose view is set otherwise).
    const parts = this.syncParts; // ADR 0821, gap 20: which part of a long sync took the time
    parts.begin();
    this.resolveView(world, ctx);
    // ADR 0786 §3.2: the frame's render origin, from the main view's camera, before anything is gathered; on a rebase the
    // cameras are placed again in the new render space.
    if (this.beginRenderSpace(world, ctx)) this.resolveView(world, ctx);
    parts.lap("cameras");
    this.reflecting = 0; // the mesh feature counts this frame's meshes drawn with a probe as it syncs
    // 2D lights first (ADR 0399): a new layout of layer batches refreshes the 2D materials (ADR 0418) before the content draws.
    this.lights2D.enabled = this.policy.lighting2D !== false;
    this.lights2D.sync(world, LIGHTS_2D_QUALITY[Graphics.tier.lights2D] ?? LIGHTS_2D_QUALITY.high);
    parts.lap("2D lights");
    for (const phase of SYNC_PHASES) {
      this.features.syncPhase(phase, world, ctx, parts);
      this.afterPhase(phase, world, ctx);
      parts.lap(AFTER_PHASE[phase]);
    }
    this.tools?.sync(world);
    parts.lap("editor tools");
  }

  /**
   * Starts the World's render space for this frame from the main view's camera (world space, doubles; ADR 0786 §3.2):
   * the origin stays, or rebases to the 1,024 m grid point nearest the camera. True on a rebase frame.
   */
  private beginRenderSpace(world: World, ctx: FeatureSyncContext): boolean {
    const space = renderSpace(world);
    const node = ctx.view?.node;
    if (!node?.transform) {
      const f = space.frame;
      return space.begin(f.x, f.y, f.z);
    }
    const e = node.entity, m = world.worldMatrix64(e), o = e * 16;
    return space.begin(m[o + 12]!, m[o + 13]!, m[o + 14]!);
  }

  /** What reflection probes capture: the scene's meshes minus editor-only ones. */
  private probeMeshes(): AbstractMesh[] {
    return this.scene.meshes.filter((m) => (m.layerMask & EDITOR_LAYER_MASK) === 0);
  }

  /** Place the Babylon cameras and set the frame's main view (the first canvas camera) in `ctx`. */
  private resolveView(world: World, ctx: FeatureSyncContext): void {
    this.cameras.syncAll(world);
    const view = this.cameras.viewCameras(world)[0] ?? null;
    ctx.view = view;
    ctx.viewCamera = view ? this.cameras.babylon(view) : null;
  }

  /**
   * The frame's shadow casters (ADR 0276: only the meshes feature casts; lines and trails with castShadows, ADR 0396,
   * whose meshes the host owns), refilled in place: no list grown anew each frame (`refill.ts`, CPU pass 3).
   */
  private fillCasters(): void {
    const casters = this.casters;
    casters.begin();
    this.features.casters(casters);
    this.dynamicMeshes.casters(casters);
    casters.end();
  }

  /** The renderer's own steps between feature phases (ADR 0130 `SYNC_PHASES`). */
  private afterPhase(phase: SyncPhase, world: World, ctx: FeatureSyncContext): void {
    if (phase === "content") {
      this.resolveView(world, ctx);
      this.fillCasters();
    } else if (phase === "effects") {
      ctx.ready = this.contentLoaded = !this.materials.loading() && this.features.loaded();
      // ADR 0696: a mesh no feature put on its node's layer is on Default. A mesh's mask is looked at once, when it's new.
      this.layered.sweep();
    } else if (phase === "lighting") {
      this.lighting.sync(world, ctx.viewCamera, ctx.view?.far ?? 1000); // ADR 0252: what the phase contributed, resolved at once
      // Probes capture next: not before the sky or environment map that lights what they capture has loaded.
      ctx.ready = ctx.ready && this.lighting.settled() && this.features.settled();
    } else if (phase === "capture") {
      // Probes capture after the scene loads, after its warm-up: warm their material copies once they exist (ADR 0080).
      this.readiness?.probesCaptured(this.probes.textures().length);
    }
  }

  /** @internal The editor: the UI core (layout and routing) a loaded feature runs (ADR 0154 `uiCore`), or null. */
  uiState(): UIViewportQueries<Component, Component> | null {
    return this.features.uiCore();
  }

  /** ADR 0276: what every loaded feature drew now, quad batches resolved to the meshes that draw them (featureSet.ts). */
  private drawn(): Iterable<EditorDrawn> {
    return this.features.drawn((b) => this.quads.meshOf(b));
  }

  /** The core services plugin render features are built from (ADR 0135, 0154): nothing here is one feature's. */
  private featureHost(): BabylonFeatureHost {
    const probes = this.probes;
    return {
      scene: this.scene,
      lighting: this.lighting,
      materials: this.materials,
      materials2D: this.materials2D,
      probes: {
        get any() {
          return probes.any;
        },
        get version() {
          return probes.version;
        },
        lookup: (x, y, z) => probes.lookup(x, y, z),
        reflected: (count) => void (this.reflecting += count),
      },
      settings: this.settings,
      policy: () => this.policy,
      world: () => this.owner,
      viewCamera: () => (this.owner ? (this.cameras.viewCameras(this.owner)[0] ?? null) : null),
      previewRect: () => this.previewRect(),
      exposure: () => {
        const view = this.owner ? (this.cameras.viewCameras(this.owner)[0] ?? null) : null;
        const camera = view ? this.cameras.babylon(view) : null;
        return camera ? this.frame.exposureScale(camera) : null;
      },
      pixelGrid: () => this.pixelGrid(),
      setScreenLayer: (draw) => (this.frame.ui = draw),
      setPreviewLayer: (draw) => (this.frame.previewUI = draw),
      quads: this.quads,
      decals: this.decals,
      dynamicMeshes: this.dynamicMeshes,
      warnOnce: (key, message) => this.warnOnce(key, message),
      warm: (items) => void this.readiness?.warmUnwarmed(items),
    };
  }

  render(world: World): void {
    this.claim(world);
    this.graphShared.time = world.time.time;
    this.graphShared.resolution = [this.engine.getRenderWidth(), this.engine.getRenderHeight()];
    const engine = this.engine;
    // Babylon resets its draw-call counter only while scene instrumentation is on: start each frame's count here.
    engine._drawCalls?.fetchNewFrame();
    // ADR 0821 (gap 17): while a quality change gets ready behind a held World, its frames are drawn off the canvas,
    // which shows the last whole picture of the old tier (Unreal blocks while it applies one). So is the first frame
    // under the new tier, before anybody could ask to wait: its draws are skipped while their pipelines compile.
    // A game's views only, and only where the player can choose a tier: the picture costs a texture copy a frame.
    if (this.cover === undefined && !this.policy.sceneView && Graphics.tiers.length > 1) this.cover = canvasCover(engine);
    const cover = this.cover ?? null;
    const covered = !!cover && cover.cover(this.settling > 0 || (this.readiness?.tierChanging ?? false), engine.getRenderWidth(true), engine.getRenderHeight(true));
    engine.beginFrame();
    this.draws.beginFrame();
    this.marks.render = performance.now();
    // ADR 0129: the frame plan decides the views; this only maps them to Babylon cameras and passes.
    const cc = this.clearColor;
    const skyFog = this.fog.skyFog();
    const plan = planFrame({
      cameras: this.cameras.frameCameras(world),
      clearColor: [cc.r, cc.g, cc.b],
      skyFog: skyFog ? { color: [skyFog.color.r, skyFog.color.g, skyFog.color.b], amount: skyFog.amount } : null,
      tier: Graphics.tier,
      sceneView: this.policy.sceneView,
      overlay: !!this.tools,
      preview: this.previewInput(),
    });
    this.lastPlan = plan;
    const views: CameraView[] = [];
    const planned: PlannedView[] = [];
    let previewShown = false, composedCameras = 0;
    // ADR 0780 §2.3: dynamic resolution's scale for this frame (the frame applies it only where a camera's plan is dynamic,
    // within that camera's max), and the project's mip bias offset (§1.2).
    const scale = this.resolution.scale;
    this.frame.textureMipBias = this.settings.graphics?.textureMipBias ?? 0;
    for (const v of plan) {
      const view = this.cameras.view(v);
      if (!view) continue;
      view.upscaleScale = scale;
      views.push(view);
      planned.push(v);
      if (v.output.kind === "preview") previewShown = true;
      if (v.output.kind === "canvas" && view.effects) composedCameras++;
    }
    const first = plan[0]?.output.kind === "canvas" ? views[0] : undefined;
    this.lastPost = first ? { composed: !!first.effects, toneMapping: first.toneMapping, effects: first.effects, composedCameras } : null;
    // ADR 0685: the scene view's camera moves under the user's hand: its TAA history resets on each navigation step.
    if (first && this.policy.sceneView) first.resetHistoryOnMove = true;
    // ADR 0674: the scene view's transparent overdraw view, on its own camera only (game views, the camera preview
    // inset and probe captures draw as they always do), without its effects: the finish pass shows the count.
    const overdraw = this.policy.sceneView && this.policy.debugView === "overdraw" && first ? first : null;
    if (overdraw) {
      views[0] = { ...overdraw, effects: null, planned: undefined, overdraw: true };
      // The grid and axes are Babylon line meshes, which can't write the view's encoding: left out (the next frame's view resets it).
      overdraw.camera.layerMask &= ~EDITOR_LAYER_MASK;
    }
    setOverdrawView(this.scene, overdraw?.camera ?? null);
    // ADR 0781 §5: the scene view's cluster debug views, on its own camera, composited after the frame (the id pass).
    const clusterView = this.policy.sceneView && first ? clusterIdView(this.policy.debugView) : null;
    const clusterDebug = clusterView ? (this.clusterDebug ??= ClusterDebugView.of(this.scene)) : this.clusterDebug;
    clusterDebug?.want(clusterView ? first!.camera : null);
    // ADR 0784 §8, §11: the global distance field (WebGPU, GI on, or a field view shown); its counters only while read.
    const fieldView = this.policy.sceneView && first && fieldDebugMode(this.policy.debugView) !== null ? this.policy.debugView : "none";
    distanceFieldFrame(this.scene, world, fieldView, engine.frameId - this.diagnosticsFrame < 60);
    giWorldFrame(this.scene, world, engine.frameId - this.diagnosticsFrame < 60); // ADR 0784 §4: GI over the field
    const fieldDebug = fieldView !== "none" ? (this.fieldDebug ??= GiDebugView.of(this.scene)) : null;
    // ADR 0782 (T18): the virtual shadow maps' debug views, on the scene view's camera, drawn over it after the frame.
    const vsmView = this.policy.sceneView && first && virtualShadowDebugMode(this.policy.debugView) !== null ? this.policy.debugView : "none";
    const vsmDebug = vsmView !== "none" ? (this.vsmDebug ??= VirtualShadowDebugView.of(this.scene)) : null;
    // ADR 0783 (T24): the many-lights pass's debug image or reference mode, on the scene view's camera; the image is
    // drawn over it after the frame.
    const lightsMode = this.policy.sceneView && first ? manyLightsDebugMode(this.policy.debugView) : null;
    // ADR 0783 §11: the night-city bench's route turns reference mode on for the game's camera (`manyLightsBench.ts`).
    const lightsReference = this.policy.sceneView ? !!first && this.policy.debugView === "lightsReference" : !!first && benchLightsReference();
    setManyLightsDebug(this.scene, first?.camera ?? null, lightsMode, lightsReference);
    const lightsDebug = lightsMode !== null ? (this.lightsDebug ??= ManyLightsDebugView.of(this.scene)) : null;
    // ADR 0784 §11 (T42): dynamic GI's debug image or reference mode, on the scene view's camera; drawn over it after the frame.
    const giMode = this.policy.sceneView && first ? giDebugMode(this.policy.debugView) : null;
    const giReference = !!(this.policy.sceneView && first) && this.policy.debugView === "giReference";
    setGiDebug(this.scene, first?.camera ?? null, giMode, giReference);
    const giDebug = giMode !== null ? (this.giDebug ??= GiViewDebug.of(this.scene)) : null;
    // ADR 0785 (T25): planar reflections' debug views, on the scene view's camera; drawn over it after the frame.
    const planarDebug = this.policy.sceneView && first && isPlanarDebugView(this.policy.debugView) ? (this.planarDebug ??= PlanarDebugView.of(this.scene)) : null;
    this.cameraPreviewDrawn = previewShown && this.frame.ready;
    this.features.beforeFrame(); // the sky's bake: before the frame graph runs, like probe captures
    // Before the core's frame: the core's cascades do the cascaded map's frame ahead with them (task P7b, ruling R50).
    // Before the views are listed too: with `Graphics.renderCore.extraction` on, the core's frame runs while they are.
    this.frame.shadowsReadElsewhere = this.probes.capturing;
    this.frameViews = views.length;
    this.frame.drawUndrawnShadows = this.readiness?.warming ?? false; // set again as the frame draws (`beforeFrame` may start the warm-up)
    // ADR 0542 §3: each view's (and probe capture's) drawables from its visibility result, before anything draws.
    const probeList = this.visibility.apply(world, planned, views);
    this.coreFrame(world); // ADR 0829: nothing unless a switch of `Graphics.renderCore` is on
    if (views.length) this.probes.capture(views[0].camera, probeList); // before the frame graph runs
    const readiness = this.readiness;
    readiness?.beforeFrame(views[0]?.camera ?? null, this.casters.items);
    let held = false;
    this.marks.passes = performance.now();
    if (views.length) {
      const draw = (): boolean => {
        this.frame.volumetricSun = this.lighting.volumetricSun; // ADR 0675
        this.frame.contactShadows = this.lighting.contactShadows; // ADR 0688
        // ADR 0691 §2, ADR 0699: the subsurface targets while the scene has skin; its blur while skin drew last frame.
        this.frame.subsurface = subsurfaceFrame(this.scene, Graphics.tier.subsurface, readiness?.warming ?? false);
        // ADR 0691 §3: hair's depth prepass while hair drew last frame (or the warm-up draws a scene with hair).
        this.frame.hairPrepass = hairPrepassFrame(this.scene, Graphics.tier.hairQuality, readiness?.warming ?? false);
        this.frame.drawUndrawnShadows = readiness?.warming ?? false; // ADR 0699
        // ADR 0785 §1.3, ADR 0698: the planar receivers' variant while the warm-up draws content with a planar probe.
        const planarWarm = this.warmsPlanar && (readiness?.warming ?? false);
        warmPlanarReceivers(this.scene, planarWarm);
        if (planarWarm) readiness?.planarReceiversRun();
        this.frame.render(views, this.lighting.shadows(), this.casters.items, Graphics.tier.antialias === "msaa" ? 4 : 1, this.lights2D);
        readiness?.meshPasses(this.frame.meshPasses); // ADR 0816 §6: other passes or targets for meshes: warmed again
        return this.frame.ready;
      };
      // A World's first frames (ADR 0120): held on the clear colour while a draw is missing or content loads.
      // A layout change rebuilds the graph instead of running it: that frame keeps the last image (`shown`) and doesn't count.
      // ADR 0818: before the first drawn frame the graph waits for the lazy features the World's content needs.
      held = readiness ? readiness.drawFrame(this.frame.ready, draw, () => this.contentLoaded && !this.features.holdingFirstFrame(), () => this.features.loading()) : (draw(), false);
      if (held) engine.restoreDefaultFramebuffer();
      else if (clusterView && clusterDebug && this.frame.ready && plan[0]!.output.kind === "canvas") clusterDebug.draw(first!.camera, plan[0]!.output.rect, clusterView);
      else if (fieldDebug && this.frame.ready && plan[0]!.output.kind === "canvas") fieldDebug.draw(first!.camera, plan[0]!.output.rect, fieldView);
      else if (vsmDebug && this.frame.ready && plan[0]!.output.kind === "canvas") vsmDebug.draw(first!.camera, plan[0]!.output.rect, vsmView);
      else if (lightsDebug && this.frame.ready && plan[0]!.output.kind === "canvas") lightsDebug.draw(first!.camera, plan[0]!.output.rect, this.policy.debugView);
      else if (giDebug && this.frame.ready && plan[0]!.output.kind === "canvas") giDebug.draw(first!.camera, plan[0]!.output.rect, this.policy.debugView);
      else if (planarDebug && this.frame.ready && plan[0]!.output.kind === "canvas") planarDebug.draw(first!.camera, plan[0]!.output.rect, this.policy.debugView);
    }
    this.marks.passed = performance.now();
    // ADR 0821 (gap 13): a frame of a graph rebuild leaves the canvas alone, so it keeps the image it shows (Unreal
    // blocks for a layout change; the picture stays). Nothing else draws to the canvas in such a frame.
    const width = engine.getRenderWidth(true);
    const height = engine.getRenderHeight(true);
    if (covered) {
      // Gap 17: nothing of this frame reached the canvas. It shows the kept picture, at the size it has now.
      cover!.show();
      this.shown.drew(width, height);
    } else if (views.length && this.frame.ready && !held) {
      this.shown.drew(width, height);
      cover?.keep();
    } else if (!views.length || held || !this.shown.keep(width, height, performance.now())) {
      engine.clear(this.clearColor, true, true, true);
      this.shown.cleared();
    }
    engine.endFrame();
    if (views.length && this.frame.ready) readiness?.afterFrame();
    if (!this.policy.sceneView) this.writeFrameStats(views.length > 0 && this.frame.ready && !held);
  }

  /**
   * ADR 0780 §3.3: `Graphics.frameStats` from the frame just submitted. The game's frames only: the editor's scene view
   * and thumbnails (which never draw through `render`) leave it alone. Dynamic resolution takes the timings of frames
   * that drew (`drew`: not a held first frame, a graph build or a frame without cameras). Allocates nothing.
   */
  private writeFrameStats(drew: boolean): void {
    const engine = this.engine;
    const now = performance.now();
    const began = this.frameBegan >= 0 ? this.frameBegan : now;
    if (!this.gpuTime) {
      this.gpuTime = new GpuPassTimer();
      this.gpuTime.attach(engine as unknown as TimedEngine);
    }
    this.gpuTime.endFrame(); // after the frame's last submit: its passes' timestamps resolve and read back
    const s = Graphics._frameStats;
    const cpuMs = now - began;
    const frameMs = this.lastFrameBegan >= 0 ? began - this.lastFrameBegan : 0;
    const gpuMs = this.gpuTime.ms;
    // ADR 0780 §2.3: dynamic resolution, from this frame's timings, gives the next frame's scale; automatic quality
    // (ADR 0322) steps tiers only once it sits at its floor.
    const resolution = this.resolution;
    if (drew) resolution.frame(this.frame.dynamicMaxScale, Graphics.tier.dynamicResolutionMin, tierFrameRate(Graphics.tier, this.settings.graphics), gpuMs, cpuMs, frameMs);
    Graphics._resolution = resolution;
    // GPU timing costs a read-back a frame: it runs only while someone reads the GPU time (the Stats view, a benchmark)
    // or dynamic resolution steers by it.
    if (takeGpuMsRead(s)) this.gpuWantedUntil = now + GPU_TIMING_LINGER_MS;
    this.gpuTime.active = now < this.gpuWantedUntil || resolution.active;
    s.cpuMs = cpuMs;
    s.gpuMs = gpuMs;
    s.passMs = this.gpuTime.passMs; // ADR 0825: each pass's share of it
    s.frameMs = frameMs;
    // Gap 20: where the frame's time went, and what it had to make.
    const m = this.marks;
    s.syncMs = Math.max(0, m.render - began);
    s.syncParts = s.syncMs >= SYNC_PARTS_MS ? this.syncParts.top(3) : "";
    s.prepareMs = Math.max(0, m.passes - m.render);
    s.passesMs = Math.max(0, m.passed - m.passes);
    s.submitMs = Math.max(0, now - m.passed);
    s.drawListsMs = this.visibility.takeListsMs() + takeVirtualShadowFeedMs(this.scene) + this.coreMs; // ADR 0830; the core's frame with `Graphics.renderCore` on (0 off)
    this.coreMs = 0;
    s.coreSeamMs = takeCoreSeamMs(engine); // ADR 0831: the core's seams in the frame graph (0 with no seam, and with `Graphics.renderCore` off)
    const made = this.readiness?.made;
    s.shadersMade = made ? made.shaders - m.shaders : 0;
    s.pipelinesMade = made ? made.pipelines - m.pipelines : 0;
    if (made) [m.shaders, m.pipelines] = [made.shaders, made.pipelines];
    s.drawCalls = engine._drawCalls?.current ?? 0;
    s.triangles = this.draws.frameTriangles;
    // ADR 0780: the first camera's internal and output sizes when it upscales; else the drawing buffer's, both.
    const v = this.frame.upscaledViewport;
    s.internalWidth = v ? v.width : engine.getRenderWidth();
    s.internalHeight = v ? v.height : engine.getRenderHeight();
    s.outputWidth = v ? v.outputWidth : engine.getRenderWidth();
    s.outputHeight = v ? v.outputHeight : engine.getRenderHeight();
    s.scale = v ? v.scale : 1;
    s.backend = engine.isWebGPU ? "webgpu" : (engine as unknown as { _gl?: unknown })._gl ? "webgl2" : "none";
    // ADR 0788: the cluster counters from the readback `RenderStats` reads (zeros where clusters never drew); 0 while the
    // switch is off, as the totals stop being gathered then and would hold the last frame that drew clusters.
    const clusters = clusterStatsOf(this.scene), on = Graphics.clusters;
    s.clusterInstances = on ? clusters.visibleInstances : 0;
    s.clusters = on ? clusters.visibleClusters : 0;
    s.clusterTriangles = on ? clusters.triangles : 0;
    // ADR 0783 §10–11: the many-lights counters (zeros where no view ran the pass); the lighting's energy is measured
    // only while someone reads it, as GPU time is.
    writeLightStats(s, manyLightsCounters(this.scene));
    // ADR 0827: what the render core answers, for a frame it planned: `host.settings.frame` is the frame number the core's
    // last plan was made for, and it is this World's frame number when the core drew this frame (a host kept idle, or one that
    // has not run since, holds an older number). The core's summary says a refused frame; `drawListsMs` stays as the page
    // measured it above (`coreMs`, the whole core frame, is in it and overlaps the core's own `stageUs`: not added twice).
    // While Babylon draws passes of the frame too, the frame's draws, triangles, pipelines and GPU time are Babylon's
    // plus the core's (the core counts only what it draws itself), and the pass times stay Babylon's record.
    const core = this.core, world = this.owner;
    if (drew && core && world && this.coreWanted() && core.settings.frame === world.time.frameCount) {
      const lists = s.drawListsMs, calls = s.drawCalls, triangles = s.triangles, pipelines = s.pipelinesMade, passMs = s.passMs;
      s.gpuMs = 0;
      core.frameStats(s);
      s.drawListsMs = lists;
      s.drawCalls += calls;
      s.triangles += triangles;
      s.pipelinesMade += pipelines;
      s.gpuMs += gpuMs; // NaN while the page's GPU timing is off, as with the core off
      s.passMs = passMs;
    }
    if (takeLightEnergyRead(s)) this.energyWantedUntil = now + GPU_TIMING_LINGER_MS;
    setManyLightsEnergy(this.scene, now < this.energyWantedUntil);
    this.lastFrameBegan = began;
    this.frameBegan = -1;
  }

  /** Editor (ADR 0110): a probe's current capture as a prefiltered `.env` file. */
  bakeReflectionProbe(probe: ReflectionProbe): Promise<ArrayBuffer> {
    return this.probes.bake(probe);
  }

  /** A destroyed Component's drawing goes (ADR 0130: to the feature that owns it). */
  release(c: Component): void {
    if (c instanceof Camera) return this.cameras.release(c);
    if (c instanceof Light) return this.lighting.release(c);
    this.features.release(c);
  }

  releaseWorld(): void {
    this.owner = null;
    this.lastPlan = [];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.core?.dispose();
    this.core = null;
    this.dropCascades?.();
    this.dropCascades = null;
    if (Graphics._resolution === this.resolution) Graphics._resolution = null;
    this.readiness?.dispose();
    this.listed?.dispose();
    this.cover?.dispose();
    this.clusterDebug?.dispose();
    this.fieldDebug?.dispose();
    this.giDebug?.dispose();
    this.planarDebug?.dispose();
    this.vsmDebug?.dispose();
    this.lightsDebug?.dispose();
    this.tools?.dispose();
    this.frame.overlay = null;
    this.overlayLayer?.dispose();
    this.features.dispose(); // reverse registration order (ADR 0130)
    this.lighting.dispose(); // after the features that contributed to it (the sky owns its bake)
    this.quads.dispose(); // after the features that drew with them
    this.materials2D.dispose(); // after everything that drew with them
    this.lights2D.dispose();
    this.decals.dispose();
    this.dynamicMeshes.dispose();
    this.frame.ui = null;
    this.frame.previewUI = null;
    this.materials.dispose();
    this.renderTextures.dispose();
    this.frame.dispose();
    this.layered.dispose();
    this.scene.dispose();
    if (!this.thumbnail) this.engine.dispose(); // a thumbnail's engine is the thumbnail renderer's
  }

  private claim(world: World): void {
    if (!this.owner) setSceneRenderSpace(this.scene, renderSpace(world)); // ADR 0786 §3.2
    this.owner ??= world;
    if (this.owner !== world) throw new Error(`This render surface draws World "${this.owner.name}"; World "${world.name}" needs its own (ADR 0032).`);
  }

  // --- Thumbnails (ADR 0153) -------------------------------------------------------------------

  /**
   * @internal Asset thumbnails: a renderer that draws a headless World's nodes with the real render
   * features (`plugged`) into a scene of its own on the thumbnail engine, which it doesn't own (disposing
   * it leaves the engine). It has no pipeline readiness (no warm-up, async pipelines or held first
   * frames, ADR 0080, 0120, 0240) and lights with the thumbnails' shared studio room. Only `sync` is used: the
   * thumbnail frames the result and draws the scene with its own camera.
   */
  static forThumbnail(engine: AbstractEngine, settings: ProjectSettings, plugged: readonly PluginFeature[], policy: ThumbnailPolicy): BabylonRenderer {
    return new BabylonRenderer(engine, settings, plugged, policy);
  }

  /**
   * @internal Thumbnails: whether the World's textures and models had all loaded at the last sync, and every
   * feature has settled (ADR 0189: an environment map lights the scene, a sky's first bake does; a lazy
   * feature still loading hasn't).
   */
  contentReady(): boolean {
    return this.contentLoaded && this.lighting.settled() && this.features.settled();
  }

  /** @internal Thumbnails: the main view after the last sync (the first canvas camera, ADR 0129) and its Babylon camera, or null. */
  mainView(): { camera: Camera; babylon: TargetCamera } | null {
    const { view, viewCamera } = this.syncCtx;
    return view && viewCamera ? { camera: view, babylon: viewCamera } : null;
  }

  /**
   * @internal Thumbnails: the Babylon meshes the features drew in the world (ADR 0276: MeshRenderers', sprites'
   * quads under a `perObject` draw policy, tile layers', water's, world canvases'), what a still is framed by.
   */
  contentMeshes(): AbstractMesh[] {
    const out: AbstractMesh[] = [];
    for (const d of this.drawn()) {
      if (d.shape?.kind === "quad") out.push(d.shape.mesh);
      else if (d.shape?.kind === "meshes") out.push(...d.shape.meshes);
    }
    return out;
  }

  /**
   * @internal Thumbnails: what a frame does before drawing a view, for a still drawn with `camera` outside
   * the frame graph (the sky box fits it; the sky bakes). Null while settling, before there's a camera:
   * only the once-a-frame work (a bake the next sync puts in the scene).
   */
  beforeStill(camera: TargetCamera | null): void {
    if (camera) this.frame.beforeView?.(camera);
    this.features.beforeFrame();
  }

  // --- Diagnostics (ADR 0128) ------------------------------------------------------------------

  /** The renderer's state as engine facts (the surface adds the quality tier). */
  diagnostics(): Omit<RenderDiagnostics, "started" | "quality"> {
    const world = this.owner;
    const cameras: RenderDiagnostics["cameras"] = [];
    // The last frame's plan (ADR 0129): what drew, not worked out again.
    if (world) {
      for (const v of this.lastPlan) {
        const kind = v.output.kind;
        if (kind === "preview" && !this.cameraPreviewDrawn) continue;
        cameras.push({ camera: v.camera, target: kind === "texture" ? "texture" : kind });
      }
    }
    const post = this.lastPost;
    const clusters = clusterStatsOf(this.scene);
    this.diagnosticsFrame = this.engine.frameId;
    const field = sceneDistanceField(this.scene)?.counters;
    const vsm = virtualShadowCounters(this.scene); // ADR 0782 §8: the page counters (null without virtual shadows)
    const lights = manyLightsCounters(this.scene); // ADR 0783 §10: the many-lights counters (null where no view ran the pass)
    const lights2D = this.lights2D.state();
    // The 2D lighting rig reports once a World has 2D lights or shadow casters (ADR 0399).
    const features: RenderFeatureDiagnostics = lights2D.lights || lights2D.casters ? { lights2D } : {};
    const out: Omit<RenderDiagnostics, "started" | "quality"> = {
      lighting: this.lighting.state(),
      // Composed only once the frame graph with the composer's passes has built: until then it hasn't drawn.
      post: { composed: !!post?.composed && this.frame.ready, loaded: this.frame.ready, toneMapping: post?.toneMapping ?? "none", effects: post?.effects ?? null, composedCameras: this.frame.ready ? (post?.composedCameras ?? 0) : 0 },
      probes: this.probes.state(this.reflecting),
      renderTextures: this.renderTextures.state(),
      // The draw calls of the frame drawn last (`render` resets Babylon's counter as each frame starts; 0 on NullEngine).
      // Programs: the shader effects the engine has compiled and holds (on WebGPU, each makes its pipelines).
      // ADR 0781 §7: the cluster pipeline's counters, which the scene's cluster draws gather (zeros without them).
      stats: { drawCalls: this.engine._drawCalls?.current ?? 0, triangles: this.draws.triangles, lines: 0, points: 0, geometries: this.scene.geometries.length, textures: this.scene.textures.length, programs: compiledEffects(this.engine), clusterInstances: clusters.visibleInstances, clusters: clusters.visibleClusters, clusterTriangles: clusters.triangles, fieldInstances: field?.instances ?? 0, fieldInstancesWithoutField: field?.instancesWithoutField ?? 0, fieldBricksMerged: field?.bricksMerged ?? 0, fieldBricksPending: field?.bricksPending ?? 0, fieldAtlasBytes: field?.atlasBytes ?? 0, vsmPagesRequested: vsm?.requested ?? 0, vsmPagesResident: vsm?.resident ?? 0, vsmPagesDrawn: vsm?.drawn ?? 0, vsmPagesComposed: vsm?.composed ?? 0, vsmPageFailures: vsm?.failures ?? 0, vsmLodBias: vsm?.lodBias ?? 0, sampledLights: lights?.lights ?? 0, lightGridIndices: lights?.gridIndices ?? 0, lightCappedCells: lights?.cappedCells ?? 0, lightPoolOverflowCells: lights?.poolOverflowCells ?? 0, lightSamples: lights?.samples ?? 0, lightRaysScreenBlocked: lights?.raysScreenBlocked ?? 0, lightRaysScreenClear: lights?.raysScreenClear ?? 0, lightRaysVirtualMap: lights?.raysVirtualMap ?? 0, lightRaysDistanceField: lights?.raysDistanceField ?? 0, lightRaysUnknown: lights?.raysUnknown ?? 0, lightRaysDuplicate: lights?.raysDuplicate ?? 0, lightPagesRequested: lights?.pagesRequested ?? 0, lightListLength: lights?.meanListLength ?? 0, lightHistoryResets: lights?.historyResets ?? 0, lightReferenceFrames: lights?.referenceFrames ?? 0 },
      cameras,
      drawn: [],
      features,
      device: deviceReportOf(this.engine) ?? undefined, // ADR 0833 point 5: the device's state, failures and last loss
    };
    this.features.diagnose(out, features);
    return out;
  }
}

/** @internal How a thumbnail renderer differs from a World's (ADR 0153). */
export interface ThumbnailPolicy {
  /** The studio room every thumbnail shares (made once by the thumbnail renderer), or null for none. */
  readonly studio: HDRCubeTexture | null;
}
