/**
 * Panini projection on the Babylon backend (ADR 0785 §4.4, HDRP's Panini Projection; Sharpless, Postle, German 2010):
 * one full-screen pass at the camera's output size, after the upscaler, depth of field and motion blur (whose history,
 * velocity and depth are rectilinear), before the lens flares, which go through its forward map (`forward`). Each
 * output pixel reads the input at the inverse-mapped point (`render/panini.ts`'s `mycoPaniniInverse`) with a 9-tap
 * Catmull-Rom (`mycoCatmullRom`, reading `mycoPaniniInput`), so the centre, magnified by up to the crop scale, stays sharp.
 * Outside the warped image (Crop to Fit below 1) it is black.
 *
 * The pass is in a camera's graph when its settings ask (`PostEffects.panini`, the plan's `panini`), and is skipped each
 * frame (the task disabled: a copy) below a 60° horizontal field of view, where the warp is under a pixel at 1080p
 * (`paniniActive`), and for an orthographic camera. Allocates nothing per frame. Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { PANINI_KSL, PANINI_SOURCE, paniniActive, paniniCropScale, paniniExtents, paniniForward } from "../panini";
import type { PostEffects } from "../postEffects";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { FrameGraphExposedPostProcessTask } from "./autoExposure";

/** The pass's name in the shader store ("<name>PixelShader"), its uniforms (vec4s) and its texture. */
export const PANINI_SHADER = Object.freeze({
  name: "mycoPanini",
  uniforms: Object.freeze(["paniniParams", "paniniTexel"]),
  samplers: Object.freeze([PANINI_KSL.inputTexture]),
  entry: "mycoPaniniKernel",
});

/** The pass's KSL: `render/panini.ts`'s maps and Catmull-Rom read, and the kernel (`PANINI_SHADER.entry`, uv → rgba). */
export const PANINI_PASS_SOURCE: ShaderSource = shaderSource(
  PANINI_SOURCE,
  /* KSL */ `
// paniniParams: the strength d, the crop scale, the view's half-extents on the unit image plane (x, y)
UNIFORM(KV4, paniniParams);
// paniniTexel: one input texel in UV (x, y)
UNIFORM(KV4, paniniTexel);

FN(KV4, mycoPaniniKernel, KV2 uv) {
  VAR(KV2, ndc) = uv * 2.0 - KV2(1.0, 1.0);
  // The rectilinear point this output pixel shows ("from" is a WGSL reserved word).
  VAR(KV2, rect) = mycoPaniniInverse(ndc, UNI(paniniParams).zw, UNI(paniniParams).x, UNI(paniniParams).y);
  if (max(abs(rect.x), abs(rect.y)) > 1.0) { return KV4(0.0, 0.0, 0.0, 1.0); }
  return mycoCatmullRom(rect * 0.5 + KV2(0.5, 0.5), UNI(paniniTexel).xy);
}
`,
);

function register(): void {
  const name = `${PANINI_SHADER.name}PixelShader`;
  if (ShaderStore.ShadersStoreWGSL[name]) return;
  ShaderStore.ShadersStoreWGSL[name] = `varying vUV: vec2f;\n${PANINI_PASS_SOURCE.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${PANINI_SHADER.entry}(fragmentInputs.vUV);\n}\n`;
  ShaderStore.ShadersStore[name] = `precision highp float;\nvarying vec2 vUV;\n${PANINI_PASS_SOURCE.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${PANINI_SHADER.entry}(vUV);\n}\n`;
}
register();

export interface PaniniPassOptions {
  index: number;
  /** The image to warp, at `size` (the camera's output size). */
  source: FrameGraphTextureHandle;
  size: { width: number; height: number };
}

/** One camera's Panini pass, and this frame's warp (which the lens flares follow). */
export class BabylonPanini {
  readonly task: FrameGraphExposedPostProcessTask;
  /** The warped image (a copy of the input on a frame the pass is skipped). */
  readonly output: FrameGraphTextureHandle;
  /** Whether the warp runs this frame (`update`). */
  active = false;
  /** This frame's strength, crop scale and half-extents (`update`). */
  distance = 0;
  scale = 1;
  readonly extents: [number, number] = [1, 1];
  private readonly texel: [number, number];
  private readonly aspect: number;

  constructor(graph: FrameGraph, scene: Scene, o: PaniniPassOptions) {
    const engine = scene.getEngine();
    this.aspect = o.size.width / Math.max(1, o.size.height);
    this.texel = [1 / Math.max(1, o.size.width), 1 / Math.max(1, o.size.height)];
    const task = (this.task = new FrameGraphExposedPostProcessTask(`panini${o.index}`, graph, {
      name: PANINI_SHADER.name,
      fragmentShader: PANINI_SHADER.name,
      useShaderStore: true,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      uniforms: [...PANINI_SHADER.uniforms],
      samplers: [...PANINI_SHADER.samplers],
    }));
    // The input is the pass's source (copied on a skipped frame) and, under the name the KSL reads, sampled bilinearly
    // by the 9-tap Catmull-Rom.
    task.sourceTexture = o.source;
    task.handles.push({ name: PANINI_KSL.inputTexture, handle: o.source, sampling: Constants.TEXTURE_BILINEAR_SAMPLINGMODE });
    task.onApplyObservable.add((effect: Effect) => {
      effect.setFloat4("paniniParams", this.distance, this.scale, this.extents[0], this.extents[1]);
      effect.setFloat4("paniniTexel", this.texel[0], this.texel[1], 0, 0);
    });
    graph.addTask(task);
    this.output = task.outputTexture;
  }

  /**
   * This frame's warp from the camera (its field of view; perspective only) and its settings (`PostEffects.panini`): the
   * pass is skipped (a copy) when they're off, below 60° horizontally, or for an orthographic camera. Allocates nothing.
   */
  update(camera: TargetCamera, panini: PostEffects["panini"]): void {
    let on = !!panini && camera.mode === 0; // Camera.PERSPECTIVE_CAMERA
    if (on) {
      const fovY = camera.fovMode === 1 ? 2 * Math.atan(Math.tan(camera.fov / 2) / this.aspect) : camera.fov; // FOVMODE_HORIZONTAL_FIXED
      paniniExtents(fovY, this.aspect, this.extents as unknown as number[]);
      on = paniniActive(panini!.distance, this.extents);
    }
    this.active = on;
    this.distance = on ? panini!.distance : 0;
    this.scale = on ? paniniCropScale(panini!.distance, panini!.cropToFit, this.extents) : 1;
    this.task.disabled = !on;
  }

  /** Where a rectilinear NDC point lands this frame (identity while skipped). Writes `out[0..1]`. */
  forward(x: number, y: number, out: number[]): void {
    if (!this.active) {
      out[0] = x;
      out[1] = y;
      return;
    }
    paniniForward(x, y, this.distance, this.scale, this.extents, out);
  }
}
