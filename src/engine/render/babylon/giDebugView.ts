/**
 * The editor's distance field debug views on the Babylon backend (ADR 0784 §11, T20): the scene view's draw modes
 * "Distance field", "Distance field meshes" and "Distance field updates". After the frame's passes, one full-screen
 * pass (`distanceField/debugShader.ts`) traces each pixel of the view's camera through the scene's field and draws the
 * result over the canvas in the camera's rectangle. Raw WebGPU in Babylon's render encoder, between the frame's last
 * pass and `endFrame`'s submit, as the cluster debug views do (`clusterDebugView.ts`).
 *
 * - **On demand.** Made the first time a field view is chosen; while one is shown the field runs even with GI off
 *   (`distanceFieldTask.ts`). The brick states (`fieldUpdate`) and the instance grid (`fieldMeshes`) are written only in
 *   frames that show those views.
 * - **WebGL2**, or a GPU without r8unorm storage: no field, no view (`of` returns null); the View menu shows the entries
 *   disabled with `distanceFieldUnsupported`'s reason.
 *
 * Relies on Babylon internals (`_device`, `_renderEncoder`, `_endCurrentRenderPass`, `_context.getCurrentTexture()`):
 * re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { DistanceField } from "../distanceField";
import { FIELD_DEBUG_BINDINGS, FIELD_DEBUG_CELL_ENTRIES, FIELD_DEBUG_CELLS, FIELD_DEBUG_MODE, FIELD_DEBUG_PARAMS, fieldDebugWgsl } from "../distanceField/debugShader";
import { BRICK_VOXELS, CLIPMAP0_EXTENT, FIELD_CLIPMAPS, INSTANCE, INSTANCE_SOURCE } from "../distanceField/layout";
import { FIELD_TRACE_BINDINGS, fieldTraceLayoutEntries, SHADER_STAGE } from "../distanceField/traceShader";
import type { ViewRect } from "../framePlan";
import type { DebugView } from "../renderPolicy";
import { distanceFieldUnsupported, sceneDistanceField, sceneDistanceFieldFeed } from "./distanceFieldTask";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface DebugDevice extends GpuDevice {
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
interface Internals {
  _device?: DebugDevice;
  _renderEncoder: { beginRenderPass(d: any): DebugPass };
  _endCurrentRenderPass(): void;
  _context?: { getCurrentTexture(): { format: string; createView(): unknown } } | null;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** @internal The debug shader's mode a scene-view draw mode stands for, or null. */
export function fieldDebugMode(view: DebugView): number | null {
  return view === "fieldDistance" ? FIELD_DEBUG_MODE.DISTANCE : view === "fieldMeshes" ? FIELD_DEBUG_MODE.MESHES : view === "fieldUpdate" ? FIELD_DEBUG_MODE.UPDATE : null;
}

const views = new WeakMap<Scene, GiDebugView>();

/** @internal One scene's field debug views. */
export class GiDebugView {
  private readonly device: DebugDevice;
  private readonly layout: unknown;
  private readonly pipelineLayout: unknown;
  private pipeline: unknown = null;
  private pipelineFormat = "";
  private readonly params: GpuBuffer;
  private readonly paramsF32 = new Float32Array(FIELD_DEBUG_PARAMS.WORDS);
  private readonly paramsU32 = new Uint32Array(this.paramsF32.buffer);
  private states: GpuBuffer | null = null;
  private stateWords = new Uint32Array(0);
  private readonly cells: GpuBuffer;
  private readonly cellWords = new Uint32Array(FIELD_DEBUG_CELLS * FIELD_DEBUG_CELLS * 2);
  private readonly entries: GpuBuffer;
  private readonly entryFloats = new Float32Array(FIELD_DEBUG_CELLS * FIELD_DEBUG_CELLS * FIELD_DEBUG_CELL_ENTRIES * 8);
  private readonly entryWords = new Uint32Array(this.entryFloats.buffer);
  private group: unknown = null;
  private groupField: DistanceField | null = null;
  private groupVersion = -1;
  private readonly inverse = new Matrix();
  private readonly attachment = { view: null as unknown, loadOp: "load", storeOp: "store" };
  private readonly pass = { label: "distance field debug view", colorAttachments: [this.attachment] };
  private disposed = false;

  /** `scene`'s view, made once; null where the field can't run (`distanceFieldUnsupported`). */
  static of(scene: Scene): GiDebugView | null {
    const had = views.get(scene);
    if (had) return had;
    if (distanceFieldUnsupported(scene.getEngine()) !== null) return null;
    const made = new GiDebugView(scene);
    views.set(scene, made);
    return made;
  }

  private constructor(private readonly scene: Scene) {
    const device = (scene.getEngine() as unknown as Internals)._device!;
    // (the debug pass allocates a few small objects per shown frame; it runs only while a field view is chosen)
    this.device = device;
    const FRAGMENT = SHADER_STAGE.FRAGMENT;
    this.layout = device.createBindGroupLayout({
      label: "distance field debug view",
      entries: [
        ...fieldTraceLayoutEntries(FIELD_DEBUG_BINDINGS.TRACE, FRAGMENT),
        { binding: FIELD_DEBUG_BINDINGS.PARAMS, visibility: FRAGMENT, buffer: { type: "uniform" } },
        { binding: FIELD_DEBUG_BINDINGS.STATES, visibility: FRAGMENT, buffer: { type: "read-only-storage" } },
        { binding: FIELD_DEBUG_BINDINGS.CELLS, visibility: FRAGMENT, buffer: { type: "read-only-storage" } },
        { binding: FIELD_DEBUG_BINDINGS.ENTRIES, visibility: FRAGMENT, buffer: { type: "read-only-storage" } },
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({ label: "distance field debug view", bindGroupLayouts: [this.layout] });
    this.params = device.createBuffer({ label: "distance field debug params", size: FIELD_DEBUG_PARAMS.WORDS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.cells = device.createBuffer({ label: "distance field debug cells", size: this.cellWords.byteLength, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
    this.entries = device.createBuffer({ label: "distance field debug entries", size: this.entryFloats.byteLength, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
  }

  /**
   * After the frame's passes, before `endFrame`: trace `camera`'s view through the field and draw `view` over the canvas
   * in `rect` (fractions of the canvas from the bottom left). False when nothing was drawn (no field yet, or the
   * pipeline is still being made).
   */
  draw(camera: Camera, rect: ViewRect, view: DebugView): boolean {
    const mode = fieldDebugMode(view);
    const field = sceneDistanceField(this.scene);
    const engine = this.scene.getEngine();
    const e = engine as unknown as Internals;
    const canvas = e._context?.getCurrentTexture();
    if (mode === null || !field || !canvas || this.disposed) return false;
    if (!this.ready(canvas.format)) return false;
    const width = engine.getRenderWidth(), height = engine.getRenderHeight();
    const x = Math.round(rect.x * width), w = Math.round((rect.x + rect.width) * width) - x;
    const top = Math.round((1 - rect.y - rect.height) * height), h = Math.round((1 - rect.y) * height) - top;
    if (w <= 0 || h <= 0) return false;
    this.bind(field);
    const eye = camera.globalPosition;
    if (mode === FIELD_DEBUG_MODE.UPDATE) {
      const n = field.brickStates(this.stateWords);
      this.device.queue.writeBuffer(this.states!, 0, this.stateWords, 0, n);
    }
    const cell = (CLIPMAP0_EXTENT * 2) / FIELD_DEBUG_CELLS;
    const gx = Math.floor(eye.x / cell) * cell - (FIELD_DEBUG_CELLS / 2) * cell, gz = Math.floor(eye.z / cell) * cell - (FIELD_DEBUG_CELLS / 2) * cell;
    if (mode === FIELD_DEBUG_MODE.MESHES) this.writeGrid(gx, gz, cell);
    camera.getTransformationMatrix().invertToRef(this.inverse);
    const p = this.paramsF32;
    p.set(this.inverse.m, FIELD_DEBUG_PARAMS.INV_VIEW_PROJECTION);
    p[FIELD_DEBUG_PARAMS.EYE] = eye.x;
    p[FIELD_DEBUG_PARAMS.EYE + 1] = eye.y;
    p[FIELD_DEBUG_PARAMS.EYE + 2] = eye.z;
    this.paramsU32[FIELD_DEBUG_PARAMS.MODE] = mode;
    p[FIELD_DEBUG_PARAMS.VIEW] = x;
    p[FIELD_DEBUG_PARAMS.VIEW + 1] = top;
    p[FIELD_DEBUG_PARAMS.VIEW + 2] = w;
    p[FIELD_DEBUG_PARAMS.VIEW + 3] = h;
    p[FIELD_DEBUG_PARAMS.GRID] = gx;
    p[FIELD_DEBUG_PARAMS.GRID + 1] = gz;
    p[FIELD_DEBUG_PARAMS.GRID + 2] = cell;
    p[FIELD_DEBUG_PARAMS.GRID + 3] = FIELD_DEBUG_CELLS;
    p[FIELD_DEBUG_PARAMS.MAX_T] = CLIPMAP0_EXTENT * 2 ** (FIELD_CLIPMAPS - 1);
    this.paramsU32[FIELD_DEBUG_PARAMS.BRICKS_PER_AXIS] = field.fieldSize / BRICK_VOXELS;
    this.device.queue.writeBuffer(this.params, 0, this.paramsU32, 0, FIELD_DEBUG_PARAMS.WORDS);
    e._endCurrentRenderPass();
    this.attachment.view = canvas.createView(); // the swap chain's texture changes each frame
    const pass = e._renderEncoder.beginRenderPass(this.pass);
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    pass.setViewport(x, top, w, h, 0, 1);
    pass.draw(3);
    pass.end();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    if (views.get(this.scene) === this) views.delete(this.scene);
    this.params.destroy();
    this.cells.destroy();
    this.entries.destroy();
    this.states?.destroy();
  }

  /** Whether the pipeline for `format` is made (starting it when not). */
  private ready(format: string): boolean {
    if (this.pipelineFormat === format) return this.pipeline !== null;
    this.pipelineFormat = format;
    this.pipeline = null;
    const module = this.device.createShaderModule({ label: "distance field debug view", code: fieldDebugWgsl() });
    this.device
      .createRenderPipelineAsync({
        label: "distance field debug view",
        layout: this.pipelineLayout,
        vertex: { module, entryPoint: "vertexMain" },
        fragment: { module, entryPoint: "fragmentMain", targets: [{ format }] },
        primitive: { topology: "triangle-list" },
      })
      .then(
        (pipeline) => {
          if (this.pipelineFormat === format) this.pipeline = pipeline;
        },
        (err: unknown) => console.warn(`[myco] the distance field debug view's pipeline didn't build: ${String((err as Error)?.message ?? err).split("\n")[0]}`),
      );
    return false;
  }

  /** The bind group over `field`'s resources, made again when the field (or its bindings) changed. */
  private bind(field: DistanceField): void {
    const words = FIELD_CLIPMAPS * (field.fieldSize / BRICK_VOXELS) ** 3;
    if (this.stateWords.length !== words) {
      this.stateWords = new Uint32Array(words);
      this.states?.destroy();
      this.states = this.device.createBuffer({ label: "distance field debug brick states", size: words * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
      this.group = null;
    }
    const b = field.bindings;
    if (this.group && this.groupField === field && this.groupVersion === b.version) return;
    const entries: { binding: number; resource: unknown }[] = [];
    const trace = FIELD_DEBUG_BINDINGS.TRACE;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) entries.push({ binding: trace + FIELD_TRACE_BINDINGS.CLIPMAPS + k, resource: b.clipmaps[k] });
    entries.push({ binding: trace + FIELD_TRACE_BINDINGS.SAMPLER, resource: b.sampler });
    entries.push({ binding: trace + FIELD_TRACE_BINDINGS.UNIFORMS, resource: { buffer: b.uniforms } });
    entries.push({ binding: trace + FIELD_TRACE_BINDINGS.COUNTERS, resource: { buffer: b.counters } });
    entries.push({ binding: FIELD_DEBUG_BINDINGS.PARAMS, resource: { buffer: this.params } });
    entries.push({ binding: FIELD_DEBUG_BINDINGS.STATES, resource: { buffer: this.states } });
    entries.push({ binding: FIELD_DEBUG_BINDINGS.CELLS, resource: { buffer: this.cells } });
    entries.push({ binding: FIELD_DEBUG_BINDINGS.ENTRIES, resource: { buffer: this.entries } });
    this.group = this.device.createBindGroup({ label: "distance field debug view", layout: this.layout, entries });
    this.groupField = field;
    this.groupVersion = b.version;
  }

  /** The `fieldMeshes` grid: each xz cell's instances (boxes and mesh keys) from the feed's table. */
  private writeGrid(gx: number, gz: number, cell: number): void {
    const table = sceneDistanceFieldFeed(this.scene)?.table;
    const N = FIELD_DEBUG_CELLS, cap = FIELD_DEBUG_CELL_ENTRIES;
    const counts = this.cellWords;
    for (let c = 0; c < N * N; c++) {
      counts[c * 2] = c * cap;
      counts[c * 2 + 1] = 0;
    }
    if (table) {
      const F = table.f32, U = table.u32;
      for (let row = 0; row < table.capacity; row++) {
        const at = row * INSTANCE.WORDS;
        const source = U[at + INSTANCE.SOURCE]!;
        if (source >>> INSTANCE_SOURCE.KIND_SHIFT === INSTANCE_SOURCE.NONE) continue;
        const x0 = Math.max(0, Math.floor((F[at + INSTANCE.BOX_MIN]! - gx) / cell)), x1 = Math.min(N - 1, Math.floor((F[at + INSTANCE.BOX_MAX]! - gx) / cell));
        const z0 = Math.max(0, Math.floor((F[at + INSTANCE.BOX_MIN + 2]! - gz) / cell)), z1 = Math.min(N - 1, Math.floor((F[at + INSTANCE.BOX_MAX + 2]! - gz) / cell));
        const noField = source >>> INSTANCE_SOURCE.KIND_SHIFT === INSTANCE_SOURCE.MESH && (source & INSTANCE_SOURCE.INDEX_MASK) === INSTANCE_SOURCE.INDEX_MASK;
        for (let z = z0; z <= z1; z++)
          for (let x = x0; x <= x1; x++) {
            const c = x + z * N;
            const n = counts[c * 2 + 1]!;
            if (n >= cap) continue;
            const o = (c * cap + n) * 8;
            for (let a = 0; a < 3; a++) {
              this.entryFloats[o + a] = F[at + INSTANCE.BOX_MIN + a]!;
              this.entryFloats[o + 4 + a] = F[at + INSTANCE.BOX_MAX + a]!;
            }
            this.entryWords[o + 3] = source;
            this.entryFloats[o + 7] = noField ? 1 : 0;
            counts[c * 2 + 1] = n + 1;
          }
      }
    }
    this.device.queue.writeBuffer(this.cells, 0, counts, 0, counts.length);
    this.device.queue.writeBuffer(this.entries, 0, this.entryWords, 0, this.entryWords.length);
  }
}
