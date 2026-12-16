/**
 * Screen-space global illumination on the Babylon frame graph (ADR 0687 §3): one task per camera running the passes of
 * `ssgiShaders.ts` (trace, accumulate, blur across and down, composite) and keeping two histories, the accumulation and
 * the lit colour the next frame's rays gather (the composite's output at the trace's resolution). The rules (the
 * qualities, the frame's samples) are in `render/ssgi.ts`; the frame graph makes the task from the camera's pass plan
 * and sets its values each frame (`prepare`), without a rebuild.
 *
 * ADR 0780 §2.2: every pass draws into the sub-rectangle of its target the camera's `ViewportScale` covers this frame
 * (dynamic resolution), reads through `ssgiShaders.ts`'s clamped helpers, and the accumulation and the lit colour are
 * read back in last frame's sub-rectangle. Without a `viewport` the task draws all of its targets (full scale).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { IViewportLike } from "@babylonjs/core/Maths/math.like.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import type { PostEffects } from "../postEffects";
import { skippedDraws } from "./asyncPipelines";
import type { AdaptedEv } from "./autoExposure";
import { SSGI_HISTORY_WEIGHT, SSGI_MAX_RAYS, SSGI_THICKNESS_SHARE, ssgiSamples } from "../ssgi";
import { SSGI_PASSES, ssgiTracePass, type SSGIPassShader } from "./ssgiShaders";
import { ViewportScale } from "./viewportScale";

/** The accumulation's history is rejected where its depth differs from the pixel's by more than this share. */
const DEPTH_TOLERANCE = 0.1;

function passEffect(frameGraph: FrameGraph, pass: SSGIPassShader): EffectWrapper {
  const engine = frameGraph.engine;
  return new EffectWrapper({
    engine,
    name: pass.name,
    fragmentShader: pass.name,
    useShaderStore: true,
    useAsPostProcess: true,
    allowEmptySourceTexture: true,
    shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    uniforms: [...pass.uniforms],
    samplers: [...pass.samplers],
  });
}

/**
 * One camera's SSGI. Set its inputs (the colour drawn so far and the geometry pass's view depth, view normals, albedo
 * and linear motion vectors), the camera and the quality's resolution share and rays before the graph records it;
 * `outputTexture` holds the colour with the bounced light added.
 */
export class FrameGraphSSGITask extends FrameGraphTask {
  sourceTexture: FrameGraphTextureHandle | undefined;
  depthTexture: FrameGraphTextureHandle | undefined;
  normalTexture: FrameGraphTextureHandle | undefined;
  albedoTexture: FrameGraphTextureHandle | undefined;
  velocityTexture: FrameGraphTextureHandle | undefined;
  camera: Camera | undefined;
  /**
   * ADR 0762: automatic exposure's adapted EV (`BabylonAutoExposure.adaptedEv`), or null without it: what a ray gathers is
   * held under a luminance after the exposure. Set before the graph records.
   */
  exposureEv: AdaptedEv | null = null;
  /**
   * ADR 0780 §2.2: the camera's internal viewport (dynamic resolution), read each frame; null: the whole of every target
   * (full scale). Set before the graph records.
   */
  viewport: ViewportScale | null = null;
  readonly outputTexture: FrameGraphTextureHandle;

  private readonly trace: EffectWrapper;
  private readonly accumulate: EffectWrapper;
  private readonly blur: EffectWrapper;
  private readonly composite: EffectWrapper;
  /** This frame's values (`prepare`). */
  private readonly samples = new Float32Array(2 * SSGI_MAX_RAYS);
  private intensity = 1;
  private radius = 5;
  private historyWeight = 0;
  /** 1 when the lit colour the trace gathers is last frame's of this view; 0 after a cut or before the first frame drew. */
  private gather = 0;
  /** Whether the task has drawn since it recorded: a graph's histories hold nothing of this view before (ADR 0762). */
  private drawn = false;
  /** The engine's skipped draws as the trace began (`asyncPipelines.ts`). */
  private skippedBefore = -1;
  private frame = 0;
  /** This frame's exposure (the compensation with automatic exposure) and whether automatic exposure meters it. */
  private exposure = 1;
  private autoExposure = false;
  /** The lit-colour history's read side (last frame's), wrapped to bind it from a pass that doesn't draw into it. */
  private readonly litRead = new ThinTexture(null);
  private traceSize = { width: 1, height: 1 };
  /** The viewport the passes draw in: `viewport`, or one at full scale over the source's size (record). */
  private view = new ViewportScale();
  /** This frame's sub-rectangle, relative to each target (Babylon's viewport, read as each pass sets it). */
  private readonly rect: IViewportLike = { x: 0, y: 0, width: 1, height: 1 };

  constructor(
    name: string,
    frameGraph: FrameGraph,
    /** The share of the camera's resolution the trace, accumulation and blur run at. */
    readonly ratio: number,
    /** Rays per pixel (1 or 2). */
    readonly rays: number,
  ) {
    super(name, frameGraph);
    this.trace = passEffect(frameGraph, ssgiTracePass(rays));
    this.accumulate = passEffect(frameGraph, SSGI_PASSES.accumulate);
    this.blur = passEffect(frameGraph, SSGI_PASSES.blur);
    this.composite = passEffect(frameGraph, SSGI_PASSES.composite);
    this.outputTexture = frameGraph.textureManager.createDanglingHandle();
  }

  override getClassName(): string {
    return "MycoSSGITask";
  }

  override isReady(): boolean {
    return this.trace.isReady() && this.accumulate.isReady() && this.blur.isReady() && this.composite.isReady();
  }

  /**
   * This frame's exposure, as the finish pass applies it: `exposure` alone, or with `auto` the compensation on top of
   * the adapted EV (used only with `exposureEv`). Allocates nothing.
   */
  setExposure(exposure: number, auto: boolean): void {
    this.exposure = exposure > 0 && Number.isFinite(exposure) ? exposure : 1;
    this.autoExposure = auto;
  }

  /**
   * This frame's values: the camera's SSGI settings, and whether its pose is a cut from the last (the accumulation
   * starts again, and nothing is gathered from last frame's colour). In the first frame after the graph recorded the
   * task, its histories hold nothing of this view, so that frame is a cut too. Allocates nothing.
   */
  prepare(ssgi: NonNullable<PostEffects["ssgi"]>, cut: boolean): void {
    const fresh = cut || !this.drawn;
    this.intensity = ssgi.intensity;
    this.radius = ssgi.radius;
    this.historyWeight = fresh ? 0 : SSGI_HISTORY_WEIGHT;
    this.gather = fresh ? 0 : 1;
    ssgiSamples(this.frame++, this.rays, this.samples);
  }

  record(): void {
    const { sourceTexture: source, depthTexture: depth, normalTexture: normal, albedoTexture: albedo, velocityTexture: velocity } = this;
    if (source === undefined || depth === undefined || normal === undefined || albedo === undefined || velocity === undefined || !this.camera) {
      throw new Error(`SSGI task "${this.name}": source, depth, normal, albedo and velocity textures and the camera are required`);
    }
    const g = this._frameGraph;
    const tm = g.textureManager;
    this.drawn = false; // new histories: the next frame starts them again
    const full = tm.getTextureDescription(source).size;
    const size = { width: Math.max(1, Math.round(full.width * this.ratio)), height: Math.max(1, Math.round(full.height * this.ratio)) };
    this.traceSize = size;
    if (this.viewport) this.view = this.viewport;
    else {
      this.view = new ViewportScale();
      this.view.configure(full.width, full.height, 1);
    }
    const target = (label: string, history = false, s = size) =>
      tm.createRenderTargetTexture(`${this.name}_${label}`, {
        size: s,
        sizeIsPercentage: false,
        isHistoryTexture: history,
        options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [`${this.name}_${label}`] },
      });
    const traced = target("trace");
    const accumulated = target("accumulate", true);
    const blurX = target("blurX");
    const blurY = target("blurY");
    const lit = target("lit", true);
    tm.resolveDanglingHandle(this.outputTexture, target("output", false, full));

    const camera = this.camera;
    const ev = this.exposureEv;
    const traceInputs = [depth, normal, velocity];
    if (ev?.handle !== undefined) traceInputs.push(ev.handle);
    this.fullScreen("trace", traced, traceInputs, this.trace, (context, effect) => {
      const p = camera.getProjectionMatrix().m;
      const ortho = p[11] === 0 && p[15] === 1;
      effect.setFloat4("ssgiProj", p[0]!, p[5]!, ortho ? p[12]! : p[8]!, ortho ? p[13]! : p[9]!);
      effect.setFloat4("ssgiInfo", ortho ? 1 : 0, this.radius, camera.maxZ, this.radius * SSGI_THICKNESS_SHARE);
      effect.setFloat4("ssgiFrame", this.drawnWidth(), this.drawnHeight(), camera.minZ, this.gather);
      const auto = this.autoExposure && !!ev;
      effect.setFloat4("ssgiExposure", this.exposure, auto ? 1 : 0, 0, 0);
      // The adapted EV, or any texture while `ssgiExposure.y` is 0 (unread).
      if (ev?.texture) effect.setTexture("ssgiExposureSampler", ev.texture);
      else context.bindTextureHandle(effect, "ssgiExposureSampler", ev?.handle ?? depth);
      this.skippedBefore = skippedDraws(g.engine);
      const s = this.samples;
      effect.setFloat4("ssgiSamples", s[0]!, s[1]!, s[2]!, s[3]!);
      context.bindTextureHandle(effect, "ssgiDepth", depth);
      context.bindTextureHandle(effect, "ssgiNormal", normal);
      context.bindTextureHandle(effect, "ssgiVelocity", velocity);
      // The lit colour as last frame left it: the frame graph binds a history's read side only to a pass drawing into it.
      const read = tm.getTextureFromHandle(lit);
      if (read) {
        this.litRead._texture = read;
        effect.setTexture("ssgiLit", this.litRead);
      } else context.bindTextureHandle(effect, "ssgiLit", lit);
    });
    this.fullScreen("accumulate", accumulated, [traced, velocity], this.accumulate, (context, effect) => {
      effect.setFloat4("ssgiTemporal", this.historyWeight, DEPTH_TOLERANCE, 0, 0);
      context.setTextureSamplingMode(accumulated, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
      context.bindTextureHandle(effect, "ssgiCurrent", traced);
      context.bindTextureHandle(effect, "ssgiHistory", accumulated); // drawing into it: its read side, last frame's
      context.bindTextureHandle(effect, "ssgiVelocity", velocity);
    });
    this.fullScreen("blurX", blurX, [accumulated, normal], this.blur, (context, effect) => {
      effect.setFloat4("ssgiBlur", 1 / this.drawnWidth(), 0, 0, 0);
      context.bindTextureHandle(effect, "ssgiInput", accumulated);
      context.bindTextureHandle(effect, "ssgiNormal", normal);
    });
    this.fullScreen("blurY", blurY, [blurX, normal], this.blur, (context, effect) => {
      effect.setFloat4("ssgiBlur", 0, 1 / this.drawnHeight(), 0, 0);
      context.bindTextureHandle(effect, "ssgiInput", blurX);
      context.bindTextureHandle(effect, "ssgiNormal", normal);
    });
    this.fullScreen("composite", this.outputTexture, [source, blurY, albedo], this.composite, (context, effect) => {
      effect.setFloat4("ssgiComposite", this.intensity, 0, 0, 0);
      context.setTextureSamplingMode(blurY, Constants.TEXTURE_BILINEAR_SAMPLINGMODE); // upsampled
      context.bindTextureHandle(effect, "ssgiColor", source);
      context.bindTextureHandle(effect, "ssgiResult", blurY);
      context.bindTextureHandle(effect, "ssgiAlbedo", albedo);
    });
    // The lit colour the next frame's rays gather: this frame's result, at the trace's resolution.
    const keep = g.addRenderPass(`${this.name}_keepLit`);
    keep.setRenderTarget(lit);
    keep.addDependencies(this.outputTexture);
    keep.setExecuteFunc((context) => context.copyTexture(this.outputTexture));
    // Babylon requires a task's last enabled pass to target the same texture as its disabled pass (it threw "The output
    // texture of the task is different when it is enabled or disabled" and the graph never built): this pass names the
    // output as the task's last target and draws nothing.
    const output = g.addRenderPass(`${this.name}_output`);
    output.setRenderTarget(this.outputTexture);
    output.addDependencies(lit);
    // ADR 0762: the histories hold this view once every pass drew in a frame (none skipped while its pipeline compiled).
    output.setExecuteFunc(() => {
      if (!this.drawn && this.skippedBefore === skippedDraws(g.engine)) this.drawn = true;
      this.skippedBefore = -1;
    });

    const disabled = g.addRenderPass(`${this.name}_disabled`, true);
    disabled.addDependencies(source);
    disabled.setRenderTarget(this.outputTexture);
    disabled.setExecuteFunc((context) => context.copyTexture(source));
  }

  /** The trace's width this frame, in texels drawn (its sub-rectangle's). */
  private drawnWidth(): number {
    return Math.max(1, Math.round(this.traceSize.width * this.view.viewportWidth));
  }

  private drawnHeight(): number {
    return Math.max(1, Math.round(this.traceSize.height * this.view.viewportHeight));
  }

  /**
   * A full-screen pass drawing `wrapper` into this frame's sub-rectangle of `target` (as Babylon's post-process task
   * does with its `viewport`), reading `inputs`, bound by `bind` and the viewport's helpers.
   */
  private fullScreen(label: string, target: FrameGraphTextureHandle, inputs: FrameGraphTextureHandle[], wrapper: EffectWrapper, bind: (context: FrameGraphRenderContext, effect: Effect) => void): void {
    const pass = this._frameGraph.addRenderPass(`${this.name}_${label}`);
    pass.setRenderTarget(target);
    pass.addDependencies(inputs);
    pass.setExecuteFunc((context) => {
      const effect = wrapper.drawWrapper.effect;
      if (!effect) return;
      const view = this.view;
      this.rect.width = view.viewportWidth;
      this.rect.height = view.viewportHeight;
      context.setViewport(this.rect);
      context.applyFullScreenEffect(
        wrapper.drawWrapper,
        () => {
          bind(context, effect);
          view.bind(effect);
          effect.setFloat4("ssgiTexel", 1 / this.traceSize.width, 1 / this.traceSize.height, 0, 0);
          wrapper.bind();
        },
        undefined,
        false,
        false,
        false,
        true, // the viewport set above
      );
    });
  }

  override dispose(): void {
    this.trace.dispose();
    this.accumulate.dispose();
    this.blur.dispose();
    this.composite.dispose();
    super.dispose();
  }
}
