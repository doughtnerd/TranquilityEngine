/**
 * @internal OpenEXR's PIZ (task D13a), undone: a block's 16-bit words, renumbered so that those it uses come first,
 * put through a Haar wavelet, then a Huffman code with runs (OpenEXR's `internal_piz.c`, `internal_huf.c`).
 *
 * A packed block is: the first and last byte used of a map of which of the 65,536 words are in it, those bytes, the
 * Huffman data's length, and that data: its first and last symbol, two numbers of which one is its length in bits, a
 * length of code for each symbol, and the codes. The last symbol is a run: the word before it, repeated as often as
 * the 8 bits after it say. A float is two words, each half of the bits a plane of its own to the wavelet.
 *
 * A hostile block: each read is checked against the block's end, a code that isn't a prefix code is refused, and
 * what is made is the block's rows (which the caller has bounded) and no more.
 */

/** Words there are; and symbols: a run besides. */
const WORDS = 0x10000, SYMBOLS = WORDS + 1;
/** A code's bits at most, and the bits looked up at once. */
const LONGEST = 58, LOOK = 14;
/** The lengths that say "no code" many times: 59 to 62 for 2 to 5 symbols, 63 for 6 and what the next 8 bits say. */
const ZEROS = 59, MANY_ZEROS = 63;

const cut = (): Error => new Error("the file is cut short");
const broken = (): Error => new Error("a block's PIZ code is broken");

/** Bits in turn, the highest of a byte first, from byte `at` up to bit `end`. */
class Bits {
  /** The next bit's place. */
  at: number;
  constructor(private readonly bytes: Uint8Array, from: number, readonly end: number) {
    this.at = from * 8;
  }
  /** The next `count` bits (17 at most), and zeros past the bytes' end; they stay next. */
  peek(count: number): number {
    const { bytes, at } = this, i = at >> 3;
    return ((((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)) >> (24 - (at & 7) - count)) & ((1 << count) - 1);
  }
  skip(count: number): void {
    if ((this.at += count) > this.end) throw cut();
  }
  take(count: number): number {
    const bits = this.peek(count);
    this.skip(count);
    return bits;
  }
}

/**
 * The canonical code of the lengths `bits` gives for symbols `first` to `last`: of codes of one length the numbers
 * rise with the symbols, and a longer code's first bits are a lower number than any code of their length.
 */
function codeOf(bits: Bits, first: number, last: number): (bits: Bits) => number {
  const lengths = new Uint8Array(SYMBOLS), counts = new Int32Array(LONGEST + 2);
  for (let s = first; s <= last; s++) {
    const length = bits.take(6);
    if (length >= ZEROS) {
      s += length === MANY_ZEROS ? bits.take(8) + 5 : length - ZEROS + 1;
      if (s > last) throw broken();
    } else if ((lengths[s] = length)) counts[length]!++;
  }
  // By length: the first code, and where its symbols start in `sorted`.
  const codes = new Int32Array(LONGEST + 2), starts = new Int32Array(LONGEST + 2);
  for (let length = LONGEST; length > 0; length--) {
    const longer = codes[length + 1]! + counts[length + 1]!;
    if (longer & 1) throw broken(); // half of a pair: its first bits would be a code as well
    codes[length] = longer >> 1;
    starts[length] = starts[length + 1]! + counts[length + 1]!;
  }
  if (codes[1]! + counts[1]! > 2) throw broken(); // more codes than there is room for
  const sorted = new Int32Array(starts[1]! + counts[1]!), next = starts.slice();
  for (let s = first; s <= last; s++) if (lengths[s]) sorted[next[lengths[s]!]!++] = s;
  // What the next bits begin with, by all their values: a symbol × 16 + its code's length, or 0 for a longer code.
  const look = new Int32Array(1 << LOOK);
  for (let length = 1; length <= LOOK; length++) {
    const wide = 1 << (LOOK - length);
    for (let i = 0; i < counts[length]!; i++) look.fill(sorted[starts[length]! + i]! * 16 + length, (codes[length]! + i) * wide, (codes[length]! + i + 1) * wide);
  }
  return (from) => {
    let code = from.peek(LOOK);
    const found = look[code]!;
    if (found) {
      from.skip(found & 15);
      return found >> 4;
    }
    from.skip(LOOK);
    for (let length = LOOK + 1; length <= LONGEST; length++) {
      code = code * 2 + from.take(1);
      const i = code - codes[length]!;
      if (i < 0) continue;
      if (i < counts[length]!) return sorted[starts[length]! + i]!;
      break;
    }
    throw broken();
  };
}

/** The Huffman data `packed`, as exactly `size` words. */
function unhuffman(packed: Uint8Array, size: number): Uint16Array {
  if (packed.length < 20) throw cut();
  const view = new DataView(packed.buffer, packed.byteOffset, packed.length);
  const first = view.getUint32(0, true), run = view.getUint32(4, true), length = view.getUint32(12, true);
  if (run >= SYMBOLS || first > run) throw broken();
  const head = new Bits(packed, 20, packed.length * 8), symbol = codeOf(head, first, run);
  const from = (head.at + 7) >> 3; // the codes start at a byte
  if (length > (packed.length - from) * 8) throw cut();
  const bits = new Bits(packed, from, from * 8 + length), out = new Uint16Array(size);
  let to = 0;
  while (bits.at < bits.end) {
    const s = symbol(bits);
    if (s !== run) {
      if (to === size) throw new Error("a block holds more than its rows");
      out[to++] = s;
      continue;
    }
    const count = bits.take(8);
    if (!to) throw broken();
    if (to + count > size) throw new Error("a block holds more than its rows");
    out.fill(out[to - 1]!, to, to + count);
    to += count;
  }
  if (to !== size) throw new Error("a block holds less than its rows");
  return out;
}

/**
 * Undoes the wavelet of one plane of `data`: `across` × `down` words from `from`, `step` apart in a row and `line`
 * from row to row. `narrow`: every word is below 2^14, whose sums and differences are kept as signed numbers.
 */
function unwavelet(data: Uint16Array, from: number, across: number, step: number, down: number, line: number, narrow: boolean): void {
  /** A mean and a difference at two places, made the two words they are of. */
  const undo = (a: number, b: number): void => {
    const mean = data[a]!, by = data[b]!;
    if (narrow) {
      const d = (by << 16) >> 16, first = mean + (d & 1) + (d >> 1);
      data[a] = first;
      data[b] = first - d;
    } else {
      const second = (mean - (by >> 1)) & 0xffff;
      data[b] = second;
      data[a] = by + second - 0x8000;
    }
  };
  let pair = 1;
  while (pair * 2 <= Math.min(across, down)) pair *= 2;
  for (; pair > 1; pair /= 2) {
    const half = pair / 2, right = half * step, below = half * line;
    let y = 0;
    for (; y + pair <= down; y += pair) {
      let x = 0, at = from + y * line;
      for (; x + pair <= across; x += pair, at += pair * step) {
        undo(at, at + below);
        undo(at + right, at + right + below);
        undo(at, at + right);
        undo(at + below, at + below + right);
      }
      if (across & half) undo(at, at + below);
    }
    if (down & half) for (let x = 0, at = from + y * line; x + pair <= across; x += pair, at += pair * step) undo(at, at + right);
  }
}

/**
 * The PIZ block `packed` as its rows are when they aren't packed: `rows` rows of `width` texels, a row each channel's
 * texels in turn. `words` is how many 16-bit words a texel of each channel is.
 */
export function unpackPiz(packed: Uint8Array, width: number, rows: number, words: readonly number[]): Uint8Array {
  const view = new DataView(packed.buffer, packed.byteOffset, packed.length);
  if (packed.length < 4) throw cut();
  const low = view.getUint16(0, true), high = view.getUint16(2, true);
  if (high >= WORDS / 8) throw broken();
  const used = packed.subarray(4, low <= high ? 5 + high - low : 4), at = 4 + used.length;
  if (at + 4 > packed.length || used.length !== Math.max(0, 1 + high - low)) throw cut();
  // the words in use by their new number: 0 always is
  const word = new Uint16Array(WORDS);
  let most = 0;
  used.forEach((bits, i) => {
    for (let b = 0, value = (low + i) * 8; b < 8; b++, value++) if (value && bits & (1 << b)) word[++most] = value;
  });
  const length = view.getInt32(at, true);
  if (length < 0 || at + 4 + length > packed.length) throw cut();
  const line = width * words.reduce((sum, n) => sum + n, 0);
  const data = unhuffman(packed.subarray(at + 4, at + 4 + length), line * rows), out = new Uint16Array(line * rows);
  let from = 0, before = 0;
  for (const n of words) {
    const wide = width * n;
    for (let plane = 0; plane < n; plane++) unwavelet(data, from + plane, width, n, rows, wide, most < 1 << 14);
    for (let y = 0; y < rows; y++, from += wide) for (let i = 0; i < wide; i++) out[y * line + before + i] = word[data[from + i]!]!;
    before += wide;
  }
  return new Uint8Array(out.buffer);
}
