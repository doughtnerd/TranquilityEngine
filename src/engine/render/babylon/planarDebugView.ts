/**
 * Planar reflections' debug views on the Babylon backend (ADR 0785 §1, T25): the scene view's draw modes "Planar
 * reflection culling" (`planarVisibility`) and "Planar reflection probes" (`planarProbes`). What they show is
 * `render/planarDebug.ts`'s; this module draws it.
 *
 * - **What it reads.** The scene camera's planar views this frame (`PlanarFramePasses.debug`): each slot's mirror, the
 *   view-projection its view was drawn with, its atlas rectangle and the boxes its cull kept, and the camera's atlas.
 * - **How it draws.** After the frame's passes, one raw WebGPU render pass over the canvas in the camera's rectangle, as
 *   the many-lights and GI views do (`manyLightsDebugView.ts`, `giViewDebug.ts`): between the frame's last pass and
 *   `endFrame`'s submit, in Babylon's render encoder. The vertices (`packPlanarDebug`: world positions and a slot index)
 *   go into a storage buffer the vertex shader pulls from, projected by the camera's view-projection. `planarProbes`
 *   fills each mirror with its slot's texel where the mirror's point lands in that view (a flat receiver's read, mip 0),
 *   tone-mapped (Reinhard, then gamma 2.2: the atlas holds pre-exposed linear HDR), over a checker where the view holds
 *   nothing; then the outlines. `planarVisibility` draws the outlines and the kept boxes' edges, in the slot's colour
 *   (`PLANAR_DEBUG_COLORS`). Overlays: no depth test.
 * - **Steady frames allocate** only the canvas texture's view; the vertex buffer and the bind group are made again only
 *   when the vertices outgrow it or the atlas changes.
 * - **WebGL2**, or a tier without planar reflections: no view; the View menu shows the entries disabled with
 *   `planarViewsUnsupported`'s reason.
 *
 * Relies on Babylon internals (`_device`, `_renderEncoder`, `_endCurrentRenderPass`, `_context.getCurrentTexture()`, a
 * texture's `_hardwareTexture.view`): re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { ViewRect } from "../framePlan";
import { BUFFER, type GpuBuffer } from "../gpuKernels/webgpu";
import { Graphics } from "../Graphics";
import { packPlanarDebug, PLANAR_DEBUG_COLORS, PLANAR_DEBUG_VERTEX_FLOATS, planarDebugVertices, type PlanarDebugCounts } from "../planarDebug";
import { PLANAR_MAX_VIEWS } from "../planarSample";
import { isPlanarDebugView, type DebugView } from "../renderPolicy";
import { framePassProviders, type PlanarDebugCamera } from "./framePasses";

/**
 * @internal Why planar reflections' debug views can't be shown, as a sentence for the View menu, or null when they can:
 * the overlay draws on WebGPU, on a tier that renders planar reflections.
 */
export function planarViewsUnsupported(engine: AbstractEngine): string | null {
  const webgpu = engine.isWebGPU && !!(engine as unknown as { _device?: unknown })._device;
  if (!webgpu) return "The planar reflection views draw on WebGPU only.";
  if ((Graphics.tier.planarReflections | 0) <= 0) return "This graphics tier renders no planar reflections.";
  return null;
}

/** Where a camera's planar views are this frame (`PlanarFramePasses.debug`); false: it has none. */
export type PlanarDebugSourceOf = (camera: Camera, out: PlanarDebugCamera) => boolean;

/** The uniforms, in floats: the camera's view-projection, each slot's view-projection, rectangle and colour. */
const PARAM_FLOATS = 16 + PLANAR_MAX_VIEWS * 16 + PLANAR_MAX_VIEWS * 4 + PLANAR_MAX_VIEWS * 4;
const SLOT_VP = 16;
const SLOT_RECT = SLOT_VP + PLANAR_MAX_VIEWS * 16;
const SLOT_COLOR = SLOT_RECT + PLANAR_MAX_VIEWS * 4;

/** The draws' WGSL: vertices pulled from `points` (world position, slot), lines in the slot's colour, mirrors filled. */
export const PLANAR_DEBUG_WGSL = /* wgsl */ `
struct Params {
  viewProjection: mat4x4f,
  slotViewProjection: array<mat4x4f, ${PLANAR_MAX_VIEWS}>,
  slotRect: array<vec4f, ${PLANAR_MAX_VIEWS}>,
  slotColor: array<vec4f, ${PLANAR_MAX_VIEWS}>,
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> points: array<vec4f>;
@group(0) @binding(2) var atlas: texture_2d<f32>;
@group(0) @binding(3) var atlasSampler: sampler;

struct Varyings {
  @builtin(position) at: vec4f,
  @location(0) world: vec3f,
  @location(1) @interpolate(flat) slot: u32,
}

@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> Varyings {
  let p = points[i];
  var o: Varyings;
  o.at = params.viewProjection * vec4f(p.xyz, 1.0);
  o.world = p.xyz;
  o.slot = min(u32(p.w), ${PLANAR_MAX_VIEWS - 1}u);
  return o;
}

@fragment
fn lineMain(v: Varyings) -> @location(0) vec4f {
  return vec4f(params.slotColor[v.slot].rgb, 1.0);
}

@fragment
fn fillMain(v: Varyings) -> @location(0) vec4f {
  let cell = (u32(v.at.x) / 8u + u32(v.at.y) / 8u) & 1u;
  let checker = vec3f(select(0.22, 0.38, cell == 1u));
  let c = params.slotViewProjection[v.slot] * vec4f(v.world, 1.0);
  let uv = c.xy / max(c.w, 1e-6) * 0.5 + vec2f(0.5);
  let rect = params.slotRect[v.slot];
  let texel = textureSampleLevel(atlas, atlasSampler, rect.xy + clamp(uv, vec2f(0.0), vec2f(1.0)) * rect.zw, 0.0);
  let inside = c.w > 0.0 && all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0));
  let hdr = texel.rgb / max(texel.a, 1e-4);
  let shown = pow(hdr / (vec3f(1.0) + hdr), vec3f(1.0 / 2.2));
  return vec4f(mix(checker, shown, select(0.0, clamp(texel.a, 0.0, 1.0), inside)), 1.0);
}
`;

/* eslint-disable @typescript-eslint/no-explicit-any */
/** What the view uses of a WebGPU device. */
export interface PlanarDebugDevice {
  createBuffer(d: { size: number; usage: number; label?: string }): GpuBuffer;
  createShaderModule(d: { code: string; label?: string }): any;
  createBindGroup(d: any): any;
  createBindGroupLayout(d: any): any;
  createPipelineLayout(d: any): any;
  createRenderPipelineAsync(d: any): Promise<any>;
  createSampler(d?: any): any;
  queue: { writeBuffer(b: GpuBuffer, offset: number, data: ArrayBufferView, dataOffset?: number, size?: number): void };
}
interface PlanarDebugPass {
  setPipeline(p: any): void;
  setBindGroup(i: number, g: any): void;
  setViewport(x: number, y: number, w: number, h: number, min: number, max: number): void;
  draw(vertices: number, instances?: number, firstVertex?: number): void;
  end(): void;
}
/** What the view uses of Babylon's WebGPU engine (its internals). */
export interface PlanarDebugEngine {
  _device?: PlanarDebugDevice;
  _renderEncoder: { beginRenderPass(d: any): PlanarDebugPass };
  _endCurrentRenderPass(): void;
  _context?: { getCurrentTexture(): { format: string; createView(): unknown } } | null;
  getRenderWidth(): number;
  getRenderHeight(): number;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const views = new WeakMap<Scene, PlanarDebugView>();
/** GPUShaderStage.VERTEX and FRAGMENT. */
const VERTEX = 0x1;
const FRAGMENT = 0x2;
const BLEND = { color: { srcFactor: "one", dstFactor: "zero", operation: "add" }, alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" } };

/** The texture view of a Babylon texture on WebGPU (its hardware texture's), or null. */
function gpuView(texture: BaseTexture | null): unknown {
  const hardware = texture?.getInternalTexture()?._hardwareTexture as { view?: unknown } | null | undefined;
  return hardware?.view ?? null;
}

/** @internal One scene's planar reflection debug views. */
export class PlanarDebugView {
  private readonly device: PlanarDebugDevice;
  private readonly layout: unknown;
  private readonly pipelineLayout: unknown;
  private readonly sampler: unknown;
  private lines: unknown = null;
  private fill: unknown = null;
  private pipelineFormat = "";
  private readonly params: GpuBuffer;
  private readonly paramsF32 = new Float32Array(PARAM_FLOATS);
  private points: GpuBuffer | null = null;
  private pointsF32 = new Float32Array(0);
  private readonly source: PlanarDebugCamera = { slots: [], count: 0, atlas: null };
  private readonly counts: PlanarDebugCounts = { fill: 0, lines: 0 };
  private group: unknown = null;
  private boundAtlas: unknown = null;
  private boundPoints: GpuBuffer | null = null;
  private readonly attachment = { view: null as unknown, loadOp: "load", storeOp: "store" };
  private readonly pass = { label: "planar debug view", colorAttachments: [this.attachment] };
  private disposed = false;
  private onDispose: () => void = () => {};

  /** `scene`'s view, made once; null where the views can't run (`planarViewsUnsupported`). */
  static of(scene: Scene): PlanarDebugView | null {
    const had = views.get(scene);
    if (had) return had;
    const engine = scene.getEngine();
    if (planarViewsUnsupported(engine) !== null) return null;
    const made = new PlanarDebugView(engine as unknown as PlanarDebugEngine, (camera, out) => {
      const planar = framePassProviders(scene)?.planar;
      return !!planar && planar.debug(camera as TargetCamera, out);
    }, gpuView);
    views.set(scene, made);
    made.onDispose = () => void (views.get(scene) === made && views.delete(scene));
    return made;
  }

  /** A view over `engine`'s device, reading each camera's planar views from `sourceOf`, the atlas's GPU view from `viewOf`. */
  constructor(
    private readonly engine: PlanarDebugEngine,
    private readonly sourceOf: PlanarDebugSourceOf,
    private readonly viewOf: (texture: BaseTexture | null) => unknown,
  ) {
    const device = engine._device!;
    this.device = device;
    this.layout = device.createBindGroupLayout({
      label: "planar debug view",
      entries: [
        { binding: 0, visibility: VERTEX | FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: FRAGMENT, texture: { sampleType: "float" } },
        { binding: 3, visibility: FRAGMENT, sampler: { type: "filtering" } },
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({ label: "planar debug view", bindGroupLayouts: [this.layout] });
    this.params = device.createBuffer({ label: "planar debug params", size: PARAM_FLOATS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.sampler = device.createSampler({ label: "planar debug atlas", magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    const p = this.paramsF32;
    for (let k = 0; k < PLANAR_MAX_VIEWS; k++) {
      const c = PLANAR_DEBUG_COLORS[k]!;
      p[SLOT_COLOR + k * 4] = c[0];
      p[SLOT_COLOR + k * 4 + 1] = c[1];
      p[SLOT_COLOR + k * 4 + 2] = c[2];
      p[SLOT_COLOR + k * 4 + 3] = 1;
    }
  }

  /**
   * After the frame's passes, before `endFrame`: draw `view` (`planarVisibility` or `planarProbes`) for `camera` over the
   * canvas in `rect` (fractions of the canvas from the bottom left). False when nothing was drawn (not a planar view, no
   * planar views for the camera this frame, no atlas, or the pipelines are still being made).
   */
  draw(camera: Camera, rect: ViewRect, view: DebugView): boolean {
    const e = this.engine;
    const canvas = e._context?.getCurrentTexture();
    const s = this.source;
    if (!isPlanarDebugView(view) || !canvas || this.disposed || !this.sourceOf(camera, s) || s.count <= 0) return false;
    const atlas = this.viewOf(s.atlas);
    if (atlas === null || !this.ready(canvas.format)) return false;
    const width = e.getRenderWidth(), height = e.getRenderHeight();
    const x = Math.round(rect.x * width), w = Math.round((rect.x + rect.width) * width) - x;
    const top = Math.round((1 - rect.y - rect.height) * height), h = Math.round((1 - rect.y) * height) - top;
    const counts = planarDebugVertices(s.slots, s.count, view, this.counts);
    const total = counts.fill + counts.lines;
    if (w <= 0 || h <= 0 || total === 0) return false;
    this.reserve(total);
    packPlanarDebug(s.slots, s.count, view, this.pointsF32);
    const p = this.paramsF32;
    p.set(camera.getTransformationMatrix().m, 0);
    for (let k = 0; k < PLANAR_MAX_VIEWS; k++) {
      const slot = k < s.count ? s.slots[k]! : null;
      if (!slot) continue;
      p.set(slot.viewProjection, SLOT_VP + k * 16);
      p.set(slot.rect, SLOT_RECT + k * 4);
    }
    this.device.queue.writeBuffer(this.params, 0, p, 0, PARAM_FLOATS);
    this.device.queue.writeBuffer(this.points!, 0, this.pointsF32, 0, total * PLANAR_DEBUG_VERTEX_FLOATS);
    if (this.group === null || this.boundAtlas !== atlas || this.boundPoints !== this.points) {
      this.boundAtlas = atlas;
      this.boundPoints = this.points;
      this.group = this.device.createBindGroup({
        label: "planar debug view",
        layout: this.layout,
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: { buffer: this.points } },
          { binding: 2, resource: atlas },
          { binding: 3, resource: this.sampler },
        ],
      });
    }
    e._endCurrentRenderPass();
    this.attachment.view = canvas.createView();
    const pass = e._renderEncoder.beginRenderPass(this.pass);
    pass.setViewport(x, top, w, h, 0, 1);
    pass.setBindGroup(0, this.group);
    if (counts.fill > 0) {
      pass.setPipeline(this.fill);
      pass.draw(counts.fill, 1, 0);
    }
    pass.setPipeline(this.lines);
    pass.draw(counts.lines, 1, counts.fill);
    pass.end();
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDispose();
    this.params.destroy();
    this.points?.destroy();
    this.points = null;
  }

  /** Room for `vertices` in the vertex buffer and its CPU copy (doubled when outgrown). */
  private reserve(vertices: number): void {
    const floats = vertices * PLANAR_DEBUG_VERTEX_FLOATS;
    if (this.pointsF32.length >= floats && this.points) return;
    const size = Math.max(256, floats * 2);
    this.pointsF32 = new Float32Array(size);
    this.points?.destroy();
    this.points = this.device.createBuffer({ label: "planar debug points", size: size * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
  }

  /** Whether both pipelines for `format` are made (starting them when not). */
  private ready(format: string): boolean {
    if (this.pipelineFormat === format) return this.lines !== null && this.fill !== null;
    this.pipelineFormat = format;
    this.lines = null;
    this.fill = null;
    const module = this.device.createShaderModule({ label: "planar debug view", code: PLANAR_DEBUG_WGSL });
    const make = (entryPoint: string, topology: string, done: (pipeline: unknown) => void): void => {
      this.device
        .createRenderPipelineAsync({
          label: `planar debug view ${entryPoint}`,
          layout: this.pipelineLayout,
          vertex: { module, entryPoint: "vertexMain" },
          fragment: { module, entryPoint, targets: [{ format, blend: BLEND }] },
          primitive: { topology },
        })
        .then(
          (pipeline) => {
            if (this.pipelineFormat === format) done(pipeline);
          },
          (err: unknown) => console.warn(`[myco] the planar reflection debug view's pipeline didn't build: ${String((err as Error)?.message ?? err).split("\n")[0]}`),
        );
    };
    make("lineMain", "line-list", (p) => (this.lines = p));
    make("fillMain", "triangle-list", (p) => (this.fill = p));
    return false;
  }
}
