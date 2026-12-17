/**
 * The many-lights pass's debug views and reference mode on the Babylon backend (ADR 0783 §10, T24, after Unreal's
 * MegaLights visualisations and its Light Complexity view): the scene view's draw modes "Light complexity"
 * (`lightsComplexity`), "Lights picked" (`lightsPicked`), "Light lists" (`lightsListed`), "Light rays"
 * (`lightsTrace`), "Lights before denoising" (`lightsNoisy`), "Light history" (`lightsHistory`), "Light shadow ratio"
 * (`lightsRatio`), and "Lights reference" (`lightsReference`).
 *
 * - **What it draws.** The pass colours its own image at the end of the scene camera's view (`manyLights/debug.ts`, a
 *   compute pass after the filters, while the geometry pass's targets are still the frame's); after the frame's passes,
 *   one full-screen pass draws that image over the canvas in the camera's rectangle, as the virtual shadow maps' views
 *   do (`virtualShadowDebugView.ts`): raw WebGPU in Babylon's render encoder, between the frame's last pass and
 *   `endFrame`'s submit. The image's alpha blends it over the shaded scene (overlays translucent, the lighting views
 *   opaque, sky clear). The image is at internal resolution with row 0 at the viewport's bottom; the draw flips it.
 * - **Reference mode** draws nothing here: the scene view's camera runs the pass in reference mode
 *   (`ManyLights.setReference`), so the scene is shaded with 64 frames of unfiltered lighting while the camera is
 *   still.
 * - **On demand.** The request goes to the pass each frame (`setManyLightsDebug`, `manyLightsTask.ts`); the draw is made
 *   the first time a view is chosen.
 * - **WebGL2**, or a tier whose local lights aren't sampled (many lights off, or no TAA): no view; the View menu shows
 *   the entries disabled with `manyLightsViewsUnsupported`'s reason.
 *
 * Relies on Babylon internals (`_device`, `_renderEncoder`, `_endCurrentRenderPass`, `_context.getCurrentTexture()`):
 * re-check on each Babylon upgrade. Not public API (ADR 0010).
 *
 * References: Unreal Engine 5's MegaLights documentation (the `r.MegaLights.Debug` visualisations,
 * `r.MegaLights.Reference.NumShadingPass`) and its Light Complexity view mode.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { BUFFER, type GpuBuffer } from "../gpuKernels/webgpu";
import type { ViewRect } from "../framePlan";
import { Graphics } from "../Graphics";
import { manyLightsLevel } from "../lights/manyLightRules";
import type { ManyLightsDebugMode } from "../manyLights/index";
import type { DebugView } from "../renderPolicy";
import { manyLightsDebugSource, manyLightsRun, type ManyLightsDebugSource } from "./manyLightsTask";
import type { VsmDebugDevice, VsmDebugEngine } from "./virtualShadowDebugView";

/** @internal The pass's debug image a scene-view draw mode stands for, or null (reference mode draws none). */
export function manyLightsDebugMode(view: DebugView): ManyLightsDebugMode | null {
  switch (view) {
    case "lightsComplexity":
      return "complexity";
    case "lightsPicked":
      return "picked";
    case "lightsListed":
      return "listed";
    case "lightsTrace":
      return "trace";
    case "lightsNoisy":
      return "noisy";
    case "lightsHistory":
      return "history";
    case "lightsRatio":
      return "ratio";
    default:
      return null;
  }
}

/**
 * @internal Why the many-lights debug views can't be shown, as a sentence for the View menu, or null when they can: the
 * pass runs on WebGPU with compute shaders, on a tier whose `manyLights` is on and which anti-aliases with TAA.
 */
export function manyLightsViewsUnsupported(engine: AbstractEngine): string | null {
  if (!manyLightsRun(engine)) return "The many-lights pass runs on WebGPU only.";
  const tier = Graphics.tier;
  if (tier.manyLights === "off") return "This graphics tier doesn't sample its local lights (many lights is off).";
  if (manyLightsLevel({ quality: tier.manyLights, antialias: tier.antialias, webgpu: true, eligibleCamera: true }) === null) return "The many-lights pass needs TAA anti-aliasing on this graphics tier.";
  return null;
}

/** The parameters: the rectangle (canvas pixels: x, top, width, height), the image's size (texels used). */
const PARAM_WORDS = 8;

/** The draw's WGSL: a full-screen triangle, then the image's texel under each pixel of the rectangle, rows flipped. */
const DRAW_WGSL = /* wgsl */ `
struct Params {
  rect: vec4f,
  size: vec4f,
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var image: texture_2d<f32>;

@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragmentMain(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let uv = clamp((at.xy - params.rect.xy) / max(params.rect.zw, vec2f(1.0)), vec2f(0.0), vec2f(0.99999));
  let texel = vec2i(i32(uv.x * params.size.x), i32((1.0 - uv.y) * params.size.y));
  return textureLoad(image, min(texel, vec2i(params.size.xy) - vec2i(1)), 0);
}
`;

const views = new WeakMap<Scene, ManyLightsDebugView>();
/** GPUShaderStage.FRAGMENT. */
const FRAGMENT = 0x2;

/** Where a camera's debug image is this frame (`manyLightsTask.ts`'s `manyLightsDebugSource`). */
export type ManyLightsDebugSourceOf = (camera: Camera, out: ManyLightsDebugSource) => boolean;

/** @internal One scene's many-lights debug views. */
export class ManyLightsDebugView {
  private readonly device: VsmDebugDevice;
  private readonly layout: unknown;
  private readonly pipelineLayout: unknown;
  private pipeline: unknown = null;
  private pipelineFormat = "";
  private readonly params: GpuBuffer;
  private readonly paramsF32 = new Float32Array(PARAM_WORDS);
  private readonly source: ManyLightsDebugSource = { image: null, width: 0, height: 0 };
  private group: unknown = null;
  private bound: unknown = null;
  private readonly attachment = { view: null as unknown, loadOp: "load", storeOp: "store" };
  private readonly pass = { label: "many lights debug view", colorAttachments: [this.attachment] };
  private disposed = false;
  private onDispose: () => void = () => {};

  /** `scene`'s view, made once; null where the views can't run (`manyLightsViewsUnsupported`). */
  static of(scene: Scene): ManyLightsDebugView | null {
    const had = views.get(scene);
    if (had) return had;
    const engine = scene.getEngine();
    if (manyLightsViewsUnsupported(engine) !== null) return null;
    const made = new ManyLightsDebugView(engine as unknown as VsmDebugEngine, (camera, out) => manyLightsDebugSource(scene, camera, out));
    views.set(scene, made);
    made.onDispose = () => void (views.get(scene) === made && views.delete(scene));
    return made;
  }

  /** A view over `engine`'s device, reading each camera's image from `sourceOf`. */
  constructor(
    private readonly engine: VsmDebugEngine,
    private readonly sourceOf: ManyLightsDebugSourceOf,
  ) {
    const device = engine._device!;
    this.device = device;
    this.layout = device.createBindGroupLayout({
      label: "many lights debug view",
      entries: [
        { binding: 0, visibility: FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: FRAGMENT, texture: { sampleType: "unfilterable-float" } },
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({ label: "many lights debug view", bindGroupLayouts: [this.layout] });
    this.params = device.createBuffer({ label: "many lights debug params", size: PARAM_WORDS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
  }

  /**
   * After the frame's passes, before `endFrame`: draw `camera`'s debug image over the canvas in `rect` (fractions of the
   * canvas from the bottom left). False when nothing was drawn (not a debug image's view, reference mode, no image this
   * frame, or the pipeline is still being made). Allocates only the canvas texture's view (the swap chain's texture
   * changes each frame).
   */
  draw(camera: Camera, rect: ViewRect, view: DebugView): boolean {
    const e = this.engine;
    const canvas = e._context?.getCurrentTexture();
    const s = this.source;
    if (manyLightsDebugMode(view) === null || !canvas || this.disposed || !this.sourceOf(camera, s)) return false;
    if (!this.ready(canvas.format)) return false;
    const width = e.getRenderWidth(), height = e.getRenderHeight();
    const x = Math.round(rect.x * width), w = Math.round((rect.x + rect.width) * width) - x;
    const top = Math.round((1 - rect.y - rect.height) * height), h = Math.round((1 - rect.y) * height) - top;
    if (w <= 0 || h <= 0 || s.width <= 0 || s.height <= 0) return false;
    if (this.group === null || this.bound !== s.image) {
      this.bound = s.image;
      this.group = this.device.createBindGroup({
        label: "many lights debug view",
        layout: this.layout,
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: s.image },
        ],
      });
    }
    const p = this.paramsF32;
    p[0] = x;
    p[1] = top;
    p[2] = w;
    p[3] = h;
    p[4] = s.width;
    p[5] = s.height;
    this.device.queue.writeBuffer(this.params, 0, p, 0, PARAM_WORDS);
    e._endCurrentRenderPass();
    this.attachment.view = canvas.createView();
    const pass = e._renderEncoder.beginRenderPass(this.pass);
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    pass.setViewport(x, top, w, h, 0, 1);
    pass.draw(3);
    pass.end();
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDispose();
    this.params.destroy();
  }

  /** Whether the pipeline for `format` is made (starting it when not). */
  private ready(format: string): boolean {
    if (this.pipelineFormat === format) return this.pipeline !== null;
    this.pipelineFormat = format;
    this.pipeline = null;
    const module = this.device.createShaderModule({ label: "many lights debug view", code: DRAW_WGSL });
    this.device
      .createRenderPipelineAsync({
        label: "many lights debug view",
        layout: this.pipelineLayout,
        vertex: { module, entryPoint: "vertexMain" },
        fragment: {
          module,
          entryPoint: "fragmentMain",
          // Over the shaded scene by the image's alpha; the canvas keeps its alpha.
          targets: [{ format, blend: { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" } } }],
        },
        primitive: { topology: "triangle-list" },
      })
      .then(
        (pipeline) => {
          if (this.pipelineFormat === format) this.pipeline = pipeline;
        },
        (err: unknown) => console.warn(`[myco] the many-lights debug view's pipeline didn't build: ${String((err as Error)?.message ?? err).split("\n")[0]}`),
      );
    return false;
  }
}
