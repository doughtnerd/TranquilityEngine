/**
 * One terrain's details near the camera (ADR 0761 §3), renderer-neutral: which cells are built, a few a frame, and the
 * 64 m chunks their instances are drawn in. It hands the backend plain arrays through `TerrainDetailsPort` (the Babylon
 * one in `render/babylon/terrain/detailDrawing.ts`); no Babylon here, so it is unit-tested against a fake port.
 *
 * - **Kinds**: every detail of every layer, in layer order. A change of the terrain's settings or of the tier's
 *   `detailDensity` / `detailDistance` starts again from nothing.
 * - **Cells** (`DETAIL_CELL_SIZE`): a cell is built for each kind whose reach (its distance × the tier's, plus half a
 *   cell's diagonal) takes in the cell's centre, nearest first, within a time budget a frame (at least one cell), and
 *   kept until the camera is a cell beyond that reach. Painting and sculpting mark the cells they touched stale; a
 *   stale cell keeps drawing what it had until it is built again, so nothing flickers while painting.
 * - **Chunks** (`DETAIL_CHUNK_CELLS`² cells): each kind's instances in a chunk are one buffer, rewritten only when one of
 *   its cells changed. Instances whose random is above the tier's density never draw, so they are left out here and
 *   the shader thins the rest with distance.
 * - When the camera stays in its cell and nothing changed, a frame costs a comparison.
 */
import { parseHex, srgbToLinear } from "../../../engine/core/colorSpace";
import { DETAIL_CELL_SIZE, DETAIL_MATRIX_FLOATS, DETAIL_PARAM_FLOATS, detailCells, placeDetails, type DetailGround, type DetailInstances } from "./details";
import type { TerrainLayerDetail } from "./format";
import type { DirtyRect } from "./brushes";
import type { TerrainData } from "./terrainData";

/** Cells a side of a chunk: 4 × 16 m = 64 m. */
export const DETAIL_CHUNK_CELLS = 4;
/** Metres past a kind's reach a built cell is kept, so a camera on a cell's edge doesn't build and drop it in turn. */
const KEEP_MARGIN = DETAIL_CELL_SIZE;
/** The most kinds a terrain draws (8 layers, 8 details each). */
export const MAX_DETAIL_KINDS = 64;

/** One kind as the backend draws it: its mesh and material, and what its shader reads. */
export interface TerrainDetailKind {
  /** `builtin:grass` or a mesh reference. */
  readonly mesh: string;
  /** A material asset, or "" for the mesh's own. */
  readonly material: string;
  /** Local metres from the camera where it ends (faded over the last fifth). */
  readonly distance: number;
  /** The share of its instances drawn near the camera (the tier's `detailDensity`); fewer with distance. */
  readonly density: number;
  /** Linear rgb tints, healthy and dry. */
  readonly healthy: readonly [number, number, number];
  readonly dry: readonly [number, number, number];
  readonly castShadows: boolean;
  /** 0–1. */
  readonly wind: number;
  /** The largest instance scale it places (bounds). */
  readonly maxScale: number;
}

/** A chunk's box in the terrain's local space: x, z extents and the instance origins' heights. */
export interface DetailChunkBox {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  minY: number;
  maxY: number;
}

/** What the details ask of a terrain's backend objects. */
export interface TerrainDetailsPort {
  /** The kinds to draw from now on; every chunk drawn before is dropped. */
  setKinds(kinds: readonly TerrainDetailKind[]): void;
  /**
   * Kind `kind`'s instances in chunk `chunk`: `count` of them (0 drops it), 16 matrix floats and 4 param floats each
   * (`DetailInstances`). The arrays stay the drawing's until the next call for the same chunk and kind, which may pass
   * the same arrays rewritten.
   */
  setChunk(chunk: number, kind: number, count: number, matrices: Float32Array, params: Float32Array, box: Readonly<DetailChunkBox>): void;
  /** The terrain node's world matrix (column-major at `offset`; null: identity). */
  setMatrix(m: ArrayLike<number> | null, offset?: number): void;
  /** Once a frame: the main camera and the wind in the terrain's local space, and the time in seconds. */
  setFrame(frame: Readonly<DetailFrame>): void;
  setVisible(visible: boolean): void;
  /** Appends the meshes that cast now to `out` (an array, or the renderer's list refilled in place). */
  casters(out: { push(mesh: never): unknown }): void;
  dispose(): void;
}

/** What the shaders read each frame, in world space. */
export interface DetailFrame {
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  /** The wind's horizontal direction, unit length (x, z). */
  windX: number;
  windZ: number;
  /** Metres per second (0: still), 0–1, hertz. */
  windStrength: number;
  windTurbulence: number;
  windPulse: number;
  time: number;
  /** The render origin's x and z (ADR 0786 §3.2): the eye is in render space, the gusts are read at render + origin. */
  originX: number;
  originZ: number;
}

/** The tier's settings the details follow. */
export interface DetailTier {
  /** 0–1. */
  readonly density: number;
  /** Scales every kind's distance. */
  readonly distance: number;
}

interface Kind {
  readonly layer: number;
  readonly index: number;
  readonly detail: TerrainLayerDetail;
  /** Local metres. */
  readonly reach: number;
}

interface Cell {
  readonly cx: number;
  readonly cz: number;
  /** Per kind: its instances, or null while not built (out of its reach). */
  readonly kinds: (DetailInstances | null)[];
  /** Built at the current settings and since its last change. */
  stale: boolean;
}

interface ChunkBuffers {
  matrices: Float32Array;
  params: Float32Array;
  count: number;
}

const EMPTY = new Float32Array(0);
const HALF_DIAGONAL = (DETAIL_CELL_SIZE * Math.SQRT2) / 2;

/** @internal One terrain's details. */
export class DetailField {
  private data: TerrainData | null = null;
  private settingsVersion = -1;
  private tierDensity = -1;
  private tierDistance = -1;
  private scale = 1;
  private serial = 0;
  private kinds: Kind[] = [];
  private maxReach = 0;
  private cellsX = 1;
  private cellsZ = 1;
  private readonly cells = new Map<number, Cell>();
  /** Cells to build, nearest first (rebuilt when the camera changes cell or cells go stale). */
  private queue: number[] = [];
  private queueDirty = true;
  private eyeCell = Number.NaN;
  private readonly dirtyChunks = new Set<number>();
  private readonly chunks = new Map<number, ChunkBuffers>();
  private readonly ground: { heights: DetailGround["heights"]; splat: DetailGround["splat"]; sizeX: number; sizeZ: number; height: number } = { heights: null!, splat: null!, sizeX: 1, sizeZ: 1, height: 1 };
  private readonly change: DirtyRect & { all: boolean } = { x0: 0, z0: 0, x1: 0, z1: 0, all: false };
  private readonly box: DetailChunkBox = { x0: 0, z0: 0, x1: 0, z1: 0, minY: 0, maxY: 0 };
  private readonly counts = { cells: 0, instances: 0, chunks: 0 };
  private eyeX = 0;
  private eyeZ = 0;

  constructor(readonly port: TerrainDetailsPort) {}

  /** How many cells are built, instances drawn (before distance thinning) and chunks drawing. */
  diagnostics(): { cells: number; instances: number; chunks: number } {
    return this.counts;
  }

  /** Whether cells near the camera are still waiting to be built. */
  get pending(): boolean {
    return this.queue.length > 0;
  }

  /**
   * Bring the details up to date for a camera at local (eyeX, eyeZ), with the terrain node scaling local metres by
   * `scale`: settings and tier first, then changed cells, then cells to build (until `budgetMs` of `now()` has gone,
   * at least one), then the chunks that changed.
   */
  sync(data: TerrainData, eyeX: number, eyeZ: number, scale: number, tier: DetailTier, budgetMs: number, now: () => number): void {
    const start = now();
    if (data !== this.data || data.settingsVersion !== this.settingsVersion || tier.density !== this.tierDensity || tier.distance !== this.tierDistance || scale !== this.scale) this.reset(data, scale, tier);
    if (this.kinds.length === 0) return;
    const g = this.ground;
    g.heights = data.heights;
    g.splat = data.splat;
    if (data.changedSince(this.serial, this.change)) this.markStale(data);
    this.serial = data.changeSerial;
    this.eyeX = eyeX;
    this.eyeZ = eyeZ;
    const cell = Math.floor(eyeX / DETAIL_CELL_SIZE) + Math.floor(eyeZ / DETAIL_CELL_SIZE) * 65536;
    if (cell !== this.eyeCell) {
      this.eyeCell = cell;
      this.queueDirty = true;
    }
    if (this.queueDirty) this.plan();
    let built = 0;
    while (this.queue.length > 0 && (built === 0 || now() - start < budgetMs)) {
      this.build(this.queue.pop()!);
      built++;
    }
    if (this.dirtyChunks.size > 0) this.assemble();
  }

  /** Start again: new kinds from the settings and tier, no cells. */
  private reset(data: TerrainData, scale: number, tier: DetailTier): void {
    this.data = data;
    this.settingsVersion = data.settingsVersion;
    this.tierDensity = tier.density;
    this.tierDistance = tier.distance;
    this.scale = scale;
    this.serial = data.changeSerial;
    const s = data.settings;
    const g = this.ground;
    g.sizeX = s.size[0];
    g.sizeZ = s.size[1];
    g.height = s.height;
    [this.cellsX, this.cellsZ] = detailCells(s.size[0], s.size[1]);
    this.kinds = [];
    const draw: TerrainDetailKind[] = [];
    const density = Math.min(Math.max(tier.density, 0), 1);
    s.layers.forEach((layer, l) =>
      layer.details.forEach((detail, i) => {
        if (this.kinds.length >= MAX_DETAIL_KINDS) return;
        const reach = (detail.distance * Math.max(tier.distance, 0)) / Math.max(scale, 1e-6);
        this.kinds.push({ layer: l, index: i, detail, reach });
        draw.push({
          mesh: detail.mesh,
          material: detail.material,
          distance: reach,
          density,
          healthy: linear(detail.colors[0]),
          dry: linear(detail.colors[1]),
          castShadows: detail.castShadows,
          wind: detail.wind,
          maxScale: Math.max(detail.scale[0], detail.scale[1]),
        });
      }),
    );
    if (density <= 0) this.kinds.length = draw.length = 0;
    this.maxReach = this.kinds.reduce((m, k) => Math.max(m, k.reach), 0);
    this.cells.clear();
    this.chunks.clear();
    this.dirtyChunks.clear();
    this.queue = [];
    this.queueDirty = true;
    this.eyeCell = Number.NaN;
    this.counts.cells = this.counts.instances = this.counts.chunks = 0;
    this.port.setKinds(draw);
  }

  /** The cells a height or weight change touched go stale (all of them when it can't tell where). */
  private markStale(data: TerrainData): void {
    const c = this.change;
    if (c.all) {
      for (const cell of this.cells.values()) cell.stale = true;
    } else {
      // Samples to metres, grown by a sample (bilinear reads reach the next one) and the slope test's neighbours.
      const n = data.heights.resolution - 1;
      const sx = this.ground.sizeX / n, sz = this.ground.sizeZ / n;
      const cx0 = Math.floor(((c.x0 - 2) * sx) / DETAIL_CELL_SIZE), cx1 = Math.floor(((c.x1 + 2) * sx) / DETAIL_CELL_SIZE);
      const cz0 = Math.floor(((c.z0 - 2) * sz) / DETAIL_CELL_SIZE), cz1 = Math.floor(((c.z1 + 2) * sz) / DETAIL_CELL_SIZE);
      for (let cz = Math.max(cz0, 0); cz <= Math.min(cz1, this.cellsZ - 1); cz++) {
        for (let cx = Math.max(cx0, 0); cx <= Math.min(cx1, this.cellsX - 1); cx++) {
          const cell = this.cells.get(cx + cz * this.cellsX);
          if (cell) cell.stale = true;
        }
      }
    }
    this.queueDirty = true;
  }

  /** Squared distance from the camera to cell (cx, cz)'s centre, on the ground. */
  private cellDistance(cx: number, cz: number): number {
    const dx = (cx + 0.5) * DETAIL_CELL_SIZE - this.eyeX, dz = (cz + 0.5) * DETAIL_CELL_SIZE - this.eyeZ;
    return Math.sqrt(dx * dx + dz * dz);
  }

  /** Drop what is out of reach and queue what is wanted and missing or stale, nearest last (popped first). */
  private plan(): void {
    this.queueDirty = false;
    const keep = this.maxReach + HALF_DIAGONAL + KEEP_MARGIN;
    for (const [key, cell] of this.cells) {
      const d = this.cellDistance(cell.cx, cell.cz);
      if (d > keep) {
        this.dropCell(key, cell);
        continue;
      }
      // Kinds out of their own reach (with the margin) let go of the cell's instances.
      for (let k = 0; k < this.kinds.length; k++) {
        if (cell.kinds[k] && d > this.kinds[k]!.reach + HALF_DIAGONAL + KEEP_MARGIN) {
          cell.kinds[k] = null;
          this.dirty(cell.cx, cell.cz, k);
        }
      }
    }
    const want = this.maxReach + HALF_DIAGONAL;
    const r = Math.ceil(want / DETAIL_CELL_SIZE) + 1;
    const ecx = Math.floor(this.eyeX / DETAIL_CELL_SIZE), ecz = Math.floor(this.eyeZ / DETAIL_CELL_SIZE);
    const queue: { key: number; d: number }[] = [];
    for (let cz = Math.max(ecz - r, 0); cz <= Math.min(ecz + r, this.cellsZ - 1); cz++) {
      for (let cx = Math.max(ecx - r, 0); cx <= Math.min(ecx + r, this.cellsX - 1); cx++) {
        const d = this.cellDistance(cx, cz);
        if (d > want) continue;
        const cell = this.cells.get(cx + cz * this.cellsX);
        if (cell && !cell.stale && !this.missingKind(cell, d)) continue;
        queue.push({ key: cx + cz * this.cellsX, d });
      }
    }
    queue.sort((a, b) => b.d - a.d);
    this.queue = queue.map((q) => q.key);
  }

  /** Whether a kind whose reach takes in a cell `d` away has no instances there yet. */
  private missingKind(cell: Cell, d: number): boolean {
    for (let k = 0; k < this.kinds.length; k++) if (!cell.kinds[k] && d <= this.kinds[k]!.reach + HALF_DIAGONAL) return true;
    return false;
  }

  /** Place cell `key`'s instances for every kind whose reach takes it in. */
  private build(key: number): void {
    const cx = key % this.cellsX, cz = Math.floor(key / this.cellsX);
    let cell = this.cells.get(key);
    if (!cell) {
      cell = { cx, cz, kinds: new Array<DetailInstances | null>(this.kinds.length).fill(null), stale: false };
      this.cells.set(key, cell);
      this.counts.cells++;
    }
    const d = this.cellDistance(cx, cz);
    const rebuild = cell.stale;
    cell.stale = false;
    for (let k = 0; k < this.kinds.length; k++) {
      const kind = this.kinds[k]!;
      if (d > kind.reach + HALF_DIAGONAL) continue;
      if (cell.kinds[k] && !rebuild) continue;
      const before = cell.kinds[k];
      const after = placeDetails(this.ground, kind.layer, kind.index, kind.detail, cx, cz);
      cell.kinds[k] = after;
      if ((before?.count ?? 0) > 0 || after.count > 0) this.dirty(cx, cz, k);
    }
  }

  private dropCell(key: number, cell: Cell): void {
    for (let k = 0; k < cell.kinds.length; k++) if (cell.kinds[k]?.count) this.dirty(cell.cx, cell.cz, k);
    this.cells.delete(key);
    this.counts.cells--;
  }

  private dirty(cx: number, cz: number, kind: number): void {
    const chunk = Math.floor(cx / DETAIL_CHUNK_CELLS) + Math.floor(cz / DETAIL_CHUNK_CELLS) * Math.ceil(this.cellsX / DETAIL_CHUNK_CELLS);
    this.dirtyChunks.add(chunk * MAX_DETAIL_KINDS + kind);
  }

  /** Rewrite each changed chunk's buffer from its cells and hand it to the drawing. */
  private assemble(): void {
    const chunksX = Math.ceil(this.cellsX / DETAIL_CHUNK_CELLS);
    const density = this.tierDensity;
    for (const id of this.dirtyChunks) {
      const kind = id % MAX_DETAIL_KINDS, chunk = Math.floor(id / MAX_DETAIL_KINDS);
      const ccx = (chunk % chunksX) * DETAIL_CHUNK_CELLS, ccz = Math.floor(chunk / chunksX) * DETAIL_CHUNK_CELLS;
      // Count what draws, then copy it.
      let count = 0;
      const box = this.box;
      box.minY = Infinity;
      box.maxY = -Infinity;
      for (let cz = ccz; cz < ccz + DETAIL_CHUNK_CELLS; cz++) {
        for (let cx = ccx; cx < ccx + DETAIL_CHUNK_CELLS; cx++) {
          const inst = this.cells.get(cx + cz * this.cellsX)?.kinds[kind];
          if (!inst) continue;
          for (let i = 0; i < inst.count; i++) if (inst.params[i * DETAIL_PARAM_FLOATS]! < density) count++;
          if (inst.count) {
            box.minY = Math.min(box.minY, inst.minY);
            box.maxY = Math.max(box.maxY, inst.maxY);
          }
        }
      }
      let buf = this.chunks.get(id);
      const before = buf?.count ?? 0;
      if (count > 0 && (!buf || buf.matrices.length < count * DETAIL_MATRIX_FLOATS)) {
        const room = Math.ceil(count * 1.25);
        buf = { matrices: new Float32Array(room * DETAIL_MATRIX_FLOATS), params: new Float32Array(room * DETAIL_PARAM_FLOATS), count: 0 };
        this.chunks.set(id, buf);
      }
      let at = 0;
      if (buf && count > 0) {
        for (let cz = ccz; cz < ccz + DETAIL_CHUNK_CELLS; cz++) {
          for (let cx = ccx; cx < ccx + DETAIL_CHUNK_CELLS; cx++) {
            const inst = this.cells.get(cx + cz * this.cellsX)?.kinds[kind];
            if (!inst) continue;
            for (let i = 0; i < inst.count; i++) {
              if (inst.params[i * DETAIL_PARAM_FLOATS]! >= density) continue;
              buf.matrices.set(inst.matrices.subarray(i * DETAIL_MATRIX_FLOATS, (i + 1) * DETAIL_MATRIX_FLOATS), at * DETAIL_MATRIX_FLOATS);
              buf.params.set(inst.params.subarray(i * DETAIL_PARAM_FLOATS, (i + 1) * DETAIL_PARAM_FLOATS), at * DETAIL_PARAM_FLOATS);
              at++;
            }
          }
        }
      }
      box.x0 = ccx * DETAIL_CELL_SIZE;
      box.z0 = ccz * DETAIL_CELL_SIZE;
      box.x1 = Math.min((ccx + DETAIL_CHUNK_CELLS) * DETAIL_CELL_SIZE, this.ground.sizeX);
      box.z1 = Math.min((ccz + DETAIL_CHUNK_CELLS) * DETAIL_CELL_SIZE, this.ground.sizeZ);
      if (count === 0) box.minY = box.maxY = 0;
      this.counts.instances += count - before;
      if (before === 0 && count > 0) this.counts.chunks++;
      else if (before > 0 && count === 0) this.counts.chunks--;
      if (buf) buf.count = count;
      if (count === 0) this.chunks.delete(id);
      this.port.setChunk(chunk, kind, count, buf?.matrices ?? EMPTY, buf?.params ?? EMPTY, box);
    }
    this.dirtyChunks.clear();
  }

  dispose(): void {
    this.port.dispose();
    this.cells.clear();
    this.chunks.clear();
  }
}

/** `#rrggbb` sRGB to linear rgb (white for a bad one). */
function linear(hex: string): [number, number, number] {
  const c = parseHex(hex) ?? [1, 1, 1, 1];
  return [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])];
}
