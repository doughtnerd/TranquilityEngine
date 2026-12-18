/**
 * Internal (ADR 0370 "Rendering"): `mycoSkin` (`skinKernel.ts`) on the GPU kernel executor, renderer-neutral.
 * A `SkinRuns` backend makes palettes (one per skeleton) and runs (one per mesh: the kernel over its
 * vertices, its output a vertex buffer at `SKIN_STRIDE` that a renderer draws from):
 *
 * - `WebGpuSkinRuns` (ADR 0806): batched, every run's tables a range of shared buffers and its output a
 *   range of a shared storage buffer with `VERTEX` usage made by the renderer's factory (Babylon wraps it, so
 *   its draws bind the same buffer at the run's offset); `flush` skins the frame's dispatched runs in one
 *   dispatch per output buffer (`skinBatchWgsl`);
 * - `FeedbackSkinRuns` (WebGL2): `GlFeedbackItemKernel`, the output an ordinary vertex buffer written by
 *   transform feedback (T16's spike chose it over float textures with vertex pulling: every pass draws it
 *   with its own shaders unchanged);
 * - `JsSkinRuns`: `JsItemKernel`, the output a Float32Array the renderer uploads (no GPU kernel support,
 *   headless engines).
 *
 * On the GPU backends every palette is a range of one shared table (a storage buffer, or an RGBA32F
 * texture on WebGL2) with a CPU copy: `upload` writes the copy, and the changed span goes to the GPU in
 * one write before the next pass, so a frame's palettes cost one upload, not one per skeleton. A run
 * finds its skeleton's palette through the first joint in its params table. Dispatches are batched: on
 * WebGPU `dispatch` queues the run and `flush` skins every queued run in one dispatch (one submit a
 * frame); on WebGL2 the passes share their program, VAO and bindings, and `flush` restores what they changed.
 *
 * A run's geometry tables are written once; `setMorphWeights` rewrites the small params table; `dispatch`
 * runs the kernel. The caller decides when to dispatch (only after its palette or weights changed) and
 * calls `flush` after a frame's dispatches. On WebGL2 the caller restores its GL state after `flush`
 * (Babylon: `wipeCaches(true)`).
 */
import { GRID_WIDTH, VEC4_BYTES } from "../gpuKernels/layout";
import { JsItemKernel } from "../gpuKernels/itemKernel";
import { GlFeedbackBatch, GlFeedbackItemKernel } from "../gpuKernels/itemKernelFeedback";
import { RangeAllocator, type Range } from "../gpuKernels/rangeAllocator";
import { floatTexture, writeFloatTexture } from "../gpuKernels/webgl2";
import { BUFFER, GpuComputeBatch, GpuKernel, storageBufferFactory, type BufferFactory, type GpuBuffer, type GpuDevice, type GpuResource } from "../gpuKernels/webgpu";
import { influencesOf, packMorphTargets, packSkinParams, packSkinVertices, PALETTE_FLOATS, SKIN_BATCH_WORKGROUP, SKIN_STRIDE, skinBatchWgsl, skinKernelSpec } from "./skinKernel";
import { vertexCount, type SkinGeometry, type SkinInfluences } from "./skinData";

/** Which executor backend runs the kernel. */
export type SkinExecutor = "webgpu" | "webgl2" | "js";

/** One skeleton's bone palette on the GPU (or CPU), read by each of its meshes' runs. */
export interface SkinPalette {
  /** Upload a palette (12 floats a joint, D10), read during the call; it takes more room when it has more joints than before. */
  upload(palette: Float32Array): void;
  dispose(): void;
}

/** One mesh's kernel. */
export interface SkinRun<O> {
  /** The skinned vertices (position, normal, tangent; `SKIN_STRIDE` bytes a vertex): the same object for the run's life. */
  readonly output: O;
  readonly vertices: number;
  /** Whether the device or context was lost (dispatches do nothing; the owner rebuilds). */
  readonly lost: boolean;
  /** Read bones from `palette` from now on. */
  setPalette(palette: SkinPalette): void;
  setMorphWeights(weights: ArrayLike<number>): void;
  /** Run the kernel over every vertex (on WebGPU, submitted by the backend's next `flush`). */
  dispatch(): void;
  dispose(): void;
}

/** An executor backend for skinning. */
export interface SkinRuns<O> {
  readonly executor: SkinExecutor;
  palette(label: string): SkinPalette;
  run(geometry: SkinGeometry): SkinRun<O>;
  /** After a frame's dispatches: submit them (WebGPU) or restore the state they changed (WebGL2). */
  flush(): void;
  /** Free the shared palette table (after every run and palette was disposed). */
  dispose?(): void;
}

/** What every backend's run keeps: the vertex and target counts, and the params table it rewrites. */
abstract class RunBase {
  readonly vertices: number;
  protected readonly targets: number;
  protected params: Float32Array;
  /** The first joint of its palette in the shared table, as the params table holds it. */
  protected base = 0;

  constructor(g: SkinGeometry) {
    this.vertices = vertexCount(g);
    this.targets = g.morphTargets.length;
    this.params = packSkinParams(this.vertices, this.targets, []);
  }

  protected packWeights(weights: ArrayLike<number>): Float32Array {
    this.params = packSkinParams(this.vertices, this.targets, weights, this.params, this.base);
    return this.params;
  }

  /** Whether the params table must be written again because the palette moved to `base`. */
  protected moved(base: number): boolean {
    if (base === this.base) return false;
    this.base = base;
    this.params[2] = base;
    return true;
  }
}

/**
 * The CPU copy of the shared palette table and its changed span, in joints (`PALETTE_FLOATS` floats
 * each). Ranges come from a `RangeAllocator`; the table only grows (`grow` says the GPU copy must be
 * remade and written whole).
 */
class PaletteTable {
  readonly ranges = new RangeAllocator();
  data = new Float32Array(0);
  /** Changed joints [lo, hi). */
  lo = Infinity;
  hi = 0;
  /** Bumped when `data` grew (the GPU table must be remade). */
  generation = 0;

  constructor(private readonly roundUp: (joints: number) => number) {}

  /** A range of `joints` joints; the table grows (all of it then changed) when the range ends past it. */
  allocate(joints: number): Range {
    const r = this.ranges.allocate(joints);
    const need = this.ranges.end * PALETTE_FLOATS;
    if (need > this.data.length) {
      const grown = new Float32Array(this.roundUp(Math.max(this.ranges.end, (this.data.length / PALETTE_FLOATS) * 2, 64)) * PALETTE_FLOATS);
      grown.set(this.data);
      this.data = grown;
      this.generation++;
      this.lo = 0;
      this.hi = this.ranges.end;
    }
    return r;
  }

  write(r: Range, palette: Float32Array): void {
    const floats = Math.min(palette.length, r.size * PALETTE_FLOATS);
    this.data.set(floats === palette.length ? palette : palette.subarray(0, floats), r.offset * PALETTE_FLOATS);
    if (r.offset < this.lo) this.lo = r.offset;
    if (r.offset + r.size > this.hi) this.hi = r.offset + r.size;
  }

  get dirty(): boolean {
    return this.hi > this.lo;
  }

  clean(): void {
    this.lo = Infinity;
    this.hi = 0;
  }
}

/** A palette: a range of a backend's shared table. */
class TablePalette implements SkinPalette {
  range: Range | null = null;

  constructor(private readonly table: PaletteTable) {}

  upload(palette: Float32Array): void {
    const joints = Math.max(1, Math.ceil(palette.length / PALETTE_FLOATS));
    if (!this.range || this.range.size < joints) {
      if (this.range) this.table.ranges.release(this.range);
      this.range = this.table.allocate(joints);
    }
    this.table.write(this.range, palette);
  }

  dispose(): void {
    if (this.range) this.table.ranges.release(this.range);
    this.range = null;
  }
}

// --- WebGPU ------------------------------------------------------------------------------------------

/** The shared palette table as one storage buffer, written from the CPU copy before the next pass. */
class WebGpuPalettes {
  readonly table = new PaletteTable((j) => j);
  buffer: GpuBuffer;
  private generation = -1;
  private readonly retired: GpuBuffer[] = [];

  constructor(
    private readonly device: GpuDevice,
    private readonly batch: GpuComputeBatch,
  ) {
    this.buffer = this.make(1);
  }

  /** Write the changed span (remaking the buffer when the table grew). */
  flush(): void {
    const t = this.table;
    if (t.generation !== this.generation) {
      this.generation = t.generation;
      // A pass recorded but not yet submitted may still read the old buffer: destroy it after the submit.
      if (this.batch.pending) this.retired.push(this.buffer);
      else this.buffer.destroy();
      this.buffer = this.make(t.data.length / PALETTE_FLOATS);
    }
    if (!t.dirty) return;
    const bytes = PALETTE_FLOATS * 4;
    this.device.queue.writeBuffer(this.buffer, t.lo * bytes, t.data.buffer, t.data.byteOffset + t.lo * bytes, (t.hi - t.lo) * bytes);
    t.clean();
  }

  afterSubmit(): void {
    for (const b of this.retired) b.destroy();
    this.retired.length = 0;
  }

  dispose(): void {
    this.afterSubmit();
    this.buffer.destroy();
  }

  private make(joints: number): GpuBuffer {
    return this.device.createBuffer({ size: Math.max(1, joints) * PALETTE_FLOATS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "skin palettes" });
  }
}

/** A WebGPU run's output: its skinned vertices from `byteOffset` of `buffer`, a buffer other runs' outputs share. */
export interface SkinOutputRange {
  readonly buffer: GpuBuffer;
  readonly byteOffset: number;
}

/** Vertices an output buffer holds (a mesh with more gets a buffer of its own). */
const CHUNK_VERTICES = 1 << 16;

/** A storage buffer of vec4 rows handed out in ranges; it grows by doubling, copying what it holds on the GPU. */
class GrowingTable {
  readonly ranges = new RangeAllocator();
  buffer: GpuBuffer;
  private bytes = 64 * VEC4_BYTES;

  constructor(
    private readonly device: GpuDevice,
    private readonly label: string,
    private readonly grew: () => void,
  ) {
    this.buffer = this.make(this.bytes);
  }

  /** A range of `rows` rows (the buffer remade larger when it ends past it). */
  allocate(rows: number): Range {
    const r = this.ranges.allocate(rows);
    const need = this.ranges.end * VEC4_BYTES;
    if (need > this.bytes) {
      let bytes = this.bytes;
      while (bytes < need) bytes *= 2;
      const next = this.make(bytes);
      const enc = this.device.createCommandEncoder();
      enc.copyBufferToBuffer(this.buffer, 0, next, 0, this.bytes);
      this.device.queue.submit([enc.finish()]);
      this.buffer.destroy();
      this.buffer = next;
      this.bytes = bytes;
      this.grew();
    }
    return r;
  }

  write(row: number, data: Float32Array | Uint32Array): void {
    this.device.queue.writeBuffer(this.buffer, row * VEC4_BYTES, data.buffer, data.byteOffset, data.byteLength);
  }

  dispose(): void {
    this.buffer.destroy();
  }

  private make(size: number): GpuBuffer {
    return this.device.createBuffer({ size, usage: BUFFER.STORAGE | BUFFER.COPY_DST | BUFFER.COPY_SRC, label: this.label });
  }
}

/** One output buffer: its vertices in ranges (vertex 0 never handed out), and the runs it skins this frame. */
class OutputChunk {
  readonly ranges = new RangeAllocator();
  readonly queued: WebGpuRun[] = [];
  /** The workgroup count, then (runs row, first vertex) per workgroup: this frame's `work` table. */
  work = new Uint32Array(1 + 2 * 256);
  workBuffer: GpuBuffer;
  private workBytes = 0;
  readonly dispatches = [{ entry: "main", items: 0 }];
  readonly resources: () => GpuResource[];

  constructor(
    private readonly set: SkinBatchSet,
    readonly buffer: GpuBuffer,
    readonly vertices: number,
    readonly key: string,
  ) {
    // Every run starts past byte 0, so a renderer binds each run's output at an offset the same way (Babylon gives a
    // buffer bound at 0 a layout of its own, which would be a second pipeline for the first mesh).
    this.ranges.allocate(1);
    this.workBuffer = this.makeWork(this.work.byteLength);
    this.resources = () => [
      { binding: 0, buffer: set.verts.buffer },
      { binding: 1, buffer: set.morphs.buffer },
      { binding: 2, buffer: set.owner.palettes.buffer },
      { binding: 3, buffer: set.params.buffer },
      { binding: 4, buffer: set.runs.buffer },
      { binding: 5, buffer: this.workBuffer },
      { binding: 6, buffer: this.buffer },
    ];
  }

  /** A range of `n` vertices, or null when it doesn't fit. */
  allocate(n: number): Range | null {
    const r = this.ranges.allocate(n);
    if (r.offset + r.size <= this.vertices) return r;
    this.ranges.release(r);
    return null;
  }

  /** Write this frame's work table and record its one dispatch into `batch`; the queue is emptied. */
  record(batch: GpuComputeBatch): void {
    let n = 0;
    for (let i = 0; i < this.queued.length; i++) {
      const run = this.queued[i]!;
      run.queued = false;
      if (run.disposed) continue;
      const groups = Math.ceil(run.vertices / SKIN_BATCH_WORKGROUP);
      if (1 + 2 * (n + groups) > this.work.length) {
        let size = this.work.length;
        while (size < 1 + 2 * (n + groups)) size *= 2;
        const grown = new Uint32Array(size);
        grown.set(this.work);
        this.work = grown;
      }
      for (let g = 0; g < groups; g++, n++) {
        this.work[1 + 2 * n] = run.row;
        this.work[2 + 2 * n] = g * SKIN_BATCH_WORKGROUP;
      }
    }
    this.queued.length = 0;
    if (n === 0) return;
    this.work[0] = n;
    const bytes = (1 + 2 * n) * 4;
    if (this.workBytes < bytes) {
      this.workBuffer.destroy();
      this.workBuffer = this.makeWork(this.work.byteLength);
      this.set.kernel.invalidate();
    }
    this.set.owner.device.queue.writeBuffer(this.workBuffer, 0, this.work.buffer, 0, bytes);
    this.dispatches[0]!.items = n * SKIN_BATCH_WORKGROUP;
    this.set.kernel.record(batch, this.set.kernel.group(this.key, this.resources), this.dispatches);
  }

  dispose(): void {
    this.buffer.destroy();
    this.workBuffer.destroy();
  }

  private makeWork(size: number): GpuBuffer {
    this.workBytes = size;
    return this.set.owner.device.createBuffer({ size, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "skin work" });
  }
}

/** A geometry's tables, shared by every run of it (a crowd's many meshes of one model read one copy). */
interface SharedGeometry {
  readonly verts: Range;
  readonly morphs: Range;
  users: number;
}

/** Every run of one influence count: one kernel, shared tables, output chunks. */
class SkinBatchSet {
  readonly kernel: GpuKernel;
  readonly verts: GrowingTable;
  readonly morphs: GrowingTable;
  readonly params: GrowingTable;
  readonly runs: GrowingTable;
  readonly chunks: OutputChunk[] = [];
  private readonly geometries = new Map<SkinGeometry, SharedGeometry>();

  constructor(
    readonly owner: WebGpuSkinRuns,
    readonly influences: SkinInfluences,
  ) {
    const device = owner.device;
    this.kernel = new GpuKernel(device, {
      label: `skin batch ${influences}`,
      code: skinBatchWgsl(influences),
      entryPoints: ["main"],
      bindings: [
        { binding: 0, kind: "read" },
        { binding: 1, kind: "read" },
        { binding: 2, kind: "read" },
        { binding: 3, kind: "read" },
        { binding: 4, kind: "read" },
        { binding: 5, kind: "read" },
        { binding: 6, kind: "storage" },
      ],
      workgroup: SKIN_BATCH_WORKGROUP,
    });
    const grew = () => this.kernel.invalidate();
    this.verts = new GrowingTable(device, `skin verts ${influences}`, grew);
    this.morphs = new GrowingTable(device, `skin morphs ${influences}`, grew);
    this.params = new GrowingTable(device, `skin params ${influences}`, grew);
    this.runs = new GrowingTable(device, `skin runs ${influences}`, grew);
  }

  geometry(g: SkinGeometry): SharedGeometry {
    let s = this.geometries.get(g);
    if (!s) {
      const verts = packSkinVertices(g);
      const morphs = packMorphTargets(g);
      s = { verts: this.verts.allocate(verts.length / 4), morphs: this.morphs.allocate(morphs.length / 4), users: 0 };
      this.verts.write(s.verts.offset, verts);
      this.morphs.write(s.morphs.offset, morphs);
      this.geometries.set(g, s);
    }
    s.users++;
    return s;
  }

  releaseGeometry(g: SkinGeometry): void {
    const s = this.geometries.get(g);
    if (!s || --s.users > 0) return;
    this.verts.ranges.release(s.verts);
    this.morphs.ranges.release(s.morphs);
    this.geometries.delete(g);
  }

  /** `n` output vertices: in the first chunk with room, else in a new one. */
  output(n: number): { chunk: OutputChunk; range: Range } {
    for (const chunk of this.chunks) {
      const range = chunk.allocate(n);
      if (range) return { chunk, range };
    }
    const vertices = Math.max(CHUNK_VERTICES, n + 1);
    const chunk = new OutputChunk(this, this.owner.outputFactory(vertices * SKIN_STRIDE, `skin output ${this.influences}`), vertices, String(this.chunks.length));
    this.chunks.push(chunk);
    return { chunk, range: chunk.allocate(n)! };
  }

  record(batch: GpuComputeBatch): void {
    for (const chunk of this.chunks) chunk.record(batch);
  }

  dispose(): void {
    for (const chunk of this.chunks) chunk.dispose();
    for (const t of [this.verts, this.morphs, this.params, this.runs]) t.dispose();
    this.kernel.dispose();
  }
}

class WebGpuRun extends RunBase implements SkinRun<SkinOutputRange> {
  readonly output: SkinOutputRange;
  /** Its row of the set's `runs` table. */
  readonly row: number;
  queued = false;
  disposed = false;
  private readonly runRange: Range;
  private readonly paramsRange: Range;
  private readonly outRange: Range;
  private readonly chunk: OutputChunk;
  private readonly geometry: SharedGeometry;
  private palette: TablePalette | null = null;

  constructor(
    private readonly set: SkinBatchSet,
    private readonly g: SkinGeometry,
  ) {
    super(g);
    this.geometry = set.geometry(g);
    this.paramsRange = set.params.allocate(this.params.length / 4);
    set.params.write(this.paramsRange.offset, this.params);
    const { chunk, range } = set.output(this.vertices);
    this.chunk = chunk;
    this.outRange = range;
    this.runRange = set.runs.allocate(1);
    this.row = this.runRange.offset;
    set.runs.write(this.row, new Uint32Array([this.geometry.verts.offset, this.geometry.morphs.offset, this.paramsRange.offset, range.offset]));
    this.output = { buffer: chunk.buffer, byteOffset: range.offset * SKIN_STRIDE };
  }

  get lost(): boolean {
    return this.set.kernel.lost;
  }

  setPalette(palette: SkinPalette): void {
    this.palette = palette as TablePalette;
  }

  setMorphWeights(weights: ArrayLike<number>): void {
    if (!this.targets || this.disposed) return;
    this.set.params.write(this.paramsRange.offset, this.packWeights(weights));
  }

  /** Queue it for the backend's next `flush`, which skins every queued run of its output buffer in one dispatch. */
  dispatch(): void {
    const range = this.palette?.range;
    if (!range || this.disposed) return;
    if (this.moved(range.offset)) this.set.params.write(this.paramsRange.offset, this.params);
    if (this.queued) return;
    this.queued = true;
    this.chunk.queued.push(this);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.set.params.ranges.release(this.paramsRange);
    this.set.runs.ranges.release(this.runRange);
    this.chunk.ranges.release(this.outRange);
    this.set.releaseGeometry(this.g);
  }
}

/**
 * Skinning on WebGPU compute, batched: every run's tables are ranges of shared buffers and its output a range of a
 * shared output buffer (`SkinOutputRange`, made by `outputFactory`; default a storage buffer with `VERTEX` usage), so
 * `flush` skins every run dispatched this frame in one dispatch per output buffer (`skinBatchWgsl`), not one each.
 */
export class WebGpuSkinRuns implements SkinRuns<SkinOutputRange> {
  readonly executor = "webgpu" as const;
  /** @internal This frame's dispatches, one compute pass. */
  readonly batch: GpuComputeBatch;
  /** @internal Every palette. */
  readonly palettes: WebGpuPalettes;
  /** @internal */ readonly outputFactory: BufferFactory;
  private readonly sets = new Map<SkinInfluences, SkinBatchSet>();
  private bones: GpuBuffer | null = null;

  constructor(
    /** @internal */ readonly device: GpuDevice,
    outputFactory?: BufferFactory,
  ) {
    this.batch = new GpuComputeBatch(device);
    this.palettes = new WebGpuPalettes(device, this.batch);
    this.outputFactory = outputFactory ?? storageBufferFactory(device, BUFFER.VERTEX);
  }

  palette(_label: string): SkinPalette {
    return new TablePalette(this.palettes.table);
  }

  run(geometry: SkinGeometry): SkinRun<SkinOutputRange> {
    const influences = influencesOf(geometry);
    let set = this.sets.get(influences);
    if (!set) this.sets.set(influences, (set = new SkinBatchSet(this, influences)));
    return new WebGpuRun(set, geometry);
  }

  flush(): void {
    this.palettes.flush();
    if (this.palettes.buffer !== this.bones) {
      this.bones = this.palettes.buffer;
      for (const set of this.sets.values()) set.kernel.invalidate();
    }
    for (const set of this.sets.values()) if (!set.kernel.lost) set.record(this.batch);
    this.batch.submit();
    this.palettes.afterSubmit();
  }

  dispose(): void {
    this.batch.submit();
    for (const set of this.sets.values()) set.dispose();
    this.sets.clear();
    this.palettes.dispose();
  }
}

// --- WebGL2 (transform feedback) ----------------------------------------------------------------------

/** Texels per joint in the palette texture (three vec4 rows). */
const JOINT_TEXELS = PALETTE_FLOATS / 4;

/** The shared palette table as one RGBA32F texture `GRID_WIDTH` texels wide, written from the CPU copy before the next pass. */
class FeedbackPalettes {
  // Whole rows of the texture (a joint is three texels, so whole rows are multiples of GRID_WIDTH joints).
  readonly table = new PaletteTable((j) => Math.ceil(j / GRID_WIDTH) * GRID_WIDTH);
  texture: WebGLTexture;
  readonly width = GRID_WIDTH;
  private height = 1;
  private generation = -1;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly batch: GlFeedbackBatch,
  ) {
    this.texture = floatTexture(gl, this.width, 1);
  }

  /** Write the changed rows (remaking the texture when the table grew). */
  flush(): void {
    const t = this.table;
    const gl = this.gl;
    if (t.generation !== this.generation) {
      this.generation = t.generation;
      gl.deleteTexture(this.texture);
      this.height = Math.max(1, Math.floor(t.data.length / 4 / this.width));
      this.texture = floatTexture(gl, this.width, this.height);
      this.batch.invalidate(); // making it bound it on the active unit
    }
    if (!t.dirty) return;
    const y0 = Math.floor((t.lo * JOINT_TEXELS) / this.width);
    const y1 = Math.min(this.height, Math.ceil((t.hi * JOINT_TEXELS) / this.width));
    writeFloatTexture(gl, this.texture, 0, y0, this.width, y1 - y0, t.data.subarray(y0 * this.width * 4, y1 * this.width * 4));
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.batch.invalidate(); // the upload bound the texture on the active unit
    t.clean();
  }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
  }
}

class FeedbackRun extends RunBase implements SkinRun<WebGLBuffer> {
  private readonly kernel: GlFeedbackItemKernel;
  private palette: TablePalette | null = null;

  constructor(
    private readonly owner: FeedbackSkinRuns,
    gl: WebGL2RenderingContext,
    g: SkinGeometry,
  ) {
    super(g);
    this.kernel = new GlFeedbackItemKernel(gl, skinKernelSpec(influencesOf(g)), this.vertices);
    this.kernel.setInput("verts", packSkinVertices(g));
    this.kernel.setInput("morphs", packMorphTargets(g));
    this.kernel.setInput("params", this.params);
  }

  get output(): WebGLBuffer {
    return this.kernel.output;
  }

  get lost(): boolean {
    return this.kernel.lost;
  }

  /** Shader compile or link errors (empty when it built). */
  get errors(): readonly string[] {
    return this.kernel.errors;
  }

  setPalette(palette: SkinPalette): void {
    this.palette = palette as TablePalette;
  }

  setMorphWeights(weights: ArrayLike<number>): void {
    if (!this.targets) return;
    this.kernel.setInput("params", this.packWeights(weights));
    this.owner.batch.invalidate();
  }

  dispatch(): void {
    const range = this.palette?.range;
    if (!range) return;
    const { palettes, batch } = this.owner;
    palettes.flush();
    this.kernel.bindInput("bones", palettes.texture, palettes.width);
    if (this.moved(range.offset)) {
      this.kernel.setInput("params", this.params);
      batch.invalidate();
    }
    this.kernel.dispatch(batch);
  }

  dispose(): void {
    this.kernel.dispose();
  }
}

/** Skinning on WebGL2 through transform feedback into a vertex buffer. */
export class FeedbackSkinRuns implements SkinRuns<WebGLBuffer> {
  readonly executor = "webgl2" as const;
  /** @internal This frame's passes. */
  readonly batch: GlFeedbackBatch;
  /** @internal Every palette. */
  readonly palettes: FeedbackPalettes;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.batch = new GlFeedbackBatch(gl);
    this.palettes = new FeedbackPalettes(gl, this.batch);
  }

  palette(_label: string): SkinPalette {
    return new TablePalette(this.palettes.table);
  }

  run(geometry: SkinGeometry): SkinRun<WebGLBuffer> {
    return new FeedbackRun(this, this.gl, geometry);
  }

  flush(): void {
    this.batch.end();
  }

  dispose(): void {
    this.batch.end();
    this.batch.dispose();
    this.palettes.dispose();
  }
}

// --- CPU --------------------------------------------------------------------------------------------------

class JsPalette implements SkinPalette {
  data = new Float32Array(PALETTE_FLOATS);

  upload(palette: Float32Array): void {
    // A copy (the caller's array may be a view of memory that changes); the same one while the size holds.
    if (this.data.length === palette.length) this.data.set(palette);
    else this.data = palette.slice();
  }

  dispose(): void {}
}

class JsRun extends RunBase implements SkinRun<Float32Array> {
  readonly lost = false;
  private readonly kernel: JsItemKernel;
  private palette: JsPalette | null = null;

  constructor(g: SkinGeometry) {
    super(g);
    this.kernel = new JsItemKernel(skinKernelSpec(influencesOf(g)), this.vertices);
    this.kernel.setInput("verts", packSkinVertices(g));
    this.kernel.setInput("morphs", packMorphTargets(g));
    this.kernel.setInput("params", this.params);
  }

  get output(): Float32Array {
    return this.kernel.output;
  }

  setPalette(palette: SkinPalette): void {
    this.palette = palette as JsPalette;
  }

  setMorphWeights(weights: ArrayLike<number>): void {
    if (this.targets) this.kernel.setInput("params", this.packWeights(weights).slice());
  }

  dispatch(): void {
    if (!this.palette) return;
    this.kernel.setInput("bones", this.palette.data);
    this.kernel.dispatch();
  }

  dispose(): void {}
}

/** Skinning on the CPU: the kernel's JavaScript output (`JsItemKernel`). Each palette is its own table (first joint 0). */
export class JsSkinRuns implements SkinRuns<Float32Array> {
  readonly executor = "js" as const;

  palette(_label: string): SkinPalette {
    return new JsPalette();
  }

  run(geometry: SkinGeometry): SkinRun<Float32Array> {
    return new JsRun(geometry);
  }

  flush(): void {}
}
