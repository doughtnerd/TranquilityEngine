/**
 * The visibility stage's view of a World (ADR 0542 §3, 0553): which members (a `MeshRenderer`, or a plugin's registered
 * member type) are live, their renderer slots, the `LODGroup` each belongs to, their bounds, and the selection input
 * built from them. Renderer-neutral and view-free: the service selects views over it, occlusion reads its members and
 * groups. Not public API.
 *
 * **Slots.** Every enabled member has a renderer slot, stable while it stays enabled; a disabled member's slot is
 * reused. A member outside any group is a group of one (`owner` null).
 *
 * **Groups.** A member belongs to the nearest `LODGroup` on its node or an ancestor (one on a component node counts for
 * the node it acts for); a disabled group stops the search, so its members draw as if ungrouped.
 *
 * **Once a frame** (`gather`): membership again only when the World's `structureVersion` moved, then bounds for what
 * moved or whose meshes changed, then each group's sphere, size, heights, forced level and fade duration.
 */
import type { Component } from "../../core/Component";
import type { World } from "../../core/World";
import { beginMeshLookups, endMeshLookups, type ModelMesh } from "../../scene/models";
import { LODGroup } from "../components";
import { RendererBounds, computeGroupBounds, newGroupBounds, type GroupBounds } from "./bounds";
import { lodMemberTypes } from "./lodMember";
import { automaticHeights, type MeshLevelErrors, type SelectionGroups } from "./select";
import type { LodMember } from "./types";
import { renderSpace } from "../renderOrigin";

/** The most levels a group has: heights past this are ignored. */
export const MAX_LOD_LEVELS = 8;

export type Member = Component & LodMember;

/** One live member. */
export interface MemberEntry {
  readonly member: Member;
  readonly slot: number;
  readonly bounds: RendererBounds;
  group: GroupEntry | null;
  seen: number;
  /** The node whose world matrix it draws at (its own, else the node it acts for), or -1 for none. */
  entity: number;
  /** That node's `tVersion` and the meshes its bounds were last brought up to date for (-1, undefined: never). */
  tv: number;
  meshes: readonly ModelMesh[] | null | undefined;
}

/** One group: an `LODGroup` and its members, or a lone member. */
export interface GroupEntry {
  /** Null for a member outside any group, drawn as a group of one. */
  readonly owner: LODGroup | null;
  readonly index: number;
  members: MemberEntry[];
  previous: MemberEntry[];
  readonly bounds: GroupBounds;
  /** The group node's world matrix the bounds were computed for, and that node's `tVersion` then (-1: never). */
  matrix: Float32Array | null;
  tv: number;
  /** Its `LODGroup`'s node (the one it acts for), -1 for a lone member; found at each membership rebuild. */
  entity: number;
  /** Its members' bounds, in member order (rebuilt when its members change, so moving groups allocate nothing). */
  memberBounds: RendererBounds[];
  /** The `LODGroup` settings its input row was last written from (NaN: never). */
  size: number;
  forceLevel: number;
  fade: string;
  fadeDuration: number;
  /** Its members changed at the last membership rebuild, and `fillInput` hasn't taken it in yet. */
  membersChanged: boolean;
  /** Whether its heights were last derived automatically (they are again when its members' meshes change). */
  automatic: boolean;
  seen: number;
}

/** The selection input, grown as groups are added (indexed by group index). */
export interface MembershipInput extends SelectionGroups {
  count: number;
  readonly fadeDuration: Float32Array;
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** @internal One World's members, groups and selection input. */
export class VisibilityMembership {
  private readonly members = new Map<Member, MemberEntry>();
  private readonly freeSlots: number[] = [];
  private slotCount = 0;
  private readonly groups = new Map<object, GroupEntry>();
  private readonly freeGroups: number[] = [];
  private groupCount = 0;
  private readonly entries: (GroupEntry | null)[] = [];
  /** The group each selection input row was last written for (null: a free index), by index; undefined: never written. */
  private readonly rows: (GroupEntry | null | undefined)[] = [];
  /** The live members and groups, as flat lists (rebuilt with membership). */
  private memberList: MemberEntry[] = [];
  private groupList: GroupEntry[] = [];
  /** The World's `structureVersion` membership was last rebuilt at (-1: never). */
  private structureSeen = -1;
  /** How often membership was rebuilt. */
  rebuilds = 0;
  private frame = 0;
  /** The render space's rebases the bounds were computed in. */
  private origin = 0;
  private data: MembershipInput = {
    count: 0,
    sphere: new Float32Array(0),
    size: new Float32Array(0),
    heights: new Float32Array(0),
    heightStart: new Uint32Array(0),
    heightCount: new Uint8Array(0),
    forceLevel: new Int16Array(0),
    fadeDuration: new Float32Array(0),
  };

  /**
   * @param world the World whose components it follows.
   * @param groupIndexReset called with a group index when it is handed to a new group or freed, so per-index state kept
   *   elsewhere (selection's hysteresis and fades) starts again.
   */
  constructor(
    private readonly world: World,
    private readonly groupIndexReset: (index: number) => void,
  ) {}

  /** Bring membership, bounds and the selection input up to date (once a frame). */
  gather(): void {
    const frame = ++this.frame;
    beginMeshLookups();
    try {
      if (this.world.structureVersion !== this.structureSeen) {
        this.structureSeen = this.world.structureVersion;
        this.rebuilds++;
        this.rebuild(frame);
      }
      this.fillInput();
    } finally {
      endMeshLookups();
    }
  }

  /** The selection input as of the last `gather`. */
  get input(): Readonly<MembershipInput> {
    return this.data;
  }

  /** How many slots results hold (the highest slot + 1). */
  get slots(): number {
    return this.slotCount;
  }

  /** How many group indices are in use (the highest index + 1). */
  get groupIndices(): number {
    return this.groupCount;
  }

  /** The live members, in no particular order. */
  get memberEntries(): readonly MemberEntry[] {
    return this.memberList;
  }

  /** The live groups, lone members' included. */
  get groupEntries(): readonly GroupEntry[] {
    return this.groupList;
  }

  /** A member's entry, or undefined while it has none (disabled, or not seen since it was enabled). */
  memberOf(member: LodMember): MemberEntry | undefined {
    return this.members.get(member as Member);
  }

  /** An `LODGroup`'s entry, or undefined while it isn't live. */
  groupOf(group: LODGroup): GroupEntry | undefined {
    return this.groups.get(group);
  }

  /** The group at an index, or null for a free one. */
  entryAt(index: number): GroupEntry | null {
    return this.entries[index] ?? null;
  }

  clear(): void {
    this.members.clear();
    this.groups.clear();
  }

  /** Find every enabled member and its group, dropping the ones gone. */
  private rebuild(frame: number): void {
    const world = this.world;
    // Owner entity → its LODGroup, or null for a disabled one (which stops the search).
    const owners = new Map<number, LODGroup | null>();
    for (const g of world._componentsOfType(LODGroup)) {
      // A component can outlive its node for a moment while the node is torn down (undoing a placement): skip both.
      if (g._destroyed || !g.owner.isValid) continue;
      const e = g.owner.entity;
      const active = g.isActiveAndEnabled;
      if (active && !owners.get(e)) owners.set(e, g);
      else if (!owners.has(e)) owners.set(e, null);
      if (active) this.groupEntry(g, frame).entity = g.owner.entity;
    }
    for (const type of lodMemberTypes()) {
      for (const c of world._componentsOfType(type)) {
        if (c._destroyed || !c.gameObject.isValid || !c.isActiveAndEnabled) continue;
        let m = this.members.get(c);
        if (!m) {
          const slot = this.freeSlots.pop() ?? this.slotCount++;
          this.members.set(c, (m = { member: c, slot, bounds: new RendererBounds(), group: null, seen: 0, entity: -1, tv: -1, meshes: undefined }));
        }
        m.seen = frame;
        const at = c.gameObject.transform ? c.gameObject : c.owner;
        const entity = at.transform ? at.entity : -1;
        if (entity !== m.entity) {
          m.entity = entity;
          m.tv = -1;
        }
        let owner: LODGroup | null = null;
        for (let e = c.gameObject.entity; e !== -1; e = world.parentOf[e]) {
          if (owners.has(e)) {
            owner = owners.get(e)!;
            break;
          }
        }
        const g = this.groupEntry(owner ?? c, frame);
        m.group = g;
        g.members.push(m);
      }
    }
    for (const [key, m] of this.members) {
      if (m.seen === frame) continue;
      this.members.delete(key);
      this.freeSlots.push(m.slot);
    }
    for (const [key, g] of this.groups) {
      if (g.seen === frame) continue;
      this.groups.delete(key);
      this.entries[g.index] = null;
      this.freeGroups.push(g.index);
      this.groupIndexReset(g.index);
    }
    this.memberList = [...this.members.values()];
    this.groupList = [...this.groups.values()];
    for (const g of this.groupList) if (g.members.length !== g.previous.length || g.members.some((m, i) => m !== g.previous[i])) g.membersChanged = true;
  }

  /** The group entry for an `LODGroup`, or for a lone member (its own key); made on first sight, members reset once a frame. */
  private groupEntry(key: LODGroup | Member, frame: number): GroupEntry {
    let g = this.groups.get(key);
    if (!g) {
      const index = this.freeGroups.pop() ?? this.groupCount++;
      this.groupIndexReset(index);
      g = {
        owner: key instanceof LODGroup ? key : null,
        index,
        members: [],
        previous: [],
        bounds: newGroupBounds(),
        matrix: null,
        tv: -1,
        entity: -1,
        memberBounds: [],
        size: NaN,
        forceLevel: NaN,
        fade: "",
        fadeDuration: NaN,
        membersChanged: true,
        automatic: false,
        seen: 0,
      };
      this.groups.set(key, g);
      this.entries[index] = g;
    }
    if (g.seen !== frame) {
      g.seen = frame;
      const prev = g.previous;
      g.previous = g.members;
      g.members = prev;
      prev.length = 0;
    }
    return g;
  }

  private grow(count: number): void {
    const i = this.data;
    if (i.size.length >= count) return;
    const n = Math.max(count, i.size.length * 2, 16);
    const sphere = new Float32Array(n * 4), size = new Float32Array(n), heights = new Float32Array(n * MAX_LOD_LEVELS);
    const heightStart = new Uint32Array(n), heightCount = new Uint8Array(n), forceLevel = new Int16Array(n), fadeDuration = new Float32Array(n);
    sphere.set(i.sphere);
    fadeDuration.set(i.fadeDuration);
    size.set(i.size);
    heights.set(i.heights);
    heightCount.set(i.heightCount);
    forceLevel.set(i.forceLevel);
    for (let g = 0; g < n; g++) heightStart[g] = g * MAX_LOD_LEVELS;
    this.data = { count: i.count, sphere, size, heights, heightStart, heightCount, forceLevel, fadeDuration };
  }

  /** A group index that draws LOD0, never culled and never fading (a free index, a lone member). */
  private plain(index: number): void {
    const input = this.data;
    input.size[index] = 0;
    input.heightCount[index] = 1;
    input.heights[index * MAX_LOD_LEVELS] = 0;
    input.forceLevel[index] = -1;
    input.fadeDuration[index] = 0;
  }

  /**
   * Bounds, sizes, heights and forced levels into the selection input. Only what changed is written (Unreal's and
   * Godot's dirty updates): a group's row is rewritten when its members, their meshes or transforms, its node's
   * transform or its `LODGroup`'s settings change, when the render origin rebases, or when its index changed hands. A
   * steady frame reads each member's transform version and meshes, and each group's settings, and writes nothing.
   */
  private fillInput(): void {
    this.grow(this.groupCount);
    const input = this.data;
    input.count = this.groupCount;
    const world = this.world;
    // ADR 0786 §3.2: bounds are render space; a rebase moves every one, as its node's move would.
    const space = renderSpace(world);
    const rebased = space.frame.epoch !== this.origin;
    this.origin = space.frame.epoch;
    const versions = world.tVersion, hasTransform = world.hasTransform;
    const rows = this.rows, entries = this.entries, sphere = input.sphere;
    for (let index = 0; index < this.groupCount; index++) {
      const g = entries[index] ?? null;
      const fresh = rows[index] !== g; // the row describes another group (or none yet)
      if (fresh) rows[index] = g;
      if (!g) {
        if (!fresh) continue;
        // A free index: a group of nothing, LOD0, never culled, off nowhere.
        sphere.fill(0, index * 4, index * 4 + 4);
        this.plain(index);
        continue;
      }
      const members = g.members;
      const membership = g.membersChanged;
      if (membership) {
        g.membersChanged = false;
        const list = g.memberBounds;
        list.length = members.length;
        for (let k = 0; k < members.length; k++) list[k] = members[k]!.bounds;
      }
      let dirty = membership || fresh, meshesChanged = membership || fresh;
      for (let k = 0; k < members.length; k++) {
        const m = members[k]!;
        // Only what moved (its node's transform version) or whose meshes changed (a load, another mesh).
        const meshes = m.member.lodMeshes();
        const e = m.entity;
        const tv = e >= 0 ? versions[e]! : 0;
        if (tv === m.tv && meshes === m.meshes && !rebased) continue;
        m.tv = tv;
        m.meshes = meshes;
        const version = m.bounds.localVersion;
        if (m.bounds.update(meshes, e >= 0 ? space.matrix(world, e) : IDENTITY, e >= 0 ? e * 16 : 0)) dirty = true;
        if (m.bounds.localVersion !== version) meshesChanged = true;
      }
      const owner = g.owner;
      if (owner) {
        const e = g.entity;
        const placed = e >= 0 && hasTransform[e] === 1;
        const tv = placed ? versions[e]! : 0;
        if (!g.matrix || tv !== g.tv || rebased) {
          const gm = placed ? space.matrix(world, e) : IDENTITY;
          const go = placed ? e * 16 : 0;
          g.tv = tv;
          if (!g.matrix || !sameMatrix(g.matrix, gm, go)) {
            (g.matrix ??= new Float32Array(16)).set(gm.subarray(go, go + 16));
            dirty = true;
          }
        }
        if (dirty) {
          computeGroupBounds(g.memberBounds, g.matrix, 0, g.bounds);
          copySphere(g.bounds.sphere, sphere, index * 4);
        }
        const size = owner.size;
        if (dirty || size !== g.size) {
          g.size = size;
          input.size[index] = size > 0 ? size : g.bounds.size;
        }
        const forced = owner.forceLevel;
        if (fresh || forced !== g.forceLevel) {
          g.forceLevel = forced;
          input.forceLevel[index] = Number.isInteger(forced) && forced >= 0 ? Math.min(forced, 254) : -1;
        }
        const fade = owner.fade, duration = owner.fadeDuration;
        if (fresh || fade !== g.fade || duration !== g.fadeDuration) {
          g.fade = fade;
          g.fadeDuration = duration;
          input.fadeDuration[index] = fade === "crossfade" && Number.isFinite(duration) ? Math.max(0, duration) : 0;
        }
        // Automatic heights stand until the meshes change; explicit ones are read again (an array edited in place).
        if (owner.levels.length || !g.automatic || meshesChanged) this.fillHeights(g, owner, meshesChanged);
      } else {
        if (dirty) {
          const b = members[0]?.bounds;
          if (b) copySphere(b.sphere, sphere, index * 4);
        }
        if (fresh) this.plain(index);
      }
    }
  }

  /** A group's heights: its `levels`, or automatic ones derived again whenever its members' meshes change. */
  private fillHeights(g: GroupEntry, owner: LODGroup, meshesChanged: boolean): void {
    const input = this.data;
    const at = g.index * MAX_LOD_LEVELS;
    const levels = owner.levels;
    if (levels.length) {
      const n = Math.min(levels.length, MAX_LOD_LEVELS);
      for (let i = 0; i < n; i++) input.heights[at + i] = Number.isFinite(levels[i]) ? Math.max(0, levels[i]) : 0;
      input.heightCount[g.index] = n;
      g.automatic = false;
      return;
    }
    if (g.automatic && !meshesChanged) return;
    g.automatic = true;
    const lods: MeshLevelErrors[] = [];
    for (const m of g.members) for (const mesh of m.member.lodMeshes() ?? ([] as readonly ModelMesh[])) if (mesh.lods) lods.push(mesh.lods);
    const heights = automaticHeights(lods);
    const n = Math.min(heights.length, MAX_LOD_LEVELS);
    for (let i = 0; i < n; i++) input.heights[at + i] = heights[i];
    input.heightCount[g.index] = n;
  }
}

function copySphere(from: Float32Array, to: Float32Array, o: number): void {
  to[o] = from[0]!;
  to[o + 1] = from[1]!;
  to[o + 2] = from[2]!;
  to[o + 3] = from[3]!;
}

function sameMatrix(a: Float32Array, b: ArrayLike<number>, o: number): boolean {
  for (let i = 0; i < 16; i++) if (a[i] !== b[o + i]) return false;
  return true;
}
