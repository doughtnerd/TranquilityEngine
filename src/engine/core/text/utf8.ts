/**
 * UTF-8 without `TextEncoder`/`TextDecoder` (ADR 0680): encoding straight into a caller's bytes (no temporary arrays),
 * the byte length of a string, decoding a byte range, and comparing a string with a byte range without decoding.
 * Lone surrogates encode as U+FFFD, as `TextEncoder` does; malformed bytes decode as U+FFFD, as `TextDecoder` does.
 * Generic and pure.
 */

/** U+FFFD's UTF-8 bytes. */
const REPLACEMENT = 0xfffd;

/**
 * The code point at `i` of `text` (a surrogate pair read whole; a lone surrogate as U+FFFD), and how many UTF-16
 * units it took, packed: `cp * 2 + (units - 1)`. Kept as one number so the loops below allocate nothing.
 */
function codePointAt(text: string, i: number): number {
  const c = text.charCodeAt(i);
  if (c < 0xd800 || c > 0xdfff) return c * 2;
  if (c <= 0xdbff && i + 1 < text.length) {
    const d = text.charCodeAt(i + 1);
    if (d >= 0xdc00 && d <= 0xdfff) return (0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00)) * 2 + 1;
  }
  return REPLACEMENT * 2;
}

/** How many bytes code point `cp` takes in UTF-8. */
const width = (cp: number): number => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);

/** The number of bytes `text` takes in UTF-8. */
export function utf8ByteLength(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; ) {
    const packed = codePointAt(text, i);
    n += width(packed >>> 1);
    i += (packed & 1) + 1;
  }
  return n;
}

/**
 * Encode `text` as UTF-8 into `out` from `offset`, writing at most `max` bytes. It stops before the first character
 * that doesn't fit whole, so the bytes written are always valid UTF-8 (a cut never splits a character). Returns the
 * number of bytes written; compare with `utf8ByteLength(text)` to tell whether all of it fit.
 */
export function encodeUtf8Into(text: string, out: Uint8Array, offset: number, max: number): number {
  let at = offset;
  const end = offset + max;
  for (let i = 0; i < text.length; ) {
    const packed = codePointAt(text, i);
    const cp = packed >>> 1;
    if (cp < 0x80) {
      if (at + 1 > end) break;
      out[at++] = cp;
    } else if (cp < 0x800) {
      if (at + 2 > end) break;
      out[at++] = 0xc0 | (cp >> 6);
      out[at++] = 0x80 | (cp & 0x3f);
    } else if (cp < 0x10000) {
      if (at + 3 > end) break;
      out[at++] = 0xe0 | (cp >> 12);
      out[at++] = 0x80 | ((cp >> 6) & 0x3f);
      out[at++] = 0x80 | (cp & 0x3f);
    } else {
      if (at + 4 > end) break;
      out[at++] = 0xf0 | (cp >> 18);
      out[at++] = 0x80 | ((cp >> 12) & 0x3f);
      out[at++] = 0x80 | ((cp >> 6) & 0x3f);
      out[at++] = 0x80 | (cp & 0x3f);
    }
    i += (packed & 1) + 1;
  }
  return at - offset;
}

/**
 * The code point starting at `bytes[i]` (U+FFFD for a malformed or overlong sequence) and the bytes it took, packed:
 * `cp * 8 + bytes`. One number, so decoding and comparing allocate nothing.
 */
function decodeAt(bytes: Uint8Array, i: number, end: number): number {
  const b0 = bytes[i]!;
  if (b0 < 0x80) return b0 * 8 + 1;
  let need: number, cp: number, min: number;
  if (b0 >= 0xc2 && b0 <= 0xdf) (need = 1), (cp = b0 & 0x1f), (min = 0x80);
  else if (b0 >= 0xe0 && b0 <= 0xef) (need = 2), (cp = b0 & 0x0f), (min = 0x800);
  else if (b0 >= 0xf0 && b0 <= 0xf4) (need = 3), (cp = b0 & 0x07), (min = 0x10000);
  else return REPLACEMENT * 8 + 1;
  let k = 1;
  for (; k <= need; k++) {
    if (i + k >= end) return REPLACEMENT * 8 + k;
    const b = bytes[i + k]!;
    if ((b & 0xc0) !== 0x80) return REPLACEMENT * 8 + k;
    cp = (cp << 6) | (b & 0x3f);
  }
  if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return REPLACEMENT * 8 + k;
  return cp * 8 + k;
}

/** Scratch UTF-16 units for `decodeUtf8`, grown as needed and reused. */
let units = new Uint16Array(512);
const CHUNK = 4096;

/** Decode `length` bytes of UTF-8 at `bytes[offset]`. */
export function decodeUtf8(bytes: Uint8Array, offset: number, length: number): string {
  if (length === 0) return "";
  if (units.length < length) units = new Uint16Array(Math.max(length, units.length * 2));
  const end = offset + length;
  let n = 0;
  for (let i = offset; i < end; ) {
    const packed = decodeAt(bytes, i, end);
    const cp = Math.floor(packed / 8);
    i += packed & 7;
    if (cp < 0x10000) units[n++] = cp;
    else {
      const v = cp - 0x10000;
      units[n++] = 0xd800 + (v >> 10);
      units[n++] = 0xdc00 + (v & 0x3ff);
    }
  }
  if (n <= CHUNK) return String.fromCharCode.apply(null, units.subarray(0, n) as unknown as number[]);
  let s = "";
  for (let at = 0; at < n; at += CHUNK) s += String.fromCharCode.apply(null, units.subarray(at, Math.min(n, at + CHUNK)) as unknown as number[]);
  return s;
}

/** Whether `text` encodes to exactly the `length` bytes at `bytes[offset]`, compared without encoding or decoding. */
export function equalsUtf8(text: string, bytes: Uint8Array, offset: number, length: number): boolean {
  let at = offset;
  const end = offset + length;
  for (let i = 0; i < text.length; ) {
    if (at >= end) return false;
    const packed = codePointAt(text, i);
    i += (packed & 1) + 1;
    const cp = packed >>> 1;
    if (cp < 0x80) {
      if (bytes[at++] !== cp) return false;
      continue;
    }
    const got = decodeAt(bytes, at, end);
    if (Math.floor(got / 8) !== cp || (got & 7) !== width(cp)) return false;
    at += got & 7;
  }
  return at === end;
}

/** Whether `a[aOffset..]` and `b[bOffset..]` hold the same `length` bytes. */
export function bytesEqual(a: Uint8Array, aOffset: number, b: Uint8Array, bOffset: number, length: number): boolean {
  for (let i = 0; i < length; i++) if (a[aOffset + i] !== b[bOffset + i]) return false;
  return true;
}
