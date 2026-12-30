/**
 * @internal The core's visibility answer on the core frame's path (ADR 0834; task F3, `core-frame.md` §5.4: "the
 * readers of Babylon's `hidden` answer ... reading the core's"): what the scripts' questions about visibility
 * (`LODGroup.visibility`, and the readers that ask whether a renderer was drawn) read for a World on the core frame.
 *
 * **Beside the visibility service** (`visibility/service.ts`, which a World with an `LODGroup` has on this path too):
 * while this answer is there the service selects nothing of itself. It selects each frame before the first planned
 * frame, and again from when the World is let go or the core started again until the next one. Through a lost device
 * alone the answer stays, the last planned frame's, until the replacement's first frame. The service still selects when
 * something reads it: a group with no `MeshRenderer` in a group row (null here: one still loading, or of skinned
 * meshes alone, whose rows are `skinDrawer.ts`'s), the Inspector's occlusion role, and an Animator whose `lodMetric`
 * is "lodGroup", which wants this frame's level before the core has planned it.
 *
 * **What the answer is.** After `plan`, the cull has set bit `v` of a drawable row's `vis_mask` (a core-written column
 * of the drawable table) for each view row `v` whose frustum holds its box (`render-core/src/cull/mod.rs`, which
 * leaves the `VISIBLE` flag and the layers to the batch stage). A row is drawn in view `v` when that bit is set, its
 * flags have `VISIBLE` and its layer mask meets the view's (`ViewParams.layer_mask`, the camera's culling mask, which
 * `viewRows.ts` writes), as the batch stage lists it. This module answers that for a renderer's rows in the frame's
 * main view (the planned row with `VIEW_FLAGS.MAIN`, the renderer's main camera, `canvasCameras()[0]`), or in a view
 * row the caller names.
 *
 * **A group** (layout revision 9): the LOD stage answers each group row in the frame's main view into the LOD group
 * table's core columns `level` (255: LOD-culled) and `hidden` (1 off screen, 2 occluded, written by the occlusion
 * stage), as the visibility service's `levelOf` and `visibilityOf` answer (`visibility/service.ts`). A group's
 * row is its members' drawables' `lod_group`. {@link CoreVisibility.groupLevel} reads `level`;
 * {@link CoreVisibility.groupVisibility} reads `hidden` and `level` first ("occluded", "offScreen", "lodCulled"), then
 * the cull's answer for its members ("drawn" or "offScreen"). On a frame with no main view the stage writes level 0
 * and hidden 0 into every group row (`lod/mod.rs`, `answer_groups`), not the last frame's values: level 0, and the
 * cull's answer. Row 0 (no group) is 0 and 0 on every frame.
 *
 * **Where callers find it.** {@link coreVisibility}`(world)`: the answer of the core frame drawing that World, or null
 * (no core frame draws it, or it has planned no frame yet). `worldRows.ts` binds it when it takes a World and unbinds
 * it when it lets the World go. Scripts reach it through the port `visibility/coreAnswer.ts` (`LODGroup.currentLevel`
 * and `visibility`), which this module fills the first time it binds a World, so the scripts' module never imports the
 * core frame.
 *
 * Reads only, on demand: nothing a frame but {@link VisibilityAnswer.apply}'s look for the main row.
 */
import type { World } from "../../../core/World";
import type { LODGroup, MeshRenderer } from "../../meshRenderer";
import { registerCoreVisibility } from "../../visibility/coreAnswer";
import type { LodVisibility } from "../../visibility/types";
import { DRAWABLE, DRAWABLE_FLAGS, HIDDEN_OCCLUDED, HIDDEN_OFF_SCREEN, LEVEL_CULLED, LOD_GROUP, VIEW, VIEW_FLAGS, VIEW_PARAMS } from "../abi";
import type { CoreHost } from "../CoreHost";

/** What the core frame answers about a World's visibility (see the file's header). */
export interface CoreVisibility {
  /**
   * Whether any row of `renderer` is drawn in view row `viewRow` of the last planned frame (by default the main view):
   * kept by the cull, visible, on one of the view's layers. Null when it has no rows, or that view was not planned.
   */
  rendererVisible(renderer: MeshRenderer, viewRow?: number): boolean | null;
  /**
   * Why `group` is or isn't drawn in the main view: "occluded", "offScreen" or "lodCulled" as the LOD stage answered its
   * row, else "drawn" when some member was kept by the cull, else "offScreen"; null when it has no members with rows.
   */
  groupVisibility(group: LODGroup): LodVisibility | null;
  /**
   * The level `group` draws in the main view, as the LOD stage answered its row: -1 when LOD-culled; null when it has
   * no member with a row in a group row (a group the core frame does not select for).
   */
  groupLevel(group: LODGroup): number | null;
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
    registerCoreVisibility(coreVisibility); // scripts' `LODGroup` reads ask the core from now on (`visibility/coreAnswer.ts`)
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
    const row = this.groupRow(members);
    if (row > 0) {
      const t = this.host.table(LOD_GROUP), hidden = t.hidden[row]!;
      if (hidden === HIDDEN_OCCLUDED) return "occluded";
      if (hidden === HIDDEN_OFF_SCREEN) return "offScreen";
      if (t.level[row] === LEVEL_CULLED) return "lodCulled";
    }
    let answered = false;
    for (let i = 0; i < members.length; i++) {
      const visible = this.rendererVisible(members[i]!.member as MeshRenderer);
      if (visible === true) return "drawn";
      if (visible === false) answered = true;
    }
    return answered ? "offScreen" : null;
  }

  groupLevel(group: LODGroup): number | null {
    if (!this.ready) return null;
    const members = this.rows.membersOf(group);
    if (members === null) return null;
    const row = this.groupRow(members);
    if (row <= 0) return null;
    const level = this.host.table(LOD_GROUP).level[row]!;
    return level === LEVEL_CULLED ? -1 : level;
  }

  /** The LOD group table's row `members` name: the first member drawable's `lod_group` that is not 0, else 0. */
  private groupRow(members: readonly { readonly member: object }[]): number {
    const host = this.host, d = host.table(DRAWABLE);
    for (let i = 0; i < members.length; i++) {
      const handles = this.rows.handlesOf(members[i]!.member as MeshRenderer);
      if (handles === null) continue;
      for (let h = 0; h < handles.length; h++) {
        const row = host.meshes.rowOf(handles[h]!);
        const group = row === 0 ? 0 : d.lodGroup[row]!;
        if (group !== 0) return group;
      }
    }
    return 0;
  }
}
