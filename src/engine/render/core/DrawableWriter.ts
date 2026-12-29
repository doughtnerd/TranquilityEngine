/**
 * The writer of a mesh renderer's drawable row as column writes (ADR 0827; `api-and-models.md` sections 3.1 to 3.3,
 * the design's `DrawableWriter`, task table 11.4): declared by seam T4, **built by task B2**. The mesh feature's
 * change tracking (`render/babylon/meshes.ts`, the `Synced` logic) tells its rows (`render/babylon/coreMeshRows.ts`)
 * what changed, and they call this writer for that drawable, and only for that one: a steady frame makes no call here
 * and logs no row; a frame that moves N drawables makes N transform writes. Tasks B3 and B7 extend it after B2, in the
 * same files (seam T5).
 *
 * **Two parts it leaves for later tasks** ({@link DrawableParts}, `DrawableParts.ts`), so neither edits this writer's
 * callers: a drawable's transform columns (`setTransform`, task B12's `DrawableTransforms`) and a skinned drawable's
 * palette (`setPalette`, task B8's `DrawablePalettes`). Until a task fills one the host passes null and the writer uses
 * the default, which does what the proof does: the matrix as given, and no palette.
 *
 * **A write** goes into the drawable table's columns in place (`MeshWriter`), sets its group's bit in the row's `dirty`
 * byte and logs the row once a frame (section 3.1). The groups: `TRANSFORM` (`world`), `FLAGS` (`flags`, `layer_mask`,
 * `vis_slot`, `sort_id`, `sort_offset`, `render_layer`; revision 7's `occlusion_role` and `occluder`), `MESH` (`level_batch`, `caster_batch`, `mesh`), `MATERIAL`
 * (`mat_first`, `mat_count`), `PARAMS` (`params`), `IDENTITY` (`owner`, and the palette columns through B8's part).
 *
 * **Handles** are the core's (section 3.2), taken from and given back to `Handles` (the pool, then `table_try_alloc`):
 * index in the low 22 bits, generation above. A write through a stale handle writes nothing and is counted
 * (`Diagnostics.staleWrites`, at the next `plan`); the null handle 0 writes nothing and is not counted. A full table
 * makes `create` answer 0, which the core counts (`createRefused`) and the supply warns of once.
 *
 * **When.** Rows are written in the write window (ruling R55: from the first write after a `plan` to the next `plan`;
 * the first write opens it) and made after `frame_begin`, the call that sizes the tables.
 *
 * **Choices B2 made where the design is open:**
 *
 * - *Handles are plain numbers* (as `MeshWriter`'s), not `render/feature`'s branded `DrawableId`: `render/feature`
 *   imports from `render/core`, so the other way would close a cycle. The adapter's `DrawableHost` brands them.
 * - *`create(owner)` writes the owner* (group `IDENTITY`), so a row is never live without the entity picking returns.
 * - *`release` checks the generation first*: a stale handle is counted as a stale write and is not given to the core.
 * - *`setPalette` names the entity*, not the animation runtime's skin instance (seam T4 had `skin`): a mesh renderer
 *   knows its entity and whether its model mesh has skin data, not the runtime's numbering. B8's part finds the instance.
 *
 * **The memory rule.** Nothing here keeps a view: `MeshWriter` keeps them with the memory's epoch beside them and takes
 * them again on the first write after the epoch moved (a `create` past the pool calls `table_try_alloc`, which the host
 * lists among the calls after which views are taken again).
 *
 * Per call it allocates nothing.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { DRAWABLE } from "./abi";
import type { CoreMemory } from "./CoreMemory";
import { MatrixTransforms, NO_PALETTES, type DrawableParts, type DrawablePalettes, type DrawableTransforms } from "./DrawableParts";
import type { Handles } from "./Handles";
import type { MeshWriter } from "./MeshWriter";

export type { DrawableParts, DrawablePalettes, DrawableTransforms } from "./DrawableParts";

/** See the file's header. */
export class DrawableWriter {
  private readonly transforms: DrawableTransforms;
  private readonly palettes: DrawablePalettes;

  constructor(
    private readonly memory: CoreMemory,
    private readonly meshes: MeshWriter,
    private readonly handles: Handles,
    parts: DrawableParts,
  ) {
    void this.memory;
    this.transforms = parts.transforms ?? new MatrixTransforms(meshes);
    this.palettes = parts.palettes ?? NO_PALETTES;
  }

  /**
   * A new drawable row for a renderer mesh owned by entity `owner`, its owner written: its handle, or 0 when the table
   * is full (the core counts it; warned once). After `frame_begin`. The row is live in the core once its flags say so.
   */
  create(owner: number): number {
    const handle = this.handles.alloc(DRAWABLE.id);
    if (handle !== 0) this.meshes.setOwner(handle, owner);
    return handle;
  }

  /**
   * Gives the row back; the core frees it at the next `plan` (a write to it before then is harmless). A stale handle is
   * counted and not given back; the null handle does nothing.
   */
  release(handle: number): void {
    if (handle === 0 || this.meshes.rowOf(handle) === 0) return;
    this.handles.free(DRAWABLE.id, handle);
  }

  /**
   * Group `TRANSFORM`: the drawable's transform this frame, through B12's part (`DrawableTransforms`; by default the
   * matrix as given): `world` is 16 numbers from `from`, column-major, left-handed, relative to the render origin, of
   * entity `entity`.
   */
  setTransform(handle: number, entity: number, world: ArrayLike<number>, from = 0): void {
    this.transforms.write(handle, entity, world, from);
  }

  /**
   * The drawable's palette, through B8's part (`DrawablePalettes`; by default nothing): drawable `handle` of entity
   * `owner` draws a model mesh with skin data (`skinned`), or stopped drawing one.
   */
  setPalette(handle: number, owner: number, skinned = true): void {
    this.palettes.write(handle, owner, skinned);
  }

  /**
   * Group `FLAGS`: bits of `DRAWABLE_FLAGS`, the layers, the visibility slot (`NO_VIS_SLOT`: none), the order among a
   * batch's instances, the sorting offset in metres, the render layer.
   */
  setFlags(handle: number, flags: number, layerMask: number, visSlot: number, sortId: number, sortOffset: number, renderLayer: number): void {
    this.meshes.setFlags(handle, flags, layerMask, visSlot, sortId, sortOffset, renderLayer);
  }

  /**
   * Group `FLAGS` (layout revision 7): the drawable's occlusion role, one of `OCCLUSION_ROLE_*` (the renderer's
   * `occlusion`), and the occluder it occludes with (an id `occlusion_occluder` declared; 0: none). Its
   * `BOUNDS_PENDING` bit is one of {@link setFlags}' flags.
   */
  setOcclusion(handle: number, role: number, occluder: number): void {
    this.meshes.setOcclusion(handle, role, occluder);
  }

  /**
   * Group `MESH`: the batch row drawn and the batch row cast at each of `DRAWABLE_LEVELS` levels (0: nothing), and the
   * mesh's handle at level 0 (its generation included).
   */
  setLevels(handle: number, levels: ArrayLike<number>, casters: ArrayLike<number>, mesh: number): void {
    this.meshes.setLevels(handle, levels, casters, mesh);
  }

  /** Group `MATERIAL`: the first of the drawable's `count` material rows (one a submesh slot, rows one after another). */
  setMaterials(handle: number, firstRow: number, count: number): void {
    this.meshes.setMaterials(handle, firstRow, count);
  }

  /**
   * Group `PARAMS`: per-instance vector `index` (0 lightmap scale and offset, 1 tint, 2 fade, 3 user data) as x, y, z,
   * w; the other three are left as they are.
   */
  setParams(handle: number, index: 0 | 1 | 2 | 3, x: number, y: number, z: number, w: number): void {
    this.meshes.setParam(handle, index, x, y, z, w);
  }

  /** Group `IDENTITY`: the entity picking returns. */
  setOwner(handle: number, owner: number): void {
    this.meshes.setOwner(handle, owner);
  }
}
