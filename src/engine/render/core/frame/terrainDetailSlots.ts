/**
 * @internal The slots of the terrain details' instances as the render core reads them (task D17a part 2;
 * `docs/design/0827-render-core/layouts.md` §23): the layout of the host's one buffer of instances, what fills a slot,
 * and which slots of the buffer are whose.
 *
 * **The layout** is the layout's own (`render-abi`'s `terrain_detail_slot`, layout revision 13: the constants
 * `TERRAIN_DETAIL_SLOT_*` of `abi.generated.ts`, which `render-core/src/terrain/details/layout.rs` and its WGSL read
 * too): {@link DETAIL_SLOT_WORDS} 32-bit words a slot, **an instance a slot and nothing else**. Slot 0 is zeros and
 * nobody's (a row whose first instance is 0 has none). **A row's range** (a row of table 30: a chunk of one kind,
 * drawn with one mesh) is its instances, from `TerrainDetail.firstInstance`.
 *
 * An instance: the plugin's matrix (column-major, in the terrain's own space), whose four `w` lanes hold instead the
 * instance's thinning random and its colour noise (floats), its row's index in table 30 (a whole number, as a `u32`:
 * the core's vertex stage finds the row's record by it) and 0.
 *
 * (Until revision 13 a range began with a head slot: the row's index, the kind's sway, the tier's density and the
 * mesh's height. Those are the row's own columns now, and a row is one slot shorter.)
 *
 * Pure: plain arrays in and out, no core call. `terrainDetails.ts` writes the buffer and the rows with them.
 */
import { TERRAIN_DETAIL_SLOT_BYTES, TERRAIN_DETAIL_SLOT_NOISE, TERRAIN_DETAIL_SLOT_RANDOM, TERRAIN_DETAIL_SLOT_ROW } from "../abi";

/** Bytes a slot. */
export const DETAIL_SLOT_BYTES = TERRAIN_DETAIL_SLOT_BYTES;
/** Words (of 4 bytes) a slot. */
export const DETAIL_SLOT_WORDS = DETAIL_SLOT_BYTES / 4;
/** An instance's words that are not its matrix's: its thinning random, its colour noise and its row of table 30. */
export const DETAIL_INSTANCE_RANDOM = TERRAIN_DETAIL_SLOT_RANDOM;
export const DETAIL_INSTANCE_NOISE = TERRAIN_DETAIL_SLOT_NOISE;
export const DETAIL_INSTANCE_ROW = TERRAIN_DETAIL_SLOT_ROW;

/** The floats of a matrix and of an instance's params, as the plugin hands them (`render/feature/terrain.ts`' `setChunk`). */
const MATRIX_FLOATS = 16;
const PARAM_FLOATS = 4;

/**
 * `count` instances, from instance `first` of `matrices` (16 floats each) and `params` (4 each: the thinning random,
 * the colour noise), into the slots from `at` of `floats` and `words` (two views of the same bytes). `row` is their
 * row's index in table 30.
 */
export function fillInstances(floats: Float32Array, words: Uint32Array, at: number, matrices: Float32Array, params: Float32Array, first: number, count: number, row: number): void {
  let o = at * DETAIL_SLOT_WORDS, m = first * MATRIX_FLOATS, p = first * PARAM_FLOATS;
  for (let i = 0; i < count; i++, o += DETAIL_SLOT_WORDS, m += MATRIX_FLOATS, p += PARAM_FLOATS) {
    for (let k = 0; k < MATRIX_FLOATS; k++) floats[o + k] = matrices[m + k]!;
    floats[o + DETAIL_INSTANCE_RANDOM] = params[p]!;
    floats[o + DETAIL_INSTANCE_NOISE] = params[p + 1]!;
    words[o + DETAIL_INSTANCE_ROW] = row;
    words[o + 15] = 0;
  }
}

/**
 * Which slots of a buffer of `slots` slots are free: runs of slots handed out first-fit and given back, slot 0 never
 * handed out. A buffer that grows keeps every run where it was ({@link grow}).
 */
export class SlotRanges {
  /** The free runs, in slot order, no two touching: where each starts and how long it is. */
  private readonly at: number[] = [];
  private readonly length: number[] = [];
  private total: number;
  private held = 0;

  constructor(slots: number) {
    this.total = Math.max(1, Math.floor(slots));
    if (this.total > 1) {
      this.at.push(1);
      this.length.push(this.total - 1);
    }
  }

  /** The buffer's slots, slot 0 among them. */
  get slots(): number {
    return this.total;
  }

  /** The slots handed out and not given back. */
  get used(): number {
    return this.held;
  }

  /** A run of `count` slots: its first slot, or 0 when no free run is that long. */
  alloc(count: number): number {
    if (!(count > 0)) return 0;
    const at = this.at, length = this.length;
    for (let i = 0; i < at.length; i++) {
      if (length[i]! < count) continue;
      const first = at[i]!;
      if (length[i] === count) {
        at.splice(i, 1);
        length.splice(i, 1);
      } else {
        at[i] = first + count;
        length[i] = length[i]! - count;
      }
      this.held += count;
      return first;
    }
    return 0;
  }

  /** Gives back the run of `count` slots from `first`, as {@link alloc} handed it out. */
  free(first: number, count: number): void {
    if (!(first > 0) || !(count > 0)) return;
    const at = this.at, length = this.length;
    let i = 0;
    while (i < at.length && at[i]! < first) i++;
    this.held -= count;
    const joinsBefore = i > 0 && at[i - 1]! + length[i - 1]! === first;
    const joinsAfter = i < at.length && first + count === at[i];
    if (joinsBefore && joinsAfter) {
      length[i - 1] = length[i - 1]! + count + length[i]!;
      at.splice(i, 1);
      length.splice(i, 1);
    } else if (joinsBefore) length[i - 1] = length[i - 1]! + count;
    else if (joinsAfter) {
      at[i] = first;
      length[i] = length[i]! + count;
    } else {
      at.splice(i, 0, first);
      length.splice(i, 0, count);
    }
  }

  /** The buffer is `slots` slots now (never fewer than before): the new ones are free, every run stays where it was. */
  grow(slots: number): void {
    const more = Math.floor(slots) - this.total;
    if (!(more > 0)) return;
    const first = this.total;
    this.total += more;
    this.held += more; // (given back as a run: `free` joins it to a free run that ended the buffer)
    this.free(first, more);
  }
}
