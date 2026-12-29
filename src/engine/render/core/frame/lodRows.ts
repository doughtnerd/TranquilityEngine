/**
 * @internal The World's `LODGroup`s as rows of the core's LOD group table on the core frame's path (ADR 0834; task F3,
 * `docs/design/0827-render-core/core-frame.md` §5.4): without Babylon and without the visibility service
 * (`render/visibility/service.ts`, which Babylon's frame drives): from the World's components through the
 * renderer-neutral membership (`render/visibility/membership.ts`'s `VisibilityMembership`), written with the core's
 * `LodWriter`.
 *
 * **Rows.** A group index that holds an `LODGroup` has a row in the core's table while it does; an index handed to
 * another group (or freed) gives its row back and takes a new one, so the core forgets the old group's hysteresis and
 * fades. A member outside any group is a group of one in the membership and has no row: its drawables name group 0,
 * which draws level 0, never culled. A row is written only when the group's selection input differs from what it was
 * last written with (compared as the f32 the row holds), which a still group never does.
 *
 * **Cost.** A World with no `LODGroup` costs one length check a frame: the membership is gathered only while the World
 * holds a group, or held one at the last sync (so the rows are given back when the last group goes). A frame with
 * groups that do not change allocates nothing and looks nothing up in a map: the per-index arrays grow only when the
 * indices in use do. Rows the table had no room for are asked for again the next frame.
 *
 * Owned by `worldRows.ts`, which calls it from its row writer's steps; never registered on its own.
 */
import type { World } from "../../../core/World";
import { Graphics } from "../../Graphics";
import { LODGroup, type MeshRenderer } from "../../meshRenderer";
import { VisibilityMembership, type MemberEntry } from "../../visibility/membership";
import type { LodMember } from "../../visibility/types";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import { LOD_GROUP_LEVELS, LodWriter, lodGroupRow, type LodGroupRow } from "../LodWriter";
import { HANDLE_INDEX_MASK } from "../MeshWriter";

/** Numbers of a group's row kept to tell a change: sphere (4), size, heights (8), count, forced level, fade duration. */
const GROUP_VALUES = 16;

/** See the file's header. One per core host and World. */
export class LodRows {
  private readonly writer = new LodWriter();
  private world: World | null = null;
  private membership: VisibilityMembership | null = null;
  /** The World held an `LODGroup` at the last sync, and how often the membership had been rebuilt after it. */
  private held = false;
  private rebuilds = 0;
  /** Some index's row must be reconciled with its group (a rebuild, or an index reset), or a group waits for a row. */
  private stale = false;
  private versionNow = 0;
  /** `Graphics.tier.lodCrossfade` at the last write. */
  private crossfade = Graphics.tier.lodCrossfade;
  /** By group index: the row's handle (0: none), the `LODGroup` it is for, its node, and what the row was last written with. */
  private handles = new Uint32Array(16);
  private owners: (LODGroup | null)[] = [];
  private entities = new Int32Array(16);
  private values = new Float32Array(16 * GROUP_VALUES);
  private written = new Uint8Array(16);
  /** Indices with a row or an `LODGroup` at the last reconcile. */
  private indices = 0;
  private readonly row: LodGroupRow = lodGroupRow();

  constructor(private readonly host: CoreHost) {}

  /**
   * A changing number: it moves whenever {@link groupRowOf} or {@link crossfades} may answer otherwise for some renderer
   * (a renderer joined or left a group, a group's row was made, freed or made again, a group's `fade` or duration
   * started or stopped its crossfade, the tier's crossfade switch moved). The mesh rows compare it each frame and rewrite their
   * drawables' `lod_group` only when it moved.
   */
  get version(): number {
    return this.versionNow;
  }

  /** The frame's step 8: brings membership and the groups' selection input up to date for `world`. */
  sync(world: World): void {
    if (world !== this.world) {
      if (this.world !== null) this.release();
      this.world = world;
    }
    const has = world._componentsOfType(LODGroup).length > 0;
    if (!has && !this.held) return;
    const membership = this.membership ?? this.join(world);
    membership.gather();
    this.held = has;
    if (membership.rebuilds !== this.rebuilds) {
      this.rebuilds = membership.rebuilds;
      this.versionNow++; // renderers may have changed groups
      this.stale = true;
    }
    if (this.stale) this.reconcile(membership);
  }

  /** Before `frame_begin`: the group table's rows reserved and counted, and the LOD stage asked for with the tier's fields. */
  prepare(capacities: FrameCapacities, settings: FrameInputs): void {
    const membership = this.membership;
    if (membership === null) return;
    const groups = membership.groupIndices;
    if (groups === 0) return;
    capacities.lodGroups = Math.max(capacities.lodGroups ?? 0, groups);
    this.writer.reserve(this.host, groups);
    this.writer.request(this.host);
    this.writer.frame(settings, Graphics.tier); // (`settings.fadeTime` is the surface's fade clock already)
  }

  /** Between `frame_begin` and `plan`: rows made for groups that have none, and each row whose input changed written. */
  write(): void {
    const membership = this.membership, host = this.host;
    if (membership === null) return;
    const n = this.indices;
    // The tier's crossfade switch changes `crossfades` for every group's members.
    const crossfade = Graphics.tier.lodCrossfade;
    if (crossfade !== this.crossfade) {
      this.crossfade = crossfade;
      this.versionNow++;
    }
    if (this.stale) {
      let missing = 0;
      for (let g = 0; g < n; g++) {
        if (this.owners[g] === null || this.owners[g] === undefined || this.handles[g] !== 0) continue;
        const handle = this.writer.alloc(host);
        this.handles[g] = handle;
        if (handle === 0) missing++;
        else this.versionNow++;
      }
      this.stale = missing > 0;
    }
    const { sphere, size, heights, heightStart, heightCount, forceLevel, fadeDuration } = membership.input;
    const row = this.row, values = this.values;
    for (let g = 0; g < n; g++) {
      const handle = this.handles[g]!;
      if (handle === 0) continue;
      const at = g * GROUP_VALUES, s = g * 4, h = heightStart[g]!;
      const count = Math.min(heightCount[g]!, LOD_GROUP_LEVELS);
      const entity = membership.entryAt(g)?.entity ?? -1;
      let same = this.written[g] === 1 && this.entities[g] === entity;
      // The numbers the row is written with, compared as the f32 the row holds.
      same = same && values[at] === sphere[s] && values[at + 1] === sphere[s + 1] && values[at + 2] === sphere[s + 2] && values[at + 3] === sphere[s + 3];
      same = same && values[at + 4] === size[g] && values[at + 13] === count && values[at + 14] === forceLevel[g] && values[at + 15] === (fadeDuration[g] ?? 0);
      for (let k = 0; k < count && same; k++) same = values[at + 5 + k] === heights[h + k];
      if (same) continue;
      // A group that starts or stops crossfading (its `fade` or duration changed alone) changes what `crossfades`
      // answers for its members: the mesh rows re-ask, so their drawables' FADE flag and fade twins follow at once.
      if (this.written[g] === 1 && this.entities[g] === entity && values[at + 15]! > 0 !== (fadeDuration[g] ?? 0) > 0) this.versionNow++;
      row.x = values[at] = sphere[s]!;
      row.y = values[at + 1] = sphere[s + 1]!;
      row.z = values[at + 2] = sphere[s + 2]!;
      row.radius = values[at + 3] = sphere[s + 3]!;
      row.size = values[at + 4] = size[g]!;
      row.heights.fill(0);
      for (let k = 0; k < count; k++) row.heights[k] = values[at + 5 + k] = heights[h + k]!;
      row.count = values[at + 13] = count;
      row.forceLevel = values[at + 14] = forceLevel[g]!;
      row.fadeDuration = values[at + 15] = fadeDuration[g] ?? 0;
      row.owner = entity < 0 ? 0 : entity;
      this.entities[g] = entity;
      this.written[g] = this.writer.write(host, handle, row) === 0 ? 0 : 1;
    }
  }

  /**
   * The row (`handle & HANDLE_INDEX_MASK`) of the `LODGroup` `member` belongs to, which its drawables' `lod_group`
   * names: 0 for none (outside any group, disabled, or not seen yet), -1 for a group that has no row yet. A member of
   * any registered kind (`visibility/lodMember.ts`): a MeshRenderer, a skinned mesh (`skinDrawer.ts` asks for its).
   */
  groupRowOf(member: LodMember): number {
    const group = this.membership?.memberOf(member)?.group;
    if (group === undefined || group === null || group.owner === null) return 0;
    const handle = group.index < this.indices ? this.handles[group.index]! : 0;
    return handle === 0 ? -1 : handle & HANDLE_INDEX_MASK;
  }

  /**
   * Whether `renderer`'s group crossfades its level changes now (task D24): its `LODGroup`'s `fade` is `"crossfade"`
   * with a duration, and the tier allows it (as the visibility service's `crossfades`). Its drawables then carry
   * `DRAWABLE_FLAGS.FADE` and its batches have fade twins.
   */
  crossfades(renderer: MeshRenderer): boolean {
    const group = this.membership?.memberOf(renderer)?.group;
    if (!group || group.owner === null || !Graphics.tier.lodCrossfade) return false;
    return (this.membership!.input.fadeDuration[group.index] ?? 0) > 0;
  }

  /** The members of `group` as the membership last gathered them, or null while it is not live (the visibility answer reads them). */
  membersOf(group: LODGroup): readonly MemberEntry[] | null {
    return this.membership?.groupOf(group)?.members ?? null;
  }

  /** The World is let go (`releaseWorld`): every row is given back to the host. */
  release(): void {
    for (let g = 0; g < this.indices; g++) this.writer.free(this.host, this.handles[g]!);
    this.clear();
    this.versionNow++;
  }

  /** The host is gone: every row went with it; nothing is given back. */
  forget(): void {
    this.clear();
    this.writer.detach();
    this.versionNow++;
  }

  /** All state dropped but the version: the next sync makes a new membership. */
  private clear(): void {
    this.world = null;
    this.membership = null;
    this.held = false;
    this.rebuilds = 0;
    this.stale = false;
    this.handles.fill(0);
    this.written.fill(0);
    this.owners.length = 0;
    this.indices = 0;
  }

  /** The membership handed `index` to a new group or freed it: its row goes back, and the next reconcile takes a new one. */
  /**
   * The World's membership, made once. Apart from `sync` on purpose: a closure written inside `sync` is made anew each
   * frame once the optimiser inlines that method, used or not.
   */
  private join(world: World): VisibilityMembership {
    return (this.membership = new VisibilityMembership(world, (index) => this.indexReset(index)));
  }

  private indexReset(index: number): void {
    if (index < this.indices && this.handles[index] !== 0) {
      this.writer.free(this.host, this.handles[index]!);
      this.handles[index] = 0;
      this.versionNow++;
    }
    if (index < this.written.length) this.written[index] = 0;
    if (index < this.owners.length) this.owners[index] = null;
    this.stale = true;
  }

  /** Brings the owners the rows are for up to the membership's groups: a changed owner gives its row back. */
  private reconcile(membership: VisibilityMembership): void {
    const n = membership.groupIndices;
    this.stale = false;
    if (this.handles.length < n) this.grow(n);
    const end = Math.max(n, this.indices);
    for (let g = 0; g < end; g++) {
      const owner = g < n ? (membership.entryAt(g)?.owner ?? null) : null;
      if (owner !== (this.owners[g] ?? null)) {
        if (this.handles[g] !== 0) {
          this.writer.free(this.host, this.handles[g]!);
          this.handles[g] = 0;
          this.versionNow++;
        }
        this.written[g] = 0;
        this.owners[g] = owner;
      }
      // A group without a row is made one in `write` (after the table is reserved), which clears `stale` when all have.
      if (owner !== null && this.handles[g] === 0) this.stale = true;
    }
    this.owners.length = n;
    this.indices = n;
  }

  private grow(n: number): void {
    const size = Math.max(n, this.handles.length * 2);
    const handles = new Uint32Array(size), entities = new Int32Array(size), values = new Float32Array(size * GROUP_VALUES), written = new Uint8Array(size);
    handles.set(this.handles);
    entities.set(this.entities);
    values.set(this.values);
    written.set(this.written);
    this.handles = handles;
    this.entities = entities;
    this.values = values;
    this.written = written;
  }
}
