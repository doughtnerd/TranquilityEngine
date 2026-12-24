/**
 * Instances culled on the GPU (ADR 0740, stage 4 of 0545): what each batch draws in a view or a cascade is found by a
 * compute pass, which writes the instances that reach it, packed, into a buffer the draw reads its vertices from, and
 * their number into the draw's indirect arguments. The CPU uploads an instance once when it changes, whatever draws it,
 * and a list only when its members change, so turning the camera uploads nothing.
 *
 * - **Instances** (`addInstance`): world matrix, last frame's, lightmap scale-offset, fade and world box.
 * - **Views** (`addView`): the planes an instance's box must reach inside of, the smallest size to draw (ADR 0710), and
 *   for one view the depth pyramid to test against.
 * - **Draws** (`addDraw`): a list of instances, a view, and the index ranges that draw them (a mesh's parts).
 *
 * **Occlusion.** The pyramid (`PYRAMID_KERNEL`) holds the farthest depth of each part of the view as it was last drawn. A
 * box behind it everywhere it covers is left out (Unreal's hierarchical Z test, a frame late as there). Boxes grow by how
 * far the camera moved since, and one that reaches past the old view's edge is drawn.
 *
 * Renderer-neutral: raw WebGPU. Not public API. The WebGPU backend's part is `babylon/gpuDraws.ts`.
 */
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import type { GpuEncoder } from "../gpuKernels/commands";
import { RangeAllocator, type Range } from "../gpuKernels/rangeAllocator";
import type { CasterSize } from "./casterCulling";
import { levelHeight, levelStart, levelWidth, PYRAMID_FLOATS, PYRAMID_HEIGHT, PYRAMID_LEVELS, PYRAMID_WIDTH } from "./pyramid";

const WORKGROUP = 64;
/** GPUBufferUsage.INDIRECT. */
const INDIRECT = 0x0100;

/** Floats an instance: world (16), previous (16), scale-offset (4), box min and fade (4), box max and whether depth may hide it (4). */
const INSTANCE_FLOATS = 44;
/** Planes a view may have. */
const MAX_PLANES = 12;
/** Floats a view: planes, eye and threshold, the matrix the pyramid was drawn with, then plane count, pyramid, growth, near. */
const VIEW_FLOATS = MAX_PLANES * 4 + 4 + 16 + 4;
/** u32s a draw: its first item, view, first argument record, argument records. */
const DRAW_WORDS = 4;
/** u32s an argument record: index count, instances, first index, base vertex, first instance. */
const ARGS_WORDS = 5;
/** An item that draws nothing (`setItems`, `setItem`): the cull skips it. */
export const NO_INSTANCE = 0xffffffff;

/** A culled instance as a draw reads it, in bytes: where each attribute is in a record of `STRIDE`. */
export const CULLED = { STRIDE: 160, WORLD: 0, PREVIOUS: 64, SCALE_OFFSET: 128, FADE: 144 } as const;


/**
 * Builds the pyramid in `levels` from a view's linear depth (`depth`, metres from the camera's plane): each texel the
 * farthest of those it covers. Row 0 is the texture's row 0.
 *
 * Only the texels the view was drawn into this frame (`drawn`: x, y, width, height) are read, so the finest level spans
 * exactly the view: with dynamic resolution (ADR 0780 §2.1) that is the bottom-left `scale / maxScale` of a texture
 * allocated at the max scale, whose other texels hold older frames' depth. The occlusion tests map the view's clip space
 * onto the whole pyramid (`behind` here, `OCCLUSION_WGSL` in `clusters/kernels/shared.ts`), which this keeps true at
 * every scale; the levels' sizes never change, so a scale change remakes nothing. Unreal's HZB likewise reduces only the
 * view's `ViewRect` of a scene depth that may be larger (dynamic resolution, "Screen Percentage" docs).
 */
export const PYRAMID_KERNEL: GpuKernelSpec = {
  label: "mycoDepthPyramid",
  workgroup: WORKGROUP,
  entryPoints: ["main", ...Array.from({ length: PYRAMID_LEVELS - 1 }, (_, i) => `level${i + 1}`)],
  bindings: [
    { binding: 0, kind: "texture" },
    { binding: 1, kind: "storage" },
    { binding: 2, kind: "read" },
  ],
  code: `
@group(0) @binding(0) var depth: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> levels: array<f32>;
@group(0) @binding(2) var<storage, read> drawn: vec4u;
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${PYRAMID_WIDTH * PYRAMID_HEIGHT}u) { return; }
  let at = vec2u(id.x % ${PYRAMID_WIDTH}u, id.x / ${PYRAMID_WIDTH}u);
  let size = max(drawn.zw, vec2u(1u));
  let base = vec2u(${PYRAMID_WIDTH}u, ${PYRAMID_HEIGHT}u);
  let lo = drawn.xy + at * size / base;
  let hi = max(lo + 1u, drawn.xy + ((at + 1u) * size + base - 1u) / base);
  var far = 0.0;
  for (var y = lo.y; y < hi.y; y++) {
    for (var x = lo.x; x < hi.x; x++) { far = max(far, textureLoad(depth, vec2u(x, y), 0).r); }
  }
  levels[id.x] = far;
}
${Array.from({ length: PYRAMID_LEVELS - 1 }, (_, i) => {
  const l = i + 1, w = levelWidth(l), h = levelHeight(l);
  return `@compute @workgroup_size(${WORKGROUP})
fn level${l}(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${w * h}u) { return; }
  let at = ${levelStart(i)}u + (id.x / ${w}u) * ${2 * levelWidth(i)}u + (id.x % ${w}u) * 2u;
  levels[${levelStart(l)}u + id.x] = max(max(levels[at], levels[at + 1u]), max(levels[at + ${levelWidth(i)}u], levels[at + ${levelWidth(i) + 1}u]));
}`;
}).join("\n")}
`,
};
const PYRAMID_DISPATCHES = PYRAMID_KERNEL.entryPoints.map((entry, l) => ({ entry, items: levelWidth(l) * levelHeight(l) }));

/** The texels of a depth texture a view was drawn into: from (`x`, `y`), `width` × `height`; row 0 is the texture's. */
export interface DepthRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where in its depth texture a pyramid is built from (`PYRAMID_KERNEL`'s `drawn`, binding 2): one per pyramid buffer, so
 * pyramids of views drawn at different sizes in one submission don't share it. Written only when the rectangle changes.
 */
export class PyramidSource {
  readonly buffer: GpuBuffer;
  private readonly rect = new Uint32Array(4);
  private written = false;

  constructor(
    private readonly device: GpuDevice,
    label: string,
  ) {
    this.buffer = device.createBuffer({ size: 16, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label });
  }

  /**
   * Build from `rect` from now on: a queue write, which every build recorded but not yet submitted reads, so a pyramid is
   * built from one rectangle a submission (a view's builds in a frame all share its viewport).
   */
  set(rect: DepthRect): void {
    const r = this.rect;
    if (this.written && r[0] === rect.x && r[1] === rect.y && r[2] === rect.width && r[3] === rect.height) return;
    r[0] = rect.x;
    r[1] = rect.y;
    r[2] = rect.width;
    r[3] = rect.height;
    this.written = true;
    this.device.queue.writeBuffer(this.buffer, 0, r);
  }
}

const CULL_KERNEL: GpuKernelSpec = {
  label: "mycoCull",
  workgroup: WORKGROUP,
  entryPoints: ["main", "clear", "spread"],
  bindings: [
    { binding: 0, kind: "read" },
    { binding: 1, kind: "read" },
    { binding: 2, kind: "read" },
    { binding: 3, kind: "read" },
    { binding: 4, kind: "read" },
    { binding: 5, kind: "storage" },
    { binding: 6, kind: "storage" },
  ],
  code: `
struct Instance { world: mat4x4f, previous: mat4x4f, scaleOffset: vec4f, lo: vec4f, hi: vec4f }
struct Draw { first: u32, view: u32, args: u32, parts: u32 }
struct View { planes: array<vec4f, ${MAX_PLANES}>, eye: vec4f, clip: mat4x4f, count: f32, pyramid: f32, grow: f32, near: f32 }
struct Culled { world: mat4x4f, previous: mat4x4f, scaleOffset: vec4f, fade: vec4f }
@group(0) @binding(0) var<storage, read> instances: array<Instance>;
@group(0) @binding(1) var<storage, read> items: array<vec2u>;
@group(0) @binding(2) var<storage, read> draws: array<Draw>;
@group(0) @binding(3) var<storage, read> views: array<View>;
@group(0) @binding(4) var<storage, read> levels: array<f32>;
@group(0) @binding(5) var<storage, read_write> args: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> culled: array<Culled>;

const START = array<u32, ${PYRAMID_LEVELS}>(${Array.from({ length: PYRAMID_LEVELS }, (_, l) => `${levelStart(l)}u`).join(", ")});

fn reaches(lo: vec3f, hi: vec3f, view: u32) -> bool {
  let count = u32(views[view].count);
  for (var p = 0u; p < count; p++) {
    let plane = views[view].planes[p];
    // The box's corner furthest along the plane's normal.
    if (dot(plane.xyz, select(lo, hi, plane.xyz >= vec3f(0.0))) + plane.w + 0.001 < 0.0) { return false; }
  }
  let eye = views[view].eye;
  if (eye.w > 0.0) {
    let half = (hi - lo) * 0.5;
    let away = lo + half - eye.xyz;
    if (dot(half, half) < eye.w * eye.w * dot(away, away)) { return false; }
  }
  return true;
}

fn behind(lo: vec3f, hi: vec3f, view: u32) -> bool {
  let grow = views[view].grow;
  let a = lo - grow;
  let b = hi + grow;
  var least = vec2f(2.0);
  var most = vec2f(-2.0);
  var nearest = 1e30;
  for (var c = 0u; c < 8u; c++) {
    let corner = select(a, b, vec3<bool>((c & 1u) != 0u, (c & 2u) != 0u, (c & 4u) != 0u));
    let p = views[view].clip * vec4f(corner, 1.0);
    if (p.w <= views[view].near) { return false; }
    let at = p.xy / p.w;
    least = min(least, at);
    most = max(most, at);
    nearest = min(nearest, p.w);
  }
  if (any(least < vec2f(-1.0)) || any(most > vec2f(1.0))) { return false; }
  // Clip space onto the whole pyramid: its finest level spans the texels the view was drawn into (\`PYRAMID_KERNEL\`), the
  // upscaler's sub-rectangle at any scale (ADR 0780 §2.1).
  let size = vec2f(${PYRAMID_WIDTH}.0, ${PYRAMID_HEIGHT}.0);
  let start = (least * 0.5 + 0.5) * size;
  let end = (most * 0.5 + 0.5) * size;
  let across = max(end.x - start.x, end.y - start.y);
  // The level where it covers two texels a side at most.
  let level = min(u32(ceil(log2(max(across, 1.0)))), ${PYRAMID_LEVELS - 1}u);
  let last = max(vec2u(${PYRAMID_WIDTH}u, ${PYRAMID_HEIGHT}u) >> vec2u(level), vec2u(1u)) - 1u;
  let p0 = min(vec2u(start) >> vec2u(level), last);
  let p1 = min(vec2u(end) >> vec2u(level), last);
  let row = last.x + 1u;
  var far = 0.0;
  for (var y = p0.y; y <= p1.y; y++) {
    for (var x = p0.x; x <= p1.x; x++) { far = max(far, levels[START[level] + y * row + x]); }
  }
  // The depth is half floats: about a thousandth.
  return nearest > far * 1.002 + 0.05;
}

@compute @workgroup_size(${WORKGROUP})
fn clear(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&draws) || draws[id.x].parts == 0u) { return; }
  atomicStore(&args[draws[id.x].args * ${ARGS_WORDS}u + 1u], 0u);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = id.x + id.y * groups.x * ${WORKGROUP}u;
  if (i >= arrayLength(&items)) { return; }
  let item = items[i];
  if (item.x == ${NO_INSTANCE}u) { return; }
  let lo = instances[item.x].lo;
  let hi = instances[item.x].hi;
  let draw = draws[item.y];
  if (!reaches(lo.xyz, hi.xyz, draw.view)) { return; }
  if (hi.w > 0.0 && views[draw.view].pyramid > 0.0 && behind(lo.xyz, hi.xyz, draw.view)) { return; }
  let at = draw.first + atomicAdd(&args[draw.args * ${ARGS_WORDS}u + 1u], 1u);
  culled[at].world = instances[item.x].world;
  culled[at].previous = instances[item.x].previous;
  culled[at].scaleOffset = instances[item.x].scaleOffset;
  culled[at].fade = vec4f(lo.w, 0.0, 0.0, 0.0);
}

// A mesh's other parts draw the same instances.
@compute @workgroup_size(${WORKGROUP})
fn spread(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&draws)) { return; }
  let draw = draws[id.x];
  if (draw.parts < 2u) { return; }
  let n = atomicLoad(&args[draw.args * ${ARGS_WORDS}u + 1u]);
  for (var p = 1u; p < draw.parts; p++) { atomicStore(&args[(draw.args + p) * ${ARGS_WORDS}u + 1u], n); }
}
`,
};

/** A range of a mesh's indices. */
export interface IndexRange {
  readonly start: number;
  readonly count: number;
}

/** A list of instances drawn in a view. */
export interface CulledDraw {
  readonly index: number;
  readonly view: number;
  /** Where its instances are in the items and the culled buffer. */
  items: Range;
  /** Its argument records, one for each of `ranges`. */
  args: Range;
  readonly ranges: IndexRange[];
}

/** A view's pyramid: the matrix it was drawn with, the near distance, and how far the camera is from where it was. */
export interface SeenDepth {
  readonly clip: ArrayLike<number>;
  readonly near: number;
  readonly moved: number;
}

/** Unchanged records an upload runs over rather than start another. */
const UPLOAD_GAP = 12;

/** Records kept on the CPU and uploaded where they changed. */
class Table<T extends Float32Array | Uint32Array> {
  gpu: GpuBuffer | null = null;
  private room = 0;
  private low = Infinity;
  private high = -1;
  private marks = new Uint8Array(0);

  constructor(
    private readonly make: (length: number) => T,
    readonly width: number,
    private readonly usage: number,
    private readonly label: string,
    public data: T = make(0),
  ) {}

  /** Room for `records`; what was there stays. */
  reserve(records: number): void {
    if (records * this.width <= this.data.length) return;
    const grown = this.make(Math.max(64, records, (this.data.length / this.width) * 2) * this.width);
    grown.set(this.data);
    this.data = grown;
    const marks = new Uint8Array(grown.length / this.width);
    marks.set(this.marks);
    this.marks = marks;
  }

  /** `count` records from `record` changed. */
  changed(record: number, count = 1): void {
    this.low = Math.min(this.low, record);
    this.high = Math.max(this.high, record + count - 1);
    this.marks.fill(1, record, record + count);
  }

  /** Upload what changed. Returns the buffer it replaced, when it had to grow. */
  upload(device: GpuDevice): GpuBuffer | null {
    let old: GpuBuffer | null = null;
    if (!this.gpu || this.room < this.data.length) {
      old = this.gpu;
      this.room = this.data.length;
      this.gpu = device.createBuffer({ size: Math.max(16, this.data.byteLength), usage: BUFFER.STORAGE | BUFFER.COPY_DST | this.usage, label: this.label });
      this.changed(0, this.marks.length);
    }
    const { gpu, marks, high } = this, bytes = this.width * 4;
    for (let i = this.low; i <= high; i++) {
      if (!marks[i]) continue;
      let end = i; // the run's last changed record
      for (let k = i + 1; k <= high && k - end <= UPLOAD_GAP; k++) if (marks[k]) end = k;
      device.queue.writeBuffer(gpu, i * bytes, this.data.buffer as ArrayBuffer, i * bytes, (end - i + 1) * bytes);
      marks.fill(0, i, end + 1);
      i = end;
    }
    this.low = Infinity;
    this.high = -1;
    return old;
  }
}

const floats = (n: number): Float32Array => new Float32Array(n);
const words = (n: number): Uint32Array => new Uint32Array(n);
/** Empty items: the last workgroup runs past those in use. */
const noItems = (n: number): Uint32Array => new Uint32Array(n).fill(NO_INSTANCE);

/** @internal One device's culled draws. */
export class GpuCulling {
  /** Its shaders' errors, once they have compiled. */
  readonly compiled: Promise<string[]>;
  private readonly kernel: GpuKernel;
  private readonly pyramidKernel: GpuKernel;
  private readonly instances = new Table(floats, INSTANCE_FLOATS, 0, "culling instances");
  private readonly items = new Table(noItems, 2, 0, "culling items");
  private readonly draws = new Table(words, DRAW_WORDS, 0, "culling draws");
  private readonly views = new Table(floats, VIEW_FLOATS, 0, "culling views");
  private readonly pyramidBuffer: GpuBuffer;
  private readonly pyramidSource: PyramidSource;
  private argsBuffer!: GpuBuffer;
  private argsRoom = 0;
  private culledBuffer!: GpuBuffer;
  private culledRoom = 0;
  private readonly itemRanges = new RangeAllocator();
  private readonly argRanges = new RangeAllocator();
  private readonly free = { instances: [] as number[], draws: [] as number[], views: [] as number[] };
  private used = { instances: 0, draws: 0, views: 0 };
  private readonly live = new Set<CulledDraw>();
  private dirty = false;
  private depthTexture: unknown = null;

  /**
   * `replaced` is called when `culled` or `args` became another buffer: every draw reads the new ones from then on.
   * `later` runs work once the GPU work recorded so far is submitted.
   */
  constructor(
    private readonly device: GpuDevice,
    private readonly replaced: () => void,
    private readonly later: (done: () => void) => void,
  ) {
    this.kernel = new GpuKernel(device, CULL_KERNEL);
    this.pyramidKernel = new GpuKernel(device, PYRAMID_KERNEL);
    this.compiled = Promise.all([this.kernel.ready, this.pyramidKernel.ready]).then((e) => e.flat());
    this.pyramidBuffer = device.createBuffer({ size: PYRAMID_FLOATS * 4, usage: BUFFER.STORAGE, label: "depth pyramid" });
    this.pyramidSource = new PyramidSource(device, "depth pyramid source");
    this.roomForArgs(256);
    this.roomForCulled(1024);
  }

  /** The instances that reach each draw's view, `CULLED.STRIDE` bytes each, from its `items.offset`. */
  get culled(): GpuBuffer {
    return this.culledBuffer;
  }

  /** The draws' indirect arguments. */
  get args(): GpuBuffer {
    return this.argsBuffer;
  }

  /**
   * The depth pyramid `encodePyramid` builds and the view given a `SeenDepth` is tested against (`PYRAMID_KERNEL`'s
   * layout, `PYRAMID_FLOATS` floats). The same buffer for the culling's life: the cluster culling reads it too (ADR 0781
   * §4), so one view's depth is reduced once a build.
   */
  get pyramid(): GpuBuffer {
    return this.pyramidBuffer;
  }

  addInstance(): number {
    const i = this.free.instances.pop() ?? this.used.instances++;
    this.instances.reserve(this.used.instances);
    return i;
  }

  removeInstance(instance: number): void {
    this.free.instances.push(instance);
  }

  /** What an instance draws with, and the world box (min, then max) it's culled by; behind depth only if `occludable`. */
  setInstance(instance: number, world: ArrayLike<number>, previous: ArrayLike<number>, scaleOffset: ArrayLike<number>, fade: number, box: ArrayLike<number>, occludable: boolean): void {
    const d = this.instances.data, o = instance * INSTANCE_FLOATS;
    d.set(world, o);
    d.set(previous, o + 16);
    d.set(scaleOffset, o + 32);
    for (let a = 0; a < 3; a++) {
      d[o + 36 + a] = box[a]!;
      d[o + 40 + a] = box[a + 3]!;
    }
    d[o + 39] = fade;
    d[o + 43] = occludable ? 1 : 0;
    this.instances.changed(instance);
    this.dirty = true;
  }

  addView(): number {
    const v = this.free.views.pop() ?? this.used.views++;
    this.views.reserve(this.used.views);
    this.views.data.fill(0, v * VIEW_FLOATS, (v + 1) * VIEW_FLOATS);
    return v;
  }

  removeView(view: number): void {
    this.free.views.push(view);
  }

  /** What an instance must reach to be drawn in `view`: inside `planes` (four numbers each), big enough, not behind `seen`. */
  setView(view: number, planes: ArrayLike<number>, size: CasterSize | null, seen: SeenDepth | null): void {
    const d = this.views.data, o = view * VIEW_FLOATS;
    d.set(planes, o);
    let at = o + MAX_PLANES * 4;
    d[at++] = size?.x ?? 0;
    d[at++] = size?.y ?? 0;
    d[at++] = size?.z ?? 0;
    d[at++] = size?.threshold ?? 0;
    if (seen) d.set(seen.clip, at);
    at += 16;
    d[at++] = planes.length / 4;
    d[at++] = seen ? 1 : 0;
    d[at++] = seen?.moved ?? 0;
    d[at++] = seen?.near ?? 0;
    this.views.changed(view);
    this.dirty = true;
  }

  /** A draw of nothing yet (`setItems`) in `view`, of the index ranges `ranges`. */
  addDraw(view: number, ranges: readonly IndexRange[]): CulledDraw {
    const index = this.free.draws.pop() ?? this.used.draws++;
    this.draws.reserve(this.used.draws);
    const draw: CulledDraw = { index, view, items: this.allocateItems(16), args: this.allocateArgs(ranges), ranges: [...ranges] };
    this.live.add(draw);
    this.writeDraw(draw);
    return draw;
  }

  removeDraw(draw: CulledDraw): void {
    this.live.delete(draw);
    this.releaseItems(draw.items);
    this.argRanges.release(draw.args);
    this.draws.data.fill(0, draw.index * DRAW_WORDS, (draw.index + 1) * DRAW_WORDS);
    this.draws.changed(draw.index);
    this.free.draws.push(draw.index);
  }

  /** The instances `draw` draws, by their numbers. Returns whether its instances moved in `culled`. */
  setItems(draw: CulledDraw, instances: ArrayLike<number>): boolean {
    const n = instances.length;
    const moved = n > draw.items.size;
    if (moved) {
      this.releaseItems(draw.items);
      let size = draw.items.size;
      while (size < n) size *= 2;
      draw.items = this.allocateItems(size);
      this.writeDraw(draw);
    }
    const { offset, size } = draw.items, d = this.items.data;
    let low = size, high = -1;
    for (let i = 0; i < size; i++) {
      const instance = i < n ? instances[i]! : NO_INSTANCE, at = (offset + i) * 2;
      if (d[at] === instance && d[at + 1] === draw.index) continue;
      d[at] = instance;
      d[at + 1] = draw.index;
      low = Math.min(low, i);
      high = i;
    }
    if (high < 0) return moved;
    this.items.changed(offset + low, high - low + 1);
    this.dirty = true;
    return moved;
  }

  /**
   * Item `at` of `draw` draws `instance` (`NO_INSTANCE`: nothing), the others staying as they are: for a caller that
   * keeps its instances' places among a draw's items (the order of a draw's items is not the order it draws in, which
   * the cull's packing decides). `at` must be below the count `setItems` was last given, or its rounding up.
   */
  setItem(draw: CulledDraw, at: number, instance: number): void {
    const { offset, size } = draw.items, d = this.items.data, i = (offset + at) * 2;
    if (at >= size) throw new RangeError(`item ${at} of a draw of ${size}`);
    if (d[i] === instance && d[i + 1] === draw.index) return;
    d[i] = instance;
    d[i + 1] = draw.index;
    this.items.changed(offset + at);
    this.dirty = true;
  }

  /**
   * Where in `args` the arguments of `draw`'s range are, in bytes. -1 for a range it wasn't made with (a wireframe's):
   * it has one from the next time the GPU culls.
   */
  argsOf(draw: CulledDraw, start: number, count: number): number {
    for (let i = 0; i < draw.ranges.length; i++) {
      const r = draw.ranges[i]!;
      if (r.start === start && r.count === count) return (draw.args.offset + i) * ARGS_WORDS * 4;
    }
    draw.ranges.push({ start, count });
    this.argRanges.release(draw.args);
    draw.args = this.allocateArgs(draw.ranges);
    this.writeDraw(draw);
    this.replaced();
    return -1;
  }

  /** Record the culling of every draw on `encoder`, before the draws, when anything it depends on changed. */
  encode(encoder: GpuEncoder): void {
    if (!this.dirty || !this.used.draws) return;
    this.dirty = false;
    let regroup = false;
    for (const table of [this.instances, this.items, this.draws, this.views]) {
      const had = table.gpu;
      const old = table.upload(this.device);
      if (old) this.later(() => old.destroy());
      if (table.gpu !== had) regroup = true;
    }
    if (regroup) this.kernel.invalidate();
    const group = this.kernel.group("", () => [
      { binding: 0, buffer: this.instances.gpu! },
      { binding: 1, buffer: this.items.gpu! },
      { binding: 2, buffer: this.draws.gpu! },
      { binding: 3, buffer: this.views.gpu! },
      { binding: 4, buffer: this.pyramidBuffer },
      { binding: 5, buffer: this.argsBuffer },
      { binding: 6, buffer: this.culledBuffer },
    ]);
    this.kernel.encode(encoder, group, [
      { entry: "clear", items: this.used.draws },
      { entry: "main", items: this.itemRanges.end },
      { entry: "spread", items: this.used.draws },
    ]);
  }

  /**
   * Record the pyramid's making from `depth` (a texture, and its view) on `encoder`, after the pass that drew it into
   * `drawn`, its texels the view covers (ADR 0780 §2.1: a sub-rectangle while dynamic resolution draws below the max).
   */
  encodePyramid(encoder: GpuEncoder, depth: unknown, view: () => unknown, drawn: DepthRect): void {
    if (depth !== this.depthTexture) {
      this.depthTexture = depth;
      this.pyramidKernel.invalidate();
    }
    this.pyramidSource.set(drawn);
    const group = this.pyramidKernel.group("", () => [
      { binding: 0, view: view() },
      { binding: 1, buffer: this.pyramidBuffer },
      { binding: 2, buffer: this.pyramidSource.buffer },
    ]);
    this.pyramidKernel.encode(encoder, group, PYRAMID_DISPATCHES);
  }

  dispose(): void {
    this.kernel.dispose();
    this.pyramidKernel.dispose();
    const buffers = [this.instances.gpu, this.items.gpu, this.draws.gpu, this.views.gpu, this.pyramidBuffer, this.pyramidSource.buffer, this.argsBuffer, this.culledBuffer];
    this.later(() => {
      for (const b of buffers) b?.destroy();
    });
  }

  private writeDraw(draw: CulledDraw): void {
    this.draws.data.set([draw.items.offset, draw.view, draw.args.offset, draw.args.size], draw.index * DRAW_WORDS);
    this.draws.changed(draw.index);
    this.dirty = true;
  }

  private allocateItems(size: number): Range {
    const range = this.itemRanges.allocate(size);
    this.items.reserve(this.itemRanges.end);
    this.items.data.fill(NO_INSTANCE, range.offset * 2, (range.offset + range.size) * 2);
    this.items.changed(range.offset, range.size);
    this.roomForCulled(this.itemRanges.end);
    return range;
  }

  private releaseItems(range: Range): void {
    this.items.data.fill(NO_INSTANCE, range.offset * 2, (range.offset + range.size) * 2);
    this.items.changed(range.offset, range.size);
    this.itemRanges.release(range);
    this.dirty = true;
  }

  private allocateArgs(ranges: readonly IndexRange[]): Range {
    const range = this.argRanges.allocate(ranges.length);
    this.roomForArgs(this.argRanges.end);
    this.writeArgs(range, ranges);
    return range;
  }

  private writeArgs(range: Range, ranges: readonly IndexRange[]): void {
    const records = new Uint32Array(range.size * ARGS_WORDS);
    ranges.slice(0, range.size).forEach((r, i) => records.set([r.count, 0, r.start], i * ARGS_WORDS));
    this.device.queue.writeBuffer(this.argsBuffer, range.offset * ARGS_WORDS * 4, records);
  }

  private roomForArgs(records: number): void {
    if (records <= this.argsRoom) return;
    const old = this.argsBuffer as GpuBuffer | undefined;
    this.argsRoom = Math.max(records, this.argsRoom * 2);
    this.argsBuffer = this.device.createBuffer({ size: this.argsRoom * ARGS_WORDS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST | INDIRECT, label: "culled draws" });
    for (const d of this.live) this.writeArgs(d.args, d.ranges);
    this.swap(old);
  }

  private roomForCulled(instances: number): void {
    if (instances <= this.culledRoom) return;
    const old = this.culledBuffer as GpuBuffer | undefined;
    this.culledRoom = Math.max(instances, this.culledRoom * 2);
    this.culledBuffer = this.device.createBuffer({ size: this.culledRoom * CULLED.STRIDE, usage: BUFFER.STORAGE | BUFFER.COPY_DST | BUFFER.VERTEX, label: "culled instances" });
    this.swap(old);
  }

  private swap(old: GpuBuffer | undefined): void {
    this.dirty = true;
    this.kernel.invalidate();
    if (!old) return;
    this.later(() => old.destroy());
    this.replaced();
  }
}
