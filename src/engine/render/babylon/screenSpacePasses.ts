/**
 * A camera's screen-space passes (part of the frame graph, ADR 0693): screen-space GI and reflections (ADR 0687) over its
 * opaque image, and temporal anti-aliasing (ADR 0685) over its whole drawn image, which resolves their noise. TAA's and
 * SSGI's histories reset together on a camera cut, and start clean in a graph that was just built.
 *
 * ADR 0762: GI and reflections light the opaque scene before the transparent surfaces draw over it, as in Unreal and
 * HDRP. The geometry pass they read (depth, normals, albedo, reflectivity) describes the opaque surfaces: run over the
 * finished image they added the bounce light and reflections of the surface behind a window or a sign onto it.
 *
 * ADR 0780: when the plan has `upscale`, the temporal upscaler (`upscaler.ts`) takes TAA's place, after its reactive mask
 * (`reactiveMask.ts`): everything before it is at the camera's internal resolution, its output at the output size. Its
 * history resets with SSGI's on a cut, as TAA's did.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphSSRRenderingPipelineTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/ssrRenderingPipelineTask.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import type { CameraPassPlan } from "../passPlan";
import { DEFAULT_SHARPENING } from "../postEffects";
import { SSR_SETTINGS, ssrStepPixels } from "../ssr";
import "./ssrShaders";
import { FrameGraphViewportSSRTask } from "./ssrViewport";
import { CameraCutDetector, TAA_RESET_DISTANCE } from "../temporalHistory";
import type { AdaptedEv } from "./autoExposure";
import type { CameraView } from "./cameraView";
import type { GeometryHandles } from "./geometryPasses";
import { FrameGraphSSGITask } from "./ssgiPasses";
import { FrameGraphReactiveMaskTask } from "./reactiveMask";
import { cameraJitter } from "./taaJitter";
import { FrameGraphMycoTAATask } from "./temporalAA";
import { FrameGraphMycoUpscaleTask } from "./upscaler";
import type { ViewportScale } from "./viewportScale";
import { sceneOrigin } from "./sceneRenderSpace";

/** A camera's screen-space GI and reflections over its opaque image, each null without it. */
export interface ScreenSpaceLighting {
  ssgi: FrameGraphSSGITask | null;
  ssr: FrameGraphSSRRenderingPipelineTask | null;
  /** The opaque image with them (the source when the plan has neither): a texture of its own, not the source. */
  output: FrameGraphTextureHandle;
  /**
   * The copy of `output` back into the opaque target (`addLitCopyBack`), or null: none added (the fog's apply writes it
   * back). ADR 0821: it is off in a frame neither pass runs (`updateScreenSpacePasses`), when `output` is the opaque
   * image as it is.
   */
  copyBack: FrameGraphTask | null;
}

/** A camera's screen-space GI, reflections and TAA or the upscaler, each null without it. */
export interface ScreenSpacePasses {
  ssgi: FrameGraphSSGITask | null;
  ssr: FrameGraphSSRRenderingPipelineTask | null;
  /** The two above as the frame added them over the opaque image (`addScreenSpaceLighting`), or null without either. */
  lighting: ScreenSpaceLighting | null;
  taa: FrameGraphMycoTAATask | null;
  /** ADR 0780: the reactive mask and the upscaler, when the plan has `upscale`. */
  reactive: FrameGraphReactiveMaskTask | null;
  upscale: FrameGraphMycoUpscaleTask | null;
  /** ADR 0780 §2: the camera's internal viewport, with `upscale` (its scale set each frame); else null. */
  viewport: ViewportScale | null;
  /** Whether this frame's camera pose is a cut from the last, which resets the TAA and SSGI histories (ADR 0685, 0687). */
  cut: CameraCutDetector;
  /** The image after TAA or the upscaler (the source without either). */
  output: FrameGraphTextureHandle;
}

/** ADR 0780: what the upscaler needs beyond TAA's inputs. */
export interface UpscaleInputs {
  camera: TargetCamera;
  /** The camera's internal viewport, configured for this graph (output size, max scale). */
  viewport: ViewportScale;
  /** The scene colour copy of the finished opaque image (ADR 0779 §2 step 7), which the reactive mask compares with. */
  opaque: FrameGraphTextureHandle;
  /** Every pass that draws the camera's meshes at the internal resolution: jittered, into the sub-rectangle, mip-biased. */
  renderers: readonly ObjectRenderer[];
}

/** Whether the plan has screen-space GI or reflections, which light the opaque image before the transparent pass. */
export function hasScreenSpaceLighting(plan: CameraPassPlan): boolean {
  return plan.ssgi !== null || plan.ssrRatio !== null;
}

/**
 * Adds camera `o.index`'s screen-space GI, then reflections (which then show the bounced light), as its plan asks, over
 * `o.source`: its opaque image, before the transparent surfaces draw (ADR 0762). Each reads the geometry pass. Their
 * strengths, distances and steps are set in `updateScreenSpacePasses`.
 */
export function addScreenSpaceLighting(graph: FrameGraph, o: { index: number; camera: TargetCamera; plan: CameraPassPlan; geometry: Readonly<GeometryHandles>; source: FrameGraphTextureHandle; viewport?: ViewportScale }): ScreenSpaceLighting {
  const { index: i, camera, plan, geometry } = o;
  let source = o.source;
  let ssgi: FrameGraphSSGITask | null = null;
  if (plan.ssgi) {
    ssgi = new FrameGraphSSGITask(`ssgi${i}`, graph, plan.ssgi.ratio, plan.ssgi.rays);
    ssgi.sourceTexture = source;
    ssgi.depthTexture = geometry.geometryViewDepthTexture;
    ssgi.normalTexture = geometry.geometryViewNormalTexture;
    ssgi.albedoTexture = geometry.geometryAlbedoTexture;
    ssgi.velocityTexture = geometry.geometryLinearVelocityTexture;
    ssgi.camera = camera;
    ssgi.viewport = o.viewport ?? null; // ADR 0780 §2.2
    graph.addTask(ssgi);
    source = ssgi.outputTexture;
  }
  let ssr: FrameGraphSSRRenderingPipelineTask | null = null;
  if (plan.ssrRatio !== null) {
    // ADR 0780 §2.2: in the camera's internal viewport when it upscales, so dynamic resolution keeps moving with SSR on.
    ssr = o.viewport ? FrameGraphViewportSSRTask.create(`ssr${i}`, graph, Constants.TEXTURETYPE_HALF_FLOAT, o.viewport) : new FrameGraphSSRRenderingPipelineTask(`ssr${i}`, graph, Constants.TEXTURETYPE_HALF_FLOAT);
    const r = ssr.ssr;
    r.ssrDownsample = plan.ssrRatio < 1 ? Math.round(1 / plan.ssrRatio) - 1 : 0; // Babylon's: 0 full size, 1 half
    r.inputTextureColorIsInGammaSpace = false; // linear HDR in and out; the finish pass tone maps
    r.generateOutputInGammaSpace = false;
    r.enableSmoothReflections = true; // refine hits between steps (the stride is over a pixel)
    r.useFresnel = true;
    r.reflectivityThreshold = 0.02; // below dielectrics' 0.04, so glossy floors reflect too
    ssr.sourceTexture = source;
    ssr.depthTexture = geometry.geometryViewDepthTexture; // linear view depth, as Babylon's SSR reads by default
    ssr.normalTexture = geometry.geometryViewNormalTexture; // view-space, signed
    ssr.reflectivityTexture = geometry.geometryReflectivityTexture;
    ssr.camera = camera;
    graph.addTask(ssr);
    source = ssr.outputTexture;
  }
  return { ssgi, ssr, output: source, copyBack: null };
}

/** Copies a texture into another in the frames its `complete` says so. */
class FrameGraphWriteBackTask extends FrameGraphTask {
  constructor(
    name: string,
    frameGraph: FrameGraph,
    private readonly source: FrameGraphTextureHandle,
    readonly outputTexture: FrameGraphTextureHandle,
    private readonly complete: () => boolean,
  ) {
    super(name, frameGraph);
  }

  override getClassName(): string {
    return "MycoWriteBackTask";
  }

  record(): void {
    const g = this._frameGraph;
    const pass = g.addRenderPass(this.name);
    pass.setRenderTarget(this.outputTexture);
    pass.addDependencies(this.source);
    pass.setExecuteFunc((context) => {
      if (this.complete()) context.copyTexture(this.source);
    });
    const disabled = g.addRenderPass(`${this.name}_disabled`, true);
    disabled.setRenderTarget(this.outputTexture);
    disabled.addDependencies(this.source);
    disabled.setExecuteFunc(() => {});
  }
}

/**
 * Copies the lit opaque image (`lighting.output`, `addScreenSpaceLighting`'s) back into the camera's opaque target (`opaque`),
 * which the transparent pass then draws into with its depth buffer (multisampled or not). Without volumetric fog, whose
 * apply pass writes it back itself. Only in frames `complete` says every pass that made `lit` drew: one skipped while its
 * pipeline compiled (ADR 0698 §5) left its target as it was, an older frame, which the transparent surfaces then drew
 * over (ADR 0762). The opaque image then stays as the render pass drew it, unlit, for that frame.
 */
export function addLitCopyBack(graph: FrameGraph, index: number, lighting: ScreenSpaceLighting, opaque: FrameGraphTextureHandle, complete: () => boolean): FrameGraphTask {
  const task = new FrameGraphWriteBackTask(`litOpaque${index}`, graph, lighting.output, opaque, complete);
  graph.addTask(task);
  lighting.copyBack = task;
  return task;
}

/**
 * Adds camera `o.index`'s TAA (as its plan asks, needing the geometry pass) over `o.source`, its whole drawn image, and
 * gathers the camera's screen-space passes (`o.lighting`, added before its transparent pass, or null). TAA jitters around
 * `o.render`'s pass and those that drew depth before it (`o.before`: the geometry pass, ADR 0743, and hair's depth
 * prepass, ADR 0691 §3), whose depth must match the render pass's.
 */
export function addScreenSpacePasses(
  graph: FrameGraph,
  o: { index: number; plan: CameraPassPlan; geometry: FrameGraphGeometryRendererTask | null; render: FrameGraphObjectRendererTask; before: readonly FrameGraphObjectRendererTask[]; source: FrameGraphTextureHandle; lighting: ScreenSpaceLighting | null; upscale?: UpscaleInputs | null },
): ScreenSpacePasses {
  const { index: i, plan, geometry } = o;
  let source = o.source;
  // ADR 0780 §1.3, §1.4: the reactive mask, then the upscaler, over the whole internal image, in TAA's place.
  let reactive: FrameGraphReactiveMaskTask | null = null;
  let upscale: FrameGraphMycoUpscaleTask | null = null;
  const up = o.upscale ?? null;
  if (plan.upscale && plan.passes.includes("upscale") && geometry && up) {
    reactive = new FrameGraphReactiveMaskTask(`reactive${i}`, graph, up.viewport);
    reactive.colorTexture = source;
    reactive.opaqueTexture = up.opaque;
    // ADR 0780 §1.4: the materials' own reactive values (`Surface.reactive`), which the geometry pass wrote in the linear
    // velocity target's blue (`plan.geometry.reactive`, `geometryFlags.ts`).
    if (plan.geometry?.reactive) reactive.compositionTexture = geometry.geometryLinearVelocityTexture;
    graph.addTask(reactive);
    upscale = new FrameGraphMycoUpscaleTask(`upscale${i}`, graph, up.camera, up.viewport, plan.upscale.guides);
    upscale.colorTexture = source;
    upscale.depthTexture = geometry.geometryViewDepthTexture;
    upscale.velocityTexture = geometry.geometryLinearVelocityTexture;
    if (plan.upscale.guides) upscale.blurVelocityTexture = plan.geometry?.blurVelocity ? geometry.geometryVelocityTexture : geometry.geometryLinearVelocityTexture;
    upscale.reactiveTexture = reactive.outputTexture;
    upscale.hook(up.renderers);
    graph.addTask(upscale);
    source = upscale.outputTexture;
  }
  // ADR 0685: temporal anti-aliasing on the whole drawn image, before the effects, so they work on a stable one. The
  // jitter goes into the materials' vertex stage (Babylon's TAA material plugin), leaving the motion vectors without it;
  // the history reprojects through them and is clamped to the current pixel's neighbourhood.
  let taa: FrameGraphMycoTAATask | null = null;
  if (plan.passes.includes("taa") && geometry) {
    taa = new FrameGraphMycoTAATask(`taa${i}`, graph); // jittered around its own passes only; cuts reset the history (update)
    taa.sourceTexture = source;
    taa.objectRenderer = o.render.objectRenderer;
    taa.before = o.before.map((t) => t.objectRenderer);
    taa.velocityTexture = geometry.geometryLinearVelocityTexture;
    graph.addTask(taa);
    source = taa.outputTexture;
  }
  // A new detector: the graph's first frame is a cut, so every history it keeps starts clean (ADR 0762).
  return { ssgi: o.lighting?.ssgi ?? null, ssr: o.lighting?.ssr ?? null, lighting: o.lighting, taa, reactive, upscale, viewport: upscale ? up!.viewport : null, cut: new CameraCutDetector(), output: source };
}

/**
 * Before the graph records: automatic exposure's adapted EV (`BabylonAutoExposure.adaptedEv`, last frame's), or null
 * without it, which TAA's resolve (ADR 0707) and SSGI's clamp of what it gathers (ADR 0762) read.
 */
export function setScreenSpaceExposure(p: ScreenSpacePasses, ev: AdaptedEv | null): void {
  if (p.taa) p.taa.exposureEv = ev;
  if (p.reactive) p.reactive.exposureEv = ev;
  if (p.upscale) p.upscale.exposureEv = ev;
  if (p.ssgi) p.ssgi.exposureEv = ev;
}

/**
 * Each frame: the camera cut that resets the histories, the exposure, SSGI's settings and SSR's strength, reach and steps,
 * and the upscaler's jitter, sharpening and mip bias (ADR 0780; `mipBiasOffset` is the project's `textureMipBias`). With
 * the upscaler, the camera's `ViewportScale` has this frame's scale already.
 */
export function updateScreenSpacePasses(p: ScreenSpacePasses, v: CameraView, engine: AbstractEngine, mipBiasOffset = 0): void {
  const e = v.effects;
  // This frame's jitter for the passes that take it out (ADR 0783: the many-lights pass); zero without TAA or the upscaler.
  const jitter = cameraJitter(v.camera);
  jitter.x = 0;
  jitter.y = 0;
  if (p.taa || p.ssgi || p.upscale) {
    // ADR 0685: a camera cut (or, in the editor's scene view, any navigation step) leaves nothing to reproject.
    const c = v.camera;
    const viewMatrix = c.getViewMatrix().m;
    const pos = c.globalPosition;
    if (v.cut) p.cut.forget(); // ADR 0821: another camera draws the view, wherever it stands
    const cut = p.cut.step(pos.x, pos.y, pos.z, viewMatrix, c.getProjectionMatrix().m, v.resetHistoryOnMove ? 0 : TAA_RESET_DISTANCE, sceneOrigin(c.getScene())); // ADR 0786 §3.2: a rebase isn't a cut
    p.taa?.prepare(cut);
    p.taa?.writeJitter(jitter);
    // ADR 0707: the exposure the finish pass applies (the compensation with automatic exposure).
    p.taa?.setExposure(v.exposure, !!e?.autoExposure);
    if (p.upscale) {
      p.upscale.prepare(cut, e?.sharpening ?? DEFAULT_SHARPENING, mipBiasOffset);
      p.upscale.writeJitter(jitter);
      p.upscale.setExposure(v.exposure, !!e?.autoExposure);
      p.reactive?.setExposure(v.exposure, !!e?.autoExposure);
    }
    // ADR 0687: the SSGI accumulation starts again on a cut too; ADR 0762: what it gathers is held under the exposure.
    if (p.ssgi && e?.ssgi) {
      p.ssgi.setExposure(v.exposure, !!e.autoExposure);
      // ADR 0821: back on after frames it was off for (below): what it accumulated is from before them.
      p.ssgi.prepare(e.ssgi, cut || p.ssgi.disabled);
    }
  }
  // ADR 0821: a pass the view's slot holds for another camera is off, as data, in the frames this camera has it off: it
  // copies its source (Babylon's rule for a disabled task and `ssgiPasses.ts`'s), and with both off nothing is written
  // back over the opaque image, which stays as the render pass drew it.
  if (p.ssgi) p.ssgi.disabled = !e?.ssgi;
  if (p.ssr) p.ssr.disabled = !e?.ssr;
  if (p.lighting?.copyBack) p.lighting.copyBack.disabled = !(p.ssgi && e?.ssgi) && !(p.ssr && e?.ssr);
  if (p.ssr && e?.ssr) {
    const r = p.ssr.ssr;
    r.strength = e.ssr.intensity;
    r.maxDistance = e.ssr.maxDistance;
    r.thickness = e.ssr.thickness;
    r.maxSteps = SSR_SETTINGS[e.ssr.quality].steps;
    // Steps are in the camera's pixels (its drawing-buffer size, as `viewSize`, without allocating); upscaling, its
    // internal pixels (ADR 0780 §2.2).
    r.step = p.viewport ? ssrStepPixels(p.viewport.width, p.viewport.height, r.maxSteps) : v.target ? ssrStepPixels(v.target.width, v.target.height, r.maxSteps) : ssrStepPixels(v.viewport.width * engine.getRenderWidth(), v.viewport.height * engine.getRenderHeight(), r.maxSteps);
  }
}
