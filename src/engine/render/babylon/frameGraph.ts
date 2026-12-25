/**
 * Stage 3 of ADR 0075: a frame graph draws every frame of a World on the Babylon backend.
 *
 * - Shadow maps are tasks shared by every camera: a plain map per shadow-casting light, or cascades
 *   for the one the lighting chose (ADR 0053).
 * - Each camera renders into its own HDR texture the size of its viewport rectangle (ADR 0056), so
 *   its projection has the rectangle's aspect ratio.
 * - Screen-space GI and reflections (ADR 0687) light the opaque image before the transparent surfaces draw over it
 *   (ADR 0762), then volumetric fog fogs it (ADR 0675).
 * - Its effects follow (ADR 0051, filtered by the quality tier): temporal anti-aliasing (ADR 0685), ambient occlusion,
 *   depth of field, motion blur (fed by a geometry pass of view depth, normals and motion vectors), bloom, chromatic
 *   aberration.
 * - ADR 0686: automatic exposure meters the image after TAA (`autoExposure.ts`) and leaves the adapted EV in a 1×1
 *   texture the finish pass samples, on every tier.
 * - ADR 0663: opaque meshes kept out of the geometry pass so they can read the depth behind themselves (water's
 *   contact foam) are written back into it right after it: the pass's view depth is first copied (the depth behind
 *   them, `sceneDepthBehind`), then they are drawn alone into its view depth and normals, depth-tested against its
 *   depth buffer. Everything that reads the scene depth afterwards (the render pass's decals and soft particles,
 *   ambient occlusion, depth of field) sees them again.
 * - The finish pass (`finishShader.ts`) grades, vignettes, tone maps and sRGB-encodes into the
 *   camera's rectangle of the canvas; a camera without a background colour blends over the ones
 *   before it. FXAA follows on tiers that ask for it.
 *
 * The game's screen UI (ADR 0076) draws after the camera marked `ui`, over the editor's overlay.
 *
 * The editor's overlay (a utility layer: outlines, icons, gizmos; stage 8) draws right after the camera
 * marked `overlay`, straight onto the canvas without post-processing, so a camera preview inset drawn
 * after it covers it.
 *
 * Each view culls its own object list (ADR 0542 §3: the levels and visibility chosen for it), by default every mesh.
 *
 * ADR 0691 §2, ADR 0699: while the scene has skin (`subsurface`, set by the renderer) a camera's render pass also writes
 * skin's diffuse light to a second target, and the subsurface pass (`subsurfacePasses.ts`) blurs it into the opaque
 * image before volumetric fog applies and the transparent surfaces draw; frames in which no skin drew skip the blur.
 *
 * ADR 0691 §3: while the scene has hair (on a tier that runs it, `hairPrepass`, set by the renderer) a camera with a depth
 * buffer gets hair's depth prepass (`hairPrepass.ts`) just before its render pass. It's switched off (`disabled`, an
 * empty pass: nothing bound, nothing drawn) in frames after one in which no hair drew, without rebuilding the graph.
 *
 * ADR 0673: particle outputs drawn at half resolution get, per camera, a downsampled depth, a half-size draw and a
 * depth-aware composite after the render pass, before the effects (`lowResTransparency.ts`).
 *
 * ADR 0779 §2: a camera draws its queues in Godot 4 Forward+'s order (`scenePasses.ts`). While the scene has decals and
 * the render pass splits, they draw in a pass of their own right after it (jittered with it under TAA); while it has a
 * transmissive material (glass, a graph with a Refraction output), the render pass splits and the finished opaque image
 * is copied into a mip chain before the blended queues draw (`sceneColor`), in frames in which the camera sees one.
 *
 * ADR 0780: a `taa` camera's plan has the temporal upscaler (`upscaler.ts`) in TAA's place, after its reactive mask
 * (`reactiveMask.ts`). Everything before it is allocated at the camera's internal size (`internalSize` of its output at
 * the mode's max scale, §2.1) and draws into this frame's sub-rectangle of it (`ViewportScale`, one per camera, set each
 * frame from `CameraView.upscaleScale` without a rebuild); everything after it at the output size. The request comes
 * from the tier, the player's override (`Graphics.upscaling`) and the camera (`resolveUpscale`); the editor's scene view
 * upscales at Native AA only. Every material made after the frame samples with the upscaler's mip bias (`mipBias.ts`).
 *
 * In order, a camera's passes: the shadow maps (shared) → clear → cull → geometry pass (opaque, cutout, transparent
 * with `depthPrepass`) and its write-back → 2D lights, contact shadows, ambient occlusion, the fog grid → hair's prepass
 * → render pass (opaque, cutout, the sky last) → decals → subsurface → SSGI → SSR → the fog's apply → scene colour copy →
 * the blended queues (transmissive, then transparent; particles) → half-res particles → TAA, or the reactive mask and the
 * upscaler → exposure → the effects → finish.
 *
 * Each camera's tasks follow its pass plan (`render/passPlan.ts`, ADR 0274). The graph is rebuilt only
 * when its layout changes (cameras, their sizes and pass plan keys, shadow lights, MSAA); every value,
 * the finish pass's uniforms included, is updated in place each frame.
 *
 * ADR 0821: a canvas view's plan has the image-only post passes (depth of field, motion blur, bloom, chromatic
 * aberration, automatic exposure) of every camera that could draw the view (`CameraView.planned`), so a cut between
 * them changes no key: the passes the drawing camera has off are switched off for the frame (`postChain.ts`).
 *
 * ADR 0693: this module orchestrates; each group of passes is built (and updated each frame) by its own module, handed
 * what it needs: shadow maps (`shadowPasses.ts`), a camera's targets, culling, geometry pass and depth write-back
 * (`geometryPasses.ts`), 2D lights (`lights2DPass.ts`), the render pass (`scenePasses.ts`), screen-space GI, reflections
 * and TAA (`screenSpacePasses.ts`), the effects and finish (`postChain.ts`), and the canvas layers drawn after a camera
 * (`canvasLayerTasks.ts`). What render code asks of the frame by scene is in `sceneDepthRegistry.ts`; a camera's input,
 * `CameraView`, in `cameraView.ts`.
 */
import { setGiPlanned } from "./giMaterial";
import { setManyLightsPlanned } from "./manyLightsMaterial";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { FrameGraphCascadedShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/csmShadowGeneratorTask.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import { backbufferColorTextureHandle, type FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { FrameGraphShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/shadowGeneratorTask.js";
import type { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphClearTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import type { UtilityLayerRenderer } from "@babylonjs/core/Rendering/utilityLayerRenderer.js";
import type { Color4 } from "@babylonjs/core/Maths/math.color.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { FrameBackoff } from "../../core/frameBackoff";
import { onceWarner } from "../../core/onceWarnings";
import { refillIfChanged } from "../changeDetection";
import { Graphics } from "../Graphics";
import { meshPassesKey, planCameraPasses, type CameraPassPlan, type FeatureRequest, type UpscaleRequest } from "../passPlan";
import { framePassProviders, type FramePassProviders, type FramePassTasks } from "./framePasses";
import { provideManyLights } from "./manyLightsTask";
import { registerGeometryFlags } from "./geometryFlags";
import { resolveUpscale } from "../postEffects";
import { internalSize, upscaleScale } from "../upscaling";
import type { ContactShadowLights } from "../lights/contactShadowMarch";
import { skippedDraws } from "./asyncPipelines";
import type { BabylonAutoExposure } from "./autoExposure";
import { viewSize, type CameraView } from "./cameraView";
import { FrameGraphDrawTask, FrameGraphOverlayTask } from "./canvasLayerTasks";
import { addContactShadowPass, type ContactShadowPass } from "./contactShadowPass";
import { addDistanceFieldTask } from "./distanceFieldTask";
import { provideGi } from "./giTask";
import { addGiWorldTask } from "./giWorldTask";
import { FrameGraphAmbientOcclusionTask } from "./ambientOcclusionPass";
import { setScreenAmbientOcclusion } from "./ambientOcclusionMaterial";
import { addGeometryPasses, addViewTargets, patchGeometryHandles, wrapSceneDepth, type GeometryPasses, type ViewTargets } from "./geometryPasses";
import type { HairPrepass } from "./hairMaterial";
import { addHairPrepass } from "./hairPrepass";
import type { BabylonLights2D } from "./lights2D";
import { addLights2DPass, wrapLights2D, type Lights2DTextures, type ViewLights2D } from "./lights2DPass";
import { addLowResTasks, keepHalfResOut, wantsLowResPass, type LowResTasks } from "./lowResTransparency";
import "./historyTextureGuard";
import { BabylonLuts } from "./lutTextures";
import { addPostChain, updatePostChain, type PostChain } from "./postChain";
import { addScenePasses, mipLevels, type ScenePasses } from "./scenePasses";
import { addLitCopyBack, addScreenSpaceLighting, addScreenSpacePasses, hasScreenSpaceLighting, setScreenSpaceExposure, updateScreenSpacePasses, type ScreenSpaceLighting, type ScreenSpacePasses } from "./screenSpacePasses";
import { hasWriteBacks, registerSceneFrame, type AmbientOcclusionMask, type SceneColor, type SceneDepth, type SceneDepthRequest, type SceneFrame, type SceneMask } from "./sceneDepthRegistry";
import type { ScreenLayersHook } from "./screenLayers";
import { sceneHasQueue } from "./queues";
import { addShadowTask, prepareCascades, updateShadowTasks, type ShadowRequest } from "./shadowPasses";
import type { CascadeTarget } from "./coreCascades";
import { addDepthGroupTask } from "./coreDepthGroup";
import { sharedDeviceOf } from "./sharedDevice";
import { addVirtualShadowView } from "./virtualShadowTask";
import { addSubsurfacePass, addSubsurfaceTarget, type FrameGraphSubsurfaceTask } from "./subsurfacePasses";
import type { SubsurfaceFrameInput } from "../subsurface";
import type { CascadeExpander } from "./shadowCulling";
import { BabylonVolumetricView, volumetricLayout, type VolumetricSun } from "./volumetricFog";
import { registerMipBias } from "./mipBias";
import { recordDrawnView } from "./drawnSize";
import { ViewportScale } from "./viewportScale";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";

type Size = { width: number; height: number };

/**
 * ADR 0780 §2.2: a pass's options with the camera's internal viewport, which its viewport-aware passes read (ADR 0780
 * W2-B). Build-time only.
 */
function withViewport<T extends object>(options: T, viewport: ViewportScale): T & { viewport: ViewportScale } {
  return Object.assign(options, { viewport });
}

/** ADR 0780 §1.7: what `view` asks of the upscaler (`resolveUpscale`), view `index` of the frame. */
function upscaleRequest(v: CameraView, index: number): UpscaleRequest | null {
  return resolveUpscale(v.effects, Graphics.tier, Graphics.upscaling, { sceneView: !!v.resetHistoryOnMove, renderTexture: !!v.target, composited: !!v.backdrop || (index > 0 && !v.clear) });
}

/**
 * ADR 0780 §2.1: the size a view's passes before the upscaler are allocated at: its output at the max scale of its request
 * (on a `taa` camera, the only one that upscales), else the output.
 */
function internalViewSize(output: Size, request: UpscaleRequest | null): Size {
  if (!request) return output;
  const scale = upscaleScale(request.mode);
  return { width: internalSize(output.width, scale), height: internalSize(output.height, scale) };
}


/** ADR 0785: a camera's `FeatureRequest`, kept per view index and refilled each frame (nothing allocated per frame). */
interface Features {
  planar: FeatureRequest["planar"];
  dbuffer: FeatureRequest["dbuffer"];
  manyLights: FeatureRequest["manyLights"];
  gi: FeatureRequest["gi"];
  lensFlares: boolean;
  sslf: boolean;
  panini: boolean;
}

/**
 * ADR 0785: what `providers` ask for view `v` (index `i`) this frame, in `kept` (refilled), or null: no provider. The
 * overdraw view (ADR 0674) counts the camera's own layers: none of them.
 */
function featuresOf(providers: Readonly<FramePassProviders> | null, v: CameraView, i: number, kept: Features[]): FeatureRequest | null {
  if (!providers || v.overdraw) return null;
  const f = (kept[i] ??= { planar: null, dbuffer: null, manyLights: null, gi: null, lensFlares: false, sslf: false, panini: false });
  f.planar = providers.planar?.request(v, i) ?? null;
  f.dbuffer = providers.dbuffer?.request(v, i) ?? null;
  f.manyLights = providers.manyLights?.request(v, i) ?? null; // ADR 0783 §1
  f.gi = providers.gi?.request(v, i) ?? null; // ADR 0784 §6–§8
  const post = providers.post?.request(v, i) ?? null;
  f.lensFlares = !!post?.lensFlares;
  f.sslf = !!post?.sslf;
  f.panini = !!post?.panini;
  return f;
}

/** One camera's tasks in the built graph. */
interface ViewTasks {
  camera: TargetCamera;
  /** ADR 0785: what the feature slots added for the camera (`framePasses.ts`), updated each frame. */
  features: FramePassTasks[];
  clear: FrameGraphClearTextureTask;
  /** Its cull task's object list (ADR 0542 §3), geometry pass and depth write-back. */
  geometry: GeometryPasses;
  /** The camera's 2D light textures (ADR 0399), or null without the pass. */
  lights2D: ViewLights2D | null;
  /** ADR 0688: the camera's contact-shadow pass and its mask once wrapped, or null without the pass. */
  contact: { pass: ContactShadowPass; mask: SceneMask | null } | null;
  /** ADR 0719: the camera's ambient occlusion pass and its texture once wrapped, or null without the pass. */
  ao: { task: FrameGraphAmbientOcclusionTask; size: { width: number; height: number }; mask: AmbientOcclusionMask | null } | null;
  /** The camera's volumetric fog (ADR 0675), or null without the pass. */
  volumetric: BabylonVolumetricView | null;
  scene: ScenePasses;
  /** ADR 0691 §2: the camera's subsurface pass, or null without it. */
  subsurface: FrameGraphSubsurfaceTask | null;
  /** ADR 0691 §3: the camera's hair depth prepass, or null without it. */
  hairPrepass: FrameGraphObjectRendererTask | null;
  /** ADR 0673: the camera's half-res passes, or null without them. */
  lowres: LowResTasks | null;
  screen: ScreenSpacePasses;
  post: PostChain;
  /** The camera's scene depth once built (ADR 0109), wrapped on first request. */
  depth: SceneDepth | null;
  /** The depth behind written-back meshes once built (ADR 0663), wrapped on first request. */
  depthBehind: SceneDepth | null;
  /** ADR 0779 §2 step 7: the camera's scene colour copy, wrapped on first request. */
  color: SceneColor | null;
  /**
   * ADR 0780 §2: the camera's internal viewport (its output size and max scale; 1 without the upscaler), and whether
   * dynamic resolution moves its scale below the max.
   */
  viewport: ViewportScale;
  dynamic: boolean;
}

/**
 * ADR 0780: the object renderers that draw camera `i`'s meshes at the internal resolution, in order: the geometry pass and
 * its write-back, hair's prepass, the render pass, the decal pass, the blended queues' pass and the half-res draw (found
 * by its task's name: `lowResTransparency.ts` keeps it to itself).
 */
function internalRenderers(graph: FrameGraph, i: number, depthDrawn: FrameGraphObjectRendererTask[], drawn: ScenePasses, features: readonly FramePassTasks[]): ObjectRenderer[] {
  const tasks: FrameGraphObjectRendererTask[] = [...depthDrawn];
  for (const f of features) if (f.jittered) tasks.push(...f.jittered); // ADR 0785: the DBuffer's decal draw
  for (const t of [drawn.prepass, drawn.render, drawn.decals, drawn.transparent]) if (t) tasks.push(t);
  const halfRes = graph.tasks.find((t) => t.name === `lowresDraw${i}`);
  if (halfRes instanceof FrameGraphObjectRendererTask) tasks.push(halfRes);
  return tasks.map((t) => t.objectRenderer);
}

/**
 * The passes TAA jitters with the render pass (ADR 0685): those that drew depth before it (the geometry pass and its
 * write-back, hair's prepass) and the decals drawn on its image after it, which sample its (jittered) scene depth.
 */
function jittered(depthDrawn: FrameGraphObjectRendererTask[], drawn: ScenePasses, features: readonly FramePassTasks[]): FrameGraphObjectRendererTask[] {
  const before = drawn.prepass ? [...depthDrawn, drawn.prepass] : [...depthDrawn];
  for (const f of features) if (f.jittered) before.push(...f.jittered); // ADR 0785: the DBuffer's decal draw samples the jittered depth
  if (drawn.decals) before.push(drawn.decals);
  return before;
}

/** @internal The frame graph of one Babylon scene (ADR 0075 stage 3). */
export class BabylonFrame implements SceneFrame {
  private graph: FrameGraph | null = null;
  private key = "";
  private building = false;
  /** Disposed: a graph whose build finishes now is freed, not installed. */
  private disposed = false;
  /** ADR 0641: a build that failed is tried again for the same layout, after 30 frames, then 60, 120… (up to 1,920). */
  private readonly retry = new FrameBackoff();
  /** ADR 0641: each distinct build error is logged once per frame graph, not on every retry. */
  private readonly logError = onceWarner({ log: (m) => console.error(m) });
  private views: ViewTasks[] = [];
  /** Automatic exposure's buffers and textures outside the graph (ADR 0686), freed with the graph they were made for. */
  private exposures: BabylonAutoExposure[] = [];
  /** The views of the frame being drawn (`beforeView` hands each its own). */
  private current: CameraView[] = [];
  private readonly expander = (): CascadeExpander | null => this.cascades;
  private shadowTasks: FrameGraphShadowGeneratorTask[] = [];
  private overlayTask: FrameGraphOverlayTask | null = null;
  /** The editor's overlay, drawn after the camera marked `overlay` (stage 8). */
  overlay: UtilityLayerRenderer | null = null;
  /**
   * The game's screen UI (ADR 0076): returns what to draw this frame (a GUI texture's layer, made
   * current), or null. Drawn after the camera marked `ui`.
   */
  ui: ScreenLayersHook | null = null;
  /** Editor: the game's screen UI laid out for the camera preview inset, drawn after the view marked `previewUI`. */
  previewUI: ScreenLayersHook | null = null;
  /** Called just before each camera draws its objects (the renderer fits the skybox to it), with its view when in a frame. */
  beforeView: ((camera: TargetCamera, view?: CameraView) => void) | null = null;
  /**
   * ADR 0542 §3: casters that stand for many (thin batches' casters), compacted per shadow cascade, or null. Read
   * while the shadow maps draw.
   */
  cascades: CascadeExpander | null = null;
  /**
   * ADR 0816 §6: the first view's passes that draw meshes, with their targets (`meshPassesKey`), as of the graph built
   * last; "" before the first. The warm-up draws again when it changes.
   */
  meshPasses = "";
  /** The meshes that cast shadows, refilled each frame. */
  private readonly casterList = new FrameGraphObjectList();
  private readonly casterMeshes: AbstractMesh[] = [];
  /**
   * What asked for the scene depth (ADR 0109), and whether it reads only the depth behind written-back meshes (ADR
   * 0663); while any is left, every camera gets a depth pass.
   */
  private readonly depthConsumers = new Map<object, boolean>();
  /** Colour lookup tables for the finish pass (ADR 0111). */
  private readonly luts: BabylonLuts;
  /** The 2D lighting rig this frame draws through (ADR 0399), or null. */
  private lights2D: BabylonLights2D | null = null;
  /**
   * The lighting rig's sun for volumetric fog (ADR 0675), set by the renderer each frame before `render`: its direction,
   * colour, and Babylon light (whose shadow task the froxel grid reads). Null: the fog has no sun.
   */
  volumetricSun: VolumetricSun | null = null;
  /**
   * ADR 0688: the lighting rig's contact-shadow lights, set by the renderer each frame before `render` (null: none). Their
   * count is in each camera's pass plan; the lights themselves are read when the pass runs.
   */
  contactShadows: ContactShadowLights | null = null;
  /**
   * ADR 0691 §2: skin's subsurface scattering this frame, set by the renderer each frame before `render`: the samples per
   * pixel and the profile table while a skin draw is visible and the tier runs the pass, else null (no pass). The sample
   * count is in each camera's pass plan; the profiles are read when the pass runs.
   */
  subsurface: SubsurfaceFrameInput | null = null;
  /**
   * ADR 0691 §3: hair's depth prepass this frame, set by the renderer each frame before `render`: `"none"` (no prepass
   * task: no hair, or a tier without it), `"idle"` (built, skipped this frame) or `"run"`. Only none or not is in each
   * camera's pass plan.
   */
  hairPrepass: HairPrepass = "none";
  /**
   * ADR 0699: draw the shadow maps of Lights that are off too (set by the renderer while the warm-up draws), so their
   * shadow-depth variants compile with the rest.
   */
  drawUndrawnShadows = false;
  /** ADR 0733: something besides the cameras reads the shadow maps (set by the renderer while a probe captures). */
  shadowsReadElsewhere = false;
  /** ADR 0780 §1.2: the project's `graphics.textureMipBias` (−2…2), added to the upscaler's mip bias. Set by the renderer. */
  textureMipBias = 0;
  /**
   * ADR 0780 §2.3: after a frame, the largest max scale among its cameras whose scale dynamic resolution moves (their
   * `CameraView.upscaleScale`), or 0 for none: what the renderer's controller is bounded by.
   */
  dynamicMaxScale = 0;
  /** ADR 0780 §3.3: after a frame, the first camera's internal viewport when it upscales (its sizes and scale), else null. */
  upscaledViewport: ViewportScale | null = null;
  /** The engine frame `render` found the casters' list changed in. */
  private castersChangedAt = -1;
  /** The shadow requests of the graph being built (the volumetric passes find the sun's task among them). */
  private buildShadows: ShadowRequest[] = [];

  /**
   * Task P7b (rulings R49, R50): the first cascaded map's frame done ahead of the graph (`prepareCascades`), for the
   * render core's cascades, which run before the graph does: with this frame's `shadows`, `casters` and number of
   * views, and its cascade expander (`expander`: the frame's is not set yet while the views are listed, where the core's
   * frame runs with `Graphics.renderCore.extraction` on). Null when no cascaded map of the built graph draws this frame
   * (none, or the graph is to be rebuilt for other maps), so the core draws no cascade.
   */
  coreCascades(shadows: readonly ShadowRequest[], casters: readonly AbstractMesh[], viewCount: number, expander: () => CascadeExpander | null = this.expander): CascadeTarget | null {
    if (!this.graph || this.building || shadows.length !== this.shadowTasks.length) return null;
    refillIfChanged(this.casterMeshes, casters);
    for (let i = 0; i < shadows.length; i++) {
      const s = shadows[i]!, task = this.shadowTasks[i]!;
      if (!s.cascaded || !(task instanceof FrameGraphCascadedShadowGeneratorTask) || task.light !== s.light) continue;
      const frame = prepareCascades(task, s, expander, this.drawUndrawnShadows, viewCount === 1 && !this.shadowsReadElsewhere);
      return frame && task.camera ? { frame, request: s, camera: task.camera } : null;
    }
    return null;
  }
  /** ADR 0785: each view's feature request, refilled each frame (`featuresOf`). */
  private readonly features: Features[] = [];
  /** ADR 0785: the scene's feature providers this frame (`framePassProviders`), or null. */
  private providers: Readonly<FramePassProviders> | null = null;
  /** The frame's MSAA sample count, for the graph being built. */
  private buildSamples = 1;

  constructor(private readonly scene: Scene) {
    this.casterList.meshes = this.casterMeshes;
    this.casterList.particleSystems = [];
    registerSceneFrame(scene, this);
    this.luts = new BabylonLuts(scene);
    registerMipBias(); // ADR 0780 §1.5: materials made from now on sample with the upscaler's mip bias
    registerGeometryFlags(); // ADR 0785 §6.6, ADR 0780 §1.4: their geometry pass writes the flags and the reactive value
    provideGi(scene); // ADR 0784 §6: dynamic GI's gather (asks for nothing while the scene's GI has none)
    provideManyLights(scene); // ADR 0783 §1: the many-lights pass's provider (asks for nothing off WebGPU or below its tiers)
    // A lost WebGL context (a GPU reset, the browser reclaiming memory): Babylon remakes textures, buffers and effects
    // when it comes back, but not a frame graph's resources, so the graph is built again (as Unreal recreates its
    // render targets after a device loss).
    this.onRestored = scene.getEngine().onContextRestoredObservable.add(() => {
      this.key = "";
    });
  }

  private readonly onRestored: Observer<AbstractEngine> | null;

  /** Whether a graph is ready to draw. */
  get ready(): boolean {
    return !!this.graph && !this.building;
  }

  /**
   * @internal ADR 0109: ask for the scene depth of every camera (`sceneDepth`) until the returned
   * function is called. The frame graph rebuilds with a depth pass per camera (shared with ambient
   * occlusion and depth of field when a camera has them).
   */
  requestSceneDepth(consumer: object, options?: SceneDepthRequest): () => void {
    this.depthConsumers.set(consumer, !!options?.behindOnly);
    return () => {
      this.depthConsumers.delete(consumer);
    };
  }

  /** The first view drawn by `camera` in the installed graph, or undefined (none, or no graph ready). */
  private viewOf(camera: Camera): ViewTasks | undefined {
    if (!this.graph || this.building) return undefined;
    const views = this.views;
    for (let k = 0; k < views.length; k++) if (views[k].camera === camera) return views[k];
    return undefined;
  }

  /** @internal ADR 0109: a camera's scene depth this frame (see `SceneDepth`), or null when there's none yet. */
  sceneDepth(camera: TargetCamera): SceneDepth | null {
    const t = this.viewOf(camera);
    const geometry = t?.geometry.geometry;
    if (!t || !geometry) return null;
    return (t.depth = wrapSceneDepth(this.graph!, geometry.geometryViewDepthTexture, camera, t.depth));
  }

  /** @internal ADR 0663: a camera's depth behind written-back meshes this frame (see `sceneDepthBehind`), or null. */
  sceneDepthBehind(camera: TargetCamera): SceneDepth | null {
    if (!this.graph || this.building) return null;
    const t = this.viewOf(camera);
    const behind = t?.geometry.behind;
    if (!t || !behind) return this.sceneDepth(camera);
    return (t.depthBehind = wrapSceneDepth(this.graph, behind.outputTexture, camera, t.depthBehind));
  }

  /** @internal ADR 0719: a camera's ambient occlusion this frame (see `ambientOcclusionMask`), or null. */
  ambientOcclusionMask(camera: TargetCamera): AmbientOcclusionMask | null {
    if (!this.graph || this.building) return null;
    const views = this.views;
    let t: ViewTasks | undefined;
    for (let k = 0; k < views.length; k++) if (views[k].camera === camera) t = views[k];
    const a = t?.ao;
    // ADR 0821: off for this frame's camera (the view's slot holds the pass for another): no occlusion to read.
    if (!a || a.task.disabled) return null;
    if (!a.mask) {
      const internal = this.graph.textureManager.getTextureFromHandle(a.task.outputTexture);
      if (!internal) return null;
      a.mask = { texture: new ThinTexture(internal), target: a.size };
    }
    return a.mask;
  }

  /** @internal ADR 0688: a camera's contact-shadow mask this frame (see `contactShadowMask`), or null. */
  contactShadowMask(camera: TargetCamera): SceneMask | null {
    if (!this.graph || this.building) return null;
    const views = this.views;
    let t: ViewTasks | undefined;
    for (let k = 0; k < views.length; k++) if (views[k].camera === camera) t = views[k];
    const c = t?.contact;
    if (!c) return null;
    if (!c.mask) {
      const internal = this.graph.textureManager.getTextureFromHandle(c.pass.mask);
      if (!internal) return null;
      c.mask = { texture: new ThinTexture(internal), width: internal.width, height: internal.height };
    }
    return c.mask;
  }

  /**
   * @internal ADR 0779 §2 step 7: a camera's scene colour copy this frame (see `sceneColor`), or null: no transmissive
   * material in the scene, or no transmissive draw in the camera's view this frame (the copy didn't run).
   */
  sceneColor(camera: TargetCamera): SceneColor | null {
    const t = this.viewOf(camera);
    const task = t?.scene.sceneColor;
    if (!t || !task || task.copiedFrame !== this.scene.getFrameId()) return null;
    if (!t.color) {
      const internal = this.graph!.textureManager.getTextureFromHandle(task.outputTexture);
      if (!internal) return null;
      t.color = { texture: new ThinTexture(internal), width: internal.width, height: internal.height, levels: task.mips ? mipLevels(internal.width, internal.height) : 1 };
    }
    return t.color;
  }

  /**
   * @internal ADR 0718: what a camera's finish pass multiplies scene-linear colour by before tone mapping (its fixed
   * exposure, or the compensation over its adapted EV), or null when it isn't drawn or its adapted EV isn't known yet.
   */
  exposureScale(camera: Camera): number | null {
    const post = this.viewOf(camera)?.post;
    if (!post) return null;
    const x = post.finishValues.tone?.[0];
    if (x === undefined) return null;
    if (!post.finishValues.autoExposure?.[0]) return x;
    const ev = post.exposure?.meteredEv() ?? null;
    return ev === null ? null : x / (1.2 * 2 ** ev); // as finishShader.ts's exposureScale
  }

  /** @internal ADR 0673: a camera's half-size scene depth this frame (see `lowResDepth`), or null. */
  lowResDepth(camera: TargetCamera): BaseTexture | null {
    return this.viewOf(camera)?.lowres?.depth(this.graph!, this.scene) ?? null;
  }

  /** @internal ADR 0399: a camera's 2D light textures this frame (see `Lights2DTextures`), or null. */
  lights2DTextures(camera: Camera): Lights2DTextures | null {
    const l = this.viewOf(camera)?.lights2D;
    return l ? wrapLights2D(this.graph!, l) : null;
  }

  /** Draw a frame: rebuild the graph if its layout changed, update every value, run it. */
  render(views: CameraView[], shadows: ShadowRequest[], casters: readonly AbstractMesh[], samples: number, lights2D: BabylonLights2D | null = null): void {
    // The render core's cascades may have read the list earlier in the frame (`coreCascades`): a list that changed
    // since is read again as the maps draw (`updateShadowTasks`).
    if (refillIfChanged(this.casterMeshes, casters)) this.castersChangedAt = this.scene.getEngine().frameId;
    const depth = this.depthConsumers.size > 0;
    const layout = lights2D?.layout() ?? null;
    this.lights2D = lights2D;
    const lowRes = wantsLowResPass(this.scene); // ADR 0673
    const engine = this.scene.getEngine();
    // The overdraw view (ADR 0674) shows layer counts: fogging them would tint the count, so it draws without the grid.
    // ADR 0771: each camera's grid follows its render size.
    const maxTexture = engine.getCaps().maxTextureSize;
    // ADR 0780: what each camera asks of the upscaler; its grid follows its internal size (§2.2: the max size).
    const requests = views.map((v, i) => upscaleRequest(v, i));
    const volumetric = (v: CameraView, i: number) => (v.overdraw ? null : volumetricLayout(this.scene, shadows, this.volumetricSun, internalViewSize(viewSize(v, engine), requests[i]!), maxTexture));
    // ADR 0779 §2: decals in a pass of their own, and the scene colour copy for the transmissive queue, while the scene has
    // them (not whether a camera sees them, which changes every frame); the overdraw view counts layers, unrefracted.
    const decals = sceneHasQueue(this.scene, "decal");
    const transmissive = sceneHasQueue(this.scene, "transmissive");
    // ADR 0785: what each camera asks of the feature slots (planar views, the DBuffer, the post features).
    const providers = (this.providers = framePassProviders(this.scene));
    const plans = views.map((v, i) => planCameraPasses(v.effects, depth, layout, lowRes, volumetric(v, i), this.contactShadows?.count ?? 0, v.overdraw ? 0 : (this.subsurface?.samples ?? 0), !v.overdraw && this.hairPrepass !== "none", decals, transmissive && !v.overdraw, requests[i], featuresOf(providers, v, i, this.features), v.planned ?? null));
    this.planLighting(views, plans);
    // ADR 0663: meshes are written back into a camera's scene depth while one is drawn and something besides them reads it.
    let others = false;
    for (const behindOnly of this.depthConsumers.values()) if (!behindOnly) others = true;
    const writeBack = hasWriteBacks(this.scene);
    const writeBacks = plans.map((p) => writeBack && !!p.geometry && (others || p.aoRatio !== null || p.passes.includes("dof") || p.passes.includes("lowres")));
    // A view's position and "clear"/"over" decide whether its finish pass blends over the views before it.
    const key = JSON.stringify({
      samples,
      shadows: shadows.map((s) => [s.light.uniqueId, s.cascaded, s.mapSize, s.numCascades]),
      views: views.map((v, i) => [v.camera.uniqueId, viewSize(v, engine), v.clear ? "clear" : "over", plans[i].key, !!v.overlay && !!this.overlay, !!v.ui && !!this.ui, !!v.previewUI && !!this.previewUI, v.target?.key ?? "", !!v.backdrop, writeBacks[i], !!v.overdraw]),
    });
    if (!this.building) {
      if (key !== this.key) {
        this.retry.reset(); // a new layout is a new try
        this.rebuild(key, views, plans, writeBacks, shadows, samples);
      } else if (this.retry.due()) this.rebuild(key, views, plans, writeBacks, shadows, samples); // ADR 0641
    }
    if (!this.graph || this.building) return;
    this.update(views, shadows);
    this.scene.render();
  }

  private rebuild(key: string, views: CameraView[], plans: CameraPassPlan[], writeBacks: boolean[], shadows: ShadowRequest[], samples: number): void {
    this.key = key;
    if (plans.length) this.meshPasses = meshPassesKey(plans[0]!);
    this.scene.frameGraph = null;
    if (this.graph) disposeGraph(this.graph);
    this.graph = null;
    this.views = [];
    this.disposeExposures();
    this.shadowTasks = [];
    this.overlayTask = null;
    // ADR 0719: lit materials compile the ambient occlusion lookup in while some camera has the pass.
    setScreenAmbientOcclusion(this.scene, plans.some((p) => p.aoRatio !== null && !!p.geometry));
    if (!views.length) return;
    const graph = new FrameGraph(this.scene, false);
    try {
      this.addTasks(graph, views, plans, writeBacks, shadows, samples);
    } catch (err) {
      try {
        disposeGraph(graph);
      } catch {
        // a half-made graph may not dispose cleanly; the retry makes a new one
      }
      this.views = [];
      this.disposeExposures();
      this.shadowTasks = [];
      this.overlayTask = null;
      this.buildFailed(err);
      return;
    }
    this.building = true;
    buildWithoutMeshes(graph, () => this.disposed || this.key !== key)
      .then(() => {
        this.building = false;
        if (this.disposed || this.key !== key) return disposeGraph(graph); // disposed or replaced meanwhile
        this.retry.reset();
        this.graph = graph;
        this.scene.frameGraph = graph;
        this.scene.cameraToUseForPointers = views[0].camera; // the frame graph clears scene.activeCamera
      })
      .catch((err) => {
        this.building = false;
        try {
          disposeGraph(graph); // what the failed build allocated; a retry makes a new graph
        } catch {
          // a half-built graph may not dispose cleanly; the retry doesn't need it
        }
        if (this.disposed || this.key !== key) return; // a newer layout builds instead
        this.buildFailed(err);
      });
  }

  /**
   * ADR 0641: a build that failed (making its tasks, or Babylon's build) is retried for the same layout with a doubling
   * wait, since nothing else would rebuild it until the layout changed and the screen would stay undrawn; each distinct
   * error is logged once.
   */
  private buildFailed(err: unknown): void {
    this.retry.failed();
    const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    this.logError(text, `[myco] the Babylon frame graph couldn't build (retrying with a growing wait; logged once per error): ${text}`);
  }

  /** Adds every task of the layout to `graph` (ADR 0075 stage 3). */
  private addTasks(graph: FrameGraph, views: CameraView[], plans: CameraPassPlan[], writeBacks: boolean[], shadows: ShadowRequest[], samples: number): void {
    // The lit 2D material samples the 2D light textures in the render pass, behind the graph's back (ADR 0399): don't
    // let the graph reuse their memory for a texture made after the light pass.
    if (plans.some((p) => p.lights2D)) graph.optimizeTextureAllocation = false;
    // Every camera's clear runs before the shadow maps: a shadow map renders through Babylon's own render
    // target, behind the frame graph's back, and a clear right after it lands on the wrong target.
    const engine = this.scene.getEngine();
    // ADR 0780 §2.1: each camera's internal viewport, its targets at its max internal size.
    const viewports = views.map((v, i) => {
      const output = viewSize(v, engine);
      const viewport = new ViewportScale(plans[i].upscale?.maxScale ?? 1);
      viewport.configure(output.width, output.height, plans[i].upscale?.maxScale ?? 1);
      recordDrawnView(v.camera, viewport); // ADR 0821 gaps 35, 38: what measures detail in pixels reads this frame's size
      return viewport;
    });
    // ADR 0784 §2: the global distance field's update, before every camera's passes (it runs only when the tier wants it).
    addDistanceFieldTask(graph, this.scene, views[0].camera);
    // ADR 0784 §4–§5: GI's world lighting over it, right after (it runs only when the tier wants it).
    addGiWorldTask(graph, this.scene, views[0].camera);
    const targets = views.map((v, i) => addViewTargets(graph, { index: i, size: { width: viewports[i].allocatedWidth, height: viewports[i].allocatedHeight }, plan: plans[i], samples, depth: v.target?.depth !== false, overdraw: !!v.overdraw }));
    // Task P7b: the render core's cascade seams, only in an engine that shares its device with the core. Task C2: and
    // the core's depth group, one task before the first shadow task, for a frame whose every cascade is drawn whole
    // (a frame with a cached cascade is the seams', until task C17).
    const seams = sharedDeviceOf(engine) !== null;
    if (seams && shadows.some((s) => s.cascaded)) addDepthGroupTask(graph, engine, () => this.shadowTasks);
    this.shadowTasks = shadows.map((s, i) => addShadowTask(graph, s, i, views[0].camera, this.casterList, seams));
    this.buildShadows = shadows;
    this.buildSamples = samples;
    this.views = views.map((v, i) => {
      const tasks = this.viewTasks(graph, v, plans[i], i, targets[i], writeBacks[i], viewports[i]);
      if (v.overlay && this.overlay && !this.overlayTask) {
        const task = new FrameGraphOverlayTask(`overlay${i}`, graph, this.overlay, v);
        task.targetTexture = backbufferColorTextureHandle;
        graph.addTask(task);
        this.overlayTask = task;
      }
      // The game's UI covers the editor's helpers.
      if (v.ui && this.ui) {
        const ui = this.ui;
        const task = new FrameGraphDrawTask(`ui${i}`, graph, () => ui());
        task.targetTexture = backbufferColorTextureHandle;
        graph.addTask(task);
      }
      if (v.previewUI && this.previewUI) {
        const draw = this.previewUI;
        const task = new FrameGraphDrawTask(`previewUI${i}`, graph, () => draw());
        task.targetTexture = backbufferColorTextureHandle;
        graph.addTask(task);
      }
      return tasks;
    });
  }

  /** Camera `i`'s tasks, in the order they run: each group built by its own module (ADR 0693). */
  private viewTasks(graph: FrameGraph, v: CameraView, plan: CameraPassPlan, i: number, { clear, sharesDepth, geometryDepth }: ViewTargets, writeBack: boolean, viewport: ViewportScale): ViewTasks {
    const scene = this.scene;
    const engine = scene.getEngine();
    const camera = v.camera;
    // ADR 0780 §2.1: the passes before the upscaler at the internal size (the output without one), those after it at the output's.
    const output = viewSize(v, engine);
    const size: Size = { width: viewport.allocatedWidth, height: viewport.allocatedHeight };
    const shadowGenerators = this.shadowTasks;
    const passes = addGeometryPasses(graph, scene, { index: i, camera, size, plan, geometryDepth, shadowGenerators, writeBack });
    const { geometry, behind } = passes;
    // ADR 0785: the feature slots' tasks (`framePasses.ts`), and what the render passes' materials sample of them.
    const features: FramePassTasks[] = [];
    const featureReads: FrameGraphTextureHandle[] = [];
    const context = { index: i, camera, size, viewport, plan, shadowGenerators, samples: this.buildSamples };
    const added = (tasks: FramePassTasks): FramePassTasks => {
      features.push(tasks);
      featureReads.push(...tasks.reads);
      return tasks;
    };
    const providers = this.providers;
    // §6.3 step 2a: the DBuffer and its resolve, after the geometry pass and its write-back and before every pass that
    // reads them; the later passes read the resolve's patched targets (`passes.surface`).
    if (plan.dbuffer && providers?.dbuffer && passes.surface) {
      const tasks = providers.dbuffer.add(graph, scene, { ...context, geometry: Object.freeze({ ...passes.surface }), objects: passes.culled }); // the unpatched targets, kept
      patchGeometryHandles(passes, tasks.patched);
      added(tasks);
    }
    const surface = passes.surface;
    // §1: the planar views, before the passes that light the camera's image (they read none of its targets).
    if (plan.planar && providers?.planar) added(providers.planar.add(graph, scene, { ...context, planar: plan.planar, objects: passes.objects }));
    // ADR 0783 §1: the many-lights pass, reading the (patched) geometry targets, before the render pass that reads its lighting.
    if (plan.manyLights && providers?.manyLights && surface) added(providers.manyLights.add(graph, scene, { ...context, manyLights: plan.manyLights, geometry: surface }));
    // ADR 0784 §8: dynamic GI's gather and reflections, after 0783's pass, before the render pass that reads them.
    if (plan.gi && providers?.gi && surface) added(providers.gi.add(graph, scene, { ...context, gi: plan.gi, geometry: surface }));

    // The 2D light textures (ADR 0399): drawn before the render pass, which samples them in the lit 2D material.
    const lights2D = plan.lights2D && this.lights2D ? addLights2DPass(graph, this.lights2D, { index: i, camera, size, plan: plan.lights2D }) : null;

    // ADR 0688: the contact-shadow mask, marched through the finished scene depth (after any write-back) before the render
    // pass, whose lit materials read it behind the graph's back (so the render pass names it as a read).
    let contact: ViewTasks["contact"] = null;
    if (plan.contactShadows > 0 && geometry) {
      const pass = addContactShadowPass(graph, scene, withViewport({ index: i, camera, size, depth: geometry.geometryViewDepthTexture, lights: () => this.contactShadows }, viewport));
      contact = { pass, mask: null };
    }
    // ADR 0782: the sun's virtual shadow maps (WebGPU), marked from the same depth, drawn and projected before the render pass.
    // ADR 0812: and from the camera's volumetric fog froxels (its view is made below, before the graph runs).
    const fog: { view: BabylonVolumetricView | null } = { view: null };
    if (geometry) addVirtualShadowView(graph, scene, { index: i, camera, depth: geometry.geometryViewDepthTexture, casters: this.casterMeshes, viewport, clusters: this.expander, froxels: () => fog.view?.vsmFroxels ?? null });

    // ADR 0719: ambient occlusion from the finished scene depth and normals, before the render pass, whose lit materials
    // darken their ambient and environment light with it (behind the graph's back, so the render pass names it as a read).
    let ao: ViewTasks["ao"] = null;
    if (plan.aoRatio !== null && geometry) {
      const task = new FrameGraphAmbientOcclusionTask(`ao${i}`, graph, size, plan.aoRatio);
      task.viewport = viewport; // ADR 0780 §2.2: draws this frame's sub-rectangle of its targets
      task.depthTexture = geometry.geometryViewDepthTexture;
      task.normalTexture = surface!.geometryViewNormalTexture; // ADR 0785 §6.3: the decals' normals, once the resolve patched them
      task.camera = camera;
      graph.addTask(task);
      ao = { task, size, mask: null };
    }

    // Volumetric fog (ADR 0675): the froxel grid lit and integrated before the render pass, whose transparent materials
    // read it (behind the graph's back, so the render pass names it as a read).
    let volumetric: BabylonVolumetricView | null = null;
    if (plan.volumetric && geometry) {
      const sunLight = this.volumetricSun?.light;
      const index = plan.volumetric.shadow === "none" ? -1 : this.buildShadows.findIndex((s) => s.light === sunLight);
      const shadowTask = index >= 0 ? (shadowGenerators[index] ?? null) : null;
      volumetric = new BabylonVolumetricView(graph, scene, camera, i, plan.volumetric, shadowTask);
      fog.view = volumetric;
      graph.addTask(volumetric.task);
    }

    // What the render pass's materials sample behind the graph's back: the scene depth (soft particles, decals; ADR 0109),
    // the depth behind written-back meshes (ADR 0663), the fog grid (ADR 0675) and the contact-shadow mask (ADR 0688).
    // ADR 0691 §2: the diffuse target the opaque pass writes for the subsurface pass, cleared before it.
    const diffuse = plan.subsurface > 0 && geometry ? addSubsurfaceTarget(graph, { index: i, size }) : null;
    let subsurface: FrameGraphSubsurfaceTask | null = null;
    let lighting: ScreenSpaceLighting | null = null;

    // ADR 0743: the render pass draws into the depth the geometry pass drew, or into its own, cleared.
    const depth = sharesDepth ? passes.depthDrawn.at(-1)!.outputDepthTexture : clear.depthTexture ? clear.outputDepthTexture : null;

    // ADR 0691 §3: hair's depth prepass, into the render pass's depth just before the render pass draws over it.
    const prepass =
      plan.hairPrepass && depth !== null
        ? (render: FrameGraphObjectRendererTask) => addHairPrepass(graph, scene, { index: i, camera, color: clear.outputTexture, depth, objects: passes.culled, shadowGenerators, colourPass: render.objectRenderer.renderPassId })
        : null;

    const reads: FrameGraphTextureHandle[] = [];
    if (geometry) reads.push(geometry.geometryViewDepthTexture);
    if (behind) reads.push(behind.outputTexture);
    if (volumetric) reads.push(volumetric.integrated);
    if (contact) reads.push(contact.pass.mask);
    if (ao) reads.push(ao.task.outputTexture);
    reads.push(...featureReads);
    const drawn = addScenePasses(graph, scene, {
      index: i,
      camera,
      clear,
      depth,
      cull: passes.cull,
      shadowGenerators,
      reads,
      beforeDraw: () => this.beforeView?.(camera, this.current[i]),
      // The opaque scene is finished before the transparent pass draws over it, in this order (as Unreal's):
      // ADR 0691 §2: skin's diffuse light is blurred into it;
      // ADR 0762: screen-space GI, then reflections, light it (the geometry pass they read describes the opaque surfaces);
      // ADR 0675: volumetric fog fogs it from its view depth, the lit surfaces included.
      splitTransparent:
        (volumetric || diffuse || hasScreenSpaceLighting(plan)) && geometry
          ? (opaque, render) => {
              // ADR 0762: what's written back into the opaque image is complete only if every pass since the render pass
              // drew; a pass skipped while its pipeline compiled (ADR 0698 §5) leaves its target as an older frame had it.
              let skipped = 0;
              render.objectRenderer.onFinishRenderingObservable.add(() => (skipped = skippedDraws(engine)));
              const complete = () => skippedDraws(engine) === skipped;
              if (diffuse) subsurface = addSubsurfacePass(graph, withViewport({ index: i, camera, samples: plan.subsurface, color: opaque, diffuse, depth: geometry.geometryViewDepthTexture, albedo: surface!.geometryAlbedoTexture }, viewport));
              if (hasScreenSpaceLighting(plan)) lighting = addScreenSpaceLighting(graph, withViewport({ index: i, camera, plan, geometry: surface!, source: opaque }, viewport));
              const lit = lighting?.output ?? opaque;
              // Back into the opaque target, which the transparent pass draws into (with its depth; multisampled or not):
              // the fog's apply writes it there, reading the lit image; without fog a copy does.
              if (volumetric) volumetric.addApply(opaque, geometry.geometryViewDepthTexture, size, lit, complete, viewport);
              else if (lighting) addLitCopyBack(graph, i, lighting, opaque, complete);
            }
          : null,
      diffuse,
      prepass,
      decals: plan.decals,
      transmissive: plan.transmissive,
      copyEveryFrame: plan.upscale !== null || plan.gi !== null, // ADR 0780 §1.4: the reactive mask reads the opaque image every frame; ADR 0784 §6: so does GI's history
      // ADR 0784 §6: the finished opaque image into GI's colour history, for the next frame's screen traces.
      afterSceneColor: plan.gi && providers?.gi ? (copy) => added(providers.gi!.addHistory(graph, scene, { ...context, gi: plan.gi!, opaque: copy.outputTexture })) : undefined,
    });
    let source = drawn.output;

    // ADR 0673: half-res particles draw after every full-res draw of the camera and composite before its effects.
    let lowres: LowResTasks | null = null;
    if (plan.passes.includes("lowres") && geometry) {
      keepHalfResOut(drawn.render);
      if (drawn.transparent) keepHalfResOut(drawn.transparent); // ADR 0675's second pass draws the transparent meshes
      lowres = addLowResTasks(graph, scene, withViewport({ index: i, camera, size, objects: passes.culled, sceneDepth: geometry.geometryViewDepthTexture, color: source, shadowGenerators }, viewport));
      source = lowres.output;
    }

    // ADR 0785 §4.2: the lens flares' occlusion, from the finished view depth at the internal resolution, before the upscaler.
    if (plan.passes.includes("lensFlareOcclusion") && geometry && providers?.post?.addOcclusion) added(providers.post.addOcclusion(graph, scene, { ...context, depth: geometry.geometryViewDepthTexture }));

    // ADR 0780: every pass drawing the camera's meshes at the internal resolution, which the upscaler jitters and fits
    // into the sub-rectangle: the depth passes, hair's prepass, the render pass, the passes over its image, the half-res draw.
    const upscale =
      plan.upscale && drawn.sceneColor
        ? { camera, viewport, opaque: drawn.sceneColor.outputTexture, renderers: internalRenderers(graph, i, passes.depthDrawn, drawn, features) }
        : null;
    const screen = addScreenSpacePasses(graph, { index: i, plan, geometry, render: drawn.render, before: jittered(passes.depthDrawn, drawn, features), source, lighting, upscale });
    const post = addPostChain(graph, scene, { index: i, view: v, plan, size: output, geometry, ao: ao?.task ?? null, source: screen.output, luts: this.luts, exposures: this.exposures, depthGuide: screen.upscale?.depthGuideTexture ?? null, velocityGuide: screen.upscale?.velocityGuideTexture ?? null, post: providers?.post ?? null });
    // TAA resolves pre-exposed colour (ADR 0707) and SSGI holds what it gathers under the exposure (ADR 0762): automatic
    // exposure's adapted EV, metered after TAA (last frame's).
    setScreenSpaceExposure(screen, post.exposure?.adaptedEv() ?? null);
    return { camera, clear, geometry: passes, lights2D, contact, ao, volumetric, scene: drawn, subsurface, hairPrepass: drawn.prepass, lowres, screen, post, depth: null, depthBehind: null, color: null, viewport, dynamic: !!plan.upscale?.dynamic, features };
  }

  /** Values that change without changing the graph's layout. */
  private update(views: CameraView[], shadows: ShadowRequest[]): void {
    this.current = views;
    const castersChanged = this.castersChangedAt === this.scene.getEngine().frameId;
    updateShadowTasks(this.shadowTasks, shadows, this.expander, this.drawUndrawnShadows, views.length === 1 && !this.shadowsReadElsewhere, castersChanged);
    const engine = this.scene.getEngine();
    this.dynamicMaxScale = 0;
    this.upscaledViewport = null;
    views.forEach((v, i) => {
      const t = this.views[i];
      if (!t) return;
      if (t.dynamic) this.dynamicMaxScale = Math.max(this.dynamicMaxScale, t.viewport.maxScale);
      if (i === 0 && t.screen.upscale) this.upscaledViewport = t.viewport;
      t.geometry.objects.meshes = (v.objects as AbstractMesh[] | undefined) ?? this.scene.meshes;
      // ADR 0780 §2.1: this frame's internal scale (dynamic resolution's, within the max; else the max), no rebuild.
      t.viewport.setScale(t.dynamic && v.upscaleScale !== undefined ? v.upscaleScale : t.viewport.maxScale);
      // ADR 0821 gap 34: the fog's grid follows the size the frame draws at.
      t.volumetric?.prepare(this.volumetricSun, !!v.cut, t.viewport);
      if (t.subsurface && this.subsurface) t.subsurface.prepare(this.subsurface.drawn ? this.subsurface.profiles : null);
      if (t.hairPrepass) t.hairPrepass.disabled = this.hairPrepass !== "run";
      if (v.overlay && this.overlayTask) this.overlayTask.view = v;
      for (let k = 0; k < t.features.length; k++) t.features[k].update?.(v); // ADR 0785: the feature slots' tasks
      const transparent = { r: 0, g: 0, b: 0, a: 0 };
      t.clear.color.copyFrom(v.backdrop ? (transparent as Color4) : (v.clear ?? (transparent as Color4)));
      updateScreenSpacePasses(t.screen, v, engine, this.textureMipBias);
      updatePostChain(t.post, v, engine);
    });
  }

  /**
   * ADR 0821: tell the materials which cameras' plans have dynamic GI's gather and the many-lights pass, each frame
   * before anything draws. A camera's lit materials compile them in by its plan from its first frame (reading black
   * until a pass's first output), so the variant a load warms is the one the scene draws. A camera that left the views
   * is taken out. Allocates nothing while the views stay.
   */
  private planLighting(views: readonly CameraView[], plans: readonly CameraPassPlan[]): void {
    const scene = this.scene, kept = this.litCameras;
    for (let i = kept.length - 1; i >= 0; i--) {
      const camera = kept[i]!;
      let still = false;
      for (let j = 0; j < views.length; j++) if (views[j]!.camera === camera) still = true;
      if (still) continue;
      setGiPlanned(scene, camera, false);
      setManyLightsPlanned(scene, camera, false);
      kept[i] = kept[kept.length - 1]!;
      kept.pop();
    }
    for (let i = 0; i < views.length; i++) {
      const camera = views[i]!.camera, plan = plans[i]!;
      setGiPlanned(scene, camera, !!plan.gi);
      setManyLightsPlanned(scene, camera, !!plan.manyLights);
      if ((plan.gi || plan.manyLights) && !kept.includes(camera)) kept.push(camera);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.planLighting([], []);
    this.scene.getEngine().onContextRestoredObservable.remove(this.onRestored);
    this.luts.dispose();
    this.scene.frameGraph = null;
    if (this.graph) disposeGraph(this.graph);
    this.graph = null;
    this.disposeExposures();
  }

  /** The cameras the materials were last told are planned for GI or the many-lights pass (`planLighting`). */
  private readonly litCameras: TargetCamera[] = [];

  private disposeExposures(): void {
    for (const x of this.exposures) x.dispose();
    this.exposures = [];
  }
}

/**
 * How long a build waits for its passes' own shaders without any shader getting ready, as Babylon's `whenReadyAsync`
 * waits for everything. While shaders get ready it goes on waiting (ADR 0821, gap 17): a tier switch's shadow maps need
 * every caster's depth shader at once, which took the owner's integrated GPU past 10 s, and the build failed and was
 * tried again while the view stayed undrawn.
 */
const PASSES_READY_MS = 10_000;

/** The shader programs `engine` holds that are ready to draw with, counted without a list. */
function programCount(engine: object): number {
  const effects = (engine as { _compiledEffects?: Record<string, { isReady(): boolean }> })._compiledEffects;
  let n = 0;
  if (effects) for (const name in effects) if (effects[name]!.isReady()) n++;
  return n;
}

/**
 * Tasks whose readiness is their meshes' materials, which skip a mesh until it's ready, so running early is safe: the
 * object renderers. Not shadow maps: a material that draws its own depth (`shadowDepthWrapper`, the terrain's displaced
 * heights) drawn into one before every caster was ready bound none of its textures on WebGPU ("Texture … not found in
 * the material context" on each tier switch). Shadow maps compile only depth shaders, so waiting for them is short.
 */
const drawsMeshes = (t: FrameGraphTask) => t instanceof FrameGraphObjectRendererTask;

/**
 * ADR 0697 §3: build `graph` without waiting for every mesh's shaders. Babylon's `buildAsync()` waits until every task is
 * ready, its object renderers until every mesh they draw has compiled; it gives up after 10 s and rejects, and ADR 0641
 * retried: a big scene's first build took 34 s, undrawn, and the warm-up couldn't draw meanwhile. This waits only for
 * what running needs (the graph's copy shaders, each post-process's effects, the shadow maps); object renderers skip a
 * mesh until its material is ready and ask it to compile, so meshes appear as their shaders finish. ADR 0120 and 0616
 * hide that from players. Stops waiting once `cancelled` says so (the graph was replaced or the frame went).
 */
async function buildWithoutMeshes(graph: FrameGraph, cancelled: () => boolean): Promise<void> {
  await graph.buildAsync(false);
  const context = (graph as unknown as { _renderContext: { _isReady(): boolean } })._renderContext;
  const ready = () => context._isReady() && graph.tasks.every((t) => drawsMeshes(t) || t.isReady());
  const engine = graph.scene.getEngine();
  let since = performance.now();
  let programs = programCount(engine);
  while (!cancelled() && !ready()) {
    const made = programCount(engine);
    if (made !== programs) {
      programs = made;
      since = performance.now();
    } else if (performance.now() - since > PASSES_READY_MS) {
      const waiting = graph.tasks.find((t) => !drawsMeshes(t) && !t.isReady());
      throw new Error(`the frame graph's passes weren't ready after ${PASSES_READY_MS / 1000} s without a shader getting ready${waiting ? ` (first: ${waiting.name})` : ""}`);
    }
    await new Promise((r) => setTimeout(r, 16));
  }
}

/**
 * Dispose a frame graph and its tasks. Babylon's `FrameGraph.dispose` only resets its tasks (their owner disposes them,
 * as node render graphs do), so without this every rebuild (a tier switch, a resize, a camera added) left the old
 * graph's tasks undisposed: the volumetric fog kept publishing the camera's grid from a released texture (WebGPU:
 * "Trying to bind a null gpu texture", and the frame threw), TAA stayed hooked, and their effects and textures leaked.
 */
function disposeGraph(graph: FrameGraph): void {
  for (const task of [...graph.tasks]) {
    try {
      task.dispose();
    } catch {
      // a half-built task may not dispose cleanly; the graph's own dispose still frees what it allocated
    }
  }
  graph.dispose();
}
