/**
 * The engine's non-cryptographic and content hashes (ADR 0475): a SHA-256 content key over length-prefixed parts (as
 * the thumbnail cache's, ADR 0061), and FNV-1a (32 bits) for short, stable names and change checks. Every FNV-1a in
 * `src/` is this one. Generic and pure. Internal: not public API.
 */

const enc = new TextEncoder();

/**
 * @internal The first `hexChars` hex characters of a SHA-256 over `parts`, each prefixed with its length (big-endian
 * u32), so `["ab", "c"]` and `["a", "bc"]` differ. WebCrypto, so it runs in pages, workers and Node alike.
 */
export async function contentHash(parts: readonly (Uint8Array | string)[], hexChars = 20): Promise<string> {
  const bytes = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p));
  let total = 0;
  for (const p of bytes) total += 4 + p.length;
  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  let at = 0;
  for (const p of bytes) {
    view.setUint32(at, p.length);
    buf.set(p, at + 4);
    at += 4 + p.length;
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, hexChars);
}

/** @internal FNV-1a's 32-bit offset basis: the start of a hash, and the default `seed`. */
export const FNV1A_OFFSET = 0x811c9dc5;
const PRIME = 0x01000193;

/**
 * @internal FNV-1a (32 bits, unsigned) over bytes, or a string's UTF-8 bytes. `seed` continues an earlier hash (pass
 * its result to hash more data after it) or starts a differently seeded one.
 */
export function fnv1a(data: Uint8Array | string, seed = FNV1A_OFFSET): number {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  let h = seed >>> 0;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, PRIME);
  return h >>> 0;
}

/**
 * @internal FNV-1a (32 bits, unsigned) over a string's UTF-16 code units instead of its UTF-8 bytes. The two agree on
 * ASCII and differ past it. Only for keys written to disk or into files before ADR 0475 (storage folder names, a
 * pinned sample fork's hash, a take's audio hash, imported tile map node ids), which must keep their values; new keys
 * use `fnv1a`.
 */
export function fnv1aUtf16(text: string, seed = FNV1A_OFFSET): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), PRIME);
  return h >>> 0;
}

/** @internal A 32-bit hash as eight hex digits (zero-padded). */
export const hex32 = (h: number): string => (h >>> 0).toString(16).padStart(8, "0");

/** @internal FNV-1a (32 bits) over bytes, or a string's UTF-8 bytes, as eight hex digits. */
export const fnv1aHex = (data: Uint8Array | string): string => hex32(fnv1a(data));
