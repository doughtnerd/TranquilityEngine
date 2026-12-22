/**
 * One camera's bloom on the Babylon backend (ADR 0722), added to its frame graph after depth of field and motion blur:
 * a prefilter to half size (the threshold on the exposed image), a chain of downsamples to at most 1/64 of the camera's
 * size, and upsamples back to half size, each mixing in the level below by the scatter. The kernels and maths are
 * renderer-neutral (`render/bloomShaders.ts`); the finish pass composites `output` (`finishShader.ts`), so there is no
 * full-size merge pass. Replaces Babylon's `FrameGraphBloomTask`, whose threshold compared raw scene luminance (nits)
 * and so let every pixel of a physically lit scene bloom.
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { BLOOM_KERNELS, BLOOM_UNIFORMS, bloomLevelSizes, bloomScatter } from "../bloomShaders";
import { SSLF_DEFAULTS } from "../postEffects";
import { FrameGraphExposedPostProcessTask, type BabylonAutoExposure } from "./autoExposure";
import { BabylonScreenSpaceLensFlare } from "./screenSpaceLensFlare";

type Kernel = keyof typeof BLOOM_KERNELS;

/** Registers each kernel's fragment shader in Babylon's shader store (once). */
function registerKernels(): void {
  for (const kernel of Object.keys(BLOOM_KERNELS) as Kernel[]) {
    const { source, entry } = BLOOM_KERNELS[kernel];
    const name = `mycoBloom_${kernel}PixelShader`;
    if (ShaderStore.ShadersStoreWGSL[name]) continue;
    ShaderStore.ShadersStoreWGSL[name] = `varying vUV: vec2f;\n${source.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${entry}(fragmentInputs.vUV);\n}\n`;
    ShaderStore.ShadersStore[name] = `precision highp float;\nvarying vec2 vUV;\n${source.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${entry}(vUV);\n}\n`;
  }
}

export interface BloomPassOptions {
  index: number;
  /** The image to bloom and its size in pixels. */
  source: FrameGraphTextureHandle;
  size: { width: number; height: number };
  /** Automatic exposure's passes, whose adapted EV the prefilter reads, or null. */
  exposure: BabylonAutoExposure | null;
  /** Any texture, bound where the prefilter's exposure sampler is unread (no automatic exposure). */
  placeholder: () => BaseTexture;
  /** ADR 0785 §4.3: add the screen-space lens flare pass, from the level at mip bias 1 (the plan's `sslf`). */
  sslf?: boolean;
}

/** One camera's bloom passes. */
export class BabylonBloom {
  /** The bloom at half the camera's size, for the finish pass to composite. */
  readonly output: FrameGraphTextureHandle;
  /**
   * ADR 0785 §4.3: the screen-space lens flare, read from the chain's level at mip bias 1 after the downsamples, whose
   * output the finish pass adds to `output`; null without it.
   */
  readonly sslf: BabylonScreenSpaceLensFlare | null = null;
  /** The prefilter's `bloomShape` (threshold, exposure, automatic exposure on) and the upsamples' scatter. */
  private readonly shape: [number, number, number, number] = [0.9, 1, 0, 0];
  private scatter = bloomScatter(0.85);
  /** ADR 0821: the chain's passes, which rest while the drawing camera has no bloom (`run`). */
  private readonly tasks: FrameGraphExposedPostProcessTask[] = [];
  private running = true;

  constructor(graph: FrameGraph, scene: Scene, o: BloomPassOptions) {
    registerKernels();
    const engine = scene.getEngine();
    const tm = graph.textureManager;
    const i = o.index;
    const half = engine.getCaps().textureHalfFloatRender ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_FLOAT;
    const target = (name: string, size: { width: number; height: number }) =>
      tm.createRenderTargetTexture(name, {
        size,
        sizeIsPercentage: false,
        options: { createMipMaps: false, samples: 1, types: [half], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [name] },
      });
    const pass = (kernel: Kernel, name: string, src: FrameGraphTextureHandle, srcSize: { width: number; height: number }, out: FrameGraphTextureHandle) => {
      const task = new FrameGraphExposedPostProcessTask(name, graph, {
        name: `mycoBloom_${kernel}`,
        fragmentShader: `mycoBloom_${kernel}`,
        useShaderStore: true,
        shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
        uniforms: [...BLOOM_UNIFORMS],
        samplers: [...BLOOM_KERNELS[kernel].samplers],
      });
      task.sourceTexture = src;
      task.sourceSamplingMode = Constants.TEXTURE_BILINEAR_SAMPLINGMODE;
      task.targetTexture = out;
      task.idleWhenDisabled = true; // the finish pass doesn't read the bloom while it is off (`bloomMix.z`)
      this.tasks.push(task);
      const texel = [1 / Math.max(1, srcSize.width), 1 / Math.max(1, srcSize.height)] as const;
      task.onApplyObservable.add((effect: Effect) => {
        effect.setFloat4("bloomStep", texel[0], texel[1], this.scatter, 0);
        effect.setFloat4("bloomShape", this.shape[0], this.shape[1], this.shape[2], 0);
      });
      graph.addTask(task);
      return task;
    };

    const sizes = bloomLevelSizes(o.size.width, o.size.height);
    const down: FrameGraphTextureHandle[] = [];
    const prefilter = pass("prefilter", `bloomPrefilter${i}`, o.source, o.size, target(`bloomDown${i}_0`, sizes[0]!));
    if (o.exposure) o.exposure.bindTo(prefilter, BLOOM_KERNELS.prefilter.samplers[0]!);
    else prefilter.onApplyObservable.add((effect: Effect) => effect.setTexture(BLOOM_KERNELS.prefilter.samplers[0]!, o.placeholder()));
    down.push(prefilter.outputTexture);
    for (let k = 1; k < sizes.length; k++) {
      down.push(pass("downsample", `bloomDown${i}_${k}`, down[k - 1]!, sizes[k - 1]!, target(`bloomDown${i}_${k}`, sizes[k]!)).outputTexture);
    }
    if (o.sslf) {
      const level = Math.min(SSLF_DEFAULTS.bloomMipBias, down.length - 1);
      this.sslf = new BabylonScreenSpaceLensFlare(graph, scene, { index: i, source: down[level]!, size: sizes[level]!, exposure: o.exposure, placeholder: o.placeholder, aspect: o.size.width / Math.max(1, o.size.height) });
    }
    let up = down[down.length - 1]!;
    for (let k = sizes.length - 2; k >= 0; k--) {
      const task = pass("upsample", `bloomUp${i}_${k}`, up, sizes[k + 1]!, target(`bloomUp${i}_${k}`, sizes[k]!));
      task.handles.push({ name: BLOOM_KERNELS.upsample.samplers[0]!, handle: down[k]! });
      up = task.outputTexture;
    }
    this.output = up;
  }

  /**
   * ADR 0821: whether the passes run this frame. Off for a camera without bloom whose view has the passes for another
   * camera's sake: nothing is drawn, and the finish pass mustn't add the bloom (`bloomMix.z` 0). The screen-space lens
   * flare rests with it. Allocates nothing.
   */
  run(on: boolean): void {
    if (!on) this.sslf?.run(false);
    if (this.running === on) return;
    this.running = on;
    for (let k = 0; k < this.tasks.length; k++) this.tasks[k]!.disabled = !on;
  }

  /**
   * This frame's settings: the threshold (on the exposed image), the radius (0 to 1, the scatter) and the exposure the
   * finish pass applies (`auto`: the compensation on top of automatic exposure's adapted EV). Allocates nothing.
   */
  update(threshold: number, radius: number, exposure: number, auto: boolean): void {
    this.shape[0] = Number.isFinite(threshold) ? Math.max(0, threshold) : 0.9;
    this.shape[1] = exposure;
    this.shape[2] = auto ? 1 : 0;
    this.scatter = bloomScatter(radius);
  }
}
