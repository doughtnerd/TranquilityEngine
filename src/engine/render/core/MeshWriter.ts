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
 * **When.** Rows are written between `frame_begin` and `plan` (`CoreHost.beginFrame`, `CoreHost.plan`): a world
 * matrix written between two frames would be taken for the frame before's when the core fills `prev_world`.
 *
 * **Matrices** are 16 `f32`, column-major, translation in elements 12 to 14, in the renderer's left-handed space
 * (+Y up, +Z forward), relative to the frame's render origin: the format the renderer's instance buffers take.
 *
 * **The hot path** (a moved drawable: {@link MeshWriter.setWorld}) is typed-array reads and writes on views this
 * object keeps in fields; it allocates nothing and calls nothing. The views are taken again with
 * {@link MeshWriter.bind} when the tables moved; a development build throws on a write through views that were not.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { BATCH, DRAWABLE, MATERIAL, MESH, SUBMESH, type TableViews } from "./abi";
import { type CoreMemory, DEV_CHECKS, type RowTableId } from "./CoreMemory";

/** A handle's row: its low 22 bits (ruling R6). */
export const HANDLE_INDEX_MASK = 0x3fffff;
/** A handle's generation is the bits above its row. */
export const HANDLE_GENERATION_SHIFT = 22;
/** `Drawable.vis_slot` of a drawable with no slot in the visibility service: always drawn. */
export const NO_VIS_SLOT = 0xffffffff;
/** The levels a drawable's `level_batch` has. */
export const DRAWABLE_LEVELS = 8;

const TRANSFORM = DRAWABLE.groups.TRANSFORM;
const MESH_GROUP = DRAWABLE.groups.MESH;
const FLAGS = DRAWABLE.groups.FLAGS;
const PARAMS = DRAWABLE.groups.PARAMS;
const IDENTITY = DRAWABLE.groups.IDENTITY;
/** Tables 2 to 5 have one group: a written row travels whole (R39). */
const ALL = 0x1;

const NO_ROWS: Uint32Array = new Uint32Array(0);

/** See the file's header. */
export class MeshWriter {
  private epoch = -1;
  private logRows = 0;
  /** Writes skipped for a stale handle since `takeStale` last read them, by table id. */
  private readonly stale = new Uint32Array(6);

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
  private mesh: Uint32Array = NO_ROWS;
  private params: Float32Array = new Float32Array(0);
  private owner: Uint32Array = NO_ROWS;

  private batches!: TableViews<typeof BATCH>;
  private meshes!: TableViews<typeof MESH>;
  private submeshes!: TableViews<typeof SUBMESH>;
  private materials!: TableViews<typeof MATERIAL>;

  constructor(private readonly memory: CoreMemory) {
    this.bind();
  }

  /** Takes the tables' views again, when they moved since this writer last took them. */
  bind(): void {
    const memory = this.memory;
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
    this.mesh = d.mesh;
    this.params = d.params;
    this.owner = d.owner;
    this.batches = memory.views(BATCH);
    this.meshes = memory.views(MESH);
    this.submeshes = memory.views(SUBMESH);
    this.materials = memory.views(MATERIAL);
  }

  /** The writes skipped for a stale handle on `table` since the last call, which it sets back to 0. */
  takeStale(table: RowTableId): number {
    const n = this.stale[table]!;
    this.stale[table] = 0;
    return n;
  }

  /**
   * A drawable's world matrix, from the 16 floats of `m` starting at `from` (group `TRANSFORM`). The core derives the
   * world bounds from it and keeps the frame before's as `prev_world`.
   */
  setWorld(handle: number, m: ArrayLike<number>, from = 0): void {
    if (DEV_CHECKS && this.epoch !== this.memory.epoch) this.memory.assertFresh(this.epoch);
    const row = handle & HANDLE_INDEX_MASK;
    if (this.gen[row] !== handle >>> HANDLE_GENERATION_SHIFT || row === 0) {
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
   * What a drawable draws at one LOD level (group `MESH`): the row of the batch it joins there (0: it draws nothing at
   * that level), and the row of its mesh. `level` is below {@link DRAWABLE_LEVELS}.
   */
  setLevel(handle: number, level: number, batchRow: number, meshRow: number): void {
    if (level < 0 || level >= DRAWABLE_LEVELS) throw new RangeError(`A drawable has ${DRAWABLE_LEVELS} levels: there is no level ${level}.`);
    const row = this.touch(handle, MESH_GROUP);
    if (row === 0) return;
    this.levelBatch[row * DRAWABLE_LEVELS + level] = batchRow;
    this.mesh[row] = meshRow;
  }

  /**
   * A drawable's per-instance values (group `PARAMS`): its lightmap scale and offset (`[sx, sy, ox, oy]`) and its
   * crossfade value. The tint and the user data of the four vectors are left as they are.
   */
  setParams(handle: number, lightmapST: ArrayLike<number>, fade: number): void {
    const row = this.touch(handle, PARAMS);
    if (row === 0) return;
    const params = this.params;
    const at = row << 4;
    params[at] = lightmapST[0]!;
    params[at + 1] = lightmapST[1]!;
    params[at + 2] = lightmapST[2]!;
    params[at + 3] = lightmapST[3]!;
    params[at + 8] = fade;
  }

  /** The entity a drawable belongs to (group `IDENTITY`): what picking returns. */
  setOwner(handle: number, owner: number): void {
    const row = this.touch(handle, IDENTITY);
    if (row !== 0) this.owner[row] = owner;
  }

  /** A batch's row (table 2), whole: bits of `BATCH_FLAGS`, its mesh's and material's rows, its submeshes' rows. */
  writeBatch(handle: number, flags: number, meshRow: number, materialRow: number, submeshFirst: number, submeshCount: number): void {
    const row = this.touchSmall(BATCH.id, this.batches, handle);
    if (row === 0) return;
    const t = this.batches;
    t.flags[row] = flags;
    t.mesh[row] = meshRow;
    t.material[row] = materialRow;
    t.submeshFirst[row] = submeshFirst;
    t.submeshCount[row] = submeshCount;
  }

  /**
   * A mesh's row (table 3), whole: bits of `MESH_FLAGS`; its vertex layout; `MESH_INDEX_FORMAT_U16` or `_U32`; its
   * counts; its model-space bounds (`[min x, y, z, max x, y, z]`); its submeshes' rows. The columns the core writes
   * (its GPU buffers) and those the proof leaves unused are not touched.
   */
  writeMesh(handle: number, flags: number, vertexLayout: number, indexFormat: number, vertexCount: number, indexCount: number, bounds: ArrayLike<number>, submeshFirst: number, submeshCount: number): void {
    const row = this.touchSmall(MESH.id, this.meshes, handle);
    if (row === 0) return;
    const t = this.meshes;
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
    const row = this.touchSmall(SUBMESH.id, this.submeshes, handle);
    if (row === 0) return;
    const t = this.submeshes;
    t.indexStart[row] = indexStart;
    t.indexCount[row] = indexCount;
    t.materialSlot[row] = materialSlot;
    t.flags[row] = flags;
  }

  /**
   * A material's row (table 5), whole, the proof's subset: one of `MATERIAL_SURFACE_*`; bits of `MATERIAL_FLAGS`;
   * the alpha cutoff; the core's id of the texture whose alpha is tested (0: none) and its UV scale and offset
   * (`[sx, sy, ox, oy]`); a number the writer raises with every change.
   */
  writeMaterial(handle: number, surface: number, flags: number, alphaCutoff: number, alphaTexture: number, alphaUv: ArrayLike<number>, version: number): void {
    const row = this.touchSmall(MATERIAL.id, this.materials, handle);
    if (row === 0) return;
    const t = this.materials;
    t.surface[row] = surface;
    t.flags[row] = flags;
    t.alphaCutoff[row] = alphaCutoff;
    t.alphaTexture[row] = alphaTexture;
    for (let i = 0; i < 4; i++) t.alphaUv[row * 4 + i] = alphaUv[i]!;
    t.version[row] = version;
  }

  /** Marks a drawable's row written in `group` and returns the row, or 0 for a handle that is null or stale. */
  private touch(handle: number, group: number): number {
    if (DEV_CHECKS && this.epoch !== this.memory.epoch) this.memory.assertFresh(this.epoch);
    const row = handle & HANDLE_INDEX_MASK;
    if (row === 0) return 0;
    if (this.gen[row] !== handle >>> HANDLE_GENERATION_SHIFT) {
      this.stale[1]++;
      return 0;
    }
    const was = this.dirty[row]!;
    this.dirty[row] = was | group;
    if (was === 0) this.append(this.log, row);
    return row;
  }

  /** The same for a row of tables 2 to 5, whose one group is every column. */
  private touchSmall(table: RowTableId, views: { readonly dirty: Uint8Array; readonly gen: Uint16Array }, handle: number): number {
    if (DEV_CHECKS && this.epoch !== this.memory.epoch) this.memory.assertFresh(this.epoch);
    const row = handle & HANDLE_INDEX_MASK;
    if (row === 0) return 0;
    if (views.gen[row] !== handle >>> HANDLE_GENERATION_SHIFT) {
      this.stale[table]++;
      return 0;
    }
    const was = views.dirty[row]!;
    views.dirty[row] = was | ALL;
    if (was === 0) this.append(this.memory.log(table), row);
    return row;
  }

  private append(log: Uint32Array, row: number): void {
    const n = log[0]!;
    if (n < this.logRows) log[1 + n] = row;
    log[0] = n + 1;
  }
}
