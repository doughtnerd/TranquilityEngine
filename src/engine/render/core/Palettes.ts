/**
 * The skin palette arena (ADR 0827; `api-and-models.md` sections 3.3 and 11.4, task B8; layout revision 7's
 * `Capacities.palette_joints` and `skin_palette_ptr`, `docs/plans/2026-12-render-core-stages-rev7.md` §1.6 and §2):
 * declared by the seam's refresh before wave 4 (T4r), **built by task B8**. It is also the writer's `DrawablePalettes`
 * part (`DrawableParts.ts`), which the host makes and hands to `DrawableWriter`, so B8 fills this file and edits
 * neither the writer nor the host.
 *
 * **The arena.** The core holds one block of joints, `palette_joints × 12` f32 (a joint is a row-major 3 × 4 matrix,
 * as `SkinHost.writePalette` takes it), at `skin_palette_ptr()`. The host writes `Capacities.palette_joints` each
 * frame from {@link Palettes.joints} (0 until B8: no arena, as today). A palette is a run of joints in it
 * ({@link Palettes.allocate}); its offset, in joints, is what a skinned drawable's `skin_palette` column holds
 * (`MeshWriter.setSkin`). {@link Palettes.writePalette} copies a palette in once a frame (ruling R13: a copy from the
 * animation module's memory, measured; a link only if the copy is over 0.1 ms p50).
 *
 * **Until B8.** {@link Palettes.write}, the part the writer calls, writes nothing (a skinned model mesh is drawn in its
 * bind pose, as today: `DrawableParts.ts`'s `NO_PALETTES`), and {@link Palettes.joints} is 0; the arena's methods
 * throw naming the task, and nothing calls them before.
 *
 * **The memory rule.** The arena's address moves when `frame_begin` grows it: B8 re-reads `skin_palette_ptr()` when the
 * memory's epoch changed (`CoreMemory.epoch`), never keeping a view across a call on the may-grow list.
 *
 * Per frame it allocates nothing.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import type { CoreMemory } from "./CoreMemory";
import type { DrawablePalettes } from "./DrawableParts";
import type { MeshWriter } from "./MeshWriter";

/** Floats a joint takes in the arena: a row-major 3 × 4 matrix. */
export const PALETTE_JOINT_FLOATS = 12;

/** See the file's header. */
export class Palettes implements DrawablePalettes {
  constructor(
    private readonly memory: CoreMemory,
    private readonly meshes: MeshWriter,
  ) {}

  /**
   * Joints the arena must hold this frame (the largest run of live palettes laid out): what the host writes in
   * `Capacities.palette_joints` before `frame_begin`. 0 until B8: no arena.
   */
  get joints(): number {
    return 0;
  }

  /**
   * The writer's part (`DrawablePalettes.write`): drawable `handle` of entity `owner` draws a model mesh with skin data
   * (`skinned`), or stopped drawing one. Until B8: nothing written, as today.
   */
  write(handle: number, owner: number, skinned: boolean): void {
    void handle;
    void owner;
    void skinned;
    void this.meshes;
  }

  /**
   * A palette of `joints` joints in the arena: its offset in joints (what a drawable's `skin_palette` names), or -1
   * when the arena cannot hold it this frame (the next `frame_begin` grows it to {@link joints}).
   *
   * Not built: throws until task B8 fills it.
   */
  allocate(joints: number): number {
    void joints;
    void this.memory;
    return notBuilt();
  }

  /**
   * Gives back the palette at `offset` (as {@link allocate} returned it). Its joints are reused from the next frame.
   *
   * Not built: throws until task B8 fills it.
   */
  free(offset: number): void {
    void offset;
    notBuilt();
  }

  /**
   * Copies `count` joints, {@link PALETTE_JOINT_FLOATS} floats each from `matrices` at `from` (row-major 3 × 4; may be a
   * view of the animation module's memory, read only during the call), into the palette at `offset`. A0: grows nothing.
   *
   * Not built: throws until task B8 fills it.
   */
  writePalette(offset: number, matrices: ArrayLike<number>, from: number, count: number): void {
    void offset;
    void matrices;
    void from;
    void count;
    notBuilt();
  }
}

function notBuilt(): never {
  throw new Error("The render core's skin palette arena (palette_joints, skin_palette_ptr) is not built until B8 (api-and-models.md section 11.4).");
}
