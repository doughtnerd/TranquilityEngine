/**
 * The writer of the core's scene rows for mesh renderers (ADR 0827; `proof-layouts.md` section 2; rulings R6, R39
 * and R40): the drawable table (1), and the batch, mesh, submesh and material tables (2 to 5).
 *
 * **A write** puts the values in place in the table's columns, sets the bit of the column's dirty group in the row's
 * hidden `dirty` byte, and, when that byte was zero, appends the row to the table's log of written rows. So a row is
 * in the log once a frame however many of its groups are written, and the core reads only the rows in the log. A
 * writer that finds the log full still raises its count: that is how the core learns the table was written past the
 * log, and it then reads the whole table (R40).
 *
 * **Handles.** A row is named by the handle the core gave for it (`CoreHost.alloc`): the row's index in the low 22
 * bits and its generation above. A write checks the generation against the row's `gen` and skips a handle whose row
 * was freed since, counting it ({@link MeshWriter.takeStale}; the host reports the count to the core). The null
 * handle 0 is skipped and not counted.
 *
 * **When: the write window.** Rows are written between `frame_begin` and `plan` (`CoreHost.beginFrame`,
 * `CoreHost.plan`), and only then. `frame_begin` copies `world` to `prev_world` for the rows the last plan read, so a
 * matrix written before it would be taken for the frame before's and the row's motion would be lost; and it is the
 * call that sizes the tables, so a row made before it may have nowhere to go. The renderer moves its meshes earlier,
 * while the World is synced. So a moved renderer is **queued** ({@link MeshWriter.queueWorld}): its rows' handles
 * and its matrix are copied, while the renderer has them at hand, into two arrays this writer keeps, one entry a row
 * after another, and written when the window opens ({@link MeshWriter.flushWorlds}): one pass over those two arrays
 * and the table, which follows no pointer to any renderer.
 *
 * **Matrices** are 16 `f32`, column-major, translation in elements 12 to 14, in the renderer's left-handed space
 * (+Y up, +Z forward), relative to the frame's render origin: the format the renderer's instance buffers take.
 *
 * **The hot path** (a moved drawable: {@link MeshWriter.setWorld}) is typed-array reads and writes on views this
 * object keeps in fields; it allocates nothing and calls nothing. The views are taken again, in every build, when
 * the tables moved ({@link MeshWriter.bind}, which every write runs after one comparison of the memory's epoch) or
 * when the memory grew outside a call of the core's (a detached view has no rows, which a write notices: it then
 * has the memory look at its buffer again). Nothing is thrown for a stale view.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { BATCH, DRAWABLE, MATERIAL, MESH, SUBMESH } from "./abi";
import type { CoreMemory, RowTableId } from "./CoreMemory";

/** A handle's row: its low 22 bits (ruling R6). */
export const HANDLE_INDEX_MASK = 0x3fffff;
/** A handle's generation is the bits above its row. */
const GENERATION_SHIFT = 22;
/** `Drawable.vis_slot` of a drawable with no slot in the visibility service: always drawn. */
export const NO_VIS_SLOT = 0xffffffff;
/** The levels a drawable's `level_batch` and `caster_batch` have. */
export const DRAWABLE_LEVELS = 8;

const TRANSFORM = DRAWABLE.groups.TRANSFORM;
const MESH_GROUP = DRAWABLE.groups.MESH;
const FLAGS = DRAWABLE.groups.FLAGS;
const PARAMS = DRAWABLE.groups.PARAMS;
const IDENTITY = DRAWABLE.groups.IDENTITY;
/** Tables 2 to 5 have one group: a written row travels whole (R39). */
const ALL = 0x1;

const NO_ROWS: Uint32Array = new Uint32Array(0);

/** Tables 2 to 5, and a row table's hidden columns. */
type SmallTable = typeof BATCH | typeof MESH | typeof SUBMESH | typeof MATERIAL;
interface Hidden {
  readonly dirty: Uint8Array;
  readonly gen: Uint16Array;
}

/**
 * The drawable rows that share one world matrix (a renderer's model meshes), for {@link MeshWriter.queueWorld}. The
 * renderer keeps one for each renderer and fills `handles` and `matrix`; `queue` and `at` are the writer's (start
 * them at 0). One writer's: a renderer whose rows go to another core's writer gets a new one.
 */
export interface MovedRows {
  /**
   * The rows' handles (0: a row not made yet, which is skipped). The queue copies them: between {@link
   * MeshWriter.queueWorld} and the next {@link MeshWriter.flushWorlds} the list is not changed, and a row made after
   * the flush is given its matrix by `setWorld`. Rows freed while queued: {@link MeshWriter.unqueueWorld} first.
   */
  readonly handles: number[];
  /** The matrix they all take: 16 floats. Null: nothing to write. */
  matrix: Float32Array | null;
  /** The writer's: the queue these rows were last put in (0: none yet), and where in it. */
  queue: number;
  at: number;
}

/** See the file's header. */
export class MeshWriter {
  private epoch = -1;
  private logRows = 0;
  /** Writes skipped for a stale handle since `takeStale` last read them, by table id. */
  private readonly stale = new Uint32Array(6);
  /**
   * The rows that moved since the window last opened: `queued` of them, row `i`'s handle in `queuedHandles[i]` and
   * its matrix in the 16 floats of `queuedWorlds` from `i × 16`. `queue` numbers the queues: it grows each time one
   * is written or dropped, so a renderer's `MovedRows.queue` says whether it is in this one without anything having
   * to visit the renderers when the queue empties.
   */
  private queuedHandles = new Uint32Array(256);
  private queuedWorlds = new Float32Array(256 * 16);
  private queued = 0;
  private queue = 1;

  // The drawable's columns this writer writes, and its hidden two.
  private dirty: Uint8Array = new Uint8Array(0);
  private gen: Uint16Array = new Uint16Array(0);
  private log: Uint32Array = NO_ROWS;
  private world: Float32Array = new Float32Array(0);
  private flags: Uint16Array = new Uint16Array(0);
  private layerMask: Uint32Array = NO_ROWS;
  private visSlot: Uint32Array = NO_ROWS;
  private sortId: Uint32Array = NO_ROWS;
  private sortOffset: Float32Array = new Float32Array(0);
  private renderLayer: Uint8Array = new Uint8Array(0);
  private levelBatch: Uint32Array = NO_ROWS;
  private casterBatch: Uint32Array = NO_ROWS;
  private mesh: Uint32Array = NO_ROWS;
  private params: Float32Array = new Float32Array(0);
  private owner: Uint32Array = NO_ROWS;

  constructor(private readonly memory: CoreMemory) {
    this.bind();
  }

  /**
   * Takes the tables' views again, when they moved since this writer last took them or the memory grew (the memory
   * is asked to look at its buffer first). Every write does this by itself; a caller never has to.
   */
  bind(): void {
    const memory = this.memory;
    memory.sync();
    if (this.epoch === memory.epoch) return;
    this.epoch = memory.epoch;
    this.logRows = memory.logRows;
    const d = memory.views(DRAWABLE);
    this.dirty = d.dirty;
    this.gen = d.gen;
    this.log = memory.log(DRAWABLE.id);
    this.world = d.world;
    this.flags = d.flags;
    this.layerMask = d.layerMask;
    this.visSlot = d.visSlot;
    this.sortId = d.sortId;
    this.sortOffset = d.sortOffset;
    this.renderLayer = d.renderLayer;
    this.levelBatch = d.levelBatch;
    this.casterBatch = d.casterBatch;
    this.mesh = d.mesh;
    this.params = d.params;
    this.owner = d.owner;
  }

  /** The writes skipped for a stale handle on `table` since the last call, which it sets back to 0. */
  takeStale(table: RowTableId): number {
    const n = this.stale[table]!;
    this.stale[table] = 0;
    return n;
  }

  /**
   * A renderer moved: its rows take `rows.matrix`, as it is now, when the write window next opens
   * ({@link flushWorlds}). Call it as often as the renderer moves: it has one place in the queue, and its last matrix
   * is the one written. Allocates nothing once the queue has grown to the most rows that move in a frame.
   */
  queueWorld(rows: MovedRows): void {
    const m = rows.matrix;
    const handles = rows.handles;
    const n = handles.length;
    if (m === null || n === 0) return;
    let at = rows.at;
    if (rows.queue !== this.queue) {
      rows.queue = this.queue;
      rows.at = at = this.queued;
      if (at + n > this.queuedHandles.length) this.growQueue(at + n);
      this.queued = at + n;
      const queuedHandles = this.queuedHandles;
      for (let h = 0; h < n; h++) queuedHandles[at + h] = handles[h]!;
    }
    const worlds = this.queuedWorlds;
    for (let h = 0, to = at << 4; h < n; h++, to += 16) {
      worlds[to] = m[0]!;
      worlds[to + 1] = m[1]!;
      worlds[to + 2] = m[2]!;
      worlds[to + 3] = m[3]!;
      worlds[to + 4] = m[4]!;
      worlds[to + 5] = m[5]!;
      worlds[to + 6] = m[6]!;
      worlds[to + 7] = m[7]!;
      worlds[to + 8] = m[8]!;
      worlds[to + 9] = m[9]!;
      worlds[to + 10] = m[10]!;
      worlds[to + 11] = m[11]!;
      worlds[to + 12] = m[12]!;
      worlds[to + 13] = m[13]!;
      worlds[to + 14] = m[14]!;
      worlds[to + 15] = m[15]!;
    }
  }

  /** Takes a renderer's rows out of the queue, if they are in it: they are being freed. */
  unqueueWorld(rows: MovedRows): void {
    if (rows.queue !== this.queue) return;
    rows.queue = 0;
    const end = Math.min(rows.at + rows.handles.length, this.queued);
    for (let i = rows.at; i < end; i++) this.queuedHandles[i] = 0;
  }

  /**
   * Writes the matrices queued since the last call ({@link queueWorld}), each into its row, in the order the rows
   * were first queued, and empties the queue. For the write window: between `frame_begin` and `plan`, and before
   * anything in it changes a queued renderer's rows.
   */
  flushWorlds(): void {
    const n = this.queued;
    if (n === 0) return;
    const handles = this.queuedHandles, worlds = this.queuedWorlds;
    for (let i = 0; i < n; i++) this.setWorld(handles[i]!, worlds, i << 4);
    this.queued = 0;
    this.queue++;
  }

  /** Forgets the queue without writing it: the rows it names are another core's. */
  dropWorlds(): void {
    this.queued = 0;
    this.queue++;
  }

  private growQueue(rows: number): void {
    const capacity = Math.max(rows, this.queuedHandles.length * 2);
    const handles = new Uint32Array(capacity), worlds = new Float32Array(capacity * 16);
    handles.set(this.queuedHandles.subarray(0, this.queued));
    worlds.set(this.queuedWorlds.subarray(0, this.queued * 16));
    this.queuedHandles = handles;
    this.queuedWorlds = worlds;
  }

  /**
   * A drawable's world matrix, from the 16 floats of `m` starting at `from` (group `TRANSFORM`). The core derives the
   * world bounds from it and keeps the frame before's as `prev_world`.
   */
  setWorld(handle: number, m: ArrayLike<number>, from = 0): void {
    if (this.epoch !== this.memory.epoch) this.bind();
    const row = handle & HANDLE_INDEX_MASK;
    if (row >= this.gen.length && !this.reach(row)) return;
    if (this.gen[row] !== handle >>> GENERATION_SHIFT || row === 0) {
      if (row !== 0) this.stale[1]++;
      return;
    }
    const world = this.world;
    const at = row << 4;
    world[at] = m[from]!;
    world[at + 1] = m[from + 1]!;
    world[at + 2] = m[from + 2]!;
    world[at + 3] = m[from + 3]!;
    world[at + 4] = m[from + 4]!;
    world[at + 5] = m[from + 5]!;
    world[at + 6] = m[from + 6]!;
    world[at + 7] = m[from + 7]!;
    world[at + 8] = m[from + 8]!;
    world[at + 9] = m[from + 9]!;
    world[at + 10] = m[from + 10]!;
    world[at + 11] = m[from + 11]!;
    world[at + 12] = m[from + 12]!;
    world[at + 13] = m[from + 13]!;
    world[at + 14] = m[from + 14]!;
    world[at + 15] = m[from + 15]!;
    const dirty = this.dirty;
    const was = dirty[row]!;
    dirty[row] = was | TRANSFORM;
    if (was === 0) {
      const log = this.log;
      const n = log[0]!;
      if (n < this.logRows) log[1 + n] = row;
      log[0] = n + 1;
    }
  }

  /**
   * A drawable's flags and what else its group `FLAGS` holds: bits of `DRAWABLE_FLAGS`; the layers it is on; its
   * slot in the visibility service ({@link NO_VIS_SLOT}: none); its place among a batch's instances (ascending); its
   * sorting offset in metres; its render layer.
   */
  setFlags(handle: number, flags: number, layerMask: number, visSlot: number, sortId: number, sortOffset: number, renderLayer: number): void {
    const row = this.touch(handle, FLAGS);
    if (row === 0) return;
    this.flags[row] = flags;
    this.layerMask[row] = layerMask;
    this.visSlot[row] = visSlot;
    this.sortId[row] = sortId;
    this.sortOffset[row] = sortOffset;
    this.renderLayer[row] = renderLayer;
  }

  /**
   * What a drawable draws at each LOD level (group `MESH`): `levels[k]` is the row of the batch a view draws it in
   * at the visibility service's level `k`, and `casters[k]` the row of the batch it casts shadows in at caster level
   * `k` (0: nothing at that level); `meshRow` is its mesh's row at level 0. Both lists have
   * {@link DRAWABLE_LEVELS} entries.
   */
  setLevels(handle: number, levels: ArrayLike<number>, casters: ArrayLike<number>, meshRow: number): void {
    const row = this.touch(handle, MESH_GROUP);
    if (row === 0) return;
    const at = row * DRAWABLE_LEVELS;
    const levelBatch = this.levelBatch, casterBatch = this.casterBatch;
    for (let k = 0; k < DRAWABLE_LEVELS; k++) {
      levelBatch[at + k] = levels[k]!;
      casterBatch[at + k] = casters[k]!;
    }
    this.mesh[row] = meshRow;
  }

  /**
   * A drawable's per-instance values (group `PARAMS`): its lightmap scale and offset (`[sx, sy, ox, oy]`). The tint,
   * the fade and the user data of the four vectors are left as they are (a crossfade's value is a view's, and comes
   * from the view inputs).
   */
  setParams(handle: number, lightmapST: ArrayLike<number>): void {
    const row = this.touch(handle, PARAMS);
    if (row === 0) return;
    const params = this.params;
    const at = row << 4;
    params[at] = lightmapST[0]!;
    params[at + 1] = lightmapST[1]!;
    params[at + 2] = lightmapST[2]!;
    params[at + 3] = lightmapST[3]!;
  }

  /** The entity a drawable belongs to (group `IDENTITY`): what picking returns. */
  setOwner(handle: number, owner: number): void {
    const row = this.touch(handle, IDENTITY);
    if (row !== 0) this.owner[row] = owner;
  }

  /**
   * A batch's row (table 2), whole: bits of `BATCH_FLAGS`; its mesh's row; the first of its `materialCount`
   * material rows (one a material slot of its mesh); its submeshes' rows; and the row of the batch that draws the
   * same while it crossfades (0: none).
   */
  writeBatch(handle: number, flags: number, meshRow: number, materialRow: number, materialCount: number, submeshFirst: number, submeshCount: number, fadeBatch: number): void {
    const row = this.touchSmall(BATCH, handle);
    if (row === 0) return;
    const t = this.memory.views(BATCH);
    t.flags[row] = flags;
    t.mesh[row] = meshRow;
    t.material[row] = materialRow;
    t.materialCount[row] = materialCount;
    t.submeshFirst[row] = submeshFirst;
    t.submeshCount[row] = submeshCount;
    t.fadeBatch[row] = fadeBatch;
  }

  /**
   * A mesh's row (table 3), whole: bits of `MESH_FLAGS`; its vertex layout; `MESH_INDEX_FORMAT_U16` or `_U32`; its
   * counts; its model-space bounds (`[min x, y, z, max x, y, z]`); its submeshes' rows. The columns the core writes
   * (its GPU buffers) and those the proof leaves unused are not touched.
   */
  writeMesh(handle: number, flags: number, vertexLayout: number, indexFormat: number, vertexCount: number, indexCount: number, bounds: ArrayLike<number>, submeshFirst: number, submeshCount: number): void {
    const row = this.touchSmall(MESH, handle);
    if (row === 0) return;
    const t = this.memory.views(MESH);
    t.flags[row] = flags;
    t.vertexLayout[row] = vertexLayout;
    t.indexFormat[row] = indexFormat;
    t.vertexCount[row] = vertexCount;
    t.indexCount[row] = indexCount;
    for (let i = 0; i < 6; i++) t.localBounds[row * 6 + i] = bounds[i]!;
    t.submeshFirst[row] = submeshFirst;
    t.submeshCount[row] = submeshCount;
  }

  /** A submesh's row (table 4), whole: its range of the mesh's indices, its material slot, bits of `SUBMESH_FLAGS`. */
  writeSubmesh(handle: number, indexStart: number, indexCount: number, materialSlot: number, flags: number): void {
    const row = this.touchSmall(SUBMESH, handle);
    if (row === 0) return;
    const t = this.memory.views(SUBMESH);
    t.indexStart[row] = indexStart;
    t.indexCount[row] = indexCount;
    t.materialSlot[row] = materialSlot;
    t.flags[row] = flags;
  }

  /**
   * A material's row (table 5), whole, the proof's subset: one of `MATERIAL_SURFACE_*`; bits of `MATERIAL_FLAGS`;
   * the alpha cutoff; the writer's number for the texture whose alpha is tested (0: none) and its UV scale and
   * offset (`[sx, sy, ox, oy]`); a number the writer raises with every change.
   */
  writeMaterial(handle: number, surface: number, flags: number, alphaCutoff: number, alphaTexture: number, alphaUv: ArrayLike<number>, version: number): void {
    const row = this.touchSmall(MATERIAL, handle);
    if (row === 0) return;
    const t = this.memory.views(MATERIAL);
    t.surface[row] = surface;
    t.flags[row] = flags;
    t.alphaCutoff[row] = alphaCutoff;
    t.alphaTexture[row] = alphaTexture;
    for (let i = 0; i < 4; i++) t.alphaUv[row * 4 + i] = alphaUv[i]!;
    t.version[row] = version;
  }

  /**
   * A row past the views' end: the views are detached (the memory grew outside a call of the core's), or the handle
   * names no row. Has the memory look again; false when the row is still not there, which counts as a stale write.
   */
  private reach(row: number): boolean {
    this.bind();
    if (row < this.gen.length) return true;
    this.stale[1]++;
    return false;
  }

  /** Marks a drawable's row written in `group` and returns the row, or 0 for a handle that is null or stale. */
  private touch(handle: number, group: number): number {
    if (this.epoch !== this.memory.epoch) this.bind();
    const row = handle & HANDLE_INDEX_MASK;
    if (row === 0) return 0;
    if (row >= this.gen.length && !this.reach(row)) return 0;
    if (this.gen[row] !== handle >>> GENERATION_SHIFT) {
      this.stale[1]++;
      return 0;
    }
    const was = this.dirty[row]!;
    this.dirty[row] = was | group;
    if (was === 0) this.append(this.log, row);
    return row;
  }

  /** The same for a row of tables 2 to 5, whose one group is every column. */
  private touchSmall(table: SmallTable, handle: number): number {
    const row = handle & HANDLE_INDEX_MASK;
    if (row === 0) return 0;
    const memory = this.memory;
    let views: Hidden = memory.views(table);
    if (row >= views.gen.length) {
      // detached views (the memory grew outside a call of the core's), or no such row
      memory.sync();
      views = memory.views(table);
      if (row >= views.gen.length) {
        this.stale[table.id]++;
        return 0;
      }
    }
    if (views.gen[row] !== handle >>> GENERATION_SHIFT) {
      this.stale[table.id]++;
      return 0;
    }
    const was = views.dirty[row]!;
    views.dirty[row] = was | ALL;
    if (was === 0) {
      if (this.epoch !== memory.epoch) this.bind();
      this.append(memory.log(table.id), row);
    }
    return row;
  }

  private append(log: Uint32Array, row: number): void {
    const n = log[0]!;
    if (n < this.logRows) log[1 + n] = row;
    log[0] = n + 1;
  }
}
