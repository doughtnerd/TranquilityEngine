/**
 * The light grid and the visible light lists (ADR 0783 §2–§3, D37): per view, every frame, the lights that can reach
 * each grid cell (32-pixel tiles × 32 exponential slices), and per 8 × 8 tile the lights last frame's samples found
 * unblocked. Raw WebGPU on `render/gpuKernels/`; the cell maths are KSL (`gridMath.ts`), so the tests run them. Internal.
 *
 * **One compute pass** (`encode`), after the counters are cleared (the grid is the view's first many-lights work):
 * 1. `coarse`, one workgroup per coarse cell (8 × 8 tiles × 8 slices): every light tested against the cell's box, the
 *    hits appended in light order (a workgroup scan per 64 lights) to the cell's list of at most `COARSE_CAPACITY`.
 * 2. `grid0` … `grid3`, one workgroup per fine cell, one dispatch per coarse slab, nearest first: a cell wholly behind
 *    (or before) the depth its tile shows is skipped (`VIEW_FLAGS.DEPTH_SKIP`, the depth chain's level 5, `depthChain.ts`);
 *    else its coarse cell's lights are tested in order and the first `cellLights` kept (D37: a crowded cell is capped,
 *    `CAPPED_CELLS`), then the cell takes room in the index pool. The pool is `cells × tier.poolPerCell` indices; when it
 *    runs out the cells that ask last lose lights (`POOL_OVERFLOW_CELLS`), and because slabs run nearest first, those are
 *    the farthest. The pool's cursor is `COUNTERS.GRID_INDICES` (indices asked for; past `POOL_CAPACITY` it overflowed).
 * 3. `lists`, one workgroup per 8 × 8 tile: the tile's sample pixels' last-frame samples (`mlSampleIndex`), the lights
 *    not blocked, distinct and ascending, at most `listLights` (one `atomicMin` round each, as the G0 spike), each with
 *    the 2 × 2 mask of area cells its samples fell in. A reset view (`VIEW_FLAGS.CUT`) lists nothing.
 *
 * **Bindings** (group 0): params (`MlParams`, read), lights (`MlLight`, read), coarse counts, coarse lists, cells
 * (`MlCell`), the index pool, counters (`MlCountersAtomic`), the depth chain (`vec2f`, read), last frame's samples
 * (`MlSample`, read), the lists (`MlList`). The grid owns the coarse buffers, the cells, the pool, the lists and the
 * counters; the caller brings the rest (`LightGridInputs`) with a `version` that changes when one is replaced.
 *
 * **Per frame** this records one pass and allocates nothing: the dispatch sizes change only with the viewport, the bind
 * group only with the inputs' `version`.
 *
 * References: Godot 4 (MIT) `cluster_builder_rd.cpp` (tiles × slices); Wronski, "Cull that cone!", 2016; Narkowicz and
 * Costa, "MegaLights", SIGGRAPH 2025 Advances (visible light lists, p. 15–16): ideas only.
 */
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { MANY_LIGHTS_TIERS, type ManyLightsTier } from "../lights/manyLightRules";
import { CHAIN_LEVELS, CHAIN_MATH } from "./depthChain";
import { GRID_MATH } from "./gridMath";
import { CELL, COARSE_CAPACITY, COUNTERS, GRID_COARSE, GRID_SLICES, GRID_TILE, LIST, LIST_TILE, manyLightsWgsl } from "./layout";
import { SAMPLING_MATH } from "./samplingMath";

const WORKGROUP = 64;
/** Coarse slabs along depth: one grid dispatch each, nearest first. */
const SLABS = GRID_SLICES / GRID_COARSE;
/** The most lights a cell keeps in any tier (the kernel's workgroup list). */
export const MAX_CELL_LIGHTS = Math.max(...Object.values(MANY_LIGHTS_TIERS).map((t) => t.cellLights));

/** A viewport's grid: its tiles, coarse tiles, cells and list tiles. */
export interface GridSize {
  tilesX: number;
  tilesY: number;
  coarseX: number;
  coarseY: number;
  /** Fine cells: tiles × `GRID_SLICES`. */
  cells: number;
  /** Coarse cells: coarse tiles × slabs. */
  coarseCells: number;
  listTilesX: number;
  listTilesY: number;
}

/** The grid of a `width` × `height` viewport (pixels of the internal resolution). */
export function gridSize(width: number, height: number): GridSize {
  const tilesX = Math.max(1, Math.ceil(width / GRID_TILE));
  const tilesY = Math.max(1, Math.ceil(height / GRID_TILE));
  const coarseX = Math.ceil(tilesX / GRID_COARSE);
  const coarseY = Math.ceil(tilesY / GRID_COARSE);
  return {
    tilesX,
    tilesY,
    coarseX,
    coarseY,
    cells: tilesX * tilesY * GRID_SLICES,
    coarseCells: coarseX * coarseY * SLABS,
    listTilesX: Math.max(1, Math.ceil(width / LIST_TILE)),
    listTilesY: Math.max(1, Math.ceil(height / LIST_TILE)),
  };
}

/** The index pool's capacity for `cells` cells at `tier` (D37: the tier's indices per cell on average). */
export function gridPoolCapacity(cells: number, tier: Pick<ManyLightsTier, "poolPerCell">): number {
  return cells * tier.poolPerCell;
}

const GRID_WGSL = /* wgsl */ `
${manyLightsWgsl()}
${GRID_MATH.text("wgsl")}
${CHAIN_MATH.text("wgsl")}
${SAMPLING_MATH.text("wgsl")}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> lights: array<MlLight>;
@group(0) @binding(2) var<storage, read_write> coarseCounts: array<u32>;
@group(0) @binding(3) var<storage, read_write> coarseLists: array<u32>;
@group(0) @binding(4) var<storage, read_write> cells: array<MlCell>;
@group(0) @binding(5) var<storage, read_write> pool: array<u32>;
@group(0) @binding(6) var<storage, read_write> counters: MlCountersAtomic;
@group(0) @binding(7) var<storage, read> chain: array<vec2f>;
@group(0) @binding(8) var<storage, read> samples: array<MlSample>;
@group(0) @binding(9) var<storage, read_write> visibleLists: array<MlList>;

const ML_MAX_CELL_LIGHTS = ${MAX_CELL_LIGHTS}u;
const ML_AREA_TUBE = 2u;

var<workgroup> scan: array<u32, ${WORKGROUP}>;
var<workgroup> kept: array<u32, ${MAX_CELL_LIGHTS}>;
var<workgroup> shared0: u32;
var<workgroup> shared1: u32;
var<workgroup> best: atomic<u32>;
var<workgroup> areaMask: atomic<u32>;

/** The exclusive prefix of \`v\` over the workgroup; \`scan[${WORKGROUP - 1}]\` holds the total after. */
fn prefix(l: u32, v: u32) -> u32 {
  workgroupBarrier();
  scan[l] = v;
  workgroupBarrier();
  for (var o = 1u; o < ${WORKGROUP}u; o = o << 1u) {
    var add = 0u;
    if (l >= o) {
      add = scan[l - o];
    }
    workgroupBarrier();
    scan[l] = scan[l] + add;
    workgroupBarrier();
  }
  return scan[l] - v;
}

/** Whether \`light\` reaches any point of the view-space box (conservative). */
fn lightHitsBox(light: MlLight, boxMin: vec3f, boxMax: vec3f) -> bool {
  let center = (params.view * vec4f(light.position, 1.0)).xyz;
  var reach = light.range;
  if (light.kind == ML_LIGHT_AREA) {
    reach = reach + length(light.axisX) + length(light.axisY);
  }
  if (!mlSphereHitsBox(center, reach, boxMin, boxMax)) {
    return false;
  }
  let dir = normalize((params.view * vec4f(light.direction, 0.0)).xyz);
  if (light.kind == ML_LIGHT_SPOT && light.ies == ML_NONE) {
    let cosHalf = clamp(-light.coneOffset / max(light.coneScale, 1e-6), -1.0, 1.0);
    return mlConeHitsBox(center, dir, cosHalf, sqrt(max(1.0 - cosHalf * cosHalf, 0.0)), light.range, boxMin, boxMax);
  }
  if (light.kind == ML_LIGHT_AREA) {
    let shape = (light.flags >> ML_LIGHT_FLAG_SHAPE_SHIFT) & ML_LIGHT_FLAG_SHAPE_MASK;
    if (shape != ML_AREA_TUBE) {
      return mlFrontHitsBox(center, dir, boxMin, boxMax);
    }
  }
  return true;
}

fn sliceDepth(k: u32) -> f32 {
  return mlSliceDepth(f32(k), params.near, params.far);
}

/** Pixels [p0, p1) of tiles [t0, t1). */
fn tilePixels(t: vec2u) -> vec2f {
  return min(vec2f(t * ML_GRID_TILE), params.size);
}

@compute @workgroup_size(${WORKGROUP})
fn coarse(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  let cell = wid.x + wid.y * groups.x;
  let cx = params.coarseX;
  let cy = params.coarseY;
  if (cell >= cx * cy * ${SLABS}u) {
    return;
  }
  let c = vec3u(cell % cx, (cell / cx) % cy, cell / (cx * cy));
  let t0 = c.xy * ML_GRID_COARSE;
  let t1 = min(t0 + vec2u(ML_GRID_COARSE), vec2u(params.tilesX, params.tilesY));
  let p0 = tilePixels(t0);
  let p1 = tilePixels(t1);
  let z0 = sliceDepth(c.z * ML_GRID_COARSE);
  let z1 = sliceDepth(c.z * ML_GRID_COARSE + ML_GRID_COARSE);
  let boxMin = mlCellBoxMin(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let boxMax = mlCellBoxMax(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let first = cell * ML_COARSE_CAPACITY;
  var found = 0u;
  for (var base = 0u; base < params.lightCount; base = base + ${WORKGROUP}u) {
    let i = base + l;
    var hit = 0u;
    if (i < params.lightCount) {
      if (lightHitsBox(lights[i], boxMin, boxMax)) {
        hit = 1u;
      }
    }
    let at = found + prefix(l, hit);
    if (hit == 1u && at < ML_COARSE_CAPACITY) {
      coarseLists[first + at] = i;
    }
    found = found + scan[${WORKGROUP - 1}u];
  }
  if (l == 0u) {
    coarseCounts[cell] = min(found, ML_COARSE_CAPACITY);
  }
}

fn gridCell(slab: u32, wid: vec3u, groups: vec3u, l: u32) {
  let tx = params.tilesX;
  let tiles = tx * params.tilesY;
  let index = wid.x + wid.y * groups.x;
  if (index >= tiles * ML_GRID_COARSE) {
    return;
  }
  let slice = slab * ML_GRID_COARSE + index / tiles;
  let t = vec2u(index % tx, (index % tiles) / tx);
  let cell = slice * tiles + t.y * tx + t.x;
  let z0 = sliceDepth(slice);
  let z1 = sliceDepth(slice + 1u);

  if (l == 0u) {
    shared0 = 0u;
    if ((params.flags & ML_VIEW_DEPTH_SKIP) != 0u) {
      let w0 = tx * ML_GRID_TILE;
      let h0 = params.tilesY * ML_GRID_TILE;
      let shown = chain[mlChainOffset(${CHAIN_LEVELS - 1}u, w0, h0) + t.y * tx + t.x];
      if (mlCellHidden(z0, z1, shown.x, shown.y)) {
        shared0 = 1u;
        cells[cell] = MlCell(0u, 0u);
        atomicAdd(&counters.skippedCells, 1u);
      }
    }
  }
  if (workgroupUniformLoad(&shared0) == 1u) {
    return;
  }

  let p0 = tilePixels(t);
  let p1 = tilePixels(t + vec2u(1u));
  let boxMin = mlCellBoxMin(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let boxMax = mlCellBoxMax(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let coarseCell = (slab * params.coarseY + t.y / ML_GRID_COARSE) * params.coarseX + t.x / ML_GRID_COARSE;
  if (l == 0u) {
    shared1 = coarseCounts[coarseCell];
  }
  let n = workgroupUniformLoad(&shared1);
  let first = coarseCell * ML_COARSE_CAPACITY;
  let most = min(params.cellLights, ML_MAX_CELL_LIGHTS);
  var found = 0u;
  for (var base = 0u; base < n; base = base + ${WORKGROUP}u) {
    let k = base + l;
    var hit = 0u;
    var light = 0u;
    if (k < n) {
      light = coarseLists[first + k];
      if (lightHitsBox(lights[light], boxMin, boxMax)) {
        hit = 1u;
      }
    }
    let at = found + prefix(l, hit);
    if (hit == 1u && at < most) {
      kept[at] = light;
    }
    found = found + scan[${WORKGROUP - 1}u];
  }

  workgroupBarrier();
  if (l == 0u) {
    let keep = mlCellKeep(found, most);
    let offset = atomicAdd(&counters.gridIndices, keep);
    let stored = mlPoolKeep(offset, keep, params.poolCapacity);
    if (found > most) {
      atomicAdd(&counters.cappedCells, 1u);
    }
    if (stored < keep) {
      atomicAdd(&counters.poolOverflowCells, 1u);
    }
    cells[cell] = MlCell(offset, stored);
    shared0 = offset;
    shared1 = stored;
  }
  let offset = workgroupUniformLoad(&shared0);
  let stored = workgroupUniformLoad(&shared1);
  for (var k = l; k < stored; k = k + ${WORKGROUP}u) {
    pool[offset + k] = kept[k];
  }
}

${Array.from(
  { length: SLABS },
  (_, s) => /* wgsl */ `
@compute @workgroup_size(${WORKGROUP})
fn grid${s}(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  gridCell(${s}u, wid, groups, l);
}`,
).join("\n")}

@compute @workgroup_size(${WORKGROUP})
fn lists(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  let tile = wid.x + wid.y * groups.x;
  let ltx = params.listTilesX;
  let lty = (u32(params.size.y) + ML_LIST_TILE - 1u) / ML_LIST_TILE;
  if (tile >= ltx * lty) {
    return;
  }
  var count = 0u;
  if ((params.flags & ML_VIEW_CUT) == 0u) {
    let stride = max(params.sampleStride, 1u);
    let px = vec2u(tile % ltx, tile / ltx) * ML_LIST_TILE + vec2u(l % ML_LIST_TILE, l / ML_LIST_TILE);
    let owner = px.x % stride == 0u && px.y % stride == 0u && px.x < u32(params.size.x) && px.y < u32(params.size.y);
    let sp = px / stride;
    let most = min(params.listLights, ML_LIST_CAPACITY);
    var lowest = 0u;
    for (var r = 0u; r < most; r = r + 1u) {
      if (l == 0u) {
        atomicStore(&best, ML_NONE);
        atomicStore(&areaMask, 0u);
      }
      workgroupBarrier();
      for (var k = 0u; k < params.samples; k = k + 1u) {
        if (owner) {
          let s = samples[mlSampleIndex(sp.x, sp.y, k, params.sampleWidth, params.sampleHeight)].light;
          let index = s & ML_SAMPLE_INDEX_MASK;
          if (s != ML_NONE && (s & ML_SAMPLE_BLOCKED) == 0u && index >= lowest) {
            atomicMin(&best, index);
          }
        }
      }
      workgroupBarrier();
      if (l == 0u) {
        shared0 = atomicLoad(&best);
      }
      let b = workgroupUniformLoad(&shared0);
      if (b == ML_NONE) {
        break;
      }
      for (var k = 0u; k < params.samples; k = k + 1u) {
        if (owner) {
          let s = samples[mlSampleIndex(sp.x, sp.y, k, params.sampleWidth, params.sampleHeight)].light;
          if (s != ML_NONE && (s & ML_SAMPLE_BLOCKED) == 0u && (s & ML_SAMPLE_INDEX_MASK) == b) {
            atomicOr(&areaMask, 1u << ((s >> ML_SAMPLE_CELL_SHIFT) & ML_SAMPLE_CELL_MASK));
          }
        }
      }
      workgroupBarrier();
      if (l == 0u) {
        visibleLists[tile].entries[r] = b | ((atomicLoad(&areaMask) & ML_LIST_AREA_MASK) << ML_LIST_AREA_SHIFT);
      }
      lowest = b + 1u;
      count = r + 1u;
    }
  }
  if (l == 0u) {
    visibleLists[tile].count = count;
    atomicAdd(&counters.listEntries, count);
    atomicAdd(&counters.listTiles, 1u);
  }
}
`;

/** The grid's kernel: `coarse`, `grid0` … `grid3` (one a slab, nearest first) and `lists`. */
export const LIGHT_GRID_KERNEL: GpuKernelSpec = {
  label: "many lights grid",
  code: GRID_WGSL,
  entryPoints: ["coarse", ...Array.from({ length: SLABS }, (_, s) => `grid${s}`), "lists"],
  bindings: Array.from({ length: 10 }, (_, binding) => ({ binding, kind: binding === 0 || binding === 1 || binding === 7 || binding === 8 ? ("read" as const) : ("storage" as const) })),
  workgroup: WORKGROUP,
};

/** What the grid reads and doesn't own: the view's parameters, the light table, the depth chain, last frame's samples. */
export interface LightGridInputs {
  params: GpuBuffer;
  lights: GpuBuffer;
  chain: GpuBuffer;
  samples: GpuBuffer;
  /** Changes whenever one of these buffers is replaced (the light table grew, a resize). */
  version: number;
}

/** The buffers the grid owns, read by sampling and shading (cells, pool, lists) and the counters' readback. */
export interface LightGridBuffers {
  readonly cells: GpuBuffer;
  readonly pool: GpuBuffer;
  readonly lists: GpuBuffer;
  readonly counters: GpuBuffer;
}

/** One view's light grid, sized for its largest viewport at its tier. */
export class LightGrid {
  readonly buffers: LightGridBuffers;
  /** The index pool's capacity (write it to `PARAMS.POOL_CAPACITY`). */
  readonly poolCapacity: number;
  private readonly coarseCounts: GpuBuffer;
  private readonly coarseLists: GpuBuffer;
  private readonly kernel: GpuKernel;
  private readonly dispatches: { entry: string; items: number }[];
  private width = -1;
  private height = -1;
  private boundVersion = -1;
  private group: unknown = null;

  constructor(
    device: GpuDevice,
    readonly maxWidth: number,
    readonly maxHeight: number,
    tier: Pick<ManyLightsTier, "poolPerCell" | "cellLights">,
  ) {
    if (tier.cellLights > MAX_CELL_LIGHTS) throw new Error(`many lights grid: ${tier.cellLights} lights a cell passes ${MAX_CELL_LIGHTS}`);
    const most = gridSize(maxWidth, maxHeight);
    this.poolCapacity = gridPoolCapacity(most.cells, tier);
    const storage = (name: string, bytes: number): GpuBuffer => device.createBuffer({ size: Math.max(16, bytes), usage: BUFFER.STORAGE | BUFFER.COPY_DST | BUFFER.COPY_SRC, label: `many lights ${name}` });
    this.coarseCounts = storage("coarse counts", most.coarseCells * 4);
    this.coarseLists = storage("coarse lists", most.coarseCells * COARSE_CAPACITY * 4);
    this.buffers = {
      cells: storage("cells", most.cells * CELL.WORDS * 4),
      pool: storage("pool", this.poolCapacity * 4),
      lists: storage("lists", most.listTilesX * most.listTilesY * LIST.WORDS * 4),
      counters: storage("counters", COUNTERS.WORDS * 4),
    };
    this.kernel = new GpuKernel(device, LIGHT_GRID_KERNEL);
    this.dispatches = LIGHT_GRID_KERNEL.entryPoints.map((entry) => ({ entry, items: 0 }));
  }

  /** Shader compile errors, if the device reports any. */
  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /**
   * Record the view's grid and lists for a `width` × `height` viewport (at most the grid's largest), clearing the view's
   * counters first. The params the caller wrote must match: `gridSize(width, height)`'s tiles, `poolCapacity`.
   */
  encode(encoder: GpuEncoder, inputs: LightGridInputs, width: number, height: number): void {
    if (width > this.maxWidth || height > this.maxHeight) throw new Error(`many lights grid: ${width} × ${height} passes ${this.maxWidth} × ${this.maxHeight}`);
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      const g = gridSize(width, height);
      const d = this.dispatches;
      d[0]!.items = g.coarseCells * WORKGROUP;
      for (let s = 0; s < SLABS; s++) d[1 + s]!.items = g.tilesX * g.tilesY * GRID_COARSE * WORKGROUP;
      d[1 + SLABS]!.items = g.listTilesX * g.listTilesY * WORKGROUP;
    }
    if (inputs.version !== this.boundVersion || this.group === null) {
      this.boundVersion = inputs.version;
      this.kernel.invalidate();
      const b = this.buffers;
      const bound = [inputs.params, inputs.lights, this.coarseCounts, this.coarseLists, b.cells, b.pool, b.counters, inputs.chain, inputs.samples, b.lists];
      this.group = this.kernel.group("grid", () => bound.map((buffer, binding) => ({ binding, buffer })));
    }
    encoder.clearBuffer(this.buffers.counters);
    this.kernel.encode(encoder, this.group, this.dispatches);
  }

  dispose(): void {
    this.kernel.dispose();
    this.coarseCounts.destroy();
    this.coarseLists.destroy();
    for (const b of Object.values(this.buffers)) b.destroy();
  }
}
