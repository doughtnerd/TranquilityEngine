// ADR 0351 §9 (W12), split out of `packages.ts` by ADR 0535: a build's package file fetched with progress, and its bytes
// as a buffer of their own for the decoder worker (transferred). The package lifecycle hands the progress callback in.
import { fetchAssetBytes } from "../../../../engine/scene/Assets";

/** Fetches a package file, reporting progress (0..0.99) against its expected size (or its `content-length`). */
export async function fetchPackage(url: string, expected: number, progress: (p: number) => void): Promise<Uint8Array> {
  if (typeof fetch !== "function" || url.startsWith("file:")) return fetchAssetBytes(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers?.get?.("content-length")) || expected;
  if (!res.body || total <= 0) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    progress(Math.min(0.99, got / total));
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}

/** A package's bytes as an ArrayBuffer of their own (transferred to the decoder). */
export function ownBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? (bytes.buffer as ArrayBuffer) : (bytes.slice().buffer as ArrayBuffer);
}
