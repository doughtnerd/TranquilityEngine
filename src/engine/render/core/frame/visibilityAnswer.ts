/**
 * @internal The core's visibility answer on the core frame's path (ADR 0834; task F3, `core-frame.md` §5.4: "the
 * readers of Babylon's `hidden` answer ... reading the core's"): what the scripts' questions about visibility
 * (`LODGroup.visibility`, and the readers that ask whether a renderer was drawn) read for a World on the core frame,
 * where no visibility service runs.
 *
 * **What the answer is.** After `plan`, the cull has set bit `v` of a drawable row's `vis_mask` (a core-written column
 * of the drawable table) for each view row `v` whose frustum holds its box (`render-core/src/cull/mod.rs`, which
 * leaves the `VISIBLE` flag and the layers to the batch stage). A row is drawn in view `v` when that bit is set, its
 * flags have `VISIBLE` and its layer mask meets the view's (`ViewParams.layer_mask`, the camera's culling mask, which
 * `viewRows.ts` writes), as the batch stage lists it. This module answers that for a renderer's rows in the frame's
 * main view (the planned row with `VIEW_FLAGS.MAIN`, the renderer's main camera, `canvasCameras()[0]`), or in a view
 * row the caller names.
 *
 * **What it cannot answer yet.** The level a group draws (`LODGroup.currentLevel`) and "lodCulled": the core's LOD
 * stage keeps its levels in its own scratch (`render-core/src/lod/mod.rs`, "What it writes": the drawable table's
 * `level` column stays 0), which no export reads. So {@link CoreVisibility.groupVisibility} says "drawn" or
 * "offScreen" only, and a level reader has nothing here. Nor "occluded": the core frame's occlusion is a later task's.
 *
 * **Where callers find it.** {@link coreVisibility}`(world)`: the answer of the core frame drawing that World, or null
 * (no core frame draws it, or it has planned no frame yet). `worldRows.ts` binds it when it takes a World and unbinds
 * it when it lets the World go.
 *
 * Reads only, on demand: nothing a frame but {@link VisibilityAnswer.apply}'s look for the main row.
 */
import type { World } from "../../../core/World";
import type { LODGroup, MeshRenderer } from "../../meshRenderer";
import type { LodVisibility } from "../../visibility/types";
import { DRAWABLE, DRAWABLE_FLAGS, VIEW, VIEW_FLAGS, VIEW_PARAMS } from "../abi";
import type { CoreHost } from "../CoreHost";

/** What the core frame answers about a World's visibility (see the file's header). */
export interface CoreVisibility {
  /**
   * Whether any row of `renderer` is drawn in view row `viewRow` of the last planned frame (by default the main view):
   * kept by the cull, visible, on one of the view's layers. Null when it has no rows, or that view was not planned.
   */
  rendererVisible(renderer: MeshRenderer, viewRow?: number): boolean | null;
  /** "drawn" when some member of `group` was kept in the main view, else "offScreen"; null when it has no members with rows. */
  groupVisibility(group: LODGroup): LodVisibility | null;
}

/** Where an answer finds a renderer's rows and a group's members (`worldRows.ts`). */
export interface VisibilityRows {
  /** The drawable rows' handles of `renderer` (0 entries for none), or null for a renderer without rows. */
  handlesOf(renderer: MeshRenderer): readonly number[] | null;
  /** The members of `group` in the core frame's membership, or null. */
  membersOf(group: LODGroup): readonly { readonly member: object }[] | null;
}

const answers = new WeakMap<World, VisibilityAnswer>();

/** The answer of the core frame drawing `world`, or null (see the file's header). */
export function coreVisibility(world: World): CoreVisibility | null {
  const answer = answers.get(world);
  return answer !== undefined && answer.ready ? answer : null;
}

/** See the file's header. One per core host and World. */
export class VisibilityAnswer implements CoreVisibility {
  /** The main view's row in the last planned frame (-1: none), and how many rows that frame planned. */
  private main = -1;
  private views = 0;
  private world: World | null = null;

  constructor(
    private readonly host: CoreHost,
    private readonly rows: VisibilityRows,
  ) {}

  /** Whether a frame was planned since the World was bound. */
  get ready(): boolean {
    return this.world !== null && this.views > 0;
  }

  /** `world` asks this answer from now on (one World at a time: another bound before is let go). */
  bind(world: World): void {
    if (this.world === world) return;
    this.unbind();
    this.world = world;
    answers.set(world, this);
  }

  /** The World is let go: it has no answer until bound again. */
  unbind(): void {
    const world = this.world;
    if (world !== null && answers.get(world) === this) answers.delete(world);
    this.world = null;
    this.main = -1;
    this.views = 0;
  }

  /** After `plan`: the frame's `planned` view rows, and which of them is the main view. */
  apply(planned: number): void {
    this.views = planned;
    this.main = -1;
    if (planned === 0) return;
    const flags = this.host.table(VIEW).flags;
    for (let row = 0; row < planned && row < flags.length; row++) {
      if (flags[row]! & VIEW_FLAGS.MAIN) {
        this.main = row;
        break;
      }
    }
  }

  rendererVisible(renderer: MeshRenderer, viewRow = this.main): boolean | null {
    if (viewRow < 0 || viewRow >= this.views || viewRow >= 32) return null;
    const handles = this.rows.handlesOf(renderer);
    if (handles === null || handles.length === 0) return null;
    const host = this.host, d = host.table(DRAWABLE), bit = 1 << viewRow;
    const layers = host.table(VIEW_PARAMS).layerMask[viewRow] ?? 0;
    let any = false;
    for (let i = 0; i < handles.length; i++) {
      const row = host.meshes.rowOf(handles[i]!);
      if (row === 0) continue;
      any = true;
      if ((d.visMask[row]! & bit) !== 0 && (d.flags[row]! & DRAWABLE_FLAGS.VISIBLE) !== 0 && (d.layerMask[row]! & layers) !== 0) return true;
    }
    return any ? false : null;
  }

  groupVisibility(group: LODGroup): LodVisibility | null {
    const members = this.rows.membersOf(group);
    if (members === null) return null;
    let answered = false;
    for (let i = 0; i < members.length; i++) {
      const visible = this.rendererVisible(members[i]!.member as MeshRenderer);
      if (visible === true) return "drawn";
      if (visible === false) answered = true;
    }
    return answered ? "offScreen" : null;
  }
}
