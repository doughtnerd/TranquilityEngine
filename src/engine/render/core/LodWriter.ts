/**
 * The LOD writer (ADR 0827; layout revision 7's table 19; task B23): the page's side of the core's LOD group table and
 * of the LOD stage that selects from it (`render_core::lod`, task B4), which equals the visibility service's selection
 * (`visibility/select.ts`) operation for operation.
 *
 * **Rows.** A group's row is made with {@link LodWriter.alloc} (after {@link LodWriter.reserve}: the table has no row
 * until asked for, seam T13), written with {@link LodWriter.write} from a {@link LodGroupRow} the caller fills (the
 * selection's input for one group, as the visibility service holds it), and given back with {@link LodWriter.free}. A
 * write marks the row in the table's log (`MeshWriter.markWritten`), so the core reads only the rows written this frame;
 * a writer that writes only what changed costs nothing for a still group. `LIVE` is the writer's to set. A drawable
 * names its group by the group's **row** (`Drawable.lod_group`; the handle's index, `HANDLE_INDEX_MASK`), 0 for none:
 * a drawable with no group draws level 0, never culled, never fading, as the selection's group of one.
 *
 * **The stage.** The core selects only while a feed asks for `LOD_SELECT` ({@link LodWriter.request}, in its `prepare`;
 * only while `extraction` is on, `CoreHost.requestStages`). It reads the views' inputs from the view table (`key_hash`,
 * `ORTHOGRAPHIC`, `TRANSIENT`, `CASTERS`) and the views' parameters (table 20: the eye, the field of view or the
 * orthographic half height, the level offset, the view it follows, the scene view's preview), which the view rows'
 * writer writes; the quality tier's fields and the clock from the frame's settings ({@link LodWriter.frame}).
 *
 * Allocates nothing per frame. Internal to the render core: never part of the public API. Imports nothing of the
 * renderer.
 */
import { FRAME_FLAGS, LOD_GROUP, LOD_GROUP_FLAGS, TABLE_LOD_GROUP, TIER_FLAGS } from "./abi";
import type { CoreHost, FrameInputs } from "./CoreHost";

/** The most levels a group has (the table's `heights` lanes, `MAX_LOD_LEVELS`). */
export const LOD_GROUP_LEVELS = 8;

/**
 * One group's row as the writer writes it: fill it and pass it to {@link LodWriter.write}. The sphere is in the render's
 * space (origin-relative metres, the space the view rows' eyes are in).
 */
export interface LodGroupRow {
  /** World bounding sphere: centre and radius. */
  x: number;
  y: number;
  z: number;
  radius: number;
  /** The world size a level's height is taken of. */
  size: number;
  /** The transition heights, descending; `heights[count..]` is not read. */
  readonly heights: Float32Array;
  /** Levels, 1 to {@link LOD_GROUP_LEVELS}. */
  count: number;
  /** -1 chooses; `n >= 0` always draws level `n` (at most 254). */
  forceLevel: number;
  /** Seconds a level change crossfades over; 0 snaps. */
  fadeDuration: number;
  /** The ECS entity of the group's node (the editor's). */
  owner: number;
}

/** A row to fill: one level that is always drawn. */
export function lodGroupRow(): LodGroupRow {
  return { x: 0, y: 0, z: 0, radius: 0, size: 0, heights: new Float32Array(LOD_GROUP_LEVELS), count: 1, forceLevel: -1, fadeDuration: 0, owner: 0 };
}

/**
 * The quality tier's fields the LOD stage reads (`FrameSettings` revision 7), as the frame's settings carry them to
 * `frame_begin`. Until `FrameInputs` declares them they are set on the settings object as these names.
 */
export interface LodFrameInputs {
  /** The tier's `lodBias` (1: none; 0 is read as 1). */
  lodBias: number;
  /** The tier's `lodFirstLevel`. */
  lodFirstLevel: number;
  /** The tier's `shadowDistance`, metres: how far groups LOD culls keep casting at their coarsest level. */
  shadowDistance: number;
  /** Bits of `TIER_FLAGS`; the LOD stage reads `LOD_CROSSFADE`. Several feeds' bits add up. */
  tierFlags: number;
}

/** The tier's fields {@link LodWriter.frame} reads (a `QualityTier` is one). */
export interface LodTier {
  readonly lodBias: number;
  readonly lodFirstLevel: number;
  readonly shadowDistance: number;
  readonly lodCrossfade?: boolean;
}

/** See the file's header. */
export class LodWriter {
  /** Rows reserved so far: the table is asked for again only when more are wanted. */
  private reserved = 0;

  /** Asks the host for the `LOD_SELECT` stage this frame (a feed's `prepare`; only while `extraction` is on). */
  request(host: CoreHost): void {
    host.requestStages(FRAME_FLAGS.LOD_SELECT);
  }

  /**
   * The frame's LOD inputs into `settings` (a feed's `prepare`, before `frame_begin`): the tier's fields. The clock the
   * selection's crossfades advance on is `settings.fadeTime` (`FrameSettings.fade_time`, layout revision 14; K68),
   * which the caller has set: the frame's clock gave it (`FrameClock.fade`), or it is unset and the host writes
   * `settings.time` (the core equals the visibility service only on the service's own clock,
   * `VisibilityService.clock`). Only the LOD stage reads it. Not a parameter on purpose: a fraction handed across a
   * call that is not inlined is a heap number a frame.
   */
  frame(settings: FrameInputs, tier: LodTier): void {
    const s = settings as FrameInputs & LodFrameInputs;
    s.lodBias = tier.lodBias;
    s.lodFirstLevel = tier.lodFirstLevel;
    s.shadowDistance = tier.shadowDistance;
    // Its own bit, the others' kept.
    s.tierFlags = ((s.tierFlags ?? 0) & ~TIER_FLAGS.LOD_CROSSFADE) | (tier.lodCrossfade ? TIER_FLAGS.LOD_CROSSFADE : 0);
  }

  /**
   * Has the group table hold `groups` rows (a feed's `prepare`, before the first {@link alloc}). Asks the host only when
   * more are wanted than were asked; false when the host refused (the next frame asks again).
   */
  reserve(host: CoreHost, groups: number): boolean {
    if (groups <= this.reserved) return true;
    if (!host.reserve(TABLE_LOD_GROUP, groups - this.reserved)) return false;
    this.reserved = groups;
    return true;
  }

  /** A new group row's handle, 0 when the table has no row for it this frame (reserve, and ask the next frame). */
  alloc(host: CoreHost): number {
    return host.alloc(TABLE_LOD_GROUP);
  }

  /** Gives back the row `handle` names (the core forgets the group's hysteresis and fades; the row comes back two frames later). */
  free(host: CoreHost, handle: number): void {
    if (handle !== 0) host.free(TABLE_LOD_GROUP, handle);
  }

  /** The host is gone: its rows with it. The next host is asked for its table afresh. */
  detach(): void {
    this.reserved = 0;
  }

  /**
   * Writes `group` into the row `handle` names and logs it, between a `plan` and the next `plan` (the write window).
   * Returns the row (what a drawable's `lod_group` names), 0 for the null handle or a stale one (counted by the host,
   * nothing written).
   */
  write(host: CoreHost, handle: number, group: LodGroupRow): number {
    const row = host.meshes.markWritten(LOD_GROUP, handle);
    if (row === 0) return 0;
    const t = host.table(LOD_GROUP);
    t.flags[row] = LOD_GROUP_FLAGS.LIVE;
    const s = row * 4;
    t.sphere[s] = group.x;
    t.sphere[s + 1] = group.y;
    t.sphere[s + 2] = group.z;
    t.sphere[s + 3] = group.radius;
    t.size[row] = group.size;
    t.heights.set(group.heights.length === LOD_GROUP_LEVELS ? group.heights : group.heights.subarray(0, LOD_GROUP_LEVELS), row * LOD_GROUP_LEVELS);
    t.count[row] = Math.min(Math.max(group.count, 1), LOD_GROUP_LEVELS);
    t.forceLevel[row] = group.forceLevel < 0 ? -1 : Math.min(group.forceLevel, 254);
    t.fadeDuration[row] = group.fadeDuration;
    t.owner[row] = group.owner >>> 0;
    return row;
  }
}
