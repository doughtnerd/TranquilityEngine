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
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphSSAO2BlurTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/ssao2BlurTask.js";
import { FrameGraphSSAO2Task } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/ssao2Task.js";
import { ThinSSAO2RenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/thinSSAO2RenderingPipeline.js";

/** @internal One camera's ambient occlusion: SSAO and its two blur passes, its output the blurred occlusion. */
export class FrameGraphAmbientOcclusionTask extends FrameGraphTask {
  /** The settings (strength, radius, samples), as Babylon's SSAO2 pipeline task has them. */
  readonly ssao: ThinSSAO2RenderingPipeline;
  /** The geometry pass's view depth and normals. */
  depthTexture?: FrameGraphTextureHandle;
  normalTexture?: FrameGraphTextureHandle;
  camera?: Camera;
  /** The occlusion, `ratio` of the camera's size: what lit materials read. */
  readonly outputTexture: FrameGraphTextureHandle;
  private readonly main: FrameGraphSSAO2Task;
  private readonly blurX: FrameGraphSSAO2BlurTask;
  private readonly blurY: FrameGraphSSAO2BlurTask;

  constructor(
    name: string,
    frameGraph: FrameGraph,
    private readonly size: { width: number; height: number },
    private readonly ratio: number,
  ) {
    super(name, frameGraph);
    this.ssao = new ThinSSAO2RenderingPipeline(name, frameGraph.scene);
    const pipeline = this.ssao as unknown as { _ssaoPostProcess: never; _ssaoBlurXPostProcess: never; _ssaoBlurYPostProcess: never };
    this.main = new FrameGraphSSAO2Task(`${name} SSAO`, frameGraph, pipeline._ssaoPostProcess);
    this.blurX = new FrameGraphSSAO2BlurTask(`${name} blur X`, frameGraph, true, pipeline._ssaoBlurXPostProcess);
    this.blurY = new FrameGraphSSAO2BlurTask(`${name} blur Y`, frameGraph, false, pipeline._ssaoBlurYPostProcess);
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
    const tm = this._frameGraph.textureManager;
    const target = (name: string) =>
      tm.createRenderTargetTexture(name, {
        size: { width: Math.max(1, Math.floor(this.size.width * this.ratio)), height: Math.max(1, Math.floor(this.size.height * this.ratio)) },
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
  }

  override dispose(): void {
    this.main.dispose();
    this.blurX.dispose();
    this.blurY.dispose();
    this.ssao.dispose();
    super.dispose();
  }
}
