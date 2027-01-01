/**
 * Which lights went and which came between two states of the light table (ADR 0783 §5, K129): what the temporal filter
 * takes out of a pixel's history and puts into it (`denoise.ts`), so a light the host took away is gone from the picture
 * in the frame it goes, and one that did not change keeps its history. Internal.
 *
 * A light that changed (its strength, its place) is one that went and one that came. Rows are matched by what they say of
 * the light's light, wherever they stand in the table: a light's row moves when one before it goes. Its virtual map's row
 * and how strongly it lights the fog are not part of it.
 *
 * **Per frame** nothing is allocated, and nothing is compared while no row changed; the marks grow with the table.
 */
import { LIGHT, LIGHT_FLAGS, NONE } from "./layout";

/**
 * The most lights told of a frame that went, and as many that came. Every pixel looks at each, so this bounds what a frame
 * of many changes costs; the change of the lights past it is found by the filter's own clamp, as a shadow's is.
 */
export const MAX_CHANGES = 256;

/** What of `LIGHT.FLAGS` is of a light's light: not its map's bit, nor its share of the fog above the shape's bits. */
const LIT_FLAGS = ((1 << LIGHT_FLAGS.FOG_SHIFT) - 1) & ~LIGHT_FLAGS.VIRTUAL_MAP;

/** Word `word` of the row at `at`, as far as it is of the light's light. */
function lit(words: Uint32Array, at: number, word: number): number {
  const v = words[at + word]!;
  return word === LIGHT.FLAGS ? v & LIT_FLAGS : word === LIGHT.VIRTUAL_MAP ? NONE : v;
}

function sameLight(a: Uint32Array, rowA: number, b: Uint32Array, rowB: number): boolean {
  for (let w = 0; w < LIGHT.WORDS; w++) if (lit(a, rowA * LIGHT.WORDS, w) !== lit(b, rowB * LIGHT.WORDS, w)) return false;
  return true;
}

function hashOf(words: Uint32Array, row: number): number {
  let h = 0x811c9dc5;
  for (let w = 0; w < LIGHT.WORDS; w++) h = Math.imul(h ^ lit(words, row * LIGHT.WORDS, w), 0x01000193) ^ (h >>> 15);
  return h;
}

export class LightChanges {
  /** The rows of the lights that went, from row 0, and of those that came, from row `MAX_CHANGES`. */
  readonly rows = new Uint32Array(2 * MAX_CHANGES * LIGHT.WORDS);
  gone = 0;
  came = 0;
  /** The rows before by their hash: each chain's first row and each row's next, plus one (0: none). */
  private heads = new Uint32Array(0);
  private nexts = new Uint32Array(0);

  /** Finds what changed from the first `countBefore` rows of `before` to the first `countNow` of `now`. */
  find(before: Uint32Array, countBefore: number, now: Uint32Array, countNow: number): void {
    this.gone = this.came = 0;
    // What both begin with and what both end with did not change.
    const least = Math.min(countBefore, countNow);
    let first = 0, last = 0;
    while (first < least && sameLight(before, first, now, first)) first++;
    while (last < least - first && sameLight(before, countBefore - 1 - last, now, countNow - 1 - last)) last++;
    if (this.heads.length < Math.max(countBefore, 1)) {
      const size = 2 ** Math.ceil(Math.log2(Math.max(64, countBefore)));
      this.heads = new Uint32Array(size);
      this.nexts = new Uint32Array(size);
    }
    const { heads, nexts } = this, mask = heads.length - 1;
    heads.fill(0);
    for (let i = first; i < countBefore - last; i++) {
      const h = hashOf(before, i) & mask;
      nexts[i] = heads[h]!;
      heads[h] = i + 1;
    }
    // A light that is still there is taken out of its chain: what stays in them went.
    for (let i = first; i < countNow - last; i++) {
      const h = hashOf(now, i) & mask;
      let from = 0, at = heads[h]!;
      while (at !== 0 && !sameLight(before, at - 1, now, i)) {
        from = at;
        at = nexts[at - 1]!;
      }
      if (at === 0) this.came += this.put(MAX_CHANGES, this.came, now, i);
      else if (from === 0) heads[h] = nexts[at - 1]!;
      else nexts[from - 1] = nexts[at - 1]!;
    }
    for (const head of heads) for (let at = head; at !== 0; at = nexts[at - 1]!) this.gone += this.put(0, this.gone, before, at - 1);
  }

  /** Puts row `row` of `words` at place `count` from row `first`; 0 where there is no room. */
  private put(first: number, count: number, words: Uint32Array, row: number): number {
    if (count >= MAX_CHANGES) return 0;
    const from = row * LIGHT.WORDS, to = (first + count) * LIGHT.WORDS;
    for (let w = 0; w < LIGHT.WORDS; w++) this.rows[to + w] = words[from + w]!;
    return 1;
  }
}
