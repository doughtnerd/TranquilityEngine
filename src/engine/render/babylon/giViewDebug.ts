/**
 * Dynamic GI's debug views and reference mode on the Babylon backend (ADR 0784 §11, T42, leftover 1 of waves 4–5): the
 * scene view's draw modes "GI scene" (`giScene`), "GI world probes" (`giWorldProbes`), "GI screen probes", "GI rays",
 * "GI diffuse", "GI specular", "GI history", "GI reflection rays", and "GI reference" (`giReference`).
 *
 * - **What it draws.** The scene view camera's GI pass colours its own image (`gi/debugKernel.ts`: `giDebugWorld` traces
 *   the field for the world views, `giDebugView` reads the gather's buffers for the others), at internal resolution with
 *   row 0 at the viewport's bottom; after the frame's passes one full-screen pass draws it over the canvas in the
 *   camera's rectangle, rows flipped, blended by its alpha, as the many-lights views do (`manyLightsDebugView.ts`): raw
 *   WebGPU in Babylon's render encoder, between the frame's last pass and `endFrame`'s submit.
 * - **Reference mode** draws nothing here: the camera's gather runs in reference mode (`setGiDebug`).
 * - **At `low`** (no gather) the scene view's camera runs the pass for the world views only (`giTask.ts`).
 * - **WebGL2**, or GI off: no image, nothing drawn.
 *
 * Relies on Babylon internals (`_device`, `_renderEncoder`, `_endCurrentRenderPass`, `_context.getCurrentTexture()`):
 * re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { giCameraPlan } from "../gi/giRules";
import { Graphics } from "../Graphics";
import { sceneGiRules, worldIndirectLighting } from "./distanceFieldRules";
import type { ViewRect } from "../framePlan";
import type { GiDebugMode } from "../gi/debugKernel";
import { BUFFER, type GpuBuffer } from "../gpuKernels/webgpu";
import type { DebugView } from "../renderPolicy";
import { giDebugSource, type GiDebugSource } from "./giTask";
import type { VsmDebugDevice, VsmDebugEngine } from "./virtualShadowDebugView";

/**
 * @internal Why dynamic GI's debug views and reference mode (ADR 0784 §11) can't be shown in the scene view, as a
 * sentence for the View menu, or null when they can: WebGPU, `Graphics.globalIllumination` on, a scene that doesn't keep
 * its bake (`Environment.indirectLighting`), a tier with GI and TAA (the pass's camera plan, `giCameraPlan`: at `low` the
 * world views alone run, which the menu doesn't tell apart).
 */
export function giViewsUnsupported(engine: AbstractEngine, world: World | null): string | null {
  const webgpu = engine.isWebGPU && !!(engine as unknown as { _device?: unknown })._device;
  if (!webgpu) return "Global illumination runs on WebGPU only.";
  if (!Graphics.globalIllumination) return "Global illumination is switched off (Graphics.globalIllumination).";
  const tier = Graphics.tier;
  const rules = sceneGiRules(tier, true, world ? worldIndirectLighting(world) : "auto");
  if (rules.globalIllumination === "off") return tier.globalIllumination === "off" ? "This graphics tier has no dynamic global illumination." : "This scene keeps its baked indirect light (its Environment's Indirect lighting is Baked).";
  if (!giCameraPlan(rules, tier.antialias, true, true)) return "The global illumination pass needs TAA anti-aliasing on this graphics tier.";
  return null;
}

/** @internal The GI debug image a scene-view draw mode stands for, or null (reference mode and other modes draw none). */
export function giDebugMode(view: DebugView): GiDebugMode | null {
  switch (view) {
    case "giScene":
    case "giWorldProbes":
    case "giScreenProbes":
    case "giTrace":
    case "giDiffuse":
    case "giSpecular":
    case "giHistory":
    case "giReflectionRays":
      return view;
    default:
      return null;
  }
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

const views = new WeakMap<Scene, GiViewDebug>();
/** GPUShaderStage.FRAGMENT. */
const FRAGMENT = 0x2;

/** @internal One scene's GI debug views. */
export class GiViewDebug {
  private readonly device: VsmDebugDevice;
  private readonly layout: unknown;
  private readonly pipelineLayout: unknown;
  private pipeline: unknown = null;
  private pipelineFormat = "";
  private readonly params: GpuBuffer;
  private readonly paramsF32 = new Float32Array(PARAM_WORDS);
  private readonly source: GiDebugSource = { image: null, width: 0, height: 0 };
  private group: unknown = null;
  private bound: unknown = null;
  private readonly attachment = { view: null as unknown, loadOp: "load", storeOp: "store" };
  private readonly pass = { label: "gi debug view", colorAttachments: [this.attachment] };
  private disposed = false;

  /** `scene`'s view, made once; null off WebGPU. */
  static of(scene: Scene): GiViewDebug | null {
    const had = views.get(scene);
    if (had) return had;
    const engine = scene.getEngine() as unknown as VsmDebugEngine & { isWebGPU?: boolean };
    if (!engine.isWebGPU || !engine._device) return null;
    const made = new GiViewDebug(engine, scene);
    views.set(scene, made);
    return made;
  }

  private constructor(
    private readonly engine: VsmDebugEngine,
    private readonly scene: Scene,
  ) {
    const device = engine._device!;
    this.device = device;
    this.layout = device.createBindGroupLayout({
      label: "gi debug view",
      entries: [
        { binding: 0, visibility: FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: FRAGMENT, texture: { sampleType: "unfilterable-float" } },
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({ label: "gi debug view", bindGroupLayouts: [this.layout] });
    this.params = device.createBuffer({ label: "gi debug params", size: PARAM_WORDS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
  }

  /**
   * After the frame's passes, before `endFrame`: draw `camera`'s GI debug image over the canvas in `rect` (fractions of
   * the canvas from the bottom left). False when nothing was drawn. Allocates only the canvas texture's view.
   */
  draw(camera: Camera, rect: ViewRect, view: DebugView): boolean {
    const e = this.engine;
    const canvas = e._context?.getCurrentTexture();
    const s = this.source;
    if (giDebugMode(view) === null || !canvas || this.disposed || !giDebugSource(this.scene, camera, s)) return false;
    if (!this.ready(canvas.format)) return false;
    const width = e.getRenderWidth(), height = e.getRenderHeight();
    const x = Math.round(rect.x * width), w = Math.round((rect.x + rect.width) * width) - x;
    const top = Math.round((1 - rect.y - rect.height) * height), h = Math.round((1 - rect.y) * height) - top;
    if (w <= 0 || h <= 0 || s.width <= 0 || s.height <= 0) return false;
    if (this.group === null || this.bound !== s.image) {
      this.bound = s.image;
      this.group = this.device.createBindGroup({
        label: "gi debug view",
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
    if (views.get(this.scene) === this) views.delete(this.scene);
    this.params.destroy();
  }

  /** Whether the pipeline for `format` is made (starting it when not). */
  private ready(format: string): boolean {
    if (this.pipelineFormat === format) return this.pipeline !== null;
    this.pipelineFormat = format;
    this.pipeline = null;
    const module = this.device.createShaderModule({ label: "gi debug view", code: DRAW_WGSL });
    this.device
      .createRenderPipelineAsync({
        label: "gi debug view",
        layout: this.pipelineLayout,
        vertex: { module, entryPoint: "vertexMain" },
        fragment: {
          module,
          entryPoint: "fragmentMain",
          targets: [{ format, blend: { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" } } }],
        },
        primitive: { topology: "triangle-list" },
      })
      .then(
        (pipeline) => {
          if (this.pipelineFormat === format) this.pipeline = pipeline;
        },
        (err: unknown) => console.warn(`[myco] the GI debug view's pipeline didn't build: ${String((err as Error)?.message ?? err).split("\n")[0]}`),
      );
    return false;
  }
}
