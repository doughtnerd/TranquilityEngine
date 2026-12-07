/**
 * Stored lightmap UVs (ADR 0695): what the editor's import decided for each mesh of a model under `lightmapUVs: "auto"`,
 * kept beside the model as `<model>.lightmapuv` (a project file, committed with the model), so model loading outside the
 * editor (a game, the export, headless tools) reads the layout instead of running xatlas. Internal: not public API.
 *
 * One entry per mesh, found by its cache key (`lightmapUvCacheKey`: the mesh's positions, normals, own `uvs2`, triangles,
 * whether textures read `uvs2`, the measures and the xatlas build), so an entry can't be applied to a mesh it wasn't made
 * from: a changed model or a new xatlas build makes it stale, never wrong.
 *
 * Layout, little-endian: the magic `MLUS`, the JSON header's length, the JSON (`{ format, meshes: [{ key, kind,
 * vertices?, indices?, offset?, bytes? }] }`), padding to 4 bytes, then per generated mesh at its `offset` into the
 * payload three meshoptimizer-coded streams of the lengths in `bytes` (lossless, about a third of the raw size): u, v
 * per new vertex (f32 pairs, vertex codec), the old vertex each copies (u32, vertex codec) and the triangles (u32,
 * index codec). meshoptimizer's codecs load only where a file is written (the editor) or read.
 */
import type { LightmapUvResult } from "./layout";

const MAGIC = 0x53554c4d; // "MLUS" read little-endian
const FORMAT = "myco.lightmapuv@1";

/** One mesh's stored result, by its cache key. */
export interface StoredLightmapUv {
  readonly key: string;
  readonly result: LightmapUvResult;
}

interface HeaderEntry {
  key: string;
  kind: LightmapUvResult["kind"];
  vertices?: number;
  indices?: number;
  offset?: number;
  /** The coded lengths of the uv, source and triangle streams. */
  bytes?: [number, number, number];
}

const asBytes = (a: Float32Array | Uint32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

/** `entries` as a `.lightmapuv` file. */
export async function encodeStoredLightmapUvs(entries: readonly StoredLightmapUv[]): Promise<Uint8Array> {
  const generated = entries.some((e) => e.result.kind === "generated");
  const encoder = generated ? (await import("meshoptimizer/encoder")).MeshoptEncoder : null;
  await encoder?.ready;
  let offset = 0;
  const streams: Uint8Array[] = [];
  const header: HeaderEntry[] = entries.map(({ key, result }) => {
    if (result.kind !== "generated") return { key, kind: result.kind };
    const n = result.source.length;
    const coded = [encoder!.encodeVertexBuffer(asBytes(result.uvs), n, 8), encoder!.encodeVertexBuffer(asBytes(result.source), n, 4), encoder!.encodeIndexBuffer(asBytes(result.indices), result.indices.length, 4)];
    const entry: HeaderEntry = { key, kind: result.kind, vertices: n, indices: result.indices.length, offset, bytes: [coded[0]!.length, coded[1]!.length, coded[2]!.length] };
    for (const c of coded) {
      streams.push(c);
      offset += c.length;
    }
    return entry;
  });
  const json = new TextEncoder().encode(JSON.stringify({ format: FORMAT, meshes: header }));
  const payloadStart = Math.ceil((8 + json.length) / 4) * 4;
  const out = new Uint8Array(payloadStart + offset);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, json.length, true);
  out.set(json, 8);
  let at = payloadStart;
  for (const s of streams) {
    out.set(s, at);
    at += s.length;
  }
  return out;
}

/** The entries of a `.lightmapuv` file by key, or null for bytes that aren't one (or are cut short or corrupt). */
export async function decodeStoredLightmapUvs(bytes: Uint8Array): Promise<Map<string, LightmapUvResult> | null> {
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MAGIC) return null;
  const jsonLength = view.getUint32(4, true);
  if (8 + jsonLength > bytes.length) return null;
  let header: { format?: unknown; meshes?: unknown };
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + jsonLength))) as typeof header;
  } catch {
    return null;
  }
  if (header.format !== FORMAT || !Array.isArray(header.meshes)) return null;
  const entries = header.meshes as HeaderEntry[];
  const decoder = entries.some((e) => e?.kind === "generated") ? (await import("meshoptimizer/decoder")).MeshoptDecoder : null;
  await decoder?.ready;
  const payloadStart = Math.ceil((8 + jsonLength) / 4) * 4;
  const out = new Map<string, LightmapUvResult>();
  const whole = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
  try {
    for (const e of entries) {
      if (typeof e?.key !== "string") return null;
      if (e.kind === "kept" || e.kind === "inUse") {
        out.set(e.key, { kind: e.kind });
        continue;
      }
      const { vertices: n, indices: m, offset, bytes: lengths } = e;
      if (e.kind !== "generated" || !whole(n) || !whole(m) || !whole(offset) || !Array.isArray(lengths) || lengths.length !== 3 || !lengths.every(whole)) return null;
      let at = payloadStart + offset;
      if (at + lengths[0] + lengths[1] + lengths[2] > bytes.length) return null;
      const stream = (i: number) => bytes.subarray(at, (at += lengths[i]!));
      const uvs = new Float32Array(n * 2), source = new Uint32Array(n), indices = new Uint32Array(m);
      decoder!.decodeVertexBuffer(asBytes(uvs), n, 8, stream(0));
      decoder!.decodeVertexBuffer(asBytes(source), n, 4, stream(1));
      decoder!.decodeIndexBuffer(asBytes(indices), m, 4, stream(2));
      out.set(e.key, { kind: "generated", uvs, source, indices });
    }
  } catch {
    return null; // a stream the codec rejects
  }
  return out;
}
