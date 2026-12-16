/**
 * Skin's screen-space subsurface scattering on the Babylon frame graph (ADR 0691 §2; part of the frame graph, ADR
 * 0693): a camera's diffuse target (the render pass's second colour target, cleared each frame; what writes it is in
 * `subsurfaceOutput.ts`) and the `subsurface` pass, which blurs skin's diffuse light by its profile and adds the
 * difference to the camera's opaque image (`subsurfaceShaders.ts`). The rules (the profile, the samples, the rotation,
 * the profile table) are in `render/subsurface.ts`; the frame makes the target and the task from the camera's pass plan
 * and sets the task's values each frame (`prepare`), without a rebuild.
 *
 * ADR 0780 §2.2: the pass draws into the sub-rectangle of the image the camera's `ViewportScale` covers this frame
 * (dynamic resolution) and reads through it; without one it draws the whole image (full scale).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphClearTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import type { IViewportLike } from "@babylonjs/core/Maths/math.like.js";
import { SUBSURFACE_MAX_SAMPLES, subsurfaceDiskSamples, subsurfaceRotation, type SubsurfaceProfileTable } from "../subsurface";
import { SUBSURFACE_SAMPLERS, SUBSURFACE_UNIFORMS, subsurfacePass } from "./subsurfaceShaders";
import { ViewportScale } from "./viewportScale";

type Size = { width: number; height: number };

/** Profiles are in millimetres, the world in metres. */
const METRES_PER_MM = 0.001;

/**
 * Adds camera `index`'s diffuse target (half-float RGBA, the camera's size) and the task that clears it to 0 before the
 * render pass draws into it; returns the cleared target.
 */
export function addSubsurfaceTarget(graph: FrameGraph, o: { index: number; size: Size }): FrameGraphTextureHandle {
  const label = `sssDiffuse${o.index}`;
  const target = graph.textureManager.createRenderTargetTexture(label, {
    size: o.size,
    sizeIsPercentage: false,
    options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [label] },
  });
  const clear = new FrameGraphClearTextureTask(`sssClear${o.index}`, graph);
  clear.targetTexture = target;
  clear.color = new Color4(0, 0, 0, 0);
  clear.clearColor = true;
  clear.clearDepth = false;
  clear.clearStencil = false;
  graph.addTask(clear);
  return clear.outputTexture;
}

/**
 * One camera's subsurface pass. Set its inputs (the opaque image it adds to, the diffuse target, the geometry pass's
 * view depth and albedo) and the camera before the graph records it; `prepare` each frame.
 */
export class FrameGraphSubsurfaceTask extends FrameGraphTask {
  /** The camera's opaque image: drawn into (added to), so the passes after it read the same texture. */
  colorTexture: FrameGraphTextureHandle | undefined;
  diffuseTexture: FrameGraphTextureHandle | undefined;
  depthTexture: FrameGraphTextureHandle | undefined;
  albedoTexture: FrameGraphTextureHandle | undefined;
  camera: Camera | undefined;
  /** ADR 0780 §2.2: the camera's internal viewport, read each frame; null: the whole image (full scale). */
  viewport: ViewportScale | null = null;

  private readonly blur: EffectWrapper;
  /** This frame's sub-rectangle, relative (Babylon's viewport, set as the pass runs). */
  private readonly rect: IViewportLike = { x: 0, y: 0, width: 1, height: 1 };
  /** The disk's unit samples (fixed for the task's sample count). */
  private readonly samples = new Float32Array(4 * SUBSURFACE_MAX_SAMPLES);
  /** The profile table's data this frame (the table's own array: read when the pass runs). */
  private profiles: Float32Array | null = null;
  private frame = 0;
  private cos = 1;
  private sin = 0;

  constructor(
    name: string,
    frameGraph: FrameGraph,
    /** Disk samples per pixel (a shader variant). */
    readonly sampleCount: number,
  ) {
    super(name, frameGraph);
    const pass = subsurfacePass(sampleCount);
    const engine = frameGraph.engine;
    this.blur = new EffectWrapper({
      engine,
      name: pass.name,
      fragmentShader: pass.name,
      useShaderStore: true,
      useAsPostProcess: true,
      allowEmptySourceTexture: true,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      uniforms: [...SUBSURFACE_UNIFORMS],
      samplers: [...SUBSURFACE_SAMPLERS],
    });
    // Added to the image. `bind()` sets the wrapper's own alpha mode, after the one the full-screen draw asks for, so
    // the wrapper has to carry it: left at its default (no blending) the pass overwrote the whole image with 0 off skin.
    this.blur.alphaMode = Constants.ALPHA_ONEONE;
    subsurfaceDiskSamples(pass.samples, this.samples);
  }

  override getClassName(): string {
    return "MycoSubsurfaceTask";
  }

  override isReady(): boolean {
    return this.blur.isReady();
  }

  /**
   * This frame's values: the profile table, and the next rotation of the disk; null when no skin drew (ADR 0699): the
   * pass draws nothing, and the opaque image keeps its lit colour. Allocates nothing.
   */
  prepare(profiles: SubsurfaceProfileTable | null): void {
    this.profiles = profiles?.data ?? null;
    if (!profiles) return;
    const a = subsurfaceRotation(this.frame++);
    this.cos = Math.cos(a);
    this.sin = Math.sin(a);
  }

  record(): void {
    const { colorTexture: color, diffuseTexture: diffuse, depthTexture: depth, albedoTexture: albedo, camera } = this;
    if (color === undefined || diffuse === undefined || depth === undefined || albedo === undefined || !camera) {
      throw new Error(`Subsurface task "${this.name}": color, diffuse, depth and albedo textures and the camera are required`);
    }
    const tm = this._frameGraph.textureManager;
    const size = tm.getTextureDescription(color).size;
    const view = this.viewport ?? new ViewportScale();
    if (!this.viewport) view.configure(size.width, size.height, 1);
    const pass = this._frameGraph.addRenderPass(this.name);
    pass.setRenderTarget(color);
    pass.addDependencies([diffuse, depth, albedo]);
    pass.setExecuteFunc((context) => {
      const effect = this.blur.drawWrapper.effect;
      const profiles = this.profiles;
      if (!effect || !profiles) return;
      this.rect.width = view.viewportWidth;
      this.rect.height = view.viewportHeight;
      context.setViewport(this.rect);
      context.applyFullScreenEffect(
        this.blur.drawWrapper,
        () => {
          const p = camera.getProjectionMatrix().m;
          const ortho = p[11] === 0 && p[15] === 1;
          effect.setFloat4("sssProj", p[0]!, p[5]!, ortho ? 1 : 0, METRES_PER_MM);
          // The per-pixel turn's pixels: those drawn this frame.
          effect.setFloat4("sssFrame", this.cos, this.sin, Math.round(size.width * view.viewportWidth), Math.round(size.height * view.viewportHeight));
          view.bind(effect);
          effect.setFloatArray4("sssSamples", this.samples);
          effect.setFloatArray4("sssProfiles", profiles);
          context.bindTextureHandle(effect, "sssDiffuse", diffuse);
          context.bindTextureHandle(effect, "sssDepth", depth);
          context.bindTextureHandle(effect, "sssAlbedo", albedo);
          this.blur.bind();
        },
        undefined,
        false,
        false,
        false,
        true, // the viewport set above
        Constants.ALPHA_ONEONE, // added to the image: (blurred − diffuse) × albedo
      );
    });
  }

  override dispose(): void {
    this.blur.dispose();
    super.dispose();
  }
}

/**
 * Adds camera `o.index`'s subsurface pass, drawing into `o.color` (its opaque image) from the diffuse target and the
 * geometry pass's depth and albedo.
 */
export function addSubsurfacePass(
  graph: FrameGraph,
  o: {
    index: number;
    camera: Camera;
    samples: number;
    color: FrameGraphTextureHandle;
    diffuse: FrameGraphTextureHandle;
    depth: FrameGraphTextureHandle;
    albedo: FrameGraphTextureHandle;
    /** ADR 0780 §2.2: the camera's internal viewport (dynamic resolution); without it, the whole image. */
    viewport?: ViewportScale;
  },
): FrameGraphSubsurfaceTask {
  const task = new FrameGraphSubsurfaceTask(`subsurface${o.index}`, graph, o.samples);
  task.colorTexture = o.color;
  task.diffuseTexture = o.diffuse;
  task.depthTexture = o.depth;
  task.albedoTexture = o.albedo;
  task.camera = o.camera;
  task.viewport = o.viewport ?? null;
  graph.addTask(task);
  return task;
}
