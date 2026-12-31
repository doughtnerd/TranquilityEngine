/**
 * The writer of the core's scene rows for mesh renderers (ADR 0827; `proof-layouts.md` section 2; rulings R6, R39
 * and R40): the drawable table (1), and the batch, mesh, submesh and material tables (2 to 5). For the light table
 * (14) and the LOD group table (19), whose columns their own writers fill, it keeps the dirty bit and the log
 * ({@link MeshWriter.markWritten}) and counts the stale writes, so every row table's log has one writer.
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
 * **When: the write window (ruling R55).** A row is written from the window's open to the next `plan`. The window
 * opens at the first write after a `plan`: the core's `frame_open` returns the rows that plan freed and copies
 * `world` to `prev_world` for the rows it read, so a matrix written after the open is this frame's and the one
 * before is kept as the row's motion. So a renderer the engine moves while the World is synced, before
 * `frame_begin`, is written **once, straight into its row** ({@link MeshWriter.setWorld}); `frame_begin` keeps what
 * the window wrote when it grows a table. The writer does not open the window itself: whoever made it gives it the
 * open (`CoreHost` passes its own, which calls `frame_open` once a plan) and says when the window closes
 * ({@link MeshWriter.close}, at `plan`). Rows are still **made** after `frame_begin`, the call that sizes the tables.
 *
 * **Matrices** are 16 `f32`, column-major, translation in elements 12 to 14, in the renderer's left-handed space
 * (+Y up, +Z forward), relative to the frame's render origin: the format the renderer's instance buffers take.
 *
 * **The hot path** (a moved drawable: {@link MeshWriter.setWorld}) is typed-array reads and writes on views this
 * object keeps in fields; it allocates nothing and calls nothing. Its one branch before the write compares the
 * memory's epoch with the views': it fails when the tables moved (a call on the may-grow list since the last write),
 * and after {@link MeshWriter.close}, so the first write after a `plan` opens the window and binds the views before
 * it writes ({@link MeshWriter.bind}); a may-grow call inside the window is noticed the same way at the next write.
 * The views are also taken again when the memory grew outside a call of the core's (a detached view has no rows,
 * which a write notices: it then has the memory look at its buffer again). Nothing is thrown for a stale view.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import {
  BATCH,
  CLUSTER_MODEL,
  CLUSTER_PAGE,
  CROWD_ARCHETYPE,
  DECAL,
  FOG_VOLUME,
  FIELD_INSTANCE,
  DRAWABLE,
  LIGHT,
  LIGHTMAP,
  LOD_GROUP,
  PROBE,
  MATERIAL,
  MESH,
  SKIN_INSTANCE,
  STATIC_BLOCK,
  SUBMESH,
  TERRAIN,
  TERRAIN_DETAIL,
} from "./abi";
import { ROW_TABLE_IDS, type CoreMemory, type RowTableId } from "./CoreMemory";

/** A handle's row: its low 22 bits (ruling R6). */
export const HANDLE_INDEX_MASK = 0x3fffff;
/** A handle's generation is the bits above its row. */
export const HANDLE_GENERATION_SHIFT = 22;
const GENERATION_SHIFT = HANDLE_GENERATION_SHIFT;
/** `Drawable.vis_slot` of a drawable with no slot in the visibility service: always drawn. */
export const NO_VIS_SLOT = 0xffffffff;
/** The levels a drawable's `level_batch` and `caster_batch` have. */
export const DRAWABLE_LEVELS = 8;

const TRANSFORM = DRAWABLE.groups.TRANSFORM;
const MESH_GROUP = DRAWABLE.groups.MESH;
const FLAGS = DRAWABLE.groups.FLAGS;
const PARAMS = DRAWABLE.groups.PARAMS;
const MATERIAL_GROUP = DRAWABLE.groups.MATERIAL;
const IDENTITY = DRAWABLE.groups.IDENTITY;
/** Tables 2 to 5 have one group: a written row travels whole (R39). */
const ALL = 0x1;

const NO_ROWS: Uint32Array = new Uint32Array(0);

/** The row tables of one group, `ALL` (2 to 5, 14, 15, 16, 19 and revision 11's and 15's), and a row table's hidden columns. */
type SmallTable = typeof BATCH | typeof MESH | typeof SUBMESH | typeof MATERIAL | OtherTable;
/**
 * The row tables whose columns another writer fills, through {@link MeshWriter.markWritten}: the lights', the probes',
 * the fog volumes', the LOD groups', and layout revision 11's row tables (21, 23 to 26, 28, 30, 31) and revision 15's (32).
 */
export type OtherTable =
  | typeof LIGHT
  | typeof FOG_VOLUME
  | typeof LOD_GROUP
  | typeof PROBE
  | typeof SKIN_INSTANCE
  | typeof STATIC_BLOCK
  | typeof CLUSTER_MODEL
  | typeof CLUSTER_PAGE
  | typeof CROWD_ARCHETYPE
  | typeof TERRAIN
  | typeof TERRAIN_DETAIL
  | typeof LIGHTMAP
  | typeof DECAL
  | typeof FIELD_INSTANCE;
interface Hidden {
  readonly dirty: Uint8Array;
  readonly gen: Uint16Array;
}

/**
 * A material's surface as {@link MeshWriter.writeMaterialSurface} writes it (layout revision 8's material columns;
 * `layouts.md` section 9). Colours are linear; a texture is a `TextureId` of the core's texture table, 0 for none.
 */
export interface MaterialSurface {
  /** Linear r, g, b and the opacity. */
  baseColor: ArrayLike<number>;
  /** 0 to 1. */
  metallic: number;
  /** Perceptual roughness, 0 to 1. */
  roughness: number;
  /** How strongly the normal map bends the normal; 1 as drawn. */
  normalScale: number;
  /** Emitted light, linear r, g, b already times its intensity. */
  emissive: ArrayLike<number>;
  baseColorTexture: number;
  normalTexture: number;
  metalRoughTexture: number;
  emissiveTexture: number;
  /** Scale x, y, offset x, y of the UV set the textures are read with: `uv × scale + offset` (Babylon's `uScale`, `vScale`, `uOffset`, `vOffset`). */
  uvTransform: ArrayLike<number>;
  /** Bits of `MATERIAL_SAMPLER`, `MATERIAL_SAMPLER_BITS` a texture, in `MATERIAL_TEXTURE_*` order. */
  sampler: number;
  /** Bits of `SURFACE_FLAGS` (`CORE_COMPOSES`: the core frame composes and draws it). */
  surfaceFlags: number;
  /** The geometry flags its pixels carry (`render/geometryFlags.ts`). */
  geometryFlags: number;
  /** The upscaler's reactive mask value, 0 to 1. */
  reactive: number;
  /** The dielectric F0 factor (Babylon's `metallicF0Factor`, the material's specular intensity): F0 is 0.04 times it. Absent: 1. */
  f0Factor?: number;
  /**
   * Layout revision 9: the rotation of the UV set, radians about the UV origin, before `uvTransform`'s scale and offset
   * (Babylon's `wAng` with the rotation centre at 0, as `babylon/liveTextureTransforms.ts` sets it). Absent: 0.
   */
  uvRotation?: number;
}

/** See the file's header. */
export class MeshWriter {
  /** The memory's epoch the views are from; -1 at first and after {@link close}, so the next write opens the window first. */
  private epoch = -1;
  private logRows = 0;
  /** Writes skipped for a stale handle since `takeStale` last read them, by table id. */
  private readonly stale = new Uint32Array(ROW_TABLE_IDS[ROW_TABLE_IDS.length - 1] + 1);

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
  private matFirst: Uint32Array = NO_ROWS;
  private matCount: Uint16Array = new Uint16Array(0);
  private skinPalette: Uint32Array = NO_ROWS;
  private skinMeshInstance: Uint32Array = NO_ROWS;
  private occlusionRole: Uint8Array = new Uint8Array(0);
  private occluder: Uint32Array = NO_ROWS;
  private block: Uint32Array = NO_ROWS;

  /**
   * `open` opens the write window, before the first write after a `plan` (ruling R55): it is called before any write
   * that finds the views' epoch changed, so it must cost one comparison when the window is already open, and it may
   * call {@link bind}. A writer whose caller opens the window some other way passes a function that does nothing.
   */
  constructor(
    private readonly memory: CoreMemory,
    private readonly open: () => void,
  ) {}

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
    this.matFirst = d.matFirst;
    this.matCount = d.matCount;
    this.skinPalette = d.skinPalette;
    this.skinMeshInstance = d.skinMeshInstance;
    this.occlusionRole = d.occlusionRole;
    this.occluder = d.occluder;
    this.block = d.block;
  }

  /** The writes skipped for a stale handle on `table` since the last call, which it sets back to 0. */
  takeStale(table: RowTableId): number {
    const n = this.stale[table]!;
    this.stale[table] = 0;
    return n;
  }

  /**
   * The write window closed (`plan`): the next write opens it again before it writes. Call it after `plan`, before
   * anything writes.
   */
  close(): void {
    this.epoch = -1;
  }

  /**
   * A drawable's world matrix, from the 16 floats of `m` starting at `from` (group `TRANSFORM`). The core derives the
   * world bounds from it and keeps the frame before's as `prev_world`. Any time after a `plan`: the first write opens
   * the window.
   */
  setWorld(handle: number, m: ArrayLike<number>, from = 0): void {
    if (this.epoch !== this.memory.epoch) this.ready();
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
   * A drawable's part in the core's occlusion (group `FLAGS`, layout revision 7): its role, one of the
   * `OCCLUSION_ROLE_*` constants (the renderer's `occlusion`), and the occluder it occludes with (an id
   * `occlusion_occluder` declared; 0: none).
   */
  setOcclusion(handle: number, role: number, occluder: number): void {
    const row = this.touch(handle, FLAGS);
    if (row === 0) return;
    this.occlusionRole[row] = role;
    this.occluder[row] = occluder;
  }

  /**
   * What a drawable draws at each LOD level (group `MESH`): `levels[k]` is the row of the batch a view draws it in
   * at the visibility service's level `k`, and `casters[k]` the row of the batch it casts shadows in at caster level
   * `k` (0: nothing at that level); `mesh` is the handle of its mesh at level 0, its generation included: the core
   * takes the mesh's box for the drawable's bounds only while the handle is the row's (a bare row reads as a point
   * once the row was another mesh's). Both lists have {@link DRAWABLE_LEVELS} entries.
   */
  setLevels(handle: number, levels: ArrayLike<number>, casters: ArrayLike<number>, mesh: number): void {
    const row = this.touch(handle, MESH_GROUP);
    if (row === 0) return;
    const at = row * DRAWABLE_LEVELS;
    const levelBatch = this.levelBatch, casterBatch = this.casterBatch;
    for (let k = 0; k < DRAWABLE_LEVELS; k++) {
      levelBatch[at + k] = levels[k]!;
      casterBatch[at + k] = casters[k]!;
    }
    this.mesh[row] = mesh;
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

  /**
   * One of a drawable's four per-instance vectors (group `PARAMS`): `index` 0 the lightmap scale and offset, 1 the
   * tint, 2 the fade (`x`), 3 user data; the other three are left as they are.
   */
  setParam(handle: number, index: number, x: number, y: number, z: number, w: number): void {
    const row = this.touch(handle, PARAMS);
    if (row === 0) return;
    const params = this.params;
    const at = (row << 4) + ((index & 3) << 2);
    params[at] = x;
    params[at + 1] = y;
    params[at + 2] = z;
    params[at + 3] = w;
  }

  /** The entity a drawable belongs to (group `IDENTITY`): what picking returns. */
  setOwner(handle: number, owner: number): void {
    const row = this.touch(handle, IDENTITY);
    if (row !== 0) this.owner[row] = owner;
  }

  /**
   * The static block a drawable is a row of (group `IDENTITY`; layout revision 11's `block`, task D24): the block's
   * row in the static block table (`blockHandle & HANDLE_INDEX_MASK`), 0 for none. The drawable then draws only while
   * its block shows it (`render-core`'s batch rule 4).
   */
  setBlock(handle: number, blockRow: number): void {
    const row = this.touch(handle, IDENTITY);
    if (row !== 0) this.block[row] = blockRow;
  }

  /**
   * A drawable's material rows (group `MATERIAL`): the first of its `count` rows in the material table, one a material
   * slot of its mesh, one after another.
   */
  setMaterials(handle: number, firstRow: number, count: number): void {
    const row = this.touch(handle, MATERIAL_GROUP);
    if (row === 0) return;
    this.matFirst[row] = firstRow;
    this.matCount[row] = count;
  }

  /**
   * A skinned drawable's palette (group `IDENTITY`): the offset of its palette in the core's palette arena, and the skin
   * instance the core keeps the palette's data for (task B8's; 0 and 0: not skinned).
   */
  setSkin(handle: number, palette: number, instance: number): void {
    const row = this.touch(handle, IDENTITY);
    if (row === 0) return;
    this.skinPalette[row] = palette;
    this.skinMeshInstance[row] = instance;
  }

  /**
   * The drawable row `handle` names, or 0 for the null handle and for a stale one (counted with the stale writes:
   * {@link takeStale}). Marks nothing written. Any time after a `plan`, as a write.
   */
  rowOf(handle: number): number {
    if (this.epoch !== this.memory.epoch) this.ready();
    const row = handle & HANDLE_INDEX_MASK;
    if (row === 0) return 0;
    if (row >= this.gen.length && !this.reach(row)) return 0;
    if (this.gen[row] !== handle >>> GENERATION_SHIFT) {
      this.stale[1]++;
      return 0;
    }
    return row;
  }

  /**
   * Marks the row `handle` names in `table` (an {@link OtherTable}: lights, LOD groups, revision 11's row tables) written this frame, all
   * its columns (the tables' one group, `ALL`): its dirty bit is set and, the first time this frame, the row goes into
   * the table's log. Returns the row, whose columns the caller then writes through `memory.views(table)` taken after
   * this call (they hold until the next call on the may-grow list); 0 for the null handle and for a stale one, which
   * is counted ({@link takeStale}) and must not be written. Any time after a `plan`: the first write opens the window.
   * Calls nothing of the module and allocates nothing, but for the window's open.
   */
  markWritten(table: OtherTable, handle: number): number {
    return this.touchSmall(table, handle);
  }

  /**
   * A static block's row (table 23, task D24), whole: bits of `STATIC_BLOCK_FLAGS`; the layers it shows (a drawable
   * of it draws where its own `layer_mask` meets this; 0: none, hidden); an HLOD proxy's fade (minus its opacity while
   * it fades, 0 whole); its bounds (`[min x, y, z, max x, y, z]`, render-origin-relative metres); the texel (metres)
   * a cascade must reach for a proxy to cast into it (0: every map); the cell id or the proxy key's hash; the proxy's
   * HLOD layer.
   */
  writeStaticBlock(handle: number, flags: number, layerMask: number, fade: number, bounds: ArrayLike<number>, casterTexel: number, cell: number, level: number): void {
    const row = this.touchSmall(STATIC_BLOCK, handle);
    if (row === 0) return;
    const t = this.memory.views(STATIC_BLOCK);
    t.flags[row] = flags;
    t.layerMask[row] = layerMask >>> 0;
    t.fade[row] = fade;
    for (let i = 0; i < 6; i++) t.bounds[row * 6 + i] = bounds[i]!;
    t.casterTexel[row] = casterTexel;
    t.cell[row] = cell >>> 0;
    t.level[row] = level;
  }

  /**
   * A batch's row (table 2), whole: bits of `BATCH_FLAGS`; its mesh's handle (`meshRow`, generation
   * included: the passes find the mesh's buffers by it, and a bare row finds none once the row was another mesh's); the first of its `materialCount`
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
   * (its GPU buffers) and those the proof leaves unused are not touched. `streams`: the `MESH_STREAMS` bits of the
   * streams its bytes hold after the interleaved vertices (task D24; `meshBytes.ts`'s header), 0 for none.
   */
  writeMesh(handle: number, flags: number, vertexLayout: number, indexFormat: number, vertexCount: number, indexCount: number, bounds: ArrayLike<number>, submeshFirst: number, submeshCount: number, streams = 0): void {
    const row = this.touchSmall(MESH, handle);
    if (row === 0) return;
    const t = this.memory.views(MESH);
    t.flags[row] = flags;
    t.vertexLayout[row] = vertexLayout;
    t.streams[row] = streams;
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
    t.alphaSlot[row] = alphaTexture;
    for (let i = 0; i < 4; i++) t.alphaUv[row * 4 + i] = alphaUv[i]!;
    t.version[row] = version;
  }

  /**
   * A material's surface (table 5, layout revision 8's columns), whole: what the core frame's geometry template and
   * colour pass read. `surface` is the caller's, read here and kept by nobody, so one object can be filled and passed
   * for every material. Write {@link writeMaterial}'s columns too (the version raised with every change).
   */
  writeMaterialSurface(handle: number, surface: MaterialSurface): void {
    const row = this.touchSmall(MATERIAL, handle);
    if (row === 0) return;
    const t = this.memory.views(MATERIAL);
    const at = row * 4;
    for (let i = 0; i < 4; i++) {
      t.baseColor[at + i] = surface.baseColor[i]!;
      t.emissive[at + i] = i < 3 ? surface.emissive[i]! : 0;
      t.uvTransform[at + i] = surface.uvTransform[i]!;
    }
    t.metallic[row] = surface.metallic;
    t.roughness[row] = surface.roughness;
    t.normalScale[row] = surface.normalScale;
    t.baseColorTexture[row] = surface.baseColorTexture;
    t.normalTexture[row] = surface.normalTexture;
    t.metalRoughTexture[row] = surface.metalRoughTexture;
    t.emissiveTexture[row] = surface.emissiveTexture;
    t.sampler[row] = surface.sampler;
    t.surfaceFlags[row] = surface.surfaceFlags;
    t.geometryFlags[row] = surface.geometryFlags;
    t.reactive[row] = surface.reactive;
    t.f0Factor[row] = surface.f0Factor ?? 1;
    t.uvRotation[row] = surface.uvRotation ?? 0;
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

  /** The views' epoch is not the memory's: the window is opened (one comparison when it is open), then the views bound. */
  private ready(): void {
    this.open();
    this.bind();
  }

  /** Marks a drawable's row written in `group` and returns the row, or 0 for a handle that is null or stale. */
  private touch(handle: number, group: number): number {
    if (this.epoch !== this.memory.epoch) this.ready();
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
    const memory = this.memory;
    if (this.epoch !== memory.epoch) this.ready();
    const row = handle & HANDLE_INDEX_MASK;
    if (row === 0) return 0;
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
