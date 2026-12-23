/**
 * The merge's work on the CPU (ADR 0784 §2, "Updates", "Moving objects", "Budgets"): each frame, which bricks of which
 * clipmap the merge kernel writes, how (from scratch, over the stash, back from the stash), and which instances each
 * brick's list holds (the region cull). Pure arithmetic over typed arrays: the GPU half is `merge.ts`, the rules both
 * halves share are `clipmapMath.ts` and `mergeRules.ts`. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * **Bricks** are addressed by their texel brick (x, y, z) in a clipmap, which always holds the same world brick while
 * the clipmap doesn't scroll past it (toroidal addressing). Each has a state: pending (stale: its content must re-merge;
 * or invalid: it holds another world brick's content, and the clipmap's valid box excludes it), and a stash slot while
 * moving instances touch it.
 *
 * **A frame** (`plan`):
 * 1. Each clipmap snaps to the eye; bricks that entered are pending invalid (a cut: every brick), their stash freed.
 * 2. The instance table's dirty boxes (and `markDirty`'s) make the bricks within the margin of them pending stale.
 * 3. Bricks within the margin of a moving instance are rebuilt this frame, outside the budget: over their stash
 *    (`FROM_STASH`, the still content kept), or merged whole while their still content goes into a new stash slot
 *    (`STASH_STILL`; whole without a slot when the pool is full). Bricks movers touched last frame and not this one
 *    come back from their stash (`RESTORE`), or merge whole when stale, and their slots are freed.
 * 4. Pending bricks merge, nearest clipmap first (Lumen's priority), at most `bricksPerFrame` a frame; a clipmap with no
 *    invalid brick left is valid whole again.
 * 5. The region cull: each instance's world box, grown by the margin, against the bricks merged this frame; a brick's
 *    list holds its instances (only the moving ones over a stash).
 *
 * Wave 3's voxel surface (T22) hooks in at the same bricks: `bricks[0 … brickCount)` are exactly the bricks whose
 * distance changes this frame, by clipmap (`clipmapFirst`, `clipmapBricks`), so a pass that caches anything per brick
 * (surface cards, voxel lighting) invalidates those and nothing else.
 *
 * No allocation in `plan` once the work arrays have grown to a frame's peak (they grow by doubling).
 */
import { BRICK, BRICK_COORD, BRICK_VOXELS, FIELD_CLIPMAPS, INSTANCE, INSTANCE_FLAGS, INSTANCE_SOURCE, NONE } from "./layout";
import { clipmapVoxel, completeClipmap, enteringBricks, newClipmapState, packBrickCoord, scrollClipmap, snapOrigin, toroidal, type ClipmapState } from "./clipmapMath";
import type { FieldInstanceSource } from "./index";
import { MERGE_MARGIN_VOXELS } from "./mergeRules";
import { rebaseCells } from "../../core/renderOrigin";

/** A brick's pending state. */
const PENDING_NONE = 0;
const PENDING_STALE = 1;
const PENDING_INVALID = 2;

/** How a brick of the work list is merged (`BRICK.COORD`'s flags). */
export const MERGE_MODE = { WHOLE: 0, STASH_STILL: BRICK_COORD.STASH_STILL, FROM_STASH: BRICK_COORD.FROM_STASH, RESTORE: BRICK_COORD.RESTORE } as const;

/** A brick's state for the `fieldUpdate` view (`brickStates`). */
export const BRICK_STATE = { MERGED: 1, STASHED: 2, INVALID: 4, STALE: 8 } as const;

export interface MergeScheduleOptions {
  readonly fieldSize: number;
  readonly bricksPerFrame: number;
  readonly stashBricks: number;
}

/** What `plan` did, for the counters and the tests. */
export interface MergeFrameStats {
  /** Bricks in the work list, by how: merged whole (`bricksMerged` counts all but restores), stashed, restored. */
  bricksMerged: number;
  bricksStashed: number;
  bricksRestored: number;
  /** Bricks over a stash (movers), and movers' bricks merged whole for want of a stash slot. */
  bricksOverStash: number;
  bricksWithoutStash: number;
  /** Pending bricks left for later frames. */
  bricksPending: number;
  /** Stash slots in use after the frame. */
  stashInUse: number;
  /** Brick-instance pairs listed. */
  pairs: number;
}

const grown = (a: Uint32Array, n: number): Uint32Array<ArrayBuffer> => {
  const out = new Uint32Array(Math.max(n, a.length * 2));
  out.set(a);
  return out;
};

/** The merge's schedule. */
export class MergeSchedule {
  /** Each clipmap's origin and valid box. */
  readonly clipmaps: ClipmapState[] = [];
  /** Each clipmap's voxel, metres. */
  readonly voxels = new Float64Array(FIELD_CLIPMAPS);
  readonly size: number;
  /** Bricks per axis of a clipmap. */
  readonly bricksPerAxis: number;

  /** The frame's work: `BRICK` records grouped by clipmap, `brickCount` of them. */
  bricks = new Uint32Array(BRICK.WORDS * 1024);
  brickCount = 0;
  /** Each clipmap's first brick in `bricks` and its count. */
  readonly clipmapFirst = new Uint32Array(FIELD_CLIPMAPS);
  readonly clipmapBricks = new Uint32Array(FIELD_CLIPMAPS);
  /** The bricks' instance lists (instance rows), each brick's range in `BRICK.FIRST_PAIR`, `BRICK.PAIRS`. */
  pairs = new Uint32Array(4096);
  pairCount = 0;
  readonly stats: MergeFrameStats = { bricksMerged: 0, bricksStashed: 0, bricksRestored: 0, bricksOverStash: 0, bricksWithoutStash: 0, bricksPending: 0, stashInUse: 0, pairs: 0 };

  private readonly bricksPerFrame: number;
  private readonly brickTotal: number;
  /** Per clipmap and texel brick: pending state, stash slot (NONE), stash stale, mover stamp, work slot stamp and index. */
  private readonly pending: Uint8Array[] = [];
  private readonly stash: Uint32Array[] = [];
  private readonly stashStale: Uint8Array[] = [];
  private readonly moverStamp: Uint32Array[] = [];
  private readonly workStamp: Uint32Array[] = [];
  private readonly workIndex: Uint32Array[] = [];
  /** Per clipmap: the pending queue (a ring of texel brick indices) and how many invalid bricks are pending. */
  private readonly queue: Uint32Array[] = [];
  private readonly queueHead = new Uint32Array(FIELD_CLIPMAPS);
  private readonly queueLength = new Uint32Array(FIELD_CLIPMAPS);
  private readonly invalidCount = new Uint32Array(FIELD_CLIPMAPS);
  /** The stash pool's free slots (a stack). */
  private readonly freeSlots: Uint32Array;
  private freeCount: number;
  /** Bricks movers touched last frame and this frame (clipmap << 24 | texel brick index). */
  private moverLast = new Uint32Array(256);
  private moverLastCount = 0;
  private moverNow = new Uint32Array(256);
  private moverNowCount = 0;
  /** Slots freed when the frame's work is listed (a slot read this frame isn't handed out in it). */
  private toFree = new Uint32Array(256);
  private toFreeCount = 0;
  /** The work list before grouping: packed coord with flags, stash slot, world brick x, y, z. */
  private work = new Uint32Array(5 * 1024);
  private workCount = 0;
  private readonly workRegion = new Int32Array(6 * FIELD_CLIPMAPS);
  private pairCounts = new Uint32Array(1024);
  /** The frame's (brick, instance row) pairs in the order found, before they are listed by brick. */
  private found = new Uint32Array(2 * 1024);
  /** Each of the frame's bricks' world brick (x, y, z), by its place in `bricks`. */
  private brickWorld = new Int32Array(3 * 1024);
  /** Extra dirty boxes (`markDirty`), as the table's. */
  private extraDirty = new Float32Array(6 * 16);
  private extraDirtyCount = 0;
  private frame = 0;
  private readonly entering: Uint32Array;
  private readonly previous = new Int32Array(3);
  private readonly origin = new Int32Array(3);
  private readonly eye: [number, number, number] = [0, 0, 0];
  /** Per clipmap: a rebase moved it by part of its period, so its next scroll is a cut (`rebase`). */
  private readonly rebaseCut = new Uint8Array(FIELD_CLIPMAPS);

  constructor(options: MergeScheduleOptions) {
    this.size = options.fieldSize;
    this.bricksPerAxis = options.fieldSize / BRICK_VOXELS;
    this.brickTotal = this.bricksPerAxis ** 3;
    this.bricksPerFrame = options.bricksPerFrame;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      this.clipmaps.push(newClipmapState());
      this.voxels[k] = clipmapVoxel(k, this.size);
      this.pending.push(new Uint8Array(this.brickTotal));
      this.stash.push(new Uint32Array(this.brickTotal).fill(NONE));
      this.stashStale.push(new Uint8Array(this.brickTotal));
      this.moverStamp.push(new Uint32Array(this.brickTotal));
      this.workStamp.push(new Uint32Array(this.brickTotal));
      this.workIndex.push(new Uint32Array(this.brickTotal));
      this.queue.push(new Uint32Array(this.brickTotal));
    }
    this.entering = new Uint32Array(this.brickTotal);
    this.freeSlots = new Uint32Array(options.stashBricks);
    for (let s = 0; s < options.stashBricks; s++) this.freeSlots[s] = options.stashBricks - 1 - s;
    this.freeCount = options.stashBricks;
  }

  /**
   * Each brick's state for the `fieldUpdate` view, clipmap after clipmap (`bricksPerAxis`³ words each, x fastest):
   * `BRICK_STATE` bits. Returns the words written.
   */
  brickStates(out: Uint32Array): number {
    const n = this.brickTotal;
    for (let k = 0; k < FIELD_CLIPMAPS; k++)
      for (let i = 0; i < n; i++) {
        const p = this.pending[k]![i]!;
        out[k * n + i] =
          (this.workStamp[k]![i] === this.frame ? BRICK_STATE.MERGED : 0) |
          (this.stash[k]![i] !== NONE ? BRICK_STATE.STASHED : 0) |
          (p === PENDING_INVALID ? BRICK_STATE.INVALID : p === PENDING_STALE ? BRICK_STATE.STALE : 0);
      }
    return FIELD_CLIPMAPS * n;
  }

  /** Whether clipmap `k` has bricks pending. */
  pendingIn(k: number): number {
    return this.queueLength[k]!;
  }

  /** A world box (min xyz, max xyz) whose bricks must re-merge (a mesh field became resident or left). */
  markDirty(box: ArrayLike<number>, at = 0): void {
    if ((this.extraDirtyCount + 1) * 6 > this.extraDirty.length) {
      const next = new Float32Array(this.extraDirty.length * 2);
      next.set(this.extraDirty);
      this.extraDirty = next;
    }
    for (let i = 0; i < 6; i++) this.extraDirty[this.extraDirtyCount * 6 + i] = box[at + i]!;
    this.extraDirtyCount++;
  }

  /**
   * The render origin moved by (`dx`, `dy`, `dz`) m (new − old, whole multiples of 1,024 m; ADR 0786 §3.2): the eye and
   * the instance table are in the new render space from the next `plan`. A clipmap's integer origin and valid box move
   * by the whole voxels the rebase is, so nothing enters and nothing re-merges, when that move is a whole number of the
   * texture's periods on each axis (a world voxel then keeps its texel: the toroidal address is exact across the
   * rebase). A clipmap whose period doesn't divide it (409.6 m clipmap 3 under an odd 1,024 m step) holds its world
   * voxels at other texels now, so its next scroll is a cut. Pending extra dirty boxes move with the space.
   */
  rebase(dx: number, dy: number, dz: number): void {
    if (dx === 0 && dy === 0 && dz === 0) return;
    for (let i = 0; i < this.extraDirtyCount; i++) {
      const b = this.extraDirty, at = i * 6;
      b[at] -= dx; b[at + 1] -= dy; b[at + 2] -= dz; b[at + 3] -= dx; b[at + 4] -= dy; b[at + 5] -= dz;
    }
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const state = this.clipmaps[k]!;
      if (!state.placed) continue;
      const v = this.voxels[k]!;
      const cx = rebaseCells(dx, v), cy = rebaseCells(dy, v), cz = rebaseCells(dz, v);
      if (cx % this.size !== 0 || cy % this.size !== 0 || cz % this.size !== 0) {
        this.rebaseCut[k] = 1;
        continue;
      }
      state.origin[0] -= cx; state.origin[1] -= cy; state.origin[2] -= cz;
      state.validMin[0] -= cx; state.validMin[1] -= cy; state.validMin[2] -= cz;
      state.validMax[0] -= cx; state.validMax[1] -= cy; state.validMax[2] -= cz;
    }
  }

  /**
   * The frame's work around `eye` (a `cut` voids every clipmap) from `instances`' changes and movers. Returns whether
   * there is any (false on a steady frame: nothing to upload or dispatch). Takes the table's changes.
   */
  plan(eye: ArrayLike<number>, cut: boolean, instances: FieldInstanceSource): boolean {
    this.frame++;
    this.workCount = 0;
    this.toFreeCount = 0;
    const s = this.stats;
    s.bricksMerged = s.bricksStashed = s.bricksRestored = s.bricksOverStash = s.bricksWithoutStash = 0;
    this.eye[0] = eye[0]!;
    this.eye[1] = eye[1]!;
    this.eye[2] = eye[2]!;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      this.scroll(k, cut || this.rebaseCut[k] === 1);
      this.rebaseCut[k] = 0;
    }
    for (let b = 0; b < instances.dirtyBoxCount; b++) this.dirtyBox(instances.dirtyBoxes, b * 6);
    for (let b = 0; b < this.extraDirtyCount; b++) this.dirtyBox(this.extraDirty, b * 6);
    this.extraDirtyCount = 0;
    instances.takeChanges();
    this.movers(instances);
    this.pendingWork();
    for (let i = 0; i < this.toFreeCount; i++) this.freeSlots[this.freeCount++] = this.toFree[i]!;
    let pendingLeft = 0;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      pendingLeft += this.queueLength[k]!;
      if (this.invalidCount[k] === 0) completeClipmap(this.clipmaps[k]!, this.size);
    }
    s.bricksPending = pendingLeft;
    s.stashInUse = this.freeSlots.length - this.freeCount;
    this.group();
    this.cull(instances);
    s.pairs = this.pairCount;
    return this.brickCount > 0;
  }

  /** Clipmap `k` snapped to the eye: entering bricks pending invalid. */
  private scroll(k: number, cut: boolean): void {
    const state = this.clipmaps[k]!;
    const placed = state.placed;
    this.previous.set(state.origin);
    snapOrigin(this.eye, this.voxels[k]!, this.size, this.origin);
    if (!scrollClipmap(state, this.origin, this.size, cut)) return;
    const n = enteringBricks(cut || !placed ? null : this.previous, this.origin, this.size, k, 0, this.entering, 0);
    const B = this.bricksPerAxis;
    for (let i = 0; i < n; i++) {
      const c = this.entering[i]!;
      const index = (c & BRICK_COORD.AXIS_MASK) + ((c >>> BRICK_COORD.AXIS_BITS) & BRICK_COORD.AXIS_MASK) * B + ((c >>> (2 * BRICK_COORD.AXIS_BITS)) & BRICK_COORD.AXIS_MASK) * B * B;
      const slot = this.stash[k]![index]!;
      if (slot !== NONE) {
        this.freeSlots[this.freeCount++] = slot;
        this.stash[k]![index] = NONE;
      }
      this.markPending(k, index, PENDING_INVALID);
    }
  }

  private markPending(k: number, index: number, state: number): void {
    const p = this.pending[k]!;
    const was = p[index]!;
    if (was >= state) return;
    p[index] = state;
    if (state === PENDING_INVALID) this.invalidCount[k]++;
    if (was === PENDING_NONE) {
      const B3 = this.brickTotal;
      this.queue[k]![(this.queueHead[k]! + this.queueLength[k]!) % B3] = index;
      this.queueLength[k]++;
    }
  }

  /** Clears `index`'s pending state (it is merged this frame); it stays in the queue, skipped when popped. */
  private clearPending(k: number, index: number): void {
    const p = this.pending[k]!;
    if (p[index] === PENDING_INVALID) this.invalidCount[k]--;
    p[index] = PENDING_NONE;
  }

  /** The texel bricks of clipmap `k` within `margin` voxels of a world box, as world brick bounds into `out` (false: none). */
  private brickRange(k: number, box: ArrayLike<number>, at: number, margin: number, out: Int32Array): boolean {
    const v = this.voxels[k]!, o = this.clipmaps[k]!.origin, B = this.bricksPerAxis;
    for (let a = 0; a < 3; a++) {
      const lo = Math.floor((box[at + a]! / v - margin) / BRICK_VOXELS);
      const hi = Math.floor((box[at + 3 + a]! / v + margin) / BRICK_VOXELS);
      const min = o[a]! / BRICK_VOXELS, max = min + B - 1;
      out[a] = Math.max(lo, min);
      out[a + 3] = Math.min(hi, max);
      if (out[a]! > out[a + 3]!) return false;
    }
    return true;
  }

  private readonly range = new Int32Array(6);

  private dirtyBox(boxes: ArrayLike<number>, at: number): void {
    const r = this.range, B = this.bricksPerAxis;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      if (!this.brickRange(k, boxes, at, MERGE_MARGIN_VOXELS, r)) continue;
      for (let z = r[2]!; z <= r[5]!; z++)
        for (let y = r[1]!; y <= r[4]!; y++)
          for (let x = r[0]!; x <= r[3]!; x++) {
            const index = toroidal(x, B) + toroidal(y, B) * B + toroidal(z, B) * B * B;
            if (this.stash[k]![index] !== NONE) this.stashStale[k]![index] = 1;
            this.markPending(k, index, PENDING_STALE);
          }
    }
  }

  private readonly box = new Float32Array(6);

  /** Step 3: movers' bricks over the stash, and the bricks they left. */
  private movers(instances: FieldInstanceSource): void {
    const r = this.range, B = this.bricksPerAxis, box = this.box;
    const swap = this.moverLast;
    this.moverLast = this.moverNow;
    this.moverNow = swap;
    this.moverLastCount = this.moverNowCount;
    this.moverNowCount = 0;
    for (let m = 0; m < instances.movingCount; m++) {
      const row = instances.moving[m]!;
      const at = row * INSTANCE.WORDS;
      for (let a = 0; a < 3; a++) {
        box[a] = instances.f32[at + INSTANCE.BOX_MIN + a]!;
        box[a + 3] = instances.f32[at + INSTANCE.BOX_MAX + a]!;
      }
      const extent = Math.max(box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!);
      for (let k = 0; k < FIELD_CLIPMAPS; k++) {
        // Where the region cull leaves it out (smaller than a voxel of clipmaps 2 and 3), it changes nothing.
        if (k >= 2 && extent < this.voxels[k]!) continue;
        if (!this.brickRange(k, box, 0, MERGE_MARGIN_VOXELS, r)) continue;
        for (let z = r[2]!; z <= r[5]!; z++)
          for (let y = r[1]!; y <= r[4]!; y++)
            for (let x = r[0]!; x <= r[3]!; x++) {
              const index = toroidal(x, B) + toroidal(y, B) * B + toroidal(z, B) * B * B;
              if (this.moverStamp[k]![index] === this.frame) continue;
              this.moverStamp[k]![index] = this.frame;
              if (this.moverNowCount === this.moverNow.length) this.moverNow = grown(this.moverNow, this.moverNowCount + 1);
              this.moverNow[this.moverNowCount++] = (k << 24) | index;
              this.moverBrick(k, index);
            }
      }
    }
    for (let i = 0; i < this.moverLastCount; i++) {
      const e = this.moverLast[i]!, k = e >>> 24, index = e & 0xffffff;
      if (this.moverStamp[k]![index] === this.frame) continue;
      const slot = this.stash[k]![index]!;
      if (slot === NONE) {
        // Merged whole while movers were here (no slot, or its slot went when it scrolled out): merge it again.
        this.markPending(k, index, PENDING_STALE);
        continue;
      }
      this.stash[k]![index] = NONE;
      this.freeLater(slot);
      if (this.pending[k]![index] !== PENDING_NONE || this.stashStale[k]![index]) {
        this.stashStale[k]![index] = 0;
        this.clearPending(k, index);
        this.addWork(k, index, MERGE_MODE.WHOLE, NONE);
        this.stats.bricksMerged++;
      } else {
        this.addWork(k, index, MERGE_MODE.RESTORE, slot);
        this.stats.bricksRestored++;
      }
    }
  }

  private moverBrick(k: number, index: number): void {
    let slot = this.stash[k]![index]!;
    const fresh = this.pending[k]![index] !== PENDING_NONE || this.stashStale[k]![index] !== 0 || slot === NONE;
    this.clearPending(k, index);
    this.stashStale[k]![index] = 0;
    if (!fresh) {
      this.addWork(k, index, MERGE_MODE.FROM_STASH, slot);
      this.stats.bricksOverStash++;
      return;
    }
    if (slot === NONE && this.freeCount > 0) {
      slot = this.freeSlots[--this.freeCount]!;
      this.stash[k]![index] = slot;
    }
    this.stats.bricksMerged++;
    if (slot === NONE) {
      this.addWork(k, index, MERGE_MODE.WHOLE, NONE);
      this.stats.bricksWithoutStash++;
    } else {
      this.addWork(k, index, MERGE_MODE.STASH_STILL, slot);
      this.stats.bricksStashed++;
    }
  }

  private freeLater(slot: number): void {
    if (this.toFreeCount === this.toFree.length) this.toFree = grown(this.toFree, this.toFreeCount + 1);
    this.toFree[this.toFreeCount++] = slot;
  }

  /** Step 4: pending bricks, nearest clipmap first, within the budget. */
  private pendingWork(): void {
    let budget = this.bricksPerFrame;
    const B3 = this.brickTotal;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const q = this.queue[k]!, p = this.pending[k]!;
      while (this.queueLength[k]! > 0) {
        const index = q[this.queueHead[k]!]!;
        if (p[index] !== PENDING_NONE) {
          if (budget === 0) break;
          budget--;
          this.clearPending(k, index);
          this.addWork(k, index, MERGE_MODE.WHOLE, NONE);
          this.stats.bricksMerged++;
        }
        this.queueHead[k] = (this.queueHead[k]! + 1) % B3;
        this.queueLength[k]--;
      }
    }
  }

  private addWork(k: number, index: number, mode: number, slot: number): void {
    if ((this.workCount + 1) * 5 > this.work.length) this.work = grown(this.work, (this.workCount + 1) * 5);
    const B = this.bricksPerAxis, o = this.clipmaps[k]!.origin;
    const tx = index % B, ty = Math.floor(index / B) % B, tz = Math.floor(index / (B * B));
    const w = this.work, at = this.workCount * 5;
    w[at] = packBrickCoord(tx, ty, tz, k, mode);
    w[at + 1] = slot;
    // The world brick this texel brick holds now: the one in [origin, origin + B) that is texel mod B.
    for (let a = 0; a < 3; a++) {
      const t = a === 0 ? tx : a === 1 ? ty : tz;
      const ob = o[a]! / BRICK_VOXELS;
      w[at + 2 + a] = ob + toroidal(t - ob, B);
    }
    this.workCount++;
  }

  /** The work list grouped by clipmap into `bricks`, each brick's world box into its clipmap's region. */
  private group(): void {
    const n = this.workCount;
    if (n * BRICK.WORDS > this.bricks.length) this.bricks = grown(this.bricks, n * BRICK.WORDS);
    if (n * 3 > this.brickWorld.length) this.brickWorld = new Int32Array(Math.max(n * 3, this.brickWorld.length * 2));
    this.clipmapBricks.fill(0);
    for (let i = 0; i < n; i++) this.clipmapBricks[(this.work[i * 5]! >>> BRICK_COORD.CLIPMAP_SHIFT) & BRICK_COORD.CLIPMAP_MASK]++;
    let first = 0;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      this.clipmapFirst[k] = first;
      first += this.clipmapBricks[k]!;
      const r = this.workRegion, at = k * 6;
      r[at] = r[at + 1] = r[at + 2] = 0x7fffffff;
      r[at + 3] = r[at + 4] = r[at + 5] = -0x7fffffff;
    }
    const fill = this.clipmapBricks;
    fill.fill(0);
    const B = this.bricksPerAxis;
    for (let i = 0; i < n; i++) {
      const w = i * 5, coord = this.work[w]!;
      const k = (coord >>> BRICK_COORD.CLIPMAP_SHIFT) & BRICK_COORD.CLIPMAP_MASK;
      const slotIndex = this.clipmapFirst[k]! + fill[k]!++;
      const b = slotIndex * BRICK.WORDS;
      this.bricks[b + BRICK.COORD] = coord;
      this.bricks[b + BRICK.FIRST_PAIR] = 0;
      this.bricks[b + BRICK.PAIRS] = 0;
      this.bricks[b + BRICK.STASH] = this.work[w + 1]!;
      const index = (coord & BRICK_COORD.AXIS_MASK) + ((coord >>> BRICK_COORD.AXIS_BITS) & BRICK_COORD.AXIS_MASK) * B + ((coord >>> (2 * BRICK_COORD.AXIS_BITS)) & BRICK_COORD.AXIS_MASK) * B * B;
      this.workStamp[k]![index] = this.frame;
      this.workIndex[k]![index] = slotIndex;
      for (let a = 0; a < 3; a++) this.brickWorld[slotIndex * 3 + a] = this.work[w + 2 + a]! | 0;
      if ((coord & BRICK_COORD.RESTORE) !== 0) continue;
      const r = this.workRegion, at = k * 6;
      for (let a = 0; a < 3; a++) {
        const wb = this.work[w + 2 + a]! | 0;
        if (wb < r[at + a]!) r[at + a] = wb;
        if (wb > r[at + 3 + a]!) r[at + 3 + a] = wb;
      }
    }
    this.brickCount = n;
  }

  /**
   * Step 5: the region cull. One pass over the instances finds each one's bricks of the frame (`findPairs`); the pairs
   * are then listed by brick, each brick's in the order of the instances' rows.
   */
  private cull(instances: FieldInstanceSource): void {
    const n = this.brickCount;
    if (n > this.pairCounts.length) this.pairCounts = grown(this.pairCounts, n);
    this.pairCounts.fill(0, 0, n);
    this.pairCount = 0;
    if (n === 0) return;
    const total = this.findPairs(instances);
    let first = 0;
    for (let i = 0; i < n; i++) {
      const b = i * BRICK.WORDS;
      this.bricks[b + BRICK.FIRST_PAIR] = first;
      this.bricks[b + BRICK.PAIRS] = this.pairCounts[i]!;
      first += this.pairCounts[i]!;
      this.pairCounts[i] = 0;
    }
    if (total > this.pairs.length) this.pairs = grown(this.pairs, total);
    const found = this.found;
    for (let p = 0; p < total; p++) {
      const slot = found[p * 2]!;
      this.pairs[this.bricks[slot * BRICK.WORDS + BRICK.FIRST_PAIR]! + this.pairCounts[slot]!++] = found[p * 2 + 1]!;
    }
    this.pairCount = total;
  }

  /**
   * Every (brick of the frame, instance) pair into `found`, counted by brick in `pairCounts`; returns how many. An
   * instance takes whichever is fewer in a clipmap: the cells its box covers of the region the frame's bricks span, each
   * looked up, or that clipmap's bricks of the frame, each tested against the box. A terrain or a sea covers every cell
   * of every clipmap (4 × 32³ at a 256³ field) on a frame that merges a few hundred bricks.
   */
  private findPairs(instances: FieldInstanceSource): number {
    const r = this.range, box = this.box, B = this.bricksPerAxis, region = this.workRegion, bricks = this.bricks, world = this.brickWorld;
    const F = instances.f32, U = instances.u32;
    let found = this.found, total = 0;
    for (let row = 0; row < instances.capacity; row++) {
      const at = row * INSTANCE.WORDS;
      if (U[at + INSTANCE.SOURCE]! >>> INSTANCE_SOURCE.KIND_SHIFT === INSTANCE_SOURCE.NONE) continue;
      const moving = (U[at + INSTANCE.FLAGS]! & INSTANCE_FLAGS.MOVING) !== 0;
      let extent = 0;
      for (let a = 0; a < 3; a++) {
        box[a] = F[at + INSTANCE.BOX_MIN + a]!;
        box[a + 3] = F[at + INSTANCE.BOX_MAX + a]!;
        extent = Math.max(extent, box[a + 3]! - box[a]!);
      }
      for (let k = 0; k < FIELD_CLIPMAPS; k++) {
        const count = this.clipmapBricks[k]!;
        if (count === 0) continue;
        // Clipmaps 2 and 3 leave out instances smaller than a voxel (mergeRules' fieldSkipSmall).
        if (k >= 2 && extent < this.voxels[k]!) continue;
        if (!this.brickRange(k, box, 0, MERGE_MARGIN_VOXELS, r)) continue;
        const g = k * 6;
        const x0 = Math.max(r[0]!, region[g]!), x1 = Math.min(r[3]!, region[g + 3]!);
        const y0 = Math.max(r[1]!, region[g + 1]!), y1 = Math.min(r[4]!, region[g + 4]!);
        const z0 = Math.max(r[2]!, region[g + 2]!), z1 = Math.min(r[5]!, region[g + 5]!);
        if (x0 > x1 || y0 > y1 || z0 > z1) continue;
        if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) <= count) {
          const stamp = this.workStamp[k]!, index = this.workIndex[k]!, frame = this.frame;
          const tx0 = toroidal(x0, B);
          for (let z = z0; z <= z1; z++) {
            const tz = toroidal(z, B) * B * B;
            for (let y = y0; y <= y1; y++) {
              const row0 = tz + toroidal(y, B) * B;
              // The row of cells wraps where the texture does.
              for (let x = x0, tx = tx0; x <= x1; x++, tx = tx + 1 === B ? 0 : tx + 1) {
                const cell = row0 + tx;
                if (stamp[cell] !== frame) continue;
                const slot = index[cell]!;
                const coord = bricks[slot * BRICK.WORDS + BRICK.COORD]!;
                if ((coord & BRICK_COORD.RESTORE) !== 0) continue;
                if ((coord & BRICK_COORD.FROM_STASH) !== 0 && !moving) continue;
                if ((total + 1) * 2 > found.length) found = this.found = grown(found, (total + 1) * 2);
                found[total * 2] = slot;
                found[total * 2 + 1] = row;
                total++;
                this.pairCounts[slot]!++;
              }
            }
          }
          continue;
        }
        const first = this.clipmapFirst[k]!;
        for (let slot = first; slot < first + count; slot++) {
          const w = slot * 3;
          const x = world[w]!, y = world[w + 1]!, z = world[w + 2]!;
          if (x < x0 || x > x1 || y < y0 || y > y1 || z < z0 || z > z1) continue;
          const coord = bricks[slot * BRICK.WORDS + BRICK.COORD]!;
          if ((coord & BRICK_COORD.RESTORE) !== 0) continue;
          if ((coord & BRICK_COORD.FROM_STASH) !== 0 && !moving) continue;
          if ((total + 1) * 2 > found.length) found = this.found = grown(found, (total + 1) * 2);
          found[total * 2] = slot;
          found[total * 2 + 1] = row;
          total++;
          this.pairCounts[slot]!++;
        }
      }
    }
    return total;
  }
}
