/**
 * The writer of a mesh renderer's drawable row as column writes (ADR 0827; `api-and-models.md` sections 3.1 to 3.3,
 * the design's `DrawableWriter`, task table 11.4): **declared by seam T4, filled by task B2** (the mesh feature's
 * `Synced` logic as column writes; with `MeshWriter.ts`, `render/babylon/coreMeshRows.ts` and `render/babylon/meshes.ts`,
 * which do the proof's part of it today). Tasks B3 and B7 extend it after B2, in the same files (seam T5).
 *
 * **Two calls it leaves for later tasks,** so neither edits this writer's callers: a drawable's transform columns
 * ({@link DrawableTransforms}, task B12, `Transforms.ts` from the seam's refresh before wave 4: the ECS's transform as
 * origin-relative `f32`, ADR 0786) and a skinned drawable's palette ({@link DrawablePalettes}, task B8, `Palettes.ts`
 * likewise: the palette copied from the animation module's memory, ruling R13). The writer is made with both
 * ({@link DrawableParts}); until a task fills one, the host passes null and the writer does what the proof does.
 *
 * **A write** goes into the drawable table's columns in place, sets its group's bit in the row's `dirty` byte and logs
 * the row once a frame (section 3.1; `MeshWriter`'s rule). A handle is the core's (section 3.2): index in the low 22
 * bits, generation above; a write through a stale handle is skipped and counted, the null handle 0 skipped and not
 * counted. Rows are written in the write window (ruling R55: from the first write after a `plan` to the next `plan`)
 * and made after `frame_begin`.
 *
 * **Choices this seam made where the design is open** (B2 may add methods here; a changed signature is a report):
 *
 * - *Handles are plain numbers* (as `MeshWriter`'s), not `render/feature`'s branded `DrawableId`: `render/feature`
 *   imports from `render/core`, so the other way would close a cycle. The adapter's `DrawableHost` brands them.
 * - *The matrix a caller hands in* is the one the mesh feature keeps today: 16 numbers, column-major, left-handed, +Y up,
 *   +Z forward, **relative to the frame's render origin**. The entity comes with it, so B12 may read the ECS's own
 *   transform (world units, `f64`) instead and ignore the matrix, without a caller changing.
 * - *A skinned drawable is named by `skin`,* the animation runtime's number for its skinned mesh instance (B8 says
 *   which: its palette's place in the animation module's palette buffer); 0 is "not skinned", which clears the
 *   palette columns.
 *
 * **The memory rule.** As `MeshWriter`: views live in fields with the memory's epoch beside them and are taken again on
 * the first write after the epoch moves; nothing is kept across a call on the may-grow list unchecked.
 *
 * Per frame it allocates nothing.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import type { CoreMemory } from "./CoreMemory";
import type { Handles } from "./Handles";
import type { MeshWriter } from "./MeshWriter";

/**
 * Task B12's part (`Transforms.ts`): writes a drawable's transform columns (group `TRANSFORM`: `world`; the core keeps
 * `prev_world` and derives the bounds).
 */
export interface DrawableTransforms {
  /**
   * The transform of drawable `handle`, owned by ECS entity `entity`, this frame: `world` is 16 numbers from `from`,
   * column-major, left-handed, relative to the frame's render origin (the mesh feature's matrix). An implementation
   * may read the entity's own transform instead. Called in the write window; allocates nothing.
   */
  write(handle: number, entity: number, world: ArrayLike<number>, from: number): void;
}

/**
 * Task B8's part (`Palettes.ts`): writes a skinned drawable's palette columns (`skin_palette`, the offset of its
 * palette in the core's palette arena, and `skin_mesh_instance`; group `IDENTITY`), from the palette it copies from
 * the animation module's memory once a frame.
 */
export interface DrawablePalettes {
  /** Drawable `handle` is skinned by the animation runtime's instance `skin` (0: not skinned). In the write window. */
  write(handle: number, skin: number): void;
}

/** The later tasks' parts the writer is made with; null until the task that fills one lands. */
export interface DrawableParts {
  /** Null: the writer writes the matrix as given (`MeshWriter.setWorld`), as the proof does. */
  readonly transforms: DrawableTransforms | null;
  /** Null: no palette is written; a skinned drawable stays Babylon's to skin, as today. */
  readonly palettes: DrawablePalettes | null;
}

/** See the file's header. */
export class DrawableWriter {
  constructor(
    private readonly memory: CoreMemory,
    private readonly meshes: MeshWriter,
    private readonly handles: Handles,
    private readonly parts: DrawableParts,
  ) {}

  /**
   * A new drawable row for a renderer mesh owned by entity `owner`: its handle, or 0 when the table is full (counted,
   * warned once). After `frame_begin`. Not built: throws until task B2 fills it.
   */
  create(owner: number): number {
    void owner;
    void this.memory;
    void this.handles;
    return notBuilt();
  }

  /** Gives the row back; the core frees it at the next `plan`. Not built: throws until task B2 fills it. */
  release(handle: number): void {
    void handle;
    notBuilt();
  }

  /**
   * The drawable's transform this frame, through {@link DrawableParts.transforms} (or the matrix as given while that is
   * null). Not built: throws until task B2 fills it.
   */
  setTransform(handle: number, entity: number, world: ArrayLike<number>, from = 0): void {
    void handle;
    void entity;
    void world;
    void from;
    void this.meshes;
    notBuilt();
  }

  /**
   * The drawable's palette, through {@link DrawableParts.palettes} (nothing while that is null). Not built: throws
   * until task B2 fills it.
   */
  setPalette(handle: number, skin: number): void {
    void handle;
    void skin;
    void this.parts;
    notBuilt();
  }

  /**
   * Group `FLAGS`: bits of `DRAWABLE_FLAGS`, the layers, the visibility slot (`NO_VIS_SLOT`: none), the order among a
   * batch's instances, the sorting offset in metres, the render layer. Not built: throws until task B2 fills it.
   */
  setFlags(handle: number, flags: number, layerMask: number, visSlot: number, sortId: number, sortOffset: number, renderLayer: number): void {
    void handle;
    void flags;
    void layerMask;
    void visSlot;
    void sortId;
    void sortOffset;
    void renderLayer;
    notBuilt();
  }

  /**
   * Group `MESH`: the batch row drawn and the batch row cast at each of `DRAWABLE_LEVELS` levels (0: nothing), and the
   * mesh row at level 0. Not built: throws until task B2 fills it.
   */
  setLevels(handle: number, levels: ArrayLike<number>, casters: ArrayLike<number>, meshRow: number): void {
    void handle;
    void levels;
    void casters;
    void meshRow;
    notBuilt();
  }

  /**
   * Group `MATERIAL`: the first of the drawable's `count` material rows (one a submesh slot, rows one after another).
   * Not built: throws until task B2 fills it.
   */
  setMaterials(handle: number, firstRow: number, count: number): void {
    void handle;
    void firstRow;
    void count;
    notBuilt();
  }

  /**
   * Group `PARAMS`: per-instance vector `index` (0 lightmap scale and offset, 1 tint, 2 fade, 3 user data) as x, y, z,
   * w. Not built: throws until task B2 fills it.
   */
  setParams(handle: number, index: 0 | 1 | 2 | 3, x: number, y: number, z: number, w: number): void {
    void handle;
    void index;
    void x;
    void y;
    void z;
    void w;
    notBuilt();
  }

  /** Group `IDENTITY`: the entity picking returns. Not built: throws until task B2 fills it. */
  setOwner(handle: number, owner: number): void {
    void handle;
    void owner;
    notBuilt();
  }
}

function notBuilt(): never {
  throw new Error("The render core's drawable writer is not built until B2 (api-and-models.md section 3.3).");
}
