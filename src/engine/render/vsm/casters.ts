/**
 * The caster table on the CPU (ADR 0782 §3 step 1, §4; wave-1 task T5): a row a caster (`layout.ts`'s `CASTER`), written
 * to the GPU only when it changed, and the frame's invalidation boxes (`DIRTY`) for `invalidate.ts`.
 *
 * **What invalidates.** A still caster (casting, not a mover) whose row changes in any way (moved, resized, its bin,
 * material, version, flags, or hidden or shown) dirties its old box and its new one (`STILL`: those pages are drawn
 * again); a caster that is removed, or stops being still (stops casting, becomes a mover), dirties its old box, and one
 * that becomes still dirties its new one. Every mover dirties its box each frame (`MOVER`: those pages are composed).
 * Still boxes wait in the queue until the next `upload`; past the table's `dirty` capacity the frame invalidates every
 * map instead (`overflowed`). Movers past what is left are dropped (their pages miss them for a frame).
 *
 * A steady frame allocates nothing: rows are written through views made once, and the dirty boxes through a view per
 * count, made the first time that count is uploaded. Internal: not public API.
 */
import type { GpuCommands } from "../gpuKernels/commands";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { VsmCasterId, VsmCasterState } from "./index";
import { CASTER, CASTER_FLAGS, DIRTY, DIRTY_KIND } from "./layout";

export class VsmCasterTable {
  private readonly rows: Uint32Array;
  private readonly rowFloats: Float32Array;
  private readonly rowViews: Uint32Array[];
  private readonly scratch = new Uint32Array(CASTER.WORDS);
  private readonly scratchFloats = new Float32Array(this.scratch.buffer);
  private readonly freeIds: Int32Array;
  private freeTop: number;
  private readonly changed: Uint8Array;
  private readonly changedIds: Int32Array;
  private changedCount = 0;
  /** Movers, and each caster's place in that list (−1: not a mover). */
  private readonly movers: Int32Array;
  private readonly moverAt: Int32Array;
  private moverCount = 0;
  /** The movers list changed since its last upload (`upload`'s `moverIds`). */
  private moversChanged = true;
  private readonly moverViews: (Int32Array | undefined)[] = [];
  private readonly boxes: Float32Array;
  private readonly boxWords: Uint32Array;
  private readonly boxViews: (Uint32Array | undefined)[] = [];
  private stillCount = 0;
  /** A rebase since the last upload (`rebase`). */
  private rebasing = false;
  private overflow = false;
  /** Movers' boxes given by `box` this frame (six numbers each), written after the rows' movers. */
  private readonly moverBoxes: Float32Array;
  private moverBoxCount = 0;
  /** How many casters are movers (live, casting, moving): the first ids of `upload`'s `moverIds`. */
  get moverTotal(): number {
    return this.moverCount;
  }

  /** The highest caster id handed out, plus one (`PARAMS.CASTERS`: the culling's width). */
  extent = 0;

  constructor(
    readonly capacity: number,
    readonly dirtyCapacity: number,
  ) {
    this.rows = new Uint32Array(capacity * CASTER.WORDS);
    this.rowFloats = new Float32Array(this.rows.buffer);
    this.rowViews = Array.from({ length: capacity }, (_, i) => this.rows.subarray(i * CASTER.WORDS, (i + 1) * CASTER.WORDS));
    this.freeIds = new Int32Array(capacity);
    for (let i = 0; i < capacity; i++) this.freeIds[i] = capacity - 1 - i;
    this.freeTop = capacity;
    this.changed = new Uint8Array(capacity);
    this.changedIds = new Int32Array(capacity);
    this.movers = new Int32Array(capacity);
    this.moverAt = new Int32Array(capacity).fill(-1);
    this.boxes = new Float32Array(Math.max(1, dirtyCapacity) * DIRTY.WORDS);
    this.boxWords = new Uint32Array(this.boxes.buffer);
    this.moverBoxes = new Float32Array(Math.max(1, dirtyCapacity) * 6);
  }

  add(): VsmCasterId | null {
    if (this.freeTop === 0) return null;
    const id = this.freeIds[--this.freeTop]!;
    this.extent = Math.max(this.extent, id + 1);
    return id;
  }

  set(id: VsmCasterId, state: VsmCasterState): void {
    const s = this.scratch, f = this.scratchFloats;
    for (let k = 0; k < 16; k++) f[CASTER.WORLD + k] = state.world[k]!;
    for (let k = 0; k < 3; k++) {
      f[CASTER.BOX_MIN + k] = state.boxMin[k]!;
      f[CASTER.BOX_MAX + k] = state.boxMax[k]!;
    }
    s[CASTER.BIN] = state.bin;
    s[CASTER.FLAGS] =
      CASTER_FLAGS.LIVE |
      (state.casts ? CASTER_FLAGS.CASTS : 0) |
      (state.cutout ? CASTER_FLAGS.CUTOUT : 0) |
      (state.mover ? CASTER_FLAGS.MOVER : 0) |
      (state.mirrored ? CASTER_FLAGS.MIRRORED : 0) |
      (state.hidden ? CASTER_FLAGS.HIDDEN : 0);
    s[CASTER.GEOMETRY] = state.geometry;
    s[CASTER.MATERIAL] = state.material;
    s[CASTER.VERSION] = state.version;
    s[CASTER.MIN_LEVEL] = state.minLevel ?? 0;
    this.replace(id);
  }

  remove(id: VsmCasterId): void {
    if ((this.rows[id * CASTER.WORDS + CASTER.FLAGS]! & CASTER_FLAGS.LIVE) === 0) return;
    this.scratch.fill(0);
    this.replace(id);
    this.freeIds[this.freeTop++] = id;
  }

  /**
   * The render origin moved by (`dx`, `dy`, `dz`) m (new − old; ADR 0786 §3.2): every live row's matrix and box move by
   * the opposite, as the space did, and are uploaded again; still boxes not yet uploaded move too. Not a change of any
   * caster: nothing is dirtied (the maps' pages don't move with the space, `maps.ts`). Until the next `upload`, a row
   * its feed sets again at the same place in the new space (differing from the moved one by f32 rounding, at most
   * `SAME_BOX`) is taken without dirtying either.
   */
  rebase(dx: number, dy: number, dz: number): void {
    this.rebasing = true;
    const f = this.rowFloats;
    for (let id = 0; id < this.extent; id++) {
      const at = id * CASTER.WORDS;
      if ((this.rows[at + CASTER.FLAGS]! & CASTER_FLAGS.LIVE) === 0) continue;
      f[at + CASTER.WORLD + 12] -= dx; f[at + CASTER.WORLD + 13] -= dy; f[at + CASTER.WORLD + 14] -= dz;
      f[at + CASTER.BOX_MIN] -= dx; f[at + CASTER.BOX_MIN + 1] -= dy; f[at + CASTER.BOX_MIN + 2] -= dz;
      f[at + CASTER.BOX_MAX] -= dx; f[at + CASTER.BOX_MAX + 1] -= dy; f[at + CASTER.BOX_MAX + 2] -= dz;
      if (!this.changed[id]) {
        this.changed[id] = 1;
        this.changedIds[this.changedCount++] = id;
      }
    }
    for (let i = 0; i < Math.min(this.stillCount, this.dirtyCapacity); i++) {
      const b = i * DIRTY.WORDS;
      this.boxes[b + DIRTY.BOX_MIN] -= dx; this.boxes[b + DIRTY.BOX_MIN + 1] -= dy; this.boxes[b + DIRTY.BOX_MIN + 2] -= dz;
      this.boxes[b + DIRTY.BOX_MAX] -= dx; this.boxes[b + DIRTY.BOX_MAX + 1] -= dy; this.boxes[b + DIRTY.BOX_MAX + 2] -= dz;
    }
  }

  /**
   * A box of a caster without a row (min x, y, z, max x, y, z from `o`): a still one's change (queued as a row's still
   * boxes are) or where a mover stands this frame (written after the rows' movers, while there is room).
   */
  box(box: ArrayLike<number>, o: number, mover: boolean): void {
    if (mover) {
      if (this.moverBoxCount >= this.dirtyCapacity) return;
      const at = this.moverBoxCount++ * 6;
      for (let k = 0; k < 6; k++) this.moverBoxes[at + k] = box[o + k]!;
      return;
    }
    if (this.stillCount < this.dirtyCapacity) {
      const b = this.stillCount * DIRTY.WORDS;
      for (let k = 0; k < 3; k++) {
        this.boxes[b + DIRTY.BOX_MIN + k] = box[o + k]!;
        this.boxes[b + DIRTY.BOX_MAX + k] = box[o + 3 + k]!;
      }
      this.boxWords[b + DIRTY.KIND] = DIRTY_KIND.STILL;
      this.boxWords[b + DIRTY.PAD] = 0;
    }
    this.stillCount++;
  }

  /** The boxes `upload` wrote this frame overflowed the dirty capacity: every map is invalidated. */
  get overflowed(): boolean {
    return this.overflow;
  }

  /**
   * Writes the changed rows into `rows`, and this frame's dirty boxes (still ones queued since the last upload, then
   * every mover's) into `dirty`; returns how many boxes it wrote. With `moverIds`, the movers' ids too when their list
   * changed (ADR 0794: the compose pages' culling walks `movers` of them).
   */
  upload(commands: GpuCommands, rows: GpuBuffer, dirty: GpuBuffer, moverIds?: GpuBuffer): number {
    this.rebasing = false;
    if (moverIds && this.moversChanged && this.moverCount > 0) {
      let view = this.moverViews[this.moverCount];
      if (!view) this.moverViews[this.moverCount] = view = this.movers.subarray(0, this.moverCount);
      commands.write(moverIds, 0, view);
    }
    this.moversChanged = false;
    for (let i = 0; i < this.changedCount; i++) {
      const id = this.changedIds[i]!;
      this.changed[id] = 0;
      commands.write(rows, id * CASTER.WORDS * 4, this.rowViews[id]!);
    }
    this.changedCount = 0;
    this.overflow = this.stillCount > this.dirtyCapacity;
    let n = Math.min(this.stillCount, this.dirtyCapacity);
    for (let i = 0; i < this.moverCount && n < this.dirtyCapacity; i++) {
      const at = this.movers[i]! * CASTER.WORDS;
      this.writeBox(n++, this.rowFloats, at, DIRTY_KIND.MOVER);
    }
    for (let i = 0; i < this.moverBoxCount && n < this.dirtyCapacity; i++) {
      const b = n++ * DIRTY.WORDS;
      for (let k = 0; k < 3; k++) {
        this.boxes[b + DIRTY.BOX_MIN + k] = this.moverBoxes[i * 6 + k]!;
        this.boxes[b + DIRTY.BOX_MAX + k] = this.moverBoxes[i * 6 + 3 + k]!;
      }
      this.boxWords[b + DIRTY.KIND] = DIRTY_KIND.MOVER;
      this.boxWords[b + DIRTY.PAD] = 0;
    }
    this.moverBoxCount = 0;
    this.stillCount = 0;
    if (n > 0) {
      let view = this.boxViews[n];
      if (!view) this.boxViews[n] = view = this.boxWords.subarray(0, n * DIRTY.WORDS);
      commands.write(dirty, 0, view);
    }
    return n;
  }

  /** Takes the scratch row for caster `id`: queues the boxes the change dirties, the row's upload, its mover membership. */
  private replace(id: number): void {
    const at = id * CASTER.WORDS, next = this.scratch;
    let same = true;
    for (let k = 0; k < CASTER.WORDS && same; k++) same = this.rows[at + k] === next[k];
    if (same) return;
    if (this.rebasing && samePlace(this.rows, this.rowFloats, at, next, this.scratchFloats)) {
      // The same caster at the same place, rounded differently (set again after a rebase): uploaded, nothing dirtied.
      this.rows.set(next, at);
      if (!this.changed[id]) {
        this.changed[id] = 1;
        this.changedIds[this.changedCount++] = id;
      }
      return;
    }
    const wasStill = still(this.rows[at + CASTER.FLAGS]!);
    const isStill = still(next[CASTER.FLAGS]!);
    const moved = !sameBox(this.rowFloats, at, this.scratchFloats);
    if (wasStill) this.queueStill(this.rowFloats, at);
    this.rows.set(next, at);
    if (isStill && (!wasStill || moved)) this.queueStill(this.rowFloats, at);
    const mover = (next[CASTER.FLAGS]! & (CASTER_FLAGS.LIVE | CASTER_FLAGS.CASTS | CASTER_FLAGS.MOVER)) === (CASTER_FLAGS.LIVE | CASTER_FLAGS.CASTS | CASTER_FLAGS.MOVER);
    this.setMover(id, mover);
    if (!this.changed[id]) {
      this.changed[id] = 1;
      this.changedIds[this.changedCount++] = id;
    }
  }

  private queueStill(rows: Float32Array, at: number): void {
    if (this.stillCount < this.dirtyCapacity) this.writeBox(this.stillCount, rows, at, DIRTY_KIND.STILL);
    this.stillCount++;
  }

  private writeBox(i: number, rows: Float32Array, at: number, kind: number): void {
    const b = i * DIRTY.WORDS;
    for (let k = 0; k < 3; k++) {
      this.boxes[b + DIRTY.BOX_MIN + k] = rows[at + CASTER.BOX_MIN + k]!;
      this.boxes[b + DIRTY.BOX_MAX + k] = rows[at + CASTER.BOX_MAX + k]!;
    }
    this.boxWords[b + DIRTY.KIND] = kind;
    this.boxWords[b + DIRTY.PAD] = 0;
  }

  private setMover(id: number, mover: boolean): void {
    const at = this.moverAt[id]!;
    if (mover === at >= 0) return;
    this.moversChanged = true;
    if (mover) {
      this.moverAt[id] = this.moverCount;
      this.movers[this.moverCount++] = id;
      return;
    }
    const last = this.movers[--this.moverCount]!;
    this.movers[at] = last;
    this.moverAt[last] = at;
    this.moverAt[id] = -1;
  }
}

/** A row whose caster is drawn into the static pool (live, casting, not a mover; hidden ones too, so showing them dirties). */
function still(flags: number): boolean {
  return (flags & (CASTER_FLAGS.LIVE | CASTER_FLAGS.CASTS | CASTER_FLAGS.MOVER)) === (CASTER_FLAGS.LIVE | CASTER_FLAGS.CASTS);
}

/** Whether row `at` of `rows` has the box of `row` (a single row). */
function sameBox(rows: Float32Array, at: number, row: Float32Array): boolean {
  for (let k = 0; k < 3; k++) {
    if (rows[at + CASTER.BOX_MIN + k] !== row[CASTER.BOX_MIN + k] || rows[at + CASTER.BOX_MAX + k] !== row[CASTER.BOX_MAX + k]) return false;
  }
  return true;
}

/** Whether row `at` is `next` but for its translation and box moving by at most `SAME_BOX` m. */
function samePlace(rows: Uint32Array, floats: Float32Array, at: number, next: Uint32Array, nextFloats: Float32Array): boolean {
  for (let k = 0; k < CASTER.WORDS; k++) {
    if (rows[at + k] === next[k]) continue;
    const placed = (k >= CASTER.WORLD + 12 && k < CASTER.WORLD + 15) || (k >= CASTER.BOX_MIN && k < CASTER.BOX_MIN + 3) || (k >= CASTER.BOX_MAX && k < CASTER.BOX_MAX + 3);
    if (!placed || !(Math.abs(floats[at + k]! - nextFloats[k]!) <= SAME_BOX)) return false;
  }
  return true;
}

/** How far (m) a caster set again on a rebase frame may sit from its moved row and still be the same place. */
const SAME_BOX = 1e-3;
