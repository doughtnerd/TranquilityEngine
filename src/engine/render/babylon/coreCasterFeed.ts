/**
 * The caster feed (ADR 0827, ADR 0829; the proof's task P4c): while `Graphics.renderCore.casterFeed` is on, the virtual
 * shadow maps' caster table takes the casters of the thin batches from the render core's caster rows, in place of the
 * rows `virtualShadowCasters.ts` builds itself from each caster mesh's instance buffer.
 *
 * **What the core gives.** A caster row (`proof-layouts.md` section 3.3) is one casting instance and submesh of the
 * casters pass, in the pass's order: an id that stays the same while the drawable lives, a version that changes when
 * anything else the row holds may differ, where its matrix is in the instance streams, its world box, and whether it
 * moves by 0741's rule (`settle_frames`, which this feed sets to `CASTER_SETTLE_FRAMES`). So nothing is matched by
 * hash when a batch gains or loses an instance (`VsmCasterFeed.resize`), no matrix is multiplied or compared
 * (`write`), and a row that did not change costs one comparison of two numbers.
 *
 * **Which casters.** With `Graphics.renderCore.extraction` on, a batch's instances in the casters pass are drawn by
 * the pass's own source (`MeshBatches.corePass`), whose buffers begin with a block of the core's instance streams, the
 * batch's range of the casters pass; what the mesh feature lists itself there (static blocks) follows. The caster
 * rows of the same batch are that block's instances, in the same order, one row a submesh. {@link CoreCasterFeed.keyOf}
 * says which batch a mesh of the caster list is the casters pass's source of, and {@link CoreCasterFeed.runOf} the
 * run of this frame's rows that are its instances, when the source draws those and nothing else: a source with
 * instances of the feature's own beside the core's is followed by the caster table whole, as is every other mesh of
 * the list (a per-object mesh, a skinned or morphed mesh, a crowd, an HLOD proxy, a terrain patch, a material with
 * its own shadow-depth shader, a line or a trail).
 *
 * **Who holds what.** The caster table keeps, for each source it follows this way, the casters it made
 * ({@link CoreHeld}: the core's ids and the table's, side by side). {@link CoreCasterFeed.walk} goes through a
 * source's run once: a row whose id the source does not hold is a caster that arrived, one whose version differs is
 * written again, and an id held and not seen is a caster that left. What a caster is in the table (its bin, its
 * cutout, whether it is hidden) is the table's own to say, from the source's submeshes and materials, since a batch
 * row names one material only (the rows' `cutout` and `hidden` are right for material slot 0 alone).
 *
 * **Whole frames only.** A frame's rows are read only when the core planned it with this feed running, the scene's
 * rows are settled (`CoreMeshRows.settled`), the caster list was not cut short (this feed asks for one row more than
 * the view rows' bound, and takes a list filled to what was asked as cut short) and the rows are exactly the casters
 * pass's instances times their batches' submeshes. {@link CoreCasterFeed.begin} says so once a frame, and never for a
 * frame the core did not plan, refused, or planned since without this feed (the switch went off), nor for one whose
 * lists the batch feed did not apply to the sources (`coreListsFilled`: extraction is off, or the mesh feature listed
 * the frame itself), whose entries are then the feature's, in its order. The caster table then follows every mesh
 * itself: with extraction off this feed takes nothing.
 *
 * Loaded with the core (`offerCasterFeed`), never with every switch off. Internal: never part of the public API.
 */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { BATCH, CASTER_FLAGS, DRAWABLE } from "../core/abi";
import type { CoreHost, FrameCapacities, FrameInputs, PlanResult } from "../core/CoreHost";
import { CASTER_SETTLE_FRAMES } from "../lights/casterMotion";
import { coreBatchesOf, coreListsFilled, coreMeshRowsOf, coreViewRowsOf } from "./coreFeeds";
import { drawKey, type DrawKey } from "./meshBatches";
import { drawableOf } from "./drawableIds";

/** What the caster table does for {@link CoreCasterFeed.walk} and {@link CoreCasterFeed.drop}. */
export interface CoreCasterSink {
  /** A caster of the table for one that arrived, or null when the table is full. */
  addCoreCaster(): number | null;
  /**
   * Row `row` of the frame's caster rows into the table's caster `caster` ({@link CoreCasterFeed.read} reads it); the
   * row's instance is `instance` of its run, which is its entry in the casters pass's source.
   */
  putCoreCaster(caster: number, row: number, instance: number): void;
  removeCoreCaster(caster: number): void;
}

/** The casters one source holds: the core's ids and the table's casters, slot by slot. Made by {@link CoreCasterFeed.hold}. */
export interface CoreHeld {
  ids: Int32Array;
  table: Int32Array;
  count: number;
  /** Its number among the feed's holders, and the feed's `epoch` it was made in (another: its ids name nothing). */
  readonly token: number;
  readonly epoch: number;
  /** A caster was taken from it since its last walk (it casts with another batch now). */
  dirty: boolean;
}

/** A caster row as {@link CoreCasterFeed.read} gives it. */
export interface CoreCasterRow {
  /** Column-major 4 × 4, model to world. */
  readonly world: Float32Array;
  /** The core's world box of the drawable (rounded outwards, ruling R47). */
  readonly boxMin: Float32Array;
  readonly boxMax: Float32Array;
  /** Which submesh of its batch, from 0. */
  submesh: number;
  moving: boolean;
  mirrored: boolean;
  /**
   * Whether the box is the box of what the row draws: the drawable's box is its first level's mesh's, so a row that
   * casts with another level's mesh has a box of another mesh, which the table works out itself.
   */
  boxed: boolean;
}

const NO_U32 = new Uint32Array(0);
const NO_U16 = new Uint16Array(0);
const NO_F32 = new Float32Array(0);

/** See the file's header. */
export class CoreCasterFeed {
  private host: CoreHost | null = null;
  /** The frame the rows in the core are of when they are whole and unread, else -1. */
  private wholeAt = -1;
  private rowCount = 0;
  /** Counts the frames whose rows were whole: a run or a sighting with this number is this frame's. */
  private stamp = 1;
  /** Bumped when the host goes: what was held before names nothing. */
  private epoch = 1;

  // By batch row: the run of the frame's caster rows that are the batch's (`runAt` says of which frame).
  private runAt = NO_U32;
  private runRow = NO_U32;
  private runInstances = NO_U32;
  private runSubmeshes = NO_U16;
  /** By batch row: the draw it named when its key was made, and the key (`drawKey`), as `MeshBatches.keyOf` gives it. */
  private readonly draws: (DrawKey | null | undefined)[] = [];
  private readonly keys: (string | undefined)[] = [];
  private readonly byKey = new Map<string, number>();

  // By the core's caster id: who holds it (a holder's token, -1: nobody), where in the holder's lists, the version
  // held and the frame (`stamp`) a row last had it.
  private ownerOf = new Int32Array(0);
  private slotOf = new Int32Array(0);
  private versionOf = NO_U32;
  private seenAt = NO_U32;
  private readonly holders: (CoreHeld | null)[] = [];
  private readonly spare: number[] = [];

  // The frame's rows, taken again at `begin` (views of the core's memory: ruling R42).
  private casterId: Uint32Array = NO_U32;
  private version: Uint32Array = NO_U32;
  private flags: Uint16Array = NO_U16;
  private submesh: Uint16Array = NO_U16;
  private instance: Uint32Array = NO_U32;
  private drawable: Uint32Array = NO_U32;
  private batch: Uint32Array = NO_U32;
  private bounds: Float32Array = NO_F32;
  private world: Float32Array = NO_F32;
  private batchMesh: Uint32Array = NO_U32;
  private drawableMesh: Uint32Array = NO_U32;

  constructor(private readonly scene: object) {}

  prepare(host: CoreHost, capacities: FrameCapacities, settings: FrameInputs): void {
    if (host !== this.host) {
      this.forget();
      this.host = host;
    }
    this.wholeAt = -1;
    // One past the view rows' bound: a list filled to what was asked for was cut short (the file's header).
    capacities.casters += 1;
    if (settings.settleFrames < CASTER_SETTLE_FRAMES) settings.settleFrames = CASTER_SETTLE_FRAMES;
  }

  apply(host: CoreHost, summary: PlanResult): void {
    this.wholeAt = -1;
    const rows = coreMeshRowsOf(this.scene), views = coreViewRowsOf(this.scene);
    const pass = views ? views.castersPass : -1;
    if (host !== this.host || rows === null || pass < 0 || !rows.settled) return;
    if (summary.casterCount >= host.sent.casters || summary.rangeCount >= host.sent.ranges || summary.instanceCount >= host.sent.instances) return;
    this.reserve(host.sent.batches, host.sent.casters);
    // Views of the core's memory: nothing from here to the end of the walk calls the core, so they hold (R42).
    const ranges = host.batchRanges();
    const { pass: ofPass, batch, count } = ranges.columns;
    const submeshes = host.table(BATCH).submeshCount;
    const { runAt, runRow, runInstances, runSubmeshes } = this;
    const stamp = this.stamp + 1;
    let at = 0;
    for (let r = 0; r < ranges.count; r++) {
      if (ofPass[r] !== pass) continue;
      const b = batch[r]!;
      this.name(b, rows.batchKey(b));
      const each = submeshes[b]!;
      runAt[b] = stamp;
      runRow[b] = at;
      runInstances[b] = count[r]!;
      runSubmeshes[b] = each;
      at += count[r]! * each;
    }
    // The rows are the casters pass's instances, each once a submesh of its batch: fewer were left out (no id was left).
    if (at !== summary.casterCount) return;
    this.stamp = stamp;
    this.rowCount = at;
    this.wholeAt = summary.frame;
  }

  /** The host is gone (or, with null, the feature is): its rows' numbers mean nothing now. */
  detach(host: CoreHost | null): void {
    if (host !== null && host !== this.host) return;
    this.forget();
    this.host = null;
  }

  /**
   * Whether the core planned this frame with its caster rows whole, asked once a frame by the caster table before it
   * reads them: true once for such a frame, false for every other (and until the next whole frame). The rows are read
   * from here until the table's update ends, which calls nothing of the core.
   */
  begin(): boolean {
    const host = this.host, at = this.wholeAt;
    this.wholeAt = -1;
    // A frame the core planned since without this feed (the switch went off) left other rows, or none. A frame the
    // mesh feature listed itself (extraction off, or lists the batch feed could not apply) has the feature's own
    // entries in the sources, in its order: a row's place in its run names no entry there.
    if (host === null || at < 0 || host.settings.frame !== at || !coreListsFilled(this.scene)) return false;
    const rows = host.casterRows();
    if (rows.count !== this.rowCount) return false;
    const c = rows.columns;
    this.casterId = c.casterId;
    this.version = c.version;
    this.flags = c.flags;
    this.submesh = c.submesh;
    this.instance = c.instance;
    this.drawable = c.drawable;
    this.batch = c.batch;
    this.bounds = c.bounds;
    this.world = host.instanceStreams().columns.instWorld;
    this.batchMesh = host.table(BATCH).mesh;
    this.drawableMesh = host.table(DRAWABLE).mesh;
    return true;
  }

  /**
   * The key of the batch whose casters pass `mesh` is the source of (the expander claims its instances), or null: it is
   * another mesh. A mesh's answer is the same while the mesh lives.
   */
  keyOf(mesh: AbstractMesh): string | null {
    const batches = coreBatchesOf(this.scene);
    if (batches === null || !batches.owns(drawableOf(mesh)) || !batches.claims(mesh)) return null;
    return batches.keyOf(mesh);
  }

  /**
   * The batch row whose run of this frame's caster rows is the `instances` instances of the source with key `key`
   * ({@link keyOf}), or -1: the batch has no rows this frame, or not that many instances' (the source was not filled
   * from this frame's lists, or the feature listed instances of its own after the core's). After {@link begin} said
   * true.
   */
  runOf(key: string, instances: number): number {
    const b = this.byKey.get(key);
    return b !== undefined && this.runAt[b] === this.stamp && this.runInstances[b] === instances ? b : -1;
  }

  /** How many rows an instance of batch row `batch` has: its mesh's submeshes. */
  submeshesOf(batch: number): number {
    return this.runSubmeshes[batch]!;
  }

  /** A holder for one source's casters. */
  hold(): CoreHeld {
    const token = this.spare.pop() ?? this.holders.length;
    const held: CoreHeld = { ids: new Int32Array(16), table: new Int32Array(16), count: 0, token, epoch: this.epoch, dirty: false };
    this.holders[token] = held;
    return held;
  }

  /** Whether `held` is a holder of this feed's host as it is now (false: {@link drop} it and {@link hold} another). */
  holds(held: CoreHeld): boolean {
    return held.epoch === this.epoch && this.holders[held.token] === held;
  }

  /**
   * Goes through the run of batch row `batch` ({@link runOf}) for the source that holds `held`. Of each instance's
   * rows it takes the submeshes whose bit is set in `mask` (bit 0: submesh 0). A row whose id `held` does not hold is
   * given a caster of the table (`sink.addCoreCaster`; none when the table is full, and it is asked again next frame)
   * and written (`sink.putCoreCaster`); one held whose version changed, or every one with `all`, is written again; the
   * casters of ids held and not in the run are removed. An id another source holds is taken from it first (a drawable
   * that casts with another level's batch keeps its id). True when a caster arrived, left or was written.
   */
  walk(held: CoreHeld, batch: number, mask: number, all: boolean, sink: CoreCasterSink): boolean {
    const each = this.runSubmeshes[batch]!, first = this.runRow[batch]!, end = first + this.runInstances[batch]! * each;
    const { casterId, version, ownerOf, slotOf, versionOf, seenAt, stamp } = this;
    const token = held.token, before = held.count;
    let kept = 0, changed = held.dirty || all;
    held.dirty = false;
    for (let i = first; i < end; i += each) {
      for (let s = 0; s < each; s++) {
        if (((mask >>> s) & 1) === 0) continue;
        const row = i + s, id = casterId[row]!;
        seenAt[id] = stamp;
        if (ownerOf[id] === token) {
          kept++;
          if (versionOf[id] === version[row] && !all) continue;
        } else {
          if (ownerOf[id]! >= 0) this.take(id, sink);
          const caster = sink.addCoreCaster();
          if (caster === null) continue;
          if (held.count === held.ids.length) grow(held);
          const slot = held.count++;
          held.ids[slot] = id;
          held.table[slot] = caster;
          ownerOf[id] = token;
          slotOf[id] = slot;
        }
        versionOf[id] = version[row]!;
        sink.putCoreCaster(held.table[slotOf[id]!]!, row, (i - first) / each);
        changed = true;
      }
    }
    if (kept !== before) {
      // Some it held are not in the run: they left. The first `before` slots hold what it had, and going down them
      // a slot that is emptied takes the last one's caster, which arrived just now or was looked at already.
      for (let slot = before - 1; slot >= 0; slot--) if (seenAt[held.ids[slot]!] !== stamp) this.take(held.ids[slot]!, sink);
      changed = true;
    }
    return changed;
  }

  /** Row `row` of the frame's caster rows into `out`: copies, and its flags. */
  read(row: number, out: CoreCasterRow): void {
    const world = this.world, to = out.world;
    for (let k = 0, from = this.instance[row]! * 16; k < 16; k++) to[k] = world[from + k]!;
    const bounds = this.bounds, at = row * 6;
    out.boxMin[0] = bounds[at]!;
    out.boxMin[1] = bounds[at + 1]!;
    out.boxMin[2] = bounds[at + 2]!;
    out.boxMax[0] = bounds[at + 3]!;
    out.boxMax[1] = bounds[at + 4]!;
    out.boxMax[2] = bounds[at + 5]!;
    const flags = this.flags[row]!;
    out.submesh = this.submesh[row]!;
    out.moving = (flags & CASTER_FLAGS.MOVING) !== 0;
    out.mirrored = (flags & CASTER_FLAGS.MIRRORED) !== 0;
    out.boxed = this.batchMesh[this.batch[row]!] === this.drawableMesh[this.drawable[row]!];
  }

  /** The box around the core's boxes of the run of batch row `batch`, into `out` (min x, y, z, max x, y, z; empty: none). */
  boxOf(batch: number, out: Float32Array): void {
    const each = this.runSubmeshes[batch]!, bounds = this.bounds;
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    // An instance's rows have one box: its first row's.
    for (let at = this.runRow[batch]! * 6, end = at + this.runInstances[batch]! * each * 6, step = each * 6; at < end; at += step) {
      if (bounds[at]! < lx) lx = bounds[at]!;
      if (bounds[at + 1]! < ly) ly = bounds[at + 1]!;
      if (bounds[at + 2]! < lz) lz = bounds[at + 2]!;
      if (bounds[at + 3]! > hx) hx = bounds[at + 3]!;
      if (bounds[at + 4]! > hy) hy = bounds[at + 4]!;
      if (bounds[at + 5]! > hz) hz = bounds[at + 5]!;
    }
    out[0] = lx;
    out[1] = ly;
    out[2] = lz;
    out[3] = hx;
    out[4] = hy;
    out[5] = hz;
  }

  /** Removes every caster `held` holds from the table: its source is gone, or the table follows it itself again. */
  drop(held: CoreHeld, sink: CoreCasterSink): void {
    const current = this.holds(held);
    for (let slot = 0; slot < held.count; slot++) {
      sink.removeCoreCaster(held.table[slot]!);
      if (current) this.ownerOf[held.ids[slot]!] = -1;
    }
    held.count = 0;
    if (!current) return;
    this.holders[held.token] = null;
    this.spare.push(held.token);
  }

  /** Takes caster id `id` from whoever holds it, and its caster from the table. */
  private take(id: number, sink: CoreCasterSink): void {
    const held = this.holders[this.ownerOf[id]!]!, slot = this.slotOf[id]!;
    sink.removeCoreCaster(held.table[slot]!);
    const last = --held.count;
    if (slot !== last) {
      const moved = held.ids[last]!;
      held.ids[slot] = moved;
      held.table[slot] = held.table[last]!;
      this.slotOf[moved] = slot;
    }
    this.ownerOf[id] = -1;
    held.dirty = true;
  }

  /** Batch row `row` names `draw` now: its key, as the batches name its sources. */
  private name(row: number, draw: DrawKey | null): void {
    if (this.draws[row] === draw) return;
    const had = this.keys[row];
    if (had !== undefined && this.byKey.get(had) === row) this.byKey.delete(had);
    const key = draw === null ? undefined : drawKey(draw);
    this.draws[row] = draw;
    this.keys[row] = key;
    if (key !== undefined) this.byKey.set(key, row);
  }

  /** Room for `batches` batch rows and `casters` caster ids (grown, never shrunk; what is held is kept). */
  private reserve(batches: number, casters: number): void {
    if (this.runAt.length < batches) {
      const size = Math.max(batches, this.runAt.length * 2);
      this.runAt = resized(this.runAt, new Uint32Array(size));
      this.runRow = new Uint32Array(size);
      this.runInstances = new Uint32Array(size);
      this.runSubmeshes = new Uint16Array(size);
    }
    if (this.ownerOf.length < casters) {
      const size = Math.max(casters, this.ownerOf.length * 2), had = this.ownerOf.length;
      this.ownerOf = resized(this.ownerOf, new Int32Array(size));
      this.ownerOf.fill(-1, had);
      this.slotOf = resized(this.slotOf, new Int32Array(size));
      this.versionOf = resized(this.versionOf, new Uint32Array(size));
      this.seenAt = resized(this.seenAt, new Uint32Array(size));
    }
  }

  /** Every batch row and caster id is another host's: nothing found for one is kept, and no holder is this host's. */
  private forget(): void {
    this.wholeAt = -1;
    this.epoch++;
    this.stamp += 2;
    this.draws.length = 0;
    this.keys.length = 0;
    this.byKey.clear();
    this.ownerOf.fill(-1);
    this.holders.length = 0;
    this.spare.length = 0;
  }
}

/** `to` with `from`'s values at its start. */
function resized<T extends Int32Array | Uint32Array>(from: T, to: T): T {
  to.set(from);
  return to;
}

/** Twice the room for what `held` holds. */
function grow(held: CoreHeld): void {
  const ids = new Int32Array(held.ids.length * 2), table = new Int32Array(ids.length);
  ids.set(held.ids);
  table.set(held.table);
  held.ids = ids;
  held.table = table;
}
