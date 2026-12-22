/**
 * Automatic exposure's passes for one camera on the Babylon backend (ADR 0686), added to its frame graph after the
 * render pass and TAA (`frameGraph.ts`). The shaders and maths are renderer-neutral (`render/exposureShaders.ts`,
 * `render/exposure.ts`); this module only runs them.
 *
 * 1. A post-process writes the camera's colour as EV100 into a 256×256 texture, with each texel's metering weight
 *    (ADR 0722: centre-weighted by default).
 * 2. WebGPU (with compute): a compute shader counts it into a 64-bin histogram (a storage buffer); a second one averages
 *    the bins between the two percentiles, adapts the EV kept in a storage buffer, and writes it into a 1×1 storage
 *    texture the finish pass samples the same frame.
 *    WebGL2: four post-processes average it down to 1×1 (the weighted mean EV, no percentiles), and a fifth adapts last frame's
 *    EV (a 1×1 history texture) toward it; the finish pass samples the history texture, one frame behind.
 *
 * Nothing is read back to the CPU. The finish pass binds the result through `FrameGraphExposedPostProcessTask`.
 */
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.computeShader.js";
import { StorageBuffer } from "@babylonjs/core/Buffers/storageBuffer.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import type { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { FrameGraphRenderPass } from "@babylonjs/core/FrameGraph/Passes/renderPass.js";
import { FrameGraphComputeShaderTask } from "@babylonjs/core/FrameGraph/Tasks/Misc/computeShaderTask.js";
import { FrameGraphCustomPostProcessTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/customPostProcessTask.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine.js";
import { EXPOSURE_HISTOGRAM_BINS, METERING_MODE_CODE } from "../exposure";
import { EXPOSURE_ADAPT_WGSL, EXPOSURE_HISTOGRAM_WGSL, EXPOSURE_KERNELS, EXPOSURE_LUMINANCE_SIZE, EXPOSURE_PARAMS, EXPOSURE_UNIFORMS } from "../exposureShaders";
import type { AutoExposure } from "../postEffects";
import { CameraCutDetector, TAA_RESET_DISTANCE } from "../temporalHistory";
import type { RenderOriginFrame } from "../renderOrigin";

/** Where a pass reads the adapted EV100 (x): a plain texture (WebGPU) or the graph's history texture (WebGL2). */
export interface AdaptedEv {
  readonly texture?: BaseTexture;
  readonly handle?: FrameGraphTextureHandle;
}

/** The finish pass's sampler for the adapted EV (`finishShader.ts`). */
const FINISH_EXPOSURE_SAMPLER = "exposureSampler";

type Kernel = keyof typeof EXPOSURE_KERNELS;

/** Registers each kernel's fragment shader in Babylon's shader store (once). */
function registerKernels(): void {
  for (const kernel of Object.keys(EXPOSURE_KERNELS) as Kernel[]) {
    const { source, entry } = EXPOSURE_KERNELS[kernel];
    const name = `mycoExposure_${kernel}PixelShader`;
    if (ShaderStore.ShadersStoreWGSL[name]) continue;
    ShaderStore.ShadersStoreWGSL[name] = `varying vUV: vec2f;\n${source.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${entry}(fragmentInputs.vUV);\n}\n`;
    ShaderStore.ShadersStore[name] = `precision highp float;\nvarying vec2 vUV;\n${source.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${entry}(vUV);\n}\n`;
  }
}

/**
 * A custom post-process that also samples other frame-graph textures (`handles`, declared as reads so the graph keeps
 * them until it runs; with `sampling`, sampled with that filter) and plain textures (`textures`), bound before its own
 * `onApplyObservable`.
 *
 * ADR 0821: a frame the task is `disabled` copies its source into its target (Babylon's rule: the next pass reads the
 * image unchanged), or with `idleWhenDisabled` (set before the graph is built) draws nothing, for a pass whose output no
 * one reads while it is off (bloom's mips, exposure's metering): its target keeps what it held.
 */
export class FrameGraphExposedPostProcessTask extends FrameGraphCustomPostProcessTask {
  readonly handles: { name: string; handle: FrameGraphTextureHandle; sampling?: number }[] = [];
  readonly textures: { name: string; texture: BaseTexture }[] = [];
  idleWhenDisabled = false;

  override getClassName(): string {
    return "FrameGraphExposedPostProcessTask";
  }

  override record(skipCreationOfDisabledPasses?: boolean, additionalExecute?: (context: FrameGraphRenderContext) => void): FrameGraphRenderPass {
    const pass = super.record(skipCreationOfDisabledPasses || this.idleWhenDisabled, additionalExecute, (context) => {
      const effect = this._postProcessDrawWrapper.effect!;
      for (const h of this.handles) {
        if (h.sampling !== undefined) context.setTextureSamplingMode(h.handle, h.sampling);
        context.bindTextureHandle(effect, h.name, h.handle);
      }
      for (const t of this.textures) effect.setTexture(t.name, t.texture);
    });
    for (const h of this.handles) pass.addDependencies(h.handle);
    if (this.idleWhenDisabled && !skipCreationOfDisabledPasses) {
      // The same target and reads as the pass, so the graph keeps the same textures either way; nothing is bound or drawn.
      const idle = this._frameGraph.addRenderPass(this.name + "_disabled", true);
      idle.addDependencies(this.sourceTexture);
      for (const h of this.handles) idle.addDependencies(h.handle);
      idle.setRenderTarget(this.outputTexture);
      idle.setRenderTargetDepth(this.depthAttachmentTexture);
      idle.setExecuteFunc(() => {});
    }
    return pass;
  }
}

/** The cut detector's view and projection: unchanging, so only the camera's position decides a cut. */
const NO_MATRIX: readonly number[] = new Array<number>(16).fill(0);

/** One camera's automatic exposure passes. */
export class BabylonAutoExposure {
  /** The fragment kernels' uniform values (`EXPOSURE_UNIFORMS`), refreshed by `prepare`. */
  /** min EV, max EV, metering mode (ADR 0722), the metered image's aspect. */
  private readonly range: [number, number, number, number] = [-4, 16, METERING_MODE_CODE.centerWeighted, 1];
  private readonly adapt: [number, number, number, number] = [3, 1, 0, 1];
  private readonly percent: [number, number, number, number] = [50, 95, 0, 0];
  /** The next frame jumps straight to the metered EV (the first after a build). */
  private fresh = true;
  /**
   * Camera cuts, which jump to the metered EV as the first frame does, as HDRP resets its exposure history and Unreal
   * its eye adaptation on a cut: a tour that cut from the sunlit quay into a dim room showed it white for seconds
   * while the exposure caught up. Only a jump counts (further than TAA's reset distance), not a zoom or a turn.
   */
  private readonly cuts = new CameraCutDetector();
  /** WebGL2: the adapted EV's history texture. */
  private history: FrameGraphTextureHandle | null = null;
  /** WebGPU: the histogram and state buffers, the parameters and the 1×1 result. */
  private bins: StorageBuffer | null = null;
  private state: StorageBuffer | null = null;
  private params: UniformBuffer | null = null;
  private result: RawTexture | null = null;
  /** ADR 0718: the adapted EV100 as last read back from `result` (a frame or two late), null before the first read. */
  private metered: number | null = null;
  private reading = false;
  /** ADR 0821: the passes, which rest in the frames the drawing camera has automatic exposure off (`rest`). */
  private readonly tasks: FrameGraphTask[] = [];
  private resting = false;

  /** `metered`: the metered image's size in pixels (its aspect shapes centre-weighted metering, ADR 0722). */
  constructor(graph: FrameGraph, scene: Scene, index: number, source: FrameGraphTextureHandle, metered: { width: number; height: number }) {
    registerKernels();
    const engine = scene.getEngine();
    const tm = graph.textureManager;
    this.range[3] = metered.height > 0 && metered.width > 0 ? metered.width / metered.height : 1;
    const target = (name: string, size: number, format: number, history = false) =>
      tm.createRenderTargetTexture(`${name}${index}`, {
        size: { width: size, height: size },
        sizeIsPercentage: false,
        isHistoryTexture: history,
        options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [format], useSRGBBuffers: [false], labels: [`${name}${index}`] },
      });
    const pass = (kernel: Kernel, name: string, src: FrameGraphTextureHandle, out: FrameGraphTextureHandle, texel: number) => {
      const task = new FrameGraphExposedPostProcessTask(name, graph, {
        name: `mycoExposure_${kernel}`,
        fragmentShader: `mycoExposure_${kernel}`,
        useShaderStore: true,
        shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
        uniforms: [...EXPOSURE_UNIFORMS],
        samplers: [...EXPOSURE_KERNELS[kernel].samplers],
      });
      task.sourceTexture = src;
      task.targetTexture = out;
      task.idleWhenDisabled = true; // nothing reads the metered or adapted EV while the camera's exposure is fixed
      this.tasks.push(task);
      task.onApplyObservable.add((effect: Effect) => {
        effect.setFloat4("exposureRange", this.range[0], this.range[1], this.range[2], this.range[3]);
        effect.setFloat4("exposureStep", texel, texel, 0, 0);
        effect.setFloat4("exposureAdapt", this.adapt[0], this.adapt[1], this.adapt[2], this.adapt[3]);
      });
      graph.addTask(task);
      return task;
    };

    const size = EXPOSURE_LUMINANCE_SIZE;
    // ADR 0722: red the EV times the metering weight, green the weight.
    const ev = pass("luminance", `exposureLuminance${index}`, source, target("exposureEv", size, Constants.TEXTUREFORMAT_RG), 1 / size).outputTexture;

    if (engine.isWebGPU && engine.getCaps().supportComputeShaders) {
      this.bins = new StorageBuffer(engine as WebGPUEngine, EXPOSURE_HISTOGRAM_BINS * 4, Constants.BUFFER_CREATIONFLAG_READWRITE, `exposureBins${index}`);
      this.state = new StorageBuffer(engine as WebGPUEngine, 16, Constants.BUFFER_CREATIONFLAG_READWRITE, `exposureState${index}`);
      const params = (this.params = new UniformBuffer(engine, undefined, true, `exposureParams${index}`));
      for (const [name, floats] of Object.entries(EXPOSURE_PARAMS)) params.addUniform(name, floats);
      params.create();
      this.result = new RawTexture(new Uint16Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTURE_CREATIONFLAG_STORAGE);

      const histogram = new FrameGraphComputeShaderTask(`exposureHistogram${index}`, graph, { computeSource: EXPOSURE_HISTOGRAM_WGSL }, {
        bindingsMapping: { evTexture: { group: 0, binding: 0 }, bins: { group: 0, binding: 1 }, params: { group: 0, binding: 2 } },
      });
      histogram.setStorageBuffer("bins", this.bins);
      histogram.setUniformBuffer("params", params);
      histogram.dispatchSize.set(Math.ceil(size / 16), Math.ceil(size / 16), 1);
      histogram.execute = () => {
        const texture = tm.getTextureFromHandle(ev);
        if (texture) histogram.setInternalTexture("evTexture", texture);
      };
      graph.addTask(histogram);
      this.tasks.push(histogram);

      const adapt = new FrameGraphComputeShaderTask(`exposureAdapt${index}`, graph, { computeSource: EXPOSURE_ADAPT_WGSL }, {
        bindingsMapping: { bins: { group: 0, binding: 0 }, state: { group: 0, binding: 1 }, params: { group: 0, binding: 2 }, exposureOut: { group: 0, binding: 3 } },
      });
      adapt.setStorageBuffer("bins", this.bins);
      adapt.setStorageBuffer("state", this.state);
      adapt.setUniformBuffer("params", params);
      adapt.setStorageTexture("exposureOut", this.result);
      adapt.dispatchSize.set(1, 1, 1);
      graph.addTask(adapt);
      this.tasks.push(adapt);
      return;
    }

    // WebGL2 (and WebGPU without compute): 256 → 64 → 16 → 4 → 1, the mean EV, then one adaptation step.
    let src = ev;
    let s = size;
    for (let k = 0; s > 1; k++) {
      const next = Math.max(1, s / 4);
      src = pass("reduce", `exposureReduce${index}_${k}`, src, target(`exposureReduce${k}_`, next, Constants.TEXTUREFORMAT_RG), 1 / s).outputTexture;
      s = next;
    }
    const history = (this.history = target("exposureHistory", 1, Constants.TEXTUREFORMAT_RGBA, true));
    const adapt = pass("adapt", `exposureAdapt${index}`, src, history, 1);
    adapt.handles.push({ name: EXPOSURE_KERNELS.adapt.samplers[0]!, handle: history });
  }

  /**
   * This frame's settings, time step (seconds) and camera position (a jump is a cut; render space, of `origin`): the
   * passes run this frame. No allocation.
   */
  prepare(a: AutoExposure, dt: number, x: number, y: number, z: number, origin?: RenderOriginFrame): void {
    if (this.resting) {
      this.resting = false;
      for (let i = 0; i < this.tasks.length; i++) this.tasks[i]!.disabled = false;
    }
    if (this.cuts.step(x, y, z, NO_MATRIX, NO_MATRIX, TAA_RESET_DISTANCE, origin)) this.fresh = true; // ADR 0786 §3.2: a rebase isn't a jump
    this.range[0] = a.minEv;
    this.range[1] = a.maxEv;
    this.range[2] = METERING_MODE_CODE[a.metering];
    this.adapt[0] = a.speedUp;
    this.adapt[1] = a.speedDown;
    this.adapt[2] = Math.min(Math.max(dt, 0), 0.5); // a long stall (a breakpoint, a hidden tab) adapts at most half a second
    this.adapt[3] = this.fresh ? 1 : 0;
    this.fresh = false;
    this.percent[0] = a.lowPercent;
    this.percent[1] = a.highPercent;
    this.readBack();
    const p = this.params;
    if (p) {
      p.updateFloat4("range", this.range[0], this.range[1], this.range[2], this.range[3]);
      p.updateFloat4("adapt", this.adapt[0], this.adapt[1], this.adapt[2], this.adapt[3]);
      p.updateFloat4("percent", this.percent[0], this.percent[1], 0, 0);
      p.update();
    }
  }

  /**
   * ADR 0821: another camera draws the view this frame (`CameraView.cut`), wherever it stands: the frame jumps to its
   * metered EV, as after a jump of one camera. Before `prepare`.
   */
  cut(): void {
    this.cuts.forget();
  }

  /**
   * ADR 0821: a frame whose camera has automatic exposure off (another camera of its view has it on, so the passes are
   * in the graph): nothing is metered or adapted, and the frame they next run jumps to the metered EV as the first one
   * does, since what was adapted is another shot's by then. No allocation.
   */
  rest(): void {
    this.cuts.forget();
    this.metered = null;
    if (this.resting) return;
    this.resting = true;
    for (let i = 0; i < this.tasks.length; i++) this.tasks[i]!.disabled = true;
  }

  /**
   * ADR 0718: the adapted EV100 on the CPU, read back a frame or two late, for what has to match the exposure without
   * sampling it (world-space UI). Null before the first read, and where adaptation runs without compute (WebGL2).
   */
  meteredEv(): number | null {
    return this.metered;
  }

  /** Starts reading the 1×1 result back, one read at a time. */
  private readBack(): void {
    const result = this.result;
    if (!result || this.reading) return;
    const pending = result.readPixels();
    if (!pending) return;
    this.reading = true;
    pending
      .then((data) => {
        const ev = (data as Float32Array)[0];
        if (this.result === result && Number.isFinite(ev)) this.metered = ev!;
      })
      .catch(() => {}) // a texture freed while it was read: the next read starts again
      .finally(() => (this.reading = false));
  }

  /** Where the adapted EV is read (TAA reads it before this frame's adaptation runs: last frame's, ADR 0707). */
  adaptedEv(): AdaptedEv | null {
    if (this.result) return { texture: this.result };
    return this.history !== null ? { handle: this.history } : null;
  }

  /** Has a pass (the finish pass, bloom's prefilter: ADR 0722) sample the adapted EV as `sampler` (`exposureSampler`). */
  bindTo(task: FrameGraphExposedPostProcessTask, sampler = FINISH_EXPOSURE_SAMPLER): void {
    if (this.result) task.textures.push({ name: sampler, texture: this.result });
    else if (this.history !== null) task.handles.push({ name: sampler, handle: this.history });
  }

  /** Frees what the frame graph doesn't own (its tasks and textures go with the graph). */
  dispose(): void {
    this.bins?.dispose();
    this.state?.dispose();
    this.params?.dispose();
    this.result?.dispose();
    this.bins = this.state = null;
    this.params = null;
    this.result = null;
  }
}
