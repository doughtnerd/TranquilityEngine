/**
 * A camera's passes over its whole drawn image before the effects (part of the frame graph, ADR 0693): screen-space GI
 * and reflections (ADR 0687), then temporal anti-aliasing (ADR 0685), which resolves their noise. TAA's and SSGI's
 * histories reset together on a camera cut.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphSSRRenderingPipelineTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/ssrRenderingPipelineTask.js";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { CameraPassPlan } from "../passPlan";
import { SSR_SETTINGS, ssrStepPixels } from "../ssr";
import "./ssrShaders";
import { CameraCutDetector, TAA_RESET_DISTANCE } from "../temporalHistory";
import type { CameraView } from "./cameraView";
import { FrameGraphSSGITask } from "./ssgiPasses";
import { FrameGraphMycoTAATask } from "./temporalAA";

/** A camera's screen-space GI, reflections and TAA, each null without it. */
export interface ScreenSpacePasses {
  ssgi: FrameGraphSSGITask | null;
  ssr: FrameGraphSSRRenderingPipelineTask | null;
  taa: FrameGraphMycoTAATask | null;
  /** Whether this frame's camera pose is a cut from the last, which resets the TAA and SSGI histories (ADR 0685, 0687). */
  cut: CameraCutDetector;
  /** The image after them (the source when the plan has none). */
  output: FrameGraphTextureHandle;
}

/**
 * Adds camera `o.index`'s screen-space GI, reflections and TAA (as its plan asks, each needing the geometry pass) over
 * `o.source`. TAA jitters around `o.render`'s pass and those that drew depth before it (`o.before`: the geometry pass,
 * ADR 0743, and hair's depth prepass, ADR 0691 §3), whose depth must match the render pass's.
 */
export function addScreenSpacePasses(
  graph: FrameGraph,
  o: { index: number; camera: TargetCamera; plan: CameraPassPlan; geometry: FrameGraphGeometryRendererTask | null; render: FrameGraphObjectRendererTask; before: readonly FrameGraphObjectRendererTask[]; source: FrameGraphTextureHandle },
): ScreenSpacePasses {
  const { index: i, camera, plan, geometry } = o;
  let source = o.source;
  // ADR 0687: screen-space GI, then reflections (which then show the bounced light), on the whole drawn image before TAA,
  // which resolves their noise. Their strengths, distances and steps are set in `updateScreenSpacePasses`.
  let ssgi: FrameGraphSSGITask | null = null;
  if (plan.ssgi && geometry) {
    ssgi = new FrameGraphSSGITask(`ssgi${i}`, graph, plan.ssgi.ratio, plan.ssgi.rays);
    ssgi.sourceTexture = source;
    ssgi.depthTexture = geometry.geometryViewDepthTexture;
    ssgi.normalTexture = geometry.geometryViewNormalTexture;
    ssgi.albedoTexture = geometry.geometryAlbedoTexture;
    ssgi.velocityTexture = geometry.geometryLinearVelocityTexture;
    ssgi.camera = camera;
    graph.addTask(ssgi);
    source = ssgi.outputTexture;
  }
  let ssr: FrameGraphSSRRenderingPipelineTask | null = null;
  if (plan.ssrRatio !== null && geometry) {
    ssr = new FrameGraphSSRRenderingPipelineTask(`ssr${i}`, graph, Constants.TEXTURETYPE_HALF_FLOAT);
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
  return { ssgi, ssr, taa, cut: new CameraCutDetector(), output: source };
}

/** Each frame: the camera cut that resets the histories, SSGI's settings and SSR's strength, reach and steps. */
export function updateScreenSpacePasses(p: ScreenSpacePasses, v: CameraView, engine: AbstractEngine): void {
  const e = v.effects;
  if (p.taa || p.ssgi) {
    // ADR 0685: a camera cut (or, in the editor's scene view, any navigation step) leaves nothing to reproject.
    const c = v.camera;
    const viewMatrix = c.getViewMatrix().m;
    const pos = c.globalPosition;
    const cut = p.cut.step(pos.x, pos.y, pos.z, viewMatrix, c.getProjectionMatrix().m, v.resetHistoryOnMove ? 0 : TAA_RESET_DISTANCE);
    p.taa?.prepare(cut);
    // ADR 0707: the exposure the finish pass applies (the compensation with automatic exposure).
    p.taa?.setExposure(v.exposure, !!e?.autoExposure);
    // ADR 0687: the SSGI accumulation starts again on a cut too.
    if (p.ssgi && e?.ssgi) p.ssgi.prepare(e.ssgi, cut);
  }
  if (p.ssr && e?.ssr) {
    const r = p.ssr.ssr;
    r.strength = e.ssr.intensity;
    r.maxDistance = e.ssr.maxDistance;
    r.thickness = e.ssr.thickness;
    r.maxSteps = SSR_SETTINGS[e.ssr.quality].steps;
    // Steps are in the camera's pixels (its drawing-buffer size, as `viewSize`, without allocating).
    r.step = v.target ? ssrStepPixels(v.target.width, v.target.height, r.maxSteps) : ssrStepPixels(v.viewport.width * engine.getRenderWidth(), v.viewport.height * engine.getRenderHeight(), r.maxSteps);
  }
}
