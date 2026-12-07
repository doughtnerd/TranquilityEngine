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
 * vertices?, indices?, offset? }] }`), padding to 4 bytes, then per generated mesh at its `offset` into the payload: u, v
 * per new vertex (f32), the old vertex each copies (u32), the triangles (u32).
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
}

/** `entries` as a `.lightmapuv` file. */
export function encodeStoredLightmapUvs(entries: readonly StoredLightmapUv[]): Uint8Array {
  let offset = 0;
  const header: HeaderEntry[] = entries.map(({ key, result }) => {
    if (result.kind !== "generated") return { key, kind: result.kind };
    const entry = { key, kind: result.kind, vertices: result.source.length, indices: result.indices.length, offset };
    offset += (result.uvs.length + result.source.length + result.indices.length) * 4;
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
  for (const { result } of entries) {
    if (result.kind !== "generated") continue;
    for (let i = 0; i < result.uvs.length; i++, at += 4) view.setFloat32(at, result.uvs[i]!, true);
    for (let i = 0; i < result.source.length; i++, at += 4) view.setUint32(at, result.source[i]!, true);
    for (let i = 0; i < result.indices.length; i++, at += 4) view.setUint32(at, result.indices[i]!, true);
  }
  return out;
}

/** The entries of a `.lightmapuv` file by key, or null for bytes that aren't one (or are cut short). */
export function decodeStoredLightmapUvs(bytes: Uint8Array): Map<string, LightmapUvResult> | null {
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
  const payloadStart = Math.ceil((8 + jsonLength) / 4) * 4;
  const out = new Map<string, LightmapUvResult>();
  for (const e of header.meshes as HeaderEntry[]) {
    if (typeof e?.key !== "string") return null;
    if (e.kind === "kept" || e.kind === "inUse") {
      out.set(e.key, { kind: e.kind });
      continue;
    }
    const { vertices, indices, offset } = e;
    if (e.kind !== "generated" || !Number.isInteger(vertices) || !Number.isInteger(indices) || !Number.isInteger(offset)) return null;
    let at = payloadStart + offset!;
    if (at + (vertices! * 3 + indices!) * 4 > bytes.length) return null;
    const uvs = new Float32Array(vertices! * 2), source = new Uint32Array(vertices!), tris = new Uint32Array(indices!);
    for (let i = 0; i < uvs.length; i++, at += 4) uvs[i] = view.getFloat32(at, true);
    for (let i = 0; i < source.length; i++, at += 4) source[i] = view.getUint32(at, true);
    for (let i = 0; i < tris.length; i++, at += 4) tris[i] = view.getUint32(at, true);
    out.set(e.key, { kind: "generated", uvs, source, indices: tris });
  }
  return out;
}
