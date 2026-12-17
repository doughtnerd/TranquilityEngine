/**
 * Temporal anti-aliasing on the Babylon frame graph (ADR 0685, as built): the engine's own task in place of Babylon's
 * `FrameGraphTAATask`, whose resolve (a bilinear history read, an RGB min/max clamp and a fixed 5 % blend) smeared
 * whatever moved and anything drawn without motion vectors (particles, sprites). The resolve is `taaShaders.ts`.
 *
 * Each frame (`prepare`) the camera's jitter steps through a Halton (2, 3) sequence of sub-pixel offsets; the task puts
 * the offset into its scene's materials (`taaJitter.ts`) only while its own camera's passes draw, so other views and
 * previews are never jittered. The geometry pass is jittered with the render pass, which tests against its depth (ADR
 * 0743), as in Unreal and HDRP; its motion vectors don't hold the offset. The resolve then blends the jittered frame into the history.
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { Vector2 } from "@babylonjs/core/Maths/math.vector.js";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import { skippedDraws } from "./asyncPipelines";
import { sceneJitter, type PixelJitter } from "./taaJitter";
import type { AdaptedEv } from "./autoExposure";
import { TAA_RESOLVE } from "./taaShaders";

/** The jitter sequence's length. */
const SAMPLES = 8;
/** The current frame's share of a pixel that holds still. */
const BASE_SHARE = 0.1;

/** The Halton sequence's value at `index` (from 1) in `base`, in [0, 1). */
function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    f /= base;
    r += f * (i % base);
  }
  return r;
}

/** The sequence's offsets in pixels, centred on 0 (x, y pairs). */
const OFFSETS = Float32Array.from({ length: 2 * SAMPLES }, (_, k) => halton((k >> 1) + 1, k % 2 === 0 ? 2 : 3) - 0.5);

/**
 * One camera's TAA. Set its source (the drawn frame), the geometry pass's linear motion vectors and the render pass it
 * jitters before the graph records it; `outputTexture` holds the anti-aliased frame (the history the next frame reads).
 */
export class FrameGraphMycoTAATask extends FrameGraphTask {
  sourceTexture: FrameGraphTextureHandle | undefined;
  velocityTexture: FrameGraphTextureHandle | undefined;
  /** The camera's render pass: jittered while it draws. */
  objectRenderer: ObjectRenderer | undefined;
  /**
   * The passes that draw the camera's meshes before its render pass, jittered alike: the geometry pass and its write-back
   * (ADR 0743), and hair's depth prepass (ADR 0691 §3).
   */
  before: readonly ObjectRenderer[] = [];
  /**
   * Automatic exposure's adapted EV (`BabylonAutoExposure.adaptedEv`), or null without it: the resolve works on
   * pre-exposed colour (`taaShaders.ts`). Set before the graph records.
   */
  exposureEv: AdaptedEv | null = null;
  readonly outputTexture: FrameGraphTextureHandle;

  private readonly resolve: EffectWrapper;
  private readonly jitter: Vector2;
  private frame = 0;
  /** This frame's exposure (the compensation with automatic exposure) and whether automatic exposure meters it. */
  private exposure = 1;
  private autoExposure = false;
  private reset = 1;
  /** This frame's offset in clip space. */
  private jitterX = 0;
  private jitterY = 0;
  /** The same in pixels. */
  private pixelX = 0;
  private pixelY = 0;
  private width = 1;
  private height = 1;
  private readonly observed: ObjectRenderer[] = [];
  private readonly begin = (): void => {
    if (!this.disabled) this.jitter.set(this.jitterX, this.jitterY);
  };
  private readonly end = (): void => {
    this.jitter.set(0, 0);
  };

  constructor(name: string, frameGraph: FrameGraph) {
    super(name, frameGraph);
    const engine = frameGraph.engine;
    this.resolve = new EffectWrapper({
      engine,
      name: TAA_RESOLVE.name,
      fragmentShader: TAA_RESOLVE.name,
      useShaderStore: true,
      useAsPostProcess: true,
      allowEmptySourceTexture: true,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      uniforms: [...TAA_RESOLVE.uniforms],
      samplers: [...TAA_RESOLVE.samplers],
    });
    this.jitter = sceneJitter(frameGraph.scene);
    this.outputTexture = frameGraph.textureManager.createDanglingHandle();
  }

  override getClassName(): string {
    return "MycoTAATask";
  }

  override isReady(): boolean {
    return this.resolve.isReady();
  }

  /**
   * This frame's exposure, as the finish pass applies it: `exposure` alone, or with `auto` the compensation on top of
   * the adapted EV (used only with `exposureEv`). Allocates nothing.
   */
  setExposure(exposure: number, auto: boolean): void {
    this.exposure = exposure > 0 && Number.isFinite(exposure) ? exposure : 1;
    this.autoExposure = auto;
  }

  /** This frame's jitter, and whether the camera cut (the history starts again). Allocates nothing. */
  prepare(cut: boolean): void {
    if (cut) this.reset = 1;
    const k = 2 * (this.frame++ % SAMPLES);
    this.pixelX = OFFSETS[k]!;
    this.pixelY = OFFSETS[k + 1]!;
    this.jitterX = (2 * this.pixelX) / this.width;
    this.jitterY = (2 * this.pixelY) / this.height;
  }

  /** This frame's jitter in pixels (`prepare`'s), into `out`; zero while the task is disabled (its passes draw unjittered). */
  writeJitter(out: PixelJitter): void {
    out.x = this.disabled ? 0 : this.pixelX;
    out.y = this.disabled ? 0 : this.pixelY;
  }

  record(): void {
    const { sourceTexture: source, velocityTexture: velocity, objectRenderer } = this;
    if (source === undefined || velocity === undefined || !objectRenderer) throw new Error(`TAA task "${this.name}": source and velocity textures and the render pass are required`);
    const tm = this._frameGraph.textureManager;
    const size = tm.getTextureAbsoluteDimensions(source);
    this.width = Math.max(1, size.width);
    this.height = Math.max(1, size.height);
    this.reset = 1;
    const history = tm.createRenderTargetTexture(`${this.name}_history`, {
      size: { width: this.width, height: this.height },
      sizeIsPercentage: false,
      isHistoryTexture: true,
      options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [`${this.name}_history`] },
    });
    tm.resolveDanglingHandle(this.outputTexture, history);

    this.unhook();
    for (const r of [...this.before, objectRenderer]) {
      r.onInitRenderingObservable.add(this.begin);
      r.onFinishRenderingObservable.add(this.end);
      this.observed.push(r);
    }

    const pass = this._frameGraph.addRenderPass(this.name);
    pass.setRenderTarget(this.outputTexture);
    pass.addDependencies([source, velocity]);
    const ev = this.exposureEv;
    if (ev?.handle !== undefined) pass.addDependencies(ev.handle);
    const engine = this._frameGraph.engine;
    pass.setExecuteFunc((context) => {
      const effect = this.resolve.drawWrapper.effect;
      if (!effect) return;
      const skipped = skippedDraws(engine);
      context.setTextureSamplingMode(source, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      context.setTextureSamplingMode(velocity, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      context.setTextureSamplingMode(history, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
      const drew = context.applyFullScreenEffect(this.resolve.drawWrapper, () => {
        effect.setFloat4("taaInfo", 1 / this.width, 1 / this.height, BASE_SHARE, this.reset);
        const auto = this.autoExposure && !!ev;
        effect.setFloat4("taaExposure", this.exposure, auto ? 1 : 0, 0, 0);
        // The adapted EV, or any texture while `taaExposure.y` is 0 (unread).
        if (ev?.texture) effect.setTexture("taaExposureSampler", ev.texture);
        else context.bindTextureHandle(effect, "taaExposureSampler", ev?.handle ?? source);
        context.bindTextureHandle(effect, "taaColor", source);
        // The history's own handle (the output is a dangling handle resolved to it, which the texture manager doesn't know
        // as a history): drawing into it, its read side is last frame's.
        context.bindTextureHandle(effect, "taaHistory", history);
        context.bindTextureHandle(effect, "taaVelocity", velocity);
        this.resolve.bind();
      });
      // ADR 0762: the history starts again until a resolve has drawn into it (one skipped while its pipeline compiled,
      // ADR 0698 §5, left it as it was: a new graph's, never written).
      if (drew && skippedDraws(engine) === skipped) this.reset = 0;
    });

    const disabled = this._frameGraph.addRenderPass(`${this.name}_disabled`, true);
    disabled.addDependencies(source);
    disabled.setRenderTarget(this.outputTexture);
    disabled.setExecuteFunc((context) => {
      context.copyTexture(source);
      this.reset = 1;
    });
  }

  private unhook(): void {
    for (const r of this.observed) {
      r.onInitRenderingObservable.removeCallback(this.begin);
      r.onFinishRenderingObservable.removeCallback(this.end);
    }
    this.observed.length = 0;
    this.jitter.set(0, 0);
  }

  override dispose(): void {
    this.unhook();
    this.resolve.dispose();
    super.dispose();
  }
}
