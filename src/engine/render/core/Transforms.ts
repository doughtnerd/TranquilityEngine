/**
 * A drawable's transform columns from the ECS (ADR 0827, ADR 0786; `api-and-models.md` sections 3.3 and 11.4, task
 * B12 "ECS to columns: origin-relative f32, transform dirty"): declared by the seam's refresh before wave 4 (T4r),
 * **built by task B12**. It is the writer's `DrawableTransforms` part (`DrawableParts.ts`), which the host makes and
 * hands to `DrawableWriter`, so B12 fills this file and edits neither the writer nor the host.
 *
 * **What B12 builds here.** The render origin of the frame ({@link Transforms.setOrigin}) and the entity's transform in
 * doubles ({@link Transforms.writeWorld}): the origin is subtracted in doubles and the result rounded to `f32` once,
 * into the drawable's `world` column (group `TRANSFORM`, logged once a frame), so a large-world scene stays exact
 * (`core/renderOrigin.ts`'s `toRenderMatrix` is the maths). A move of the origin rewrites every live row's column.
 *
 * **Until B12.** {@link Transforms.write}, the part the writer calls, does what the proof does (the matrix as given,
 * already origin-relative: `DrawableParts.ts`'s `MatrixTransforms`), so a game draws as before; the two methods B12
 * adds throw naming the task, and nothing calls them before.
 *
 * Per call it allocates nothing.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import type { CoreMemory } from "./CoreMemory";
import type { DrawableTransforms } from "./DrawableParts";
import type { MeshWriter } from "./MeshWriter";

/** See the file's header. */
export class Transforms implements DrawableTransforms {
  constructor(
    private readonly memory: CoreMemory,
    private readonly meshes: MeshWriter,
  ) {}

  /**
   * The writer's part (`DrawableTransforms.write`): drawable `handle`'s transform this frame, `world` 16 numbers from
   * `from`, column-major, left-handed, relative to the frame's render origin, of entity `entity`. Until B12: the matrix
   * as given, as the proof writes it.
   */
  write(handle: number, entity: number, world: ArrayLike<number>, from: number): void {
    void entity;
    this.meshes.setWorld(handle, world, from);
  }

  /**
   * The frame's render origin in world space (x, y, z, doubles), before the frame's first transform write. When it
   * differs from the last, every live drawable's `world` is written again relative to it (ADR 0786's rebase).
   *
   * Not built: throws until task B12 fills it.
   */
  setOrigin(origin: ArrayLike<number>): void {
    void origin;
    void this.memory;
    notBuilt();
  }

  /**
   * Drawable `handle`'s transform from its entity's world matrix in doubles (`LocalToWorld`: 16 numbers from `from`,
   * column-major, world space, not origin-relative): the origin is subtracted in doubles and the matrix written as
   * `f32` into `world` (group `TRANSFORM`). A stale or null handle writes nothing, as every writer's.
   *
   * Not built: throws until task B12 fills it.
   */
  writeWorld(handle: number, localToWorld: Float64Array, from: number): void {
    void handle;
    void localToWorld;
    void from;
    notBuilt();
  }
}

function notBuilt(): never {
  throw new Error("The render core's transform columns from the ECS (origin-relative f32) are not built until B12 (api-and-models.md section 11.4).");
}
