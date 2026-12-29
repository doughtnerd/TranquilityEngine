/**
 * @internal The slots of the terrain details' instances as the render core reads them (task D17a part 2;
 * `docs/design/0827-render-core/layouts.md` §21): the layout of the host's one buffer of instances, what fills a slot,
 * and which slots of the buffer are whose.
 *
 * **The layout** is `native/render/crates/render-core/src/terrain/details/layout.rs`' (which has each word's meaning;
 * `terrainDetailSlots.test.ts` compares the numbers here with that file's, name for name): {@link DETAIL_SLOT_WORDS}
 * 32-bit words a slot. Slot 0 is zeros and nobody's. **A row's range** (a row of table 30: a chunk of one kind, drawn
 * with one mesh) is a head slot, then its instances:
 *
 * - an instance: the plugin's matrix (column-major, in the terrain's own space), whose four `w` lanes hold instead the
 *   instance's thinning random and its colour noise (floats), the slot of its row's head (a whole number, as a `u32`)
 *   and 0;
 * - a head: the row's index in table 30 (a `u32`), then the kind's sway, the share of its instances the tier keeps
 *   near the camera and the mesh's height in mesh units (floats); the rest 0.
 *
 * Pure: plain arrays in and out, no core call. `terrainDetails.ts` writes the buffer and the rows with them.
 */

/** Words (of 4 bytes) a slot. */
export const DETAIL_SLOT_WORDS = 16;
/** Bytes a slot. */
export const DETAIL_SLOT_BYTES = DETAIL_SLOT_WORDS * 4;
/** An instance's words that are not its matrix's: its thinning random, its colour noise and its head's slot. */
export const DETAIL_INSTANCE_RANDOM = 3;
export const DETAIL_INSTANCE_NOISE = 7;
export const DETAIL_INSTANCE_HEAD = 11;
/** A head's words: its row of table 30, its kind's sway, the tier's density and its mesh's height. */
export const DETAIL_HEAD_ROW = 0;
export const DETAIL_HEAD_WIND = 1;
export const DETAIL_HEAD_DENSITY = 2;
export const DETAIL_HEAD_HEIGHT = 3;

/** The floats of a matrix and of an instance's params, as the plugin hands them (`render/feature/terrain.ts`' `setChunk`). */
const MATRIX_FLOATS = 16;
const PARAM_FLOATS = 4;

/**
 * A head into slot `at` of `floats` and `words` (two views of the same bytes): row `row` of table 30, whose kind sways
 * by `sway`, keeps `density` of its instances near the camera and whose mesh is `height` mesh units tall.
 */
export function fillHead(floats: Float32Array, words: Uint32Array, at: number, row: number, sway: number, density: number, height: number): void {
  const o = at * DETAIL_SLOT_WORDS;
  words.fill(0, o, o + DETAIL_SLOT_WORDS);
  words[o + DETAIL_HEAD_ROW] = row;
  floats[o + DETAIL_HEAD_WIND] = sway;
  floats[o + DETAIL_HEAD_DENSITY] = density;
  floats[o + DETAIL_HEAD_HEIGHT] = height;
}

/**
 * `count` instances, from instance `first` of `matrices` (16 floats each) and `params` (4 each: the thinning random,
 * the colour noise), into the slots from `at` of `floats` and `words` (two views of the same bytes). `head` is the
 * slot of their row's head in the buffer.
 */
export function fillInstances(floats: Float32Array, words: Uint32Array, at: number, matrices: Float32Array, params: Float32Array, first: number, count: number, head: number): void {
  let o = at * DETAIL_SLOT_WORDS, m = first * MATRIX_FLOATS, p = first * PARAM_FLOATS;
  for (let i = 0; i < count; i++, o += DETAIL_SLOT_WORDS, m += MATRIX_FLOATS, p += PARAM_FLOATS) {
    for (let k = 0; k < MATRIX_FLOATS; k++) floats[o + k] = matrices[m + k]!;
    floats[o + DETAIL_INSTANCE_RANDOM] = params[p]!;
    floats[o + DETAIL_INSTANCE_NOISE] = params[p + 1]!;
    words[o + DETAIL_INSTANCE_HEAD] = head;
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
