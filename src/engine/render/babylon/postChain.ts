/**
 * A camera's effects after TAA and its finish (part of the frame graph, ADR 0693; ADR 0051, filtered by the quality
 * tier): automatic exposure's metering (ADR 0686), ambient occlusion, depth of field, object motion blur (ADR 0685),
 * bloom's mip chain (ADR 0722, `bloomPass.ts`), chromatic aberration, then the finish pass (`finishShader.ts`: bloom
 * composite, exposure, grade, colour lookup table, vignette, tone map, sRGB encode) into the camera's rectangle of the
 * canvas or its render texture, and FXAA on tiers that ask for it.
 *
 * ADR 0780 §1.1, §1.6: the chain runs at the camera's output size, after TAA or the upscaler. With the upscaler, depth of
 * field and motion blur read its output-size guides (depth, and the encoded velocity with its coverage in alpha) in place
 * of the geometry pass's internal-size textures, so they never see the internal viewport (dynamic resolution's
 * sub-rectangle).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { backbufferColorTextureHandle, type FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphChromaticAberrationTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/chromaticAberrationTask.js";
import type { FrameGraphCustomPostProcessTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/customPostProcessTask.js";
import { FrameGraphDepthOfFieldTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/depthOfFieldTask.js";
import { FrameGraphFXAATask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/fxaaTask.js";
import { FrameGraphMotionBlurTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/motionBlurTask.js";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { ThinDepthOfFieldEffectBlurLevel } from "@babylonjs/core/PostProcesses/thinDepthOfFieldEffect.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { bloomWeight } from "../bloomShaders";
import { whiteBalanceCoefficients } from "../colorGrading";
import { AO_SETTINGS } from "../postEffects";
import type { CameraPassPlan } from "../passPlan";
import type { FrameGraphAmbientOcclusionTask } from "./ambientOcclusionPass";
import { BabylonAutoExposure, FrameGraphExposedPostProcessTask } from "./autoExposure";
import { BabylonBloom } from "./bloomPass";
import { viewSize, type CameraView } from "./cameraView";
import { FINISH_SAMPLERS, FINISH_SHADER, FINISH_UNIFORMS, TONE_MAPPING_CODE } from "./finishShader";
import type { BabylonLuts } from "./lutTextures";

/** A camera's effect passes (each null without it), its finish pass and the values it reads. */
export interface PostChain {
  /** Automatic exposure's passes (ADR 0686), or null without them. */
  exposure: BabylonAutoExposure | null;
  /** ADR 0719: the camera's ambient occlusion, a lighting input drawn before the render pass; its settings are set here. */
  ao: FrameGraphAmbientOcclusionTask | null;
  dof: FrameGraphDepthOfFieldTask | null;
  motionBlur: FrameGraphMotionBlurTask | null;
  /** ADR 0722: bloom's mip chain, which the finish pass composites, or null without it. */
  bloom: BabylonBloom | null;
  ca: FrameGraphChromaticAberrationTask | null;
  finish: FrameGraphCustomPostProcessTask;
  fxaa: FrameGraphFXAATask | null;
  /** The vec4s the finish pass reads, refreshed each frame. */
  finishValues: Record<string, [number, number, number, number]>;
  /** The camera's colour lookup table this frame (ADR 0111). */
  lutPath: string | null;
}

export interface PostChainOptions {
  index: number;
  view: CameraView;
  plan: CameraPassPlan;
  size: { width: number; height: number };
  geometry: FrameGraphGeometryRendererTask | null;
  /** ADR 0719: the camera's ambient occlusion pass (before the render pass), whose settings the chain keeps up to date. */
  ao: FrameGraphAmbientOcclusionTask | null;
  /** The image the chain starts from (after TAA or the upscaler), at `size`: the camera's output size. */
  source: FrameGraphTextureHandle;
  /** ADR 0780 §1.6: the upscaler's output-size linear view depth, which depth of field reads; null without it. */
  depthGuide?: FrameGraphTextureHandle | null;
  /** ADR 0780 §1.6: the upscaler's output-size encoded velocity (its coverage in alpha), which motion blur reads; null without it. */
  velocityGuide?: FrameGraphTextureHandle | null;
  /** Colour lookup tables for the finish pass (ADR 0111). */
  luts: BabylonLuts;
  /** Where automatic exposure's buffers and textures outside the graph go, to be freed with the graph (ADR 0686). */
  exposures: BabylonAutoExposure[];
}

/** Adds camera `o.index`'s effects (as its plan asks), its finish pass and FXAA to `graph`. */
export function addPostChain(graph: FrameGraph, scene: Scene, o: PostChainOptions): PostChain {
  const { index: i, view: v, plan, size, geometry } = o;
  const camera: TargetCamera = v.camera;
  const tm = graph.textureManager;
  const has = (pass: CameraPassPlan["passes"][number]) => plan.passes.includes(pass);
  let source = o.source;

  // ADR 0686: automatic exposure meters the anti-aliased image; the finish pass reads the adapted EV it leaves on the GPU.
  let exposure: BabylonAutoExposure | null = null;
  if (has("exposure")) {
    exposure = new BabylonAutoExposure(graph, scene, i, source, size);
    o.exposures.push(exposure);
  }

  const ao = o.ao;
  let dof: FrameGraphDepthOfFieldTask | null = null;
  if (has("dof") && geometry) {
    dof = new FrameGraphDepthOfFieldTask(`dof${i}`, graph, ThinDepthOfFieldEffectBlurLevel.Medium, true);
    dof.sourceTexture = source;
    dof.depthTexture = o.depthGuide ?? geometry.geometryViewDepthTexture;
    dof.camera = camera;
    graph.addTask(dof);
    source = dof.outputTexture;
  }
  // ADR 0685: object motion blur from the geometry pass's motion vectors; its strength and samples are set in `updatePostChain`.
  let motionBlur: FrameGraphMotionBlurTask | null = null;
  if (has("motionBlur") && geometry) {
    motionBlur = new FrameGraphMotionBlurTask(`motionBlur${i}`, graph);
    motionBlur.postProcess.isObjectBased = true;
    motionBlur.sourceTexture = source;
    motionBlur.velocityTexture = o.velocityGuide ?? geometry.geometryVelocityTexture;
    graph.addTask(motionBlur);
    source = motionBlur.outputTexture;
  }
  // ADR 0722: bloom reads this image; the finish pass adds its result. Its threshold, scatter and exposure are set each
  // frame (`updatePostChain`), before the graph first runs.
  let bloom: BabylonBloom | null = null;
  if (has("bloom")) bloom = new BabylonBloom(graph, scene, { index: i, source, size, exposure, placeholder: () => o.luts.identity() });
  let ca: FrameGraphChromaticAberrationTask | null = null;
  if (has("ca")) {
    ca = new FrameGraphChromaticAberrationTask(`ca${i}`, graph);
    ca.sourceTexture = source;
    graph.addTask(ca);
    source = ca.outputTexture;
  }

  const webgpu = scene.getEngine().isWebGPU;
  const finish = new FrameGraphExposedPostProcessTask(`finish${i}`, graph, {
    name: FINISH_SHADER,
    fragmentShader: FINISH_SHADER,
    useShaderStore: true,
    shaderLanguage: webgpu ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    uniforms: [...FINISH_UNIFORMS], // a copy: Babylon adds the vertex stage's "scale" to the list it's given
    samplers: [...FINISH_SAMPLERS],
  });
  const finishValues: Record<string, [number, number, number, number]> = { balance: [1, 1, 1, 0] };
  const luts = o.luts;
  const chain: PostChain = { exposure, ao, dof, motionBlur, bloom, ca, finish, fxaa: null, finishValues, lutPath: null };
  finish.onApplyObservable.add((effect: Effect) => {
    // The camera's colour lookup table once loaded (ADR 0111), else the identity table at intensity 0.
    const path = chain.lutPath;
    const lut = path ? luts.get(path) : null;
    effect.setTexture(FINISH_SAMPLERS[0], lut?.texture ?? luts.identity());
    if (!exposure) effect.setTexture(FINISH_SAMPLERS[1], luts.identity()); // unread while autoExposure.x is 0 (ADR 0686)
    if (!bloom) effect.setTexture(FINISH_SAMPLERS[2], luts.identity()); // unread while bloomMix.z is 0 (ADR 0722)
    const l = finishValues.lut ?? [0, 2, 0, 0];
    effect.setFloat4("lut", lut ? l[0] : 0, lut?.size ?? 2, 0, 0);
    for (const u of FINISH_UNIFORMS) {
      if (u === "lut") continue;
      const [x, y, z, w] = finishValues[u] ?? [0, 0, 0, 0];
      effect.setFloat4(u, x, y, z, w);
    }
  });
  finish.sourceTexture = source;
  exposure?.bindTo(finish);
  // The bloom is half the camera's size: sampled bilinearly.
  if (bloom) finish.handles.push({ name: FINISH_SAMPLERS[2]!, handle: bloom.output, sampling: Constants.TEXTURE_BILINEAR_SAMPLINGMODE });
  // A render texture asset (ADR 0109) is the whole target; otherwise the camera's rectangle of the canvas.
  const output = v.target ? tm.importTexture(`target${i}`, v.target.texture) : backbufferColorTextureHandle;
  const viewport = { x: v.viewport.x, y: v.viewport.y, width: v.viewport.width, height: v.viewport.height };
  if (i > 0 && !v.clear) finish.postProcess.alphaMode = Constants.ALPHA_COMBINE; // an overlay camera blends over the ones before
  if (plan.finishToLdr) {
    finish.targetTexture = tm.createRenderTargetTexture(`ldr${i}`, { size, sizeIsPercentage: false, options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_UNSIGNED_BYTE], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [`ldr${i}`] } });
    graph.addTask(finish);
    const fxaa = new FrameGraphFXAATask(`fxaa${i}`, graph);
    fxaa.sourceTexture = finish.outputTexture;
    fxaa.targetTexture = output;
    if (!v.target) fxaa.viewport = viewport;
    if (i > 0 && !v.clear) fxaa.postProcess.alphaMode = Constants.ALPHA_COMBINE;
    graph.addTask(fxaa);
    chain.fxaa = fxaa;
  } else {
    finish.targetTexture = output;
    if (!v.target) finish.viewport = viewport;
    graph.addTask(finish);
  }
  return chain;
}

/** Each frame: the effects' settings and the finish pass's values from the view's effects, exposure and tone mapping. */
export function updatePostChain(t: PostChain, v: CameraView, engine: AbstractEngine): void {
  const e = v.effects;
  if (t.motionBlur && e?.motionBlur) {
    const blur = t.motionBlur.postProcess;
    blur.motionStrength = e.motionBlur.intensity;
    // Only on a change: the sample count is a shader define, so setting it recompiles.
    if (blur.motionBlurSamples !== e.motionBlur.samples) blur.motionBlurSamples = e.motionBlur.samples;
  }
  if (t.ao && e?.ambientOcclusion) {
    t.ao.ssao.totalStrength = e.ambientOcclusion.intensity * 0.5;
    t.ao.ssao.radius = e.ambientOcclusion.radius;
    // Only on a change: Babylon's setter recompiles and draws a new random kernel (the AO noise shimmered every frame).
    const samples = AO_SETTINGS[e.ambientOcclusion.quality].samples;
    if (t.ao.ssao.samples !== samples) t.ao.ssao.samples = samples;
  }
  if (t.dof && e?.depthOfField) {
    const d = t.dof.depthOfField;
    d.focusDistance = e.depthOfField.focusDistance * 1000; // Babylon's is in millimetres
    d.focalLength = 50;
    d.fStop = Math.max(0.5, e.depthOfField.focusRange / Math.max(0.1, e.depthOfField.bokehScale));
  }
  if (t.ca && e?.chromaticAberration) {
    t.ca.postProcess.aberrationAmount = e.chromaticAberration.amount * viewSize(v, engine).width;
  }
  const f = t.finishValues;
  const g = e?.colorGrading;
  // ADR 0722: graded after exposure; brightness in stops, contrast a slope in log2 around mid grey (-1 to 1).
  const finite = (n: number | undefined) => (n !== undefined && Number.isFinite(n) ? n : 0);
  f.grade = [finite(g?.brightness), Math.min(1, Math.max(-1, finite(g?.contrast))), finite(g?.saturation), (finite(g?.hue) * Math.PI) / 180];
  const wb = g && (g.temperature || g.tint) ? whiteBalanceCoefficients(g.temperature, g.tint) : null;
  f.balance = wb ? [wb[0], wb[1], wb[2], 0] : [1, 1, 1, 0];
  // An HDR render texture (ADR 0109) keeps linear colour: no tone mapping, clamp or sRGB encode.
  f.tone = [v.exposure, v.target?.hdr ? -1 : TONE_MAPPING_CODE[v.toneMapping], e?.vignette ? 1 : 0, v.overdraw ? 1 : 0];
  f.vignetteShape = [e?.vignette?.darkness ?? 0, e?.vignette?.offset ?? 0, 0, 0];
  // ADR 0686: with automatic exposure, `tone.x` is its compensation on top of the adapted EV.
  if (t.exposure && e?.autoExposure) {
    const pos = v.camera.globalPosition;
    t.exposure.prepare(e.autoExposure, engine.getDeltaTime() / 1000, pos.x, pos.y, pos.z);
  }
  const auto = !!(t.exposure && e?.autoExposure);
  f.autoExposure = [auto ? 1 : 0, 0, 0, 0];
  // ADR 0722: bloom's threshold is on the exposed image, so its prefilter applies the exposure the finish pass does.
  if (t.bloom && e?.bloom) t.bloom.update(e.bloom.threshold, e.bloom.radius, v.exposure, auto);
  f.bloomMix = t.bloom && e?.bloom ? [bloomWeight(e.bloom.intensity), Math.max(0, Number.isFinite(e.bloom.threshold) ? e.bloom.threshold : 0.9), 1, 0] : [0, 0, 0, 0];
  t.lutPath = e?.lut?.path ?? null;
  f.lut = [e?.lut?.intensity ?? 0, 2, 0, 0];
  const b = v.backdrop;
  f.backdrop = b ? [b.r, b.g, b.b, 1] : [0, 0, 0, 0];
}
