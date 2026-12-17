/**
 * The virtual shadow maps' debug views on the Babylon backend (ADR 0782, wave 3 T18, after Unreal's VSM visualisation
 * modes): the scene view's draw modes "Shadow levels" (`vsmLevel`), "Shadow pages" (`vsmPage`), "Shadow page cache"
 * (`vsmCache`), "Shadow page pools" (`vsmPool`) and "Shadow rays" (`vsmRays`). After the frame's passes, one
 * full-screen pass draws over the canvas in the scene camera's rectangle, as the distance field views do
 * (`giDebugView.ts`): raw WebGPU in Babylon's render encoder, between the frame's last pass and `endFrame`'s submit.
 *
 * - **What it reads.** The camera's projection mask (`vsm/project.ts`), whose g, b and a the projection fills for these
 *   views alone: the share of SMRT rays that ran, the level read, and the page's cache state with a hash of its physical
 *   page (`vsm/rules.ts`'s `vsmCacheState`, `vsmDebugCode`). So each view shows what the shadow actually read, at no
 *   cost to frames that don't show it. `vsmPool` reads the two pools themselves, side by side (static, then
 *   composite). The colours are `vsm/debugColours.ts`'s KSL; overlays blend over the shaded scene, pixels that read no
 *   page are left as they are.
 * - **On demand.** Made the first time a VSM view is chosen; it reads `virtualShadowTask.ts`'s maps
 *   (`virtualShadowDebugSource`), which run whether or not a view is shown.
 * - **WebGL2**, or a tier without virtual shadows: no view; the View menu shows the entries disabled with
 *   `virtualShadowViewsUnsupported`'s reason.
 *
 * Relies on Babylon internals (`_device`, `_renderEncoder`, `_endCurrentRenderPass`, `_context.getCurrentTexture()`):
 * re-check on each Babylon upgrade. Not public API (ADR 0010).
 *
 * References: Unreal Engine's VSM documentation (the Virtual Shadow Map visualisation modes: clipmap levels, virtual
 * and cached pages, the physical page pool).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { ViewRect } from "../framePlan";
import { Graphics } from "../Graphics";
import { virtualShadowTier } from "../lights/virtualShadowRules";
import type { DebugView } from "../renderPolicy";
import { VSM_DEBUG_COLOURS, VSM_DEBUG_MODE } from "../vsm/debugColours";
import { virtualShadowDebugSource, virtualShadowsRun, type VsmDebugSource } from "./virtualShadowTask";

/** @internal The debug shader's mode a scene-view draw mode stands for, or null. */
export function virtualShadowDebugMode(view: DebugView): number | null {
  switch (view) {
    case "vsmLevel":
      return VSM_DEBUG_MODE.LEVEL;
    case "vsmPage":
      return VSM_DEBUG_MODE.PAGE;
    case "vsmCache":
      return VSM_DEBUG_MODE.CACHE;
    case "vsmPool":
      return VSM_DEBUG_MODE.POOL;
    case "vsmRays":
      return VSM_DEBUG_MODE.RAYS;
    default:
      return null;
  }
}

/**
 * @internal Why the virtual shadow maps' debug views can't be shown, as a sentence for the View menu, or null when they
 * can: they run on WebGPU, on a tier whose shadows use virtual shadow maps.
 */
export function virtualShadowViewsUnsupported(engine: AbstractEngine): string | null {
  if (!virtualShadowsRun(engine)) return "Virtual shadow maps run on WebGPU only.";
  const tier = Graphics.tier;
  if (!virtualShadowTier(tier.shadows, tier.virtualShadows ?? false)) return "This graphics tier's shadows don't use virtual shadow maps.";
  return null;
}

/** The parameters: the rectangle (canvas pixels: x, top, width, height), the mask's viewport, the pools' sizes, the mode. */
const PARAM_WORDS = 16;

/** The debug view's WGSL: a full-screen triangle, then each pixel's colour in the rectangle. */
function debugWgsl(): string {
  return `${VSM_DEBUG_COLOURS.text("wgsl")}

struct Params {
  rect: vec4f,
  viewport: vec4f,
  pools: vec4f,
  mode: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var mask: texture_2d<f32>;
@group(0) @binding(2) var staticPool: texture_depth_2d;
@group(0) @binding(3) var compositePool: texture_depth_2d;

@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragmentMain(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let uv = clamp((at.xy - params.rect.xy) / max(params.rect.zw, vec2f(1.0)), vec2f(0.0), vec2f(0.99999));
  if (params.mode == ${VSM_DEBUG_MODE.POOL}u) {
    let t = vsmDebugPoolTexel(uv, params.rect.zw, params.pools);
    if (t.z < 0.5) { return vec4f(0.05, 0.05, 0.05, 1.0); }
    var depth = 1.0;
    if (t.z < 1.5) {
      depth = textureLoad(staticPool, vec2i(t.xy), 0);
    } else {
      depth = textureLoad(compositePool, vec2i(t.xy), 0);
    }
    return vsmDebugPoolColour(depth, t.z);
  }
  let texel = vec2i(params.viewport.xy + uv * params.viewport.zw);
  return vsmDebugColour(params.mode, textureLoad(mask, texel, 0));
}
`;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** What the view uses of a WebGPU device. */
export interface VsmDebugDevice extends GpuDevice {
  createBindGroupLayout(d: any): any;
  createPipelineLayout(d: any): any;
  createRenderPipelineAsync(d: any): Promise<any>;
}
interface DebugPass {
  setPipeline(p: any): void;
  setBindGroup(i: number, g: any): void;
  setViewport(x: number, y: number, w: number, h: number, min: number, max: number): void;
  draw(n: number): void;
  end(): void;
}
/** What the view uses of Babylon's WebGPU engine (its internals). */
export interface VsmDebugEngine {
  _device?: VsmDebugDevice;
  _renderEncoder: { beginRenderPass(d: any): DebugPass };
  _endCurrentRenderPass(): void;
  _context?: { getCurrentTexture(): { format: string; createView(): unknown } } | null;
  getRenderWidth(): number;
  getRenderHeight(): number;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Where a camera's mask and the pools come from this frame (`virtualShadowTask.ts`'s `virtualShadowDebugSource`). */
export type VsmDebugSourceOf = (camera: Camera, out: VsmDebugSource) => boolean;

const views = new WeakMap<Scene, VirtualShadowDebugView>();
/** GPUShaderStage.FRAGMENT. */
const FRAGMENT = 0x2;

/** @internal One scene's virtual shadow maps debug views. */
export class VirtualShadowDebugView {
  private readonly device: VsmDebugDevice;
  private readonly layout: unknown;
  private readonly pipelineLayout: unknown;
  private pipeline: unknown = null;
  private pipelineFormat = "";
  private readonly params: GpuBuffer;
  private readonly paramsF32 = new Float32Array(PARAM_WORDS);
  private readonly paramsU32 = new Uint32Array(this.paramsF32.buffer);
  private readonly source: VsmDebugSource = { mask: null, viewport: [0, 0, 1, 1], staticPool: null, compositePool: null, pools: new Float32Array(4) };
  private group: unknown = null;
  private readonly bound: unknown[] = [null, null, null];
  private readonly attachment = { view: null as unknown, loadOp: "load", storeOp: "store" };
  private readonly pass = { label: "vsm debug view", colorAttachments: [this.attachment] };
  private disposed = false;
  private onDispose: () => void = () => {};

  /** `scene`'s view, made once; null where the views can't run (`virtualShadowViewsUnsupported`). */
  static of(scene: Scene): VirtualShadowDebugView | null {
    const had = views.get(scene);
    if (had) return had;
    const engine = scene.getEngine();
    if (virtualShadowViewsUnsupported(engine) !== null) return null;
    const made = new VirtualShadowDebugView(engine as unknown as VsmDebugEngine, (camera, out) => virtualShadowDebugSource(scene, camera as TargetCamera, out));
    views.set(scene, made);
    made.onDispose = () => void (views.get(scene) === made && views.delete(scene));
    return made;
  }

  /** A view over `engine`'s device, reading each camera's mask and the pools from `sourceOf`. */
  constructor(
    private readonly engine: VsmDebugEngine,
    private readonly sourceOf: VsmDebugSourceOf,
  ) {
    const device = engine._device!;
    this.device = device;
    this.layout = device.createBindGroupLayout({
      label: "vsm debug view",
      entries: [
        { binding: 0, visibility: FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: FRAGMENT, texture: { sampleType: "float" } },
        { binding: 2, visibility: FRAGMENT, texture: { sampleType: "depth" } },
        { binding: 3, visibility: FRAGMENT, texture: { sampleType: "depth" } },
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({ label: "vsm debug view", bindGroupLayouts: [this.layout] });
    this.params = device.createBuffer({ label: "vsm debug params", size: PARAM_WORDS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
  }

  /**
   * After the frame's passes, before `endFrame`: draw `view` of `camera`'s virtual shadow maps over the canvas in `rect`
   * (fractions of the canvas from the bottom left). False when nothing was drawn (not a VSM view, no mask yet, or the
   * pipeline is still being made). Allocates only the canvas texture's view (the swap chain's texture changes each frame).
   */
  draw(camera: Camera, rect: ViewRect, view: DebugView): boolean {
    const mode = virtualShadowDebugMode(view);
    const e = this.engine;
    const canvas = e._context?.getCurrentTexture();
    const s = this.source;
    if (mode === null || !canvas || this.disposed || !this.sourceOf(camera, s)) return false;
    if (!this.ready(canvas.format)) return false;
    const width = e.getRenderWidth(), height = e.getRenderHeight();
    const x = Math.round(rect.x * width), w = Math.round((rect.x + rect.width) * width) - x;
    const top = Math.round((1 - rect.y - rect.height) * height), h = Math.round((1 - rect.y) * height) - top;
    if (w <= 0 || h <= 0) return false;
    this.bind(s);
    const p = this.paramsF32;
    p[0] = x;
    p[1] = top;
    p[2] = w;
    p[3] = h;
    for (let i = 0; i < 4; i++) {
      p[4 + i] = s.viewport[i]!;
      p[8 + i] = s.pools[i]!;
    }
    this.paramsU32[12] = mode;
    this.device.queue.writeBuffer(this.params, 0, this.paramsU32, 0, PARAM_WORDS);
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
    const module = this.device.createShaderModule({ label: "vsm debug view", code: debugWgsl() });
    this.device
      .createRenderPipelineAsync({
        label: "vsm debug view",
        layout: this.pipelineLayout,
        vertex: { module, entryPoint: "vertexMain" },
        fragment: {
          module,
          entryPoint: "fragmentMain",
          // Over the shaded scene: the overlays' alpha blends them (the pools' is 1); the canvas keeps its alpha.
          targets: [{ format, blend: { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" } } }],
        },
        primitive: { topology: "triangle-list" },
      })
      .then(
        (pipeline) => {
          if (this.pipelineFormat === format) this.pipeline = pipeline;
        },
        (err: unknown) => console.warn(`[myco] the virtual shadow maps' debug view's pipeline didn't build: ${String((err as Error)?.message ?? err).split("\n")[0]}`),
      );
    return false;
  }

  /** The bind group over the mask and the pools, made again when one of them changed (a new mask size, new maps). */
  private bind(s: VsmDebugSource): void {
    const b = this.bound;
    if (this.group && b[0] === s.mask && b[1] === s.staticPool && b[2] === s.compositePool) return;
    b[0] = s.mask;
    b[1] = s.staticPool;
    b[2] = s.compositePool;
    this.group = this.device.createBindGroup({
      label: "vsm debug view",
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: s.mask },
        { binding: 2, resource: s.staticPool },
        { binding: 3, resource: s.compositePool },
      ],
    });
  }
}
