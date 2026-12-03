/**
 * A bounded intern table for decoded strings (ADR 0680): a fixed number of slots, grouped in sets by a hash of the
 * bytes, so equal byte strings decode to one shared JS string and a value seen recently is found without decoding
 * again. When a set is full the least recently used string in it is evicted, so unique strings (chat lines,
 * generated names) can't grow it. Lookups compare the stored string with the bytes directly, allocating nothing; only
 * a miss decodes. Generic and pure.
 */
import { FNV1A_OFFSET, fnv1aWord } from "../hash";
import { decodeUtf8, encodeUtf8Into, equalsUtf8, utf8ByteLength } from "./utf8";

/** FNV-1a (32 bits, unsigned) over `length` bytes at `bytes[offset]`, without copying them. */
export function hashBytes(bytes: Uint8Array, offset: number, length: number): number {
  let h = FNV1A_OFFSET;
  for (let i = offset, end = offset + length; i < end; i++) h = fnv1aWord(h, bytes[i]!);
  return h >>> 0;
}

export interface InternTableOptions {
  /** Sets of slots, rounded up to a power of two. Default 512. */
  readonly sets?: number;
  /** Slots per set. Default 4. */
  readonly ways?: number;
}

export class InternTable {
  /** Strings held at most. */
  readonly capacity: number;
  private readonly mask: number;
  private readonly ways: number;
  private readonly hashes: Uint32Array;
  private readonly stamps: Uint32Array;
  private readonly strings: (string | undefined)[];
  private clock = 0;
  private misses = 0;

  constructor(options: InternTableOptions = {}) {
    let sets = 1;
    while (sets < (options.sets ?? 512)) sets *= 2;
    this.ways = Math.max(1, options.ways ?? 4);
    this.mask = sets - 1;
    this.capacity = sets * this.ways;
    this.hashes = new Uint32Array(this.capacity);
    this.stamps = new Uint32Array(this.capacity);
    this.strings = new Array<string | undefined>(this.capacity).fill(undefined);
  }

  /** The string the `length` UTF-8 bytes at `bytes[offset]` hold: the one already in the table, or newly decoded. */
  get(bytes: Uint8Array, offset: number, length: number): string {
    if (length === 0) return "";
    const h = hashBytes(bytes, offset, length);
    const base = (h & this.mask) * this.ways;
    let victim = base;
    for (let i = base; i < base + this.ways; i++) {
      const s = this.strings[i];
      if (s === undefined) {
        victim = i;
        break;
      }
      if (this.hashes[i] === h && equalsUtf8(s, bytes, offset, length)) {
        this.stamps[i] = ++this.clock;
        return s;
      }
      if (this.stamps[i]! < this.stamps[victim]!) victim = i;
    }
    const s = decodeUtf8(bytes, offset, length);
    this.misses++;
    this.hashes[victim] = h;
    this.stamps[victim] = ++this.clock;
    this.strings[victim] = s;
    return s;
  }

  /** How many lookups had to decode (a miss), since the table was made. */
  get decodes(): number {
    return this.misses;
  }

  /** How many strings the table holds now. */
  get size(): number {
    let n = 0;
    for (const s of this.strings) if (s !== undefined) n++;
    return n;
  }
}

/**
 * UTF-8 encodings of strings, made on first use and kept (ADR 0680: a comparison literal is encoded once). Bounded:
 * once it holds `limit` strings it starts again empty, so strings passed in from data can't grow it without limit.
 */
export class EncodedStrings {
  private readonly map = new Map<string, Uint8Array>();

  constructor(private readonly limit = 1024) {}

  /** `text`'s UTF-8 bytes. Don't change them: they're shared. */
  get(text: string): Uint8Array {
    let bytes = this.map.get(text);
    if (bytes) return bytes;
    if (this.map.size >= this.limit) this.map.clear();
    bytes = new Uint8Array(utf8ByteLength(text));
    encodeUtf8Into(text, bytes, 0, bytes.length);
    this.map.set(text, bytes);
    return bytes;
  }
}
