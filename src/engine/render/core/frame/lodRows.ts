/**
 * @internal The World's `LODGroup`s as rows of the core's LOD group table on the core frame's path (ADR 0834; task F3,
 * `docs/design/0827-render-core/core-frame.md` §5.4): without Babylon and without the visibility service
 * (`render/visibility/service.ts`, which Babylon's frame drives): from the World's components through the
 * renderer-neutral membership (`render/visibility/membership.ts`'s `VisibilityMembership`), written with the core's
 * `LodWriter`.
 *
 * SKELETON (F3 lead): a leaf fills the bodies to the contract each member's comment states. See the brief.
 *
 * Owned by `worldRows.ts`, which calls it from its row writer's steps; never registered on its own.
 */
import type { World } from "../../../core/World";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import type { MeshRenderer } from "../../meshRenderer";

/** See the file's header. One per core host and World. */
export class LodRows {
  constructor(private readonly host: CoreHost) {
    void this.host;
  }

  /**
   * A changing number: it moves whenever {@link groupRowOf} may answer otherwise for some renderer (a renderer joined or
   * left a group, a group's row was made, freed or made again). The mesh rows compare it each frame and rewrite their
   * drawables' `lod_group` only when it moved.
   */
  get version(): number {
    return 0;
  }

  /** The frame's step 8: brings membership and the groups' selection input up to date for `world`. */
  sync(_world: World): void {}

  /** Before `frame_begin`: the group table's rows reserved and counted, and the LOD stage asked for with the tier's fields. */
  prepare(_capacities: FrameCapacities, _settings: FrameInputs): void {}

  /** Between `frame_begin` and `plan`: rows made for groups that have none, and each row whose input changed written. */
  write(): void {}

  /**
   * The row (`handle & HANDLE_INDEX_MASK`) of the `LODGroup` `renderer` belongs to, which its drawables' `lod_group`
   * names: 0 for none (outside any group, disabled, or not seen yet), -1 for a group that has no row yet.
   */
  groupRowOf(_renderer: MeshRenderer): number {
    return 0;
  }

  /** The World is let go (`releaseWorld`): every row is given back to the host. */
  release(): void {}

  /** The host is gone: every row went with it; nothing is given back. */
  forget(): void {}
}
