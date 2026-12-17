/**
 * The temporal upscaler on the Babylon frame graph (ADR 0780 §1.3): `FrameGraphMycoUpscaleTask` takes TAA's place when a
 * camera's plan has `upscale`, reconstructing the internal image to the camera's output size with FSR 2.2's algorithm
 * (the shaders, their port and AMD's MIT notice are `upscalerShaders.ts`). Three full-screen passes a frame:
 *
 * 1. **Prepare** (internal resolution, into this frame's sub-rectangle of the max-size targets): dilated depth and
 *    velocity, lock luma, and the masks (dilated reactive, disocclusion, accumulation). The dilated depth and velocity
 *    are history textures: this frame reads last frame's (the gather that stands in for FSR 2's scatter).
 * 2. **Accumulate** (output resolution): upsample, reproject, rectify, lock, blend; writes the colour history, the lock
 *    status and the luma history (each a history texture: this frame reads last frame's).
 * 3. **Sharpen** (output resolution): RCAS (FSR 1's), into the task's output. With `sharpening` 0 it copies the history.
 *
 * With `guides` (the plan has depth of field or motion blur), a fourth pass at the output resolution writes the guides
 * (ADR 0780 §1.6) those effects read in place of the internal textures: the depth guide and the velocity guide (Babylon's
 * encoded velocity with its coverage in alpha, which its motion blur scales the velocity by). A pass of its own: the
 * accumulate pass already writes three targets, and WebGL2 guarantees four.
 *
 * **Jitter** (ADR 0780 §1.5): Halton (2, 3) over `jitterPhaseCount(internal, output)` phases, stepping one phase a frame
 * when the count changes (`stepPhaseCount`, as FSR 2's `ffx_fsr2.cpp:916-930`), offset in internal pixels and put into
 * the materials (`taaJitter.ts`) in clip space, `2 · offset / internalSize`, only while the camera's own internal passes
 * draw (`hook`). Around the same passes the camera draws into its sub-rectangle (`camera.viewport`, which Babylon's object
 * renderer reads: `objectRenderer.js:482-521`) and its materials sample with the mip bias (`mipBias.ts`, FSR 2's README
 * "Mipmap biasing": `log2(internal / output) − 1` while upscaling, 0 at Native AA, plus the project's offset).
 *
 * **History** starts again on a camera cut (`prepare(cut, …)`) and in a graph just built (a resize rebuilds it), and until
 * an accumulate pass has drawn (one skipped while its pipeline compiled, ADR 0698 §5, leaves the history unwritten).
 *
 * Godot 4 does the same per frame for its FSR 2 effect (`servers/rendering/renderer_viewport.cpp:279-294`: phases, jitter,
 * mip bias). Nothing here allocates per frame.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { Matrix, type Vector2 } from "@babylonjs/core/Maths/math.vector.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { haltonOffset, jitterPhaseCount, mipBias, stepPhaseCount } from "../upscaling";
import { skippedDraws } from "./asyncPipelines";
import type { AdaptedEv } from "./autoExposure";
import { setMipBias } from "./mipBias";
import { sceneJitter, type PixelJitter } from "./taaJitter";
import { depthClipFovFactor, rcasSharpness, UPSCALER_ACCUMULATE, UPSCALER_GUIDES, UPSCALER_PREPARE, UPSCALER_SHARPEN, type UpscalerShader } from "./upscalerShaders";
import type { ViewportScale } from "./viewportScale";

/** What a full-screen pass's context offers beyond its typings: binding its target now (so a viewport set after holds). */
interface ContextInternals {
  _applyRenderTarget(): void;
}

/** What a camera offers beyond its typings: whether its projection is frozen (`freezeProjectionMatrix`). */
interface CameraInternals {
  _doNotComputeProjectionMatrix: boolean;
}

/** The sub-rectangle `drawInViewport` draws into, reused. */
const SUB_RECT = new Viewport(0, 0, 1, 1);

/**
 * A full-screen pass drawn into this frame's sub-rectangle of a max-size target (ADR 0780 §2.1): its render target bound,
 * the engine's viewport set to `viewport`'s share of it, then the effect drawn without resetting the viewport (Babylon's
 * full-screen passes reset it to the whole target unless asked not to: `frameGraphRenderContext.js:196-247`). Returns
 * whether the effect drew (false while it compiles). Allocates nothing.
 */
export function drawInViewport(context: FrameGraphRenderContext, engine: AbstractEngine, viewport: ViewportScale, wrapper: DrawWrapper, bind: () => void): boolean {
  (context as unknown as ContextInternals)._applyRenderTarget();
  SUB_RECT.width = viewport.viewportWidth;
  SUB_RECT.height = viewport.viewportHeight;
  engine.setViewport(SUB_RECT);
  return context.applyFullScreenEffect(wrapper, bind, undefined, undefined, undefined, undefined, true);
}

type Size = { readonly width: number; readonly height: number };

function effect(engine: AbstractEngine, shader: UpscalerShader, samplers: readonly string[], defines: string | null): EffectWrapper {
  return new EffectWrapper({
    engine,
    name: shader.name,
    fragmentShader: shader.name,
    useShaderStore: true,
    useAsPostProcess: true,
    allowEmptySourceTexture: true,
    shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    uniforms: [...shader.uniforms],
    samplers: [...samplers],
    defines,
  });
}

/**
 * One camera's upscaler. Set its inputs (the final internal colour, the geometry pass's view depth and linear velocity,
 * with `guides` its encoded velocity, the reactive mask) before the graph records, and `hook` the camera's internal
 * passes; `outputTexture` holds the upscaled frame at the output size.
 */
export class FrameGraphMycoUpscaleTask extends FrameGraphTask {
  colorTexture: FrameGraphTextureHandle | undefined;
  depthTexture: FrameGraphTextureHandle | undefined;
  velocityTexture: FrameGraphTextureHandle | undefined;
  /** With `guides`: Babylon's encoded velocity (the geometry pass's `blurVelocity`), which the guides pass samples. */
  blurVelocityTexture: FrameGraphTextureHandle | undefined;
  reactiveTexture: FrameGraphTextureHandle | undefined;
  /** Automatic exposure's adapted EV, or null without it: the passes work on pre-exposed colour. Set before recording. */
  exposureEv: AdaptedEv | null = null;
  /** The upscaled frame, at the output size. */
  readonly outputTexture: FrameGraphTextureHandle;
  /** With `guides`: linear view depth at the output size (ADR 0780 §1.6), for depth of field; else null. */
  readonly depthGuideTexture: FrameGraphTextureHandle | null;
  /**
   * With `guides`: Babylon's encoded velocity at the output size (ADR 0780 §1.6), its coverage in alpha, for motion blur;
   * else null.
   */
  readonly velocityGuideTexture: FrameGraphTextureHandle | null;

  private readonly scene: Scene;
  private readonly jitter: Vector2;
  private readonly prepareFx: EffectWrapper;
  private readonly accumulateFx: EffectWrapper;
  private readonly sharpenFx: EffectWrapper;
  private readonly guidesFx: EffectWrapper | null;
  // Prepare's targets (internal, max size) and accumulate's (output).
  private readonly dilatedDepth: FrameGraphTextureHandle;
  private readonly dilatedVelocity: FrameGraphTextureHandle;
  private readonly lockLuma: FrameGraphTextureHandle;
  private readonly masks: FrameGraphTextureHandle;
  private readonly history: FrameGraphTextureHandle;
  private readonly lockStatus: FrameGraphTextureHandle;
  private readonly lumaHistory: FrameGraphTextureHandle;

  /** 1 while the history starts again (a cut, a new graph, an accumulate pass not drawn yet), else 0. */
  private reset = 1;
  /** The jitter sequence's frame and its current phase count (0 before the first frame). */
  private index = 0;
  private phases = 0;
  /** This frame's jitter in internal pixels, and in clip space. */
  private jitterPx = 0;
  private jitterPy = 0;
  private jitterX = 0;
  private jitterY = 0;
  private bias = 0;
  /** RCAS strength (`rcasSharpness`), or 0: the sharpen pass copies the history. */
  private sharpness = 0;
  private exposure = 1;
  private autoExposure = false;
  private far = 1000;
  private kfov = 1;
  /** The camera's sub-rectangle while its internal passes draw, and the viewport it had before. */
  private readonly sub = new Viewport(0, 0, 1, 1);
  private saved: Viewport | null = null;
  /** The camera's projection is frozen at the output's aspect while one of its internal passes draws. */
  private frozen = false;
  private readonly observed: ObjectRenderer[] = [];
  /** The context of the pass being run (its bindings read it: no closure a frame). */
  private context: FrameGraphRenderContext | null = null;

  private readonly begin = (): void => {
    if (this.disabled) return;
    this.jitter.set(this.jitterX, this.jitterY);
    setMipBias(this.scene, this.bias);
    const c = this.camera;
    if (c.viewport !== this.sub) {
      this.saved = c.viewport;
      c.viewport = this.sub;
    }
    this.freezeProjection();
  };
  private readonly end = (): void => {
    this.jitter.set(0, 0);
    setMipBias(this.scene, 0);
    if (this.saved) {
      this.camera.viewport = this.saved;
      this.saved = null;
    }
    if (this.frozen) {
      this.camera.unfreezeProjectionMatrix();
      this.frozen = false;
    }
  };

  /**
   * Every internal pass draws with the projection of the camera's output: the same frustum the upscaler maps to it, so
   * internal pixels are as wide as the output's aspect makes them. Babylon's object renderer computes the projection
   * (`initRender`, `objectRenderer.js:482-495`) before the frame graph binds the pass's target
   * (`frameGraphRenderContext.js:256-266`), from the size of whatever target is still bound (`getAspectRatio`): the
   * output after an object renderer, the internal target after a full-screen pass, so the geometry pass and the render
   * pass drew a perspective camera with two aspects (2560 × 1440 against 1706 × 960 at Quality) and the render pass's
   * less-or-equal test against the geometry pass's depth (ADR 0743) failed in stripes across the ground. The matrix is
   * Babylon's own (`camera.js:726-751`) with the output's aspect, written into the camera's matrix and frozen while the
   * pass draws. Allocates nothing.
   */
  private freezeProjection(): void {
    const c = this.camera;
    if (c.mode !== 0 || (c as unknown as CameraInternals)._doNotComputeProjectionMatrix) return; // PERSPECTIVE_CAMERA is 0; one frozen elsewhere is kept
    const engine = this.scene.getEngine();
    const reverse = engine.useReverseDepthBuffer;
    const maxZ = c.ignoreCameraMaxZ ? 0 : c.maxZ;
    if (c.minZ <= 0) c.minZ = 0.1;
    const aspect = this.viewport.outputWidth / this.viewport.outputHeight;
    const out = c.getProjectionMatrix();
    const perspective = this.scene.useRightHandedSystem ? Matrix.PerspectiveFovRHToRef : Matrix.PerspectiveFovLHToRef;
    perspective(c.fov, aspect, reverse ? maxZ : c.minZ, reverse ? c.minZ : maxZ, out, c.fovMode === 0, engine.isNDCHalfZRange, c.projectionPlaneTilt, reverse); // FOVMODE_VERTICAL_FIXED is 0
    c.freezeProjectionMatrix();
    this.frozen = true;
  }

  constructor(
    name: string,
    frameGraph: FrameGraph,
    private readonly camera: TargetCamera,
    private readonly viewport: ViewportScale,
    private readonly guides: boolean,
  ) {
    super(name, frameGraph);
    const engine = frameGraph.engine;
    this.scene = frameGraph.scene;
    this.jitter = sceneJitter(this.scene);
    this.prepareFx = effect(engine, UPSCALER_PREPARE, UPSCALER_PREPARE.samplers, null);
    this.accumulateFx = effect(engine, UPSCALER_ACCUMULATE, UPSCALER_ACCUMULATE.samplers, null);
    this.sharpenFx = effect(engine, UPSCALER_SHARPEN, UPSCALER_SHARPEN.samplers, null);
    this.guidesFx = guides ? effect(engine, UPSCALER_GUIDES, UPSCALER_GUIDES.samplers, null) : null;

    // ADR 0780 §2.1: the internal targets at the max scale, the output ones at the output size, allocated with the graph.
    const tm = frameGraph.textureManager;
    const internal: Size = { width: viewport.allocatedWidth, height: viewport.allocatedHeight };
    const output: Size = { width: viewport.outputWidth, height: viewport.outputHeight };
    const target = (part: string, size: Size, type: number, format: number, history: boolean) =>
      tm.createRenderTargetTexture(`${name}_${part}`, { size: { ...size }, sizeIsPercentage: false, isHistoryTexture: history, options: { createMipMaps: false, samples: 1, types: [type], formats: [format], useSRGBBuffers: [false], labels: [`${name}_${part}`] } });
    const HALF = Constants.TEXTURETYPE_HALF_FLOAT;
    const BYTE = Constants.TEXTURETYPE_UNSIGNED_BYTE;
    this.dilatedDepth = target("dilatedDepth", internal, HALF, Constants.TEXTUREFORMAT_R, true);
    this.dilatedVelocity = target("dilatedVelocity", internal, HALF, Constants.TEXTUREFORMAT_RG, true);
    this.lockLuma = target("lockLuma", internal, HALF, Constants.TEXTUREFORMAT_R, false);
    this.masks = target("masks", internal, BYTE, Constants.TEXTUREFORMAT_RGBA, false);
    this.history = target("history", output, HALF, Constants.TEXTUREFORMAT_RGBA, true);
    this.lockStatus = target("lockStatus", output, HALF, Constants.TEXTUREFORMAT_RG, true);
    this.lumaHistory = target("lumaHistory", output, BYTE, Constants.TEXTUREFORMAT_RGBA, true);
    this.depthGuideTexture = guides ? target("depthGuide", output, HALF, Constants.TEXTUREFORMAT_R, false) : null;
    this.velocityGuideTexture = guides ? target("velocityGuide", output, HALF, Constants.TEXTUREFORMAT_RGBA, false) : null;
    this.outputTexture = target("output", output, HALF, Constants.TEXTUREFORMAT_RGBA, false);
  }

  override getClassName(): string {
    return "MycoUpscaleTask";
  }

  override isReady(): boolean {
    return this.prepareFx.isReady() && this.accumulateFx.isReady() && this.sharpenFx.isReady() && (this.guidesFx?.isReady() ?? true);
  }

  /**
   * The camera's passes drawn at the internal resolution (the geometry pass, hair's prepass, the render pass and the
   * passes drawn over its image): jittered, into the sub-rectangle and with the mip bias while each draws.
   */
  hook(renderers: readonly ObjectRenderer[]): void {
    this.unhook();
    for (const r of renderers) {
      r.onInitRenderingObservable.add(this.begin);
      r.onFinishRenderingObservable.add(this.end);
      this.observed.push(r);
    }
  }

  /** This frame's exposure, as the finish pass applies it (the compensation with automatic exposure). Allocates nothing. */
  setExposure(exposure: number, auto: boolean): void {
    this.exposure = exposure > 0 && Number.isFinite(exposure) ? exposure : 1;
    this.autoExposure = auto;
  }

  /** This frame's jitter in internal pixels (`prepare`'s), into `out`; zero while the task is disabled. */
  writeJitter(out: PixelJitter): void {
    out.x = this.disabled ? 0 : this.jitterPx;
    out.y = this.disabled ? 0 : this.jitterPy;
  }

  /**
   * Each frame, once the camera's `ViewportScale` has this frame's scale: whether the camera cut (the history starts
   * again), its sharpening (0–1, `PostProcessing.sharpening`) and the project's mip bias offset (`textureMipBias`).
   * Steps the jitter sequence. Allocates nothing.
   */
  prepare(cut: boolean, sharpening: number, mipBiasOffset: number): void {
    if (cut) this.reset = 1;
    const v = this.viewport;
    const w = v.width;
    const h = v.height;
    this.phases = stepPhaseCount(this.phases, jitterPhaseCount(w, v.outputWidth), cut);
    const k = this.index++;
    this.jitterPx = haltonOffset(k, this.phases, 2);
    this.jitterPy = haltonOffset(k, this.phases, 3);
    this.jitterX = (2 * this.jitterPx) / w;
    this.jitterY = (2 * this.jitterPy) / h;
    this.bias = mipBias(w, v.outputWidth, Number.isFinite(mipBiasOffset) ? mipBiasOffset : 0);
    this.sharpness = sharpening > 0 && Number.isFinite(sharpening) ? rcasSharpness(Math.min(1, sharpening)) : 0;
    this.sub.width = v.viewportWidth;
    this.sub.height = v.viewportHeight;
    const c = this.camera;
    this.far = c.maxZ > 0 ? c.maxZ : 1e6;
    const aspect = v.outputWidth / v.outputHeight; // the internal passes' projection (`freezeProjection`)
    const fovY = c.fovMode === 0 ? c.fov : 2 * Math.atan(Math.tan(c.fov / 2) / aspect); // FOVMODE_VERTICAL_FIXED is 0
    this.kfov = depthClipFovFactor(fovY, aspect);
  }

  record(): void {
    const { colorTexture: color, depthTexture: depth, velocityTexture: velocity, reactiveTexture: reactive } = this;
    const blur = this.blurVelocityTexture;
    if (color === undefined || depth === undefined || velocity === undefined || reactive === undefined || (this.guides && blur === undefined)) {
      throw new Error(`upscale task "${this.name}": colour, depth, velocity and reactive textures are required (and with guides, the encoded velocity)`);
    }
    const g = this._frameGraph;
    const engine = g.engine;
    const ev = this.exposureEv;
    this.reset = 1;
    const inputs = [color, depth, velocity, reactive];

    const prepare = g.addRenderPass(`${this.name}_prepare`);
    prepare.setRenderTarget([this.dilatedDepth, this.dilatedVelocity, this.lockLuma, this.masks]);
    prepare.addDependencies(inputs);
    if (ev?.handle !== undefined) prepare.addDependencies(ev.handle);
    prepare.setExecuteFunc((context) => {
      if (!this.prepareFx.drawWrapper.effect) return;
      this.context = context;
      for (let k = 0; k < inputs.length; k++) context.setTextureSamplingMode(inputs[k]!, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      drawInViewport(context, engine, this.viewport, this.prepareFx.drawWrapper, this.bindPrepare);
    });

    const accumulate = g.addRenderPass(`${this.name}_accumulate`);
    accumulate.setRenderTarget([this.history, this.lockStatus, this.lumaHistory]);
    accumulate.addDependencies([color, this.dilatedDepth, this.dilatedVelocity, this.lockLuma, this.masks]);
    if (ev?.handle !== undefined) accumulate.addDependencies(ev.handle);
    const internalReads = [this.dilatedVelocity, this.lockLuma, this.masks];
    accumulate.setExecuteFunc((context) => {
      if (!this.accumulateFx.drawWrapper.effect) return;
      this.context = context;
      const skipped = skippedDraws(engine);
      context.setTextureSamplingMode(this.history, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
      context.setTextureSamplingMode(this.lockStatus, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
      context.setTextureSamplingMode(this.lumaHistory, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
      for (let k = 0; k < internalReads.length; k++) context.setTextureSamplingMode(internalReads[k]!, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      const drew = context.applyFullScreenEffect(this.accumulateFx.drawWrapper, this.bindAccumulate);
      // ADR 0762: the history starts again until an accumulate pass has drawn into it.
      if (drew && skippedDraws(engine) === skipped) this.reset = 0;
    });

    // ADR 0780 §1.6: the output-size guides for depth of field and motion blur.
    const guidesFx = this.guidesFx;
    if (guidesFx && blur !== undefined && this.depthGuideTexture !== null && this.velocityGuideTexture !== null) {
      const guides = g.addRenderPass(`${this.name}_guides`);
      guides.setRenderTarget([this.velocityGuideTexture, this.depthGuideTexture]);
      guides.addDependencies([this.dilatedDepth, blur]);
      guides.setExecuteFunc((context) => {
        if (!guidesFx.drawWrapper.effect) return;
        this.context = context;
        context.setTextureSamplingMode(this.dilatedDepth, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
        context.setTextureSamplingMode(blur, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
        context.applyFullScreenEffect(guidesFx.drawWrapper, this.bindGuides);
      });
    }

    const sharpen = g.addRenderPass(`${this.name}_sharpen`);
    sharpen.setRenderTarget(this.outputTexture);
    sharpen.addDependencies(this.history);
    if (ev?.handle !== undefined) sharpen.addDependencies(ev.handle);
    sharpen.setExecuteFunc((context) => {
      this.context = context;
      if (this.sharpness <= 0 || !this.sharpenFx.drawWrapper.effect) return context.copyTexture(this.history);
      context.setTextureSamplingMode(this.history, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      context.applyFullScreenEffect(this.sharpenFx.drawWrapper, this.bindSharpen);
    });

    // Disabled: the internal image stretched to the output, and the history starts again when it's enabled.
    const disabled = g.addRenderPass(`${this.name}_disabled`, true);
    disabled.setRenderTarget(this.outputTexture);
    disabled.addDependencies(color);
    disabled.setExecuteFunc((context) => {
      context.setTextureSamplingMode(color, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
      context.copyTexture(color);
      this.reset = 1;
    });
  }

  /** The uniforms every pass declares (`upRender`, `upDisplay`, `upExposure` and its texture). */
  private bindCommon(effectWrapper: EffectWrapper): void {
    const effect = effectWrapper.drawWrapper.effect!;
    const v = this.viewport;
    effect.setFloat4("upRender", v.width, v.height, 1 / v.width, 1 / v.height);
    effect.setFloat4("upDisplay", v.outputWidth, v.outputHeight, 1 / v.outputWidth, 1 / v.outputHeight);
    const ev = this.exposureEv;
    effect.setFloat4("upExposure", this.exposure, this.autoExposure && !!ev ? 1 : 0, 0, 0);
    // The adapted EV, or any texture while `upExposure.y` is 0 (unread).
    if (ev?.texture) effect.setTexture("upExposureSampler", ev.texture);
    else this.context!.bindTextureHandle(effect, "upExposureSampler", ev?.handle ?? this.colorTexture!);
  }

  private readonly bindPrepare = (): void => {
    const fx = this.prepareFx;
    const effect = fx.drawWrapper.effect!;
    const context = this.context!;
    this.bindCommon(fx);
    this.viewport.bind(effect);
    effect.setFloat4("upDepthInfo", this.far, this.kfov, 0, 0);
    context.bindTextureHandle(effect, "upColor", this.colorTexture!);
    context.bindTextureHandle(effect, "upDepth", this.depthTexture!);
    context.bindTextureHandle(effect, "upVelocity", this.velocityTexture!);
    context.bindTextureHandle(effect, "upReactive", this.reactiveTexture!);
    // Drawing into them, their read side is last frame's (Babylon's history textures).
    context.bindTextureHandle(effect, "upPrevDepth", this.dilatedDepth);
    context.bindTextureHandle(effect, "upPrevVelocity", this.dilatedVelocity);
    fx.bind();
  };

  private readonly bindAccumulate = (): void => {
    const fx = this.accumulateFx;
    const effect = fx.drawWrapper.effect!;
    const context = this.context!;
    this.bindCommon(fx);
    this.viewport.bind(effect);
    effect.setFloat4("upJitter", this.jitterPx, this.jitterPy, this.reset, this.phases);
    context.bindTextureHandle(effect, "upColor", this.colorTexture!);
    context.bindTextureHandle(effect, "upDilatedVelocity", this.dilatedVelocity);
    context.bindTextureHandle(effect, "upLockLuma", this.lockLuma);
    context.bindTextureHandle(effect, "upMasks", this.masks);
    // Drawing into them, their read side is last frame's.
    context.bindTextureHandle(effect, "upHistory", this.history);
    context.bindTextureHandle(effect, "upLockStatus", this.lockStatus);
    context.bindTextureHandle(effect, "upLumaHistory", this.lumaHistory);
    fx.bind();
  };

  private readonly bindGuides = (): void => {
    const fx = this.guidesFx!;
    const effect = fx.drawWrapper.effect!;
    const context = this.context!;
    const v = this.viewport;
    effect.setFloat4("upRender", v.width, v.height, 1 / v.width, 1 / v.height);
    v.bind(effect);
    context.bindTextureHandle(effect, "upDilatedDepth", this.dilatedDepth);
    context.bindTextureHandle(effect, "upBlurVelocity", this.blurVelocityTexture!);
    fx.bind();
  };

  private readonly bindSharpen = (): void => {
    const fx = this.sharpenFx;
    const effect = fx.drawWrapper.effect!;
    this.bindCommon(fx);
    effect.setFloat4("upSharpen", this.sharpness, 0, 0, 0);
    this.context!.bindTextureHandle(effect, "upSharpenInput", this.history);
    fx.bind();
  };

  private unhook(): void {
    for (const r of this.observed) {
      r.onInitRenderingObservable.removeCallback(this.begin);
      r.onFinishRenderingObservable.removeCallback(this.end);
    }
    this.observed.length = 0;
    this.end();
  }

  override dispose(): void {
    this.unhook();
    this.prepareFx.dispose();
    this.accumulateFx.dispose();
    this.sharpenFx.dispose();
    this.guidesFx?.dispose();
    super.dispose();
  }
}
