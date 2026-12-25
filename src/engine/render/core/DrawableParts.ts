/**
 * The two parts of a drawable's row that later tasks write (seam T5 of the stages' plan; ADR 0827,
 * `api-and-models.md` sections 3.3 and 11.4): the **transform columns** (task B12, `Transforms.ts`: the ECS's transform
 * as origin-relative `f32`, ADR 0786) and a skinned drawable's **palette columns** (task B8, `Palettes.ts`: the palette
 * copied from the animation module's memory, ruling R13). `DrawableWriter` is made with both ({@link DrawableParts});
 * where the host passes null it uses this file's defaults, which do what the proof does. The mesh feature's rows
 * (`render/babylon/coreMeshRows.ts`) call `DrawableWriter.setTransform` and `DrawableWriter.setPalette` and nothing
 * else for these columns, so B12 and B8 implement an interface here and edit neither the writer's callers nor the writer.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import type { MeshWriter } from "./MeshWriter";

/**
 * Task B12's part (`Transforms.ts`): writes a drawable's transform columns (group `TRANSFORM`: `world`; the core keeps
 * `prev_world` and derives the bounds). The default, {@link MatrixTransforms}, writes the matrix as given.
 */
export interface DrawableTransforms {
  /**
   * The transform of drawable `handle`, owned by ECS entity `entity`, this frame: `world` is 16 numbers from `from`,
   * column-major, left-handed, +Y up, +Z forward, relative to the frame's render origin (the mesh feature's matrix). An
   * implementation may read the entity's own transform instead. Called whenever the mesh feature noticed the entity
   * moved (or the render origin did), any time after a `plan`; allocates nothing.
   */
  write(handle: number, entity: number, world: ArrayLike<number>, from: number): void;
}

/**
 * Task B8's part (`Palettes.ts`): writes a skinned drawable's palette columns (`skin_palette`, the offset of its palette
 * in the core's palette arena, and `skin_mesh_instance`, through `MeshWriter.setSkin`; group `IDENTITY`). The default,
 * {@link NO_PALETTES}, writes nothing: a skinned model mesh a mesh renderer draws is drawn in its bind pose, as today.
 */
export interface DrawablePalettes {
  /**
   * Drawable `handle`, owned by ECS entity `owner`, draws a model mesh with skin data (`skinned`), or stopped drawing one
   * (`skinned` false: an implementation clears what it wrote). Called when the row is made or what it draws changed, and
   * never on a steady frame. An implementation finds the entity's skin instance in the animation runtime.
   */
  write(handle: number, owner: number, skinned: boolean): void;
}

/** The later tasks' parts the writer is made with; null: this file's default, until the task that fills one lands. */
export interface DrawableParts {
  /** Null: {@link MatrixTransforms}, the matrix as given (`MeshWriter.setWorld`), as the proof does. */
  readonly transforms: DrawableTransforms | null;
  /** Null: {@link NO_PALETTES}, no palette written, as today. */
  readonly palettes: DrawablePalettes | null;
}

/** The default transform columns: the mesh feature's matrix, as given, into `world`. */
export class MatrixTransforms implements DrawableTransforms {
  constructor(private readonly meshes: MeshWriter) {}

  write(handle: number, entity: number, world: ArrayLike<number>, from: number): void {
    void entity;
    this.meshes.setWorld(handle, world, from);
  }
}

/** The default palette columns: none written. */
export const NO_PALETTES: DrawablePalettes = {
  write(): void {},
};
