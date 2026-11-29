// Little-endian byte cursors for small binary record codecs: `ByteOut` writes into a buffer that grows, `ByteIn` reads
// untrusted bytes and throws `ByteReadError` (never misreads) when a field runs past the end or a string is too long or
// isn't UTF-8. Strings are a u16 byte length then UTF-8, cut on a code-point boundary to the codec's cap when written
// (`utf8Prefix`; `utf8PrefixString` is the same cut for a string, ADR 0524). Pure; no engine state.

const enc = new TextEncoder();
const fatal = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** UTF-8 of `s` cut to at most `maxBytes` bytes on a code-point boundary (never half a character). */
export function utf8Prefix(s: string, maxBytes: number): Uint8Array {
  const b = enc.encode(s);
  return b.byteLength <= maxBytes ? b : b.subarray(0, codePointCut(b, maxBytes));
}

/** `s` cut to at most `maxBytes` bytes of UTF-8 on a code-point boundary, as a string: `s` itself when it fits. */
export function utf8PrefixString(s: string, maxBytes: number): string {
  const b = enc.encode(s);
  return b.byteLength <= maxBytes ? s : fatal.decode(b.subarray(0, codePointCut(b, maxBytes)));
}

/** The longest length at most `maxBytes` that ends `b` (valid UTF-8, longer than that) between two code points. */
function codePointCut(b: Uint8Array, maxBytes: number): number {
  let end = maxBytes;
  while (end > 0 && (b[end]! & 0xc0) === 0x80) end--;
  return end;
}

/** Bytes that don't read back as the record they should be; a codec also throws it for its own checks. */
export class ByteReadError extends Error {}

/** Writes fields one after another into a buffer that grows; `done` returns the bytes written. */
export class ByteOut {
  private bytes: Uint8Array;
  private view: DataView;
  private at = 0;
  constructor(capacity = 256) {
    this.bytes = new Uint8Array(capacity);
    this.view = new DataView(this.bytes.buffer);
  }
  private room(n: number): void {
    if (this.at + n <= this.bytes.byteLength) return;
    const grown = new Uint8Array(Math.max(this.bytes.byteLength * 2, this.at + n));
    grown.set(this.bytes);
    this.bytes = grown;
    this.view = new DataView(grown.buffer);
  }
  u8(n: number): void { this.room(1); this.view.setUint8(this.at, n); this.at += 1; }
  u16(n: number): void { this.room(2); this.view.setUint16(this.at, n, true); this.at += 2; }
  u32(n: number): void { this.room(4); this.view.setUint32(this.at, n >>> 0, true); this.at += 4; }
  i32(n: number): void { this.room(4); this.view.setInt32(this.at, n | 0, true); this.at += 4; }
  f64(x: number): void { this.room(8); this.view.setFloat64(this.at, x, true); this.at += 8; }
  raw(b: Uint8Array): void { this.room(b.byteLength); this.bytes.set(b, this.at); this.at += b.byteLength; }
  /** A u16 byte length then the UTF-8 of `s`, cut to `maxBytes`. */
  text(s: string, maxBytes: number): void {
    const b = utf8Prefix(s, maxBytes);
    this.u16(b.byteLength);
    this.raw(b);
  }
  done(): Uint8Array { return this.bytes.slice(0, this.at); }
}

/** Reads fields one after another; every read past the end throws `ByteReadError`. */
export class ByteIn {
  private at = 0;
  private readonly view: DataView;
  constructor(private readonly bytes: Uint8Array) { this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  /** Bytes not read yet. */
  get left(): number { return this.bytes.byteLength - this.at; }
  private need(n: number): void { if (this.at + n > this.bytes.byteLength) throw new ByteReadError(`cut off at byte ${this.at}`); }
  u8(): number { this.need(1); return this.view.getUint8(this.at++); }
  u16(): number { this.need(2); const v = this.view.getUint16(this.at, true); this.at += 2; return v; }
  u32(): number { this.need(4); const v = this.view.getUint32(this.at, true); this.at += 4; return v; }
  i32(): number { this.need(4); const v = this.view.getInt32(this.at, true); this.at += 4; return v; }
  f64(): number { this.need(8); const v = this.view.getFloat64(this.at, true); this.at += 8; return v; }
  /** The next `n` bytes (a view, not a copy). */
  raw(n: number): Uint8Array { this.need(n); const b = this.bytes.subarray(this.at, this.at + n); this.at += n; return b; }
  /** A u16 byte length then UTF-8; longer than `maxBytes` or not UTF-8 is refused. */
  text(maxBytes: number): string {
    const n = this.u16();
    if (n > maxBytes) throw new ByteReadError(`a string of ${n} bytes`);
    const b = this.raw(n);
    try {
      return fatal.decode(b);
    } catch {
      throw new ByteReadError("a string isn't UTF-8");
    }
  }
}
