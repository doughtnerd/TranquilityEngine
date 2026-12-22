/**
 * Screen-space ambient occlusion as a lighting input on the Babylon backend (ADR 0719): one camera's SSAO, computed from
 * the geometry pass's view depth and normals after the geometry pass and before the render pass, and blurred, into a
 * texture of occlusion factors (1 open … 0 occluded). Lit materials read it in the render pass and darken only their
 * ambient and environment light with it (`ambientOcclusionMaterial.ts`), as HDRP and Unreal apply SSAO to indirect
 * lighting: direct sunlight, emissive surfaces and world-space UI are left alone.
 *
 * Babylon's SSAO2 pipeline task runs the same three passes, then multiplies the finished image by the result (a post
 * effect over everything, which darkened lit and emissive pixels as much as shaded ones and was all but invisible on
 * sky-lit ground). This task runs those passes on its own `ThinSSAO2RenderingPipeline`, without the combine, so its
 * settings (strength, radius, samples) are set where they were.
 *
 * ADR 0780 §2.2, the internal viewport: the three passes draw the sub-rectangle of their targets the camera's
 * `ViewportScale` covers this frame (Babylon's post-process tasks take a relative `viewport`), and Babylon's SSAO2
 * shader is made to read through it, per task, with Babylon's own hook for a post process's shader code
 * (`EffectWrapper.RegisterShaderCodeProcessing`): every depth, normal and occlusion read goes through `mycoViewUv`
 * (clamped half a texel inside), and the blur steps a texel drawn. Its kernel is in metres, so nothing else follows the
 * scale. Without a viewport the task draws its whole targets (full scale).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphSSAO2BlurTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/ssao2BlurTask.js";
import { FrameGraphSSAO2Task } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/ssao2Task.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import type { IViewportLike } from "@babylonjs/core/Maths/math.like.js";
import { ThinSSAO2RenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/thinSSAO2RenderingPipeline.js";
import { shaderSource } from "../shaderSource/shaderSource";
import { VIEWPORT_SCALE_KSL, VIEWPORT_SCALE_UNIFORMS, ViewportScale } from "./viewportScale";

/** The helpers SSAO2's reads go through: the viewport's, and `mycoAoUv` for the occlusion's own (smaller) targets. */
const AO_VIEW = shaderSource(
  VIEWPORT_SCALE_KSL,
  /* KSL */ `
// mycoAoTexel: one texel of the occlusion's targets (as allocated) in UV, -, -
UNIFORM(KV4, mycoAoTexel);
FN(KV2, mycoAoUv, KV2 uv) { return mycoViewUvAt(uv, UNI(mycoAoTexel).xy); }
`,
);
const AO_UNIFORMS = [...VIEWPORT_SCALE_UNIFORMS, "mycoAoTexel"];
/** Babylon's SSAO2 reads (both languages): the full-size depth and normals, and the occlusion's own targets. */
const READ_GLSL = /textureLod\((depthSampler|normalSampler|textureSampler|image),([\w.+-]+),0\.0\)/g;
const READ_WGSL = /textureSampleLevel\((depthSampler|normalSampler|textureSampler|image),(\w+),([\w.+-]+),0\.0\)/g;
/** The blur's step, one texel of its target across or down. */
const STEP_ACROSS = /\(1\.0\/((?:uniforms\.)?outSize),0\.0\)/;
const STEP_DOWN = /\(0\.0,1\.0\/((?:uniforms\.)?outSize)\)/;

/** Babylon's SSAO2 fragment shader (either pass, either language) reading through the internal viewport. */
function viewportAware(code: string): string {
  const wgsl = code.includes("varying vUV: vec2f;");
  const varying = wgsl ? "varying vUV: vec2f;" : "varying vec2 vUV;";
  const reads = code.match(wgsl ? READ_WGSL : READ_GLSL)?.length ?? 0;
  if (!code.includes(varying) || reads < 3 || code.includes("#ifdef BLUR") !== (STEP_ACROSS.test(code) && STEP_DOWN.test(code))) {
    throw new Error("Babylon's SSAO2 shader changed: check ambientOcclusionPass.ts");
  }
  const u = wgsl ? "uniforms." : "";
  const at = (sampler: string, uv: string) => (sampler === "depthSampler" || sampler === "normalSampler" ? `mycoViewUv(${uv})` : `mycoAoUv(${uv})`);
  const patched = wgsl
    ? code.replace(READ_WGSL, (_, t: string, s: string, uv: string) => `textureSampleLevel(${t},${s},${at(t, uv)},0.0)`)
    : code.replace(READ_GLSL, (_, t: string, uv: string) => `textureLod(${t},${at(t, uv)},0.0)`);
  return patched
    .replace(varying, `${varying}\n${AO_VIEW.text(wgsl ? "wgsl" : "glsl")}\n`)
    .replace(STEP_ACROSS, (_, size: string) => `(1.0/(${size}*${u}mycoViewport.x),0.0)`)
    .replace(STEP_DOWN, (_, size: string) => `(0.0,1.0/(${size}*${u}mycoViewport.y))`);
}

/** Each task's own name for Babylon's shader-code hook (it is keyed by the post processes' names). */
let tasksMade = 0;

/** @internal One camera's ambient occlusion: SSAO and its two blur passes, its output the blurred occlusion. */
export class FrameGraphAmbientOcclusionTask extends FrameGraphTask {
  /** The settings (strength, radius, samples), as Babylon's SSAO2 pipeline task has them. */
  readonly ssao: ThinSSAO2RenderingPipeline;
  /** The geometry pass's view depth and normals. */
  depthTexture?: FrameGraphTextureHandle;
  normalTexture?: FrameGraphTextureHandle;
  camera?: Camera;
  /**
   * ADR 0780 §2.2: the camera's internal viewport (dynamic resolution), read each frame (`size` is then its allocated
   * size); null: the whole of each target (full scale). Set before the graph records.
   */
  viewport: ViewportScale | null = null;
  /** The occlusion, `ratio` of the camera's size: what lit materials read. */
  readonly outputTexture: FrameGraphTextureHandle;
  private readonly main: FrameGraphSSAO2Task;
  private readonly blurX: FrameGraphSSAO2BlurTask;
  private readonly blurY: FrameGraphSSAO2BlurTask;
  /** The post processes' names, under which Babylon's shader-code hook holds this task's patch and bindings. */
  private readonly hooked: string[];
  /** The viewport the passes draw in: `viewport`, or one at full scale over `size` (record). */
  private view: ViewportScale;
  /** The occlusion targets' size. */
  private readonly aoWidth: number;
  private readonly aoHeight: number;

  constructor(
    name: string,
    frameGraph: FrameGraph,
    private readonly size: { width: number; height: number },
    private readonly ratio: number,
  ) {
    super(name, frameGraph);
    this.aoWidth = Math.max(1, Math.floor(size.width * ratio));
    this.aoHeight = Math.max(1, Math.floor(size.height * ratio));
    this.view = fullScale(size);
    // Babylon names the pipeline's post processes after it; a name of this task's own keeps another graph's task of the
    // same name (a rebuild) from taking or dropping this one's hook.
    const id = `${name}#${tasksMade++}`;
    this.hooked = [id, `${id} BlurX`, `${id} BlurY`];
    const bind = (_: string, effect: Effect): void => {
      this.view.bind(effect);
      effect.setFloat4("mycoAoTexel", 1 / this.aoWidth, 1 / this.aoHeight, 0, 0);
    };
    for (const hooked of this.hooked) {
      EffectWrapper.RegisterShaderCodeProcessing(hooked, {
        processCodeAfterIncludes: (_, shaderType, code) => (shaderType === "fragment" ? viewportAware(code) : code),
        // Its own define, so a compiled effect is never shared with an unpatched SSAO2 of the same settings.
        defineCustomBindings: (_, defines, uniforms) => {
          uniforms.push(...AO_UNIFORMS);
          return `${defines ?? ""}\n#define MYCO_VIEWPORT\n`;
        },
        bindCustomBindings: bind,
      });
    }
    this.ssao = new ThinSSAO2RenderingPipeline(id, frameGraph.scene);
    const pipeline = this.ssao as unknown as { _ssaoPostProcess: never; _ssaoBlurXPostProcess: never; _ssaoBlurYPostProcess: never };
    this.main = new FrameGraphSSAO2Task(`${name} SSAO`, frameGraph, pipeline._ssaoPostProcess);
    this.blurX = new FrameGraphSSAO2BlurTask(`${name} blur X`, frameGraph, true, pipeline._ssaoBlurXPostProcess);
    this.blurY = new FrameGraphSSAO2BlurTask(`${name} blur Y`, frameGraph, false, pipeline._ssaoBlurYPostProcess);
    // This frame's sub-rectangle, relative, read live when each pass draws.
    const rect = viewportRect(() => this.view);
    this.main.viewport = this.blurX.viewport = this.blurY.viewport = rect;
    this.outputTexture = frameGraph.textureManager.createDanglingHandle();
  }

  override getClassName(): string {
    return "FrameGraphAmbientOcclusionTask";
  }

  override isReady(): boolean {
    return this.ssao.isReady();
  }

  override record(): void {
    const { depthTexture: depth, normalTexture: normal, camera } = this;
    if (depth === undefined || normal === undefined || camera === undefined) throw new Error(`FrameGraphAmbientOcclusionTask "${this.name}": depthTexture, normalTexture and camera are required`);
    this.view = this.viewport ?? fullScale(this.size);
    const tm = this._frameGraph.textureManager;
    const target = (name: string) =>
      tm.createRenderTargetTexture(name, {
        size: { width: this.aoWidth, height: this.aoHeight },
        sizeIsPercentage: false,
        options: { createMipMaps: false, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA], samples: 1, useSRGBBuffers: [false], labels: [name] },
      });
    // The SSAO pass reads only depth and normals; its source names the depth for its size and sampling.
    const occlusion = target(`${this.name} SSAO`);
    this.main.sourceTexture = depth;
    this.main.depthTexture = depth;
    this.main.normalTexture = normal;
    this.main.camera = camera;
    this.main.targetTexture = occlusion;
    this.main.record(true);
    const blurredX = target(`${this.name} blur X`);
    this.blurX.sourceTexture = occlusion;
    this.blurX.depthTexture = depth;
    this.blurX.sourceSamplingMode = Constants.TEXTURE_BILINEAR_SAMPLINGMODE;
    this.blurX.targetTexture = blurredX;
    this.blurX.record(true);
    const blurred = target(`${this.name} occlusion`);
    this.blurY.sourceTexture = blurredX;
    this.blurY.depthTexture = depth;
    this.blurY.sourceSamplingMode = Constants.TEXTURE_BILINEAR_SAMPLINGMODE;
    this.blurY.targetTexture = blurred;
    this.blurY.record(true);
    tm.resolveDanglingHandle(this.outputTexture, blurred);
    // ADR 0821: `disabled` for a frame (its camera has ambient occlusion off, the view's slot holds the pass for
    // another), nothing is drawn: lit materials then read "no occlusion" (`BabylonFrame.ambientOcclusionMask`), not this
    // target. The same target and reads as the passes above, so the graph keeps the same textures either way.
    const idle = this._frameGraph.addRenderPass(`${this.name}_disabled`, true);
    idle.addDependencies(depth);
    idle.addDependencies(normal);
    idle.setRenderTarget(blurred);
    idle.setExecuteFunc(() => {});
  }

  override dispose(): void {
    this.main.dispose();
    this.blurX.dispose();
    this.blurY.dispose();
    this.ssao.dispose();
    for (const hooked of this.hooked) EffectWrapper.RegisterShaderCodeProcessing(hooked);
    super.dispose();
  }
}

/** A viewport at full scale over `size`: every target drawn whole. */
function fullScale(size: { width: number; height: number }): ViewportScale {
  const v = new ViewportScale();
  v.configure(size.width, size.height, 1);
  return v;
}

/** The viewport's sub-rectangle as Babylon's relative viewport, read live when a pass draws (it allocates nothing). */
function viewportRect(view: () => ViewportScale): IViewportLike {
  return {
    x: 0,
    y: 0,
    get width() {
      return view().viewportWidth;
    },
    get height() {
      return view().viewportHeight;
    },
  };
}
