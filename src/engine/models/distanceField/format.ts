/**
 * Mesh distance fields (ADR 0784 §1): the field of one mesh as the engine holds it, and the file that stores a model's
 * fields beside it, `<model>.sdf` (format `myco.meshsdf@1`): an import companion like `.lightmapuv` (ADR 0695 §1),
 * committed, moved and deleted with its model, hidden from the Assets panel. The export copies its entries into
 * `.mycomesh` (`bakedModel.ts`). Internal: not public API.
 *
 * Contract written by the M6 lead before wave 1 (ADR 0784, Build plan, "Contracts"); T4 writes the reader and writer.
 *
 * A field is one byte a voxel, x fastest, then y, then z: the signed distance in voxels, −`FIELD_BAND_VOXELS` …
 * +`FIELD_BAND_VOXELS` to 0 … 255 (`r8unorm` on the GPU; `fieldByteToVoxels`). Level 0 and one mip of half the
 * resolution (twice the voxel), both from the box's minimum corner `min`, in mesh space. The builder is
 * `native/meshsdf` (`msdf-core`; its `lib.rs` says how each voxel is decided).
 *
 * File layout, little-endian: the magic `MSDF`, the JSON header's length (u32), the JSON (`{ format, meshes: [{ key,
 * dims, mipDims, min, voxel, flags, triangles, offset, bytes: [voxels, mip] }] }`), padding to 4 bytes, then each mesh's
 * two meshoptimizer-coded streams (vertex codec, 4-byte elements, lossless) at its `offset` into the payload, of the
 * coded lengths in `bytes`. One entry per mesh, found by its key (`distanceFieldCacheKey`: the mesh's positions and
 * triangles, the setting and the builder), so a stale entry is never applied to a mesh it wasn't built from.
 */

/** Voxels of distance a byte holds on each side of the surface (`msdf-core`'s `BAND_VOXELS`). */
export const FIELD_BAND_VOXELS = 4;

/** `MeshField.flags`: some voxels sit behind open or one-sided faces (virtual surfaces were made). */
export const FIELD_FLAG_OPEN = 1;
/** `MeshField.flags`: built two-sided (every face a thin sheet). */
export const FIELD_FLAG_TWO_SIDED = 2;

/** The file's format name. */
export const MESH_FIELD_FORMAT = "myco.meshsdf@1";

/** A mesh's field. */
export interface MeshField {
  /** Level 0's voxels per axis. */
  readonly dims: readonly [number, number, number];
  /** The mip's voxels per axis (`ceil(dims / 2)`). */
  readonly mipDims: readonly [number, number, number];
  /** The field box's minimum corner in mesh space (the mesh's positions as the model holds them, import scale applied). */
  readonly min: readonly [number, number, number];
  /** Level 0's voxel size, mesh units; the mip's is twice it. */
  readonly voxel: number;
  /** `FIELD_FLAG_*`. */
  readonly flags: number;
  /** The mesh's triangles (statistics). */
  readonly triangles: number;
  /** Level 0, `dims` product bytes. */
  readonly voxels: Uint8Array;
  /** The mip, `mipDims` product bytes. */
  readonly mip: Uint8Array;
}

/** One mesh's stored field, by its key. */
export interface StoredMeshField {
  readonly key: string;
  readonly field: MeshField;
}

/** A byte to a signed distance in voxels of its level (what the GPU computes from the `r8unorm` sample). */
export const fieldByteToVoxels = (byte: number): number => ((byte / 255) * 2 - 1) * FIELD_BAND_VOXELS;

/** A signed distance in voxels to its byte (clamped to the band; rounds to nearest). The builder's rule, mirrored. */
export const voxelsToFieldByte = (voxels: number): number => Math.min(255, Math.max(0, Math.floor((Math.min(1, Math.max(-1, voxels / FIELD_BAND_VOXELS)) * 0.5 + 0.5) * 255 + 0.5)));

/** The field box's size per axis (`dims × voxel`). */
export function fieldBoxSize(field: MeshField, out: [number, number, number]): [number, number, number] {
  out[0] = field.dims[0] * field.voxel;
  out[1] = field.dims[1] * field.voxel;
  out[2] = field.dims[2] * field.voxel;
  return out;
}

const MAGIC = 0x4644534d; // "MSDF" read little-endian

/** A header entry: the field's measures and where its two coded streams sit in the payload. */
interface HeaderEntry {
  key: string;
  dims: [number, number, number];
  mipDims: [number, number, number];
  min: [number, number, number];
  voxel: number;
  flags: number;
  triangles: number;
  offset: number;
  /** The coded lengths of level 0 and the mip. */
  bytes: [number, number];
}

/** Elements of 4 bytes covering `n` voxels (the codec's element size; the tail is zero-padded). */
const elements = (n: number): number => Math.ceil(n / 4);

/** `voxels` padded to whole 4-byte elements. */
function padded(voxels: Uint8Array): Uint8Array {
  if (voxels.length % 4 === 0) return voxels;
  const out = new Uint8Array(elements(voxels.length) * 4);
  out.set(voxels);
  return out;
}

/** `entries` as a `.sdf` file. */
export async function encodeMeshFields(entries: readonly StoredMeshField[]): Promise<Uint8Array> {
  const encoder = entries.length ? (await import("meshoptimizer/encoder")).MeshoptEncoder : null;
  await encoder?.ready;
  let offset = 0;
  const streams: Uint8Array[] = [];
  const header: HeaderEntry[] = entries.map(({ key, field: f }) => {
    const coded = [f.voxels, f.mip].map((v) => encoder!.encodeVertexBuffer(padded(v), elements(v.length), 4));
    const entry: HeaderEntry = { key, dims: [...f.dims], mipDims: [...f.mipDims], min: [...f.min], voxel: f.voxel, flags: f.flags, triangles: f.triangles, offset, bytes: [coded[0]!.length, coded[1]!.length] };
    for (const c of coded) {
      streams.push(c);
      offset += c.length;
    }
    return entry;
  });
  const json = new TextEncoder().encode(JSON.stringify({ format: MESH_FIELD_FORMAT, meshes: header }));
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

const whole = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
const triple = (a: unknown, ok: (n: unknown) => boolean): a is [number, number, number] => Array.isArray(a) && a.length === 3 && a.every(ok);
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/**
 * The entries of a `.sdf` file by key, or null for bytes that aren't one (or are cut short or corrupt). Each field's
 * level 0 and mip view one buffer of their own.
 */
export async function decodeMeshFields(bytes: Uint8Array): Promise<Map<string, MeshField> | null> {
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
  if (header.format !== MESH_FIELD_FORMAT || !Array.isArray(header.meshes)) return null;
  const entries = header.meshes as HeaderEntry[];
  const decoder = entries.length ? (await import("meshoptimizer/decoder")).MeshoptDecoder : null;
  await decoder?.ready;
  const payloadStart = Math.ceil((8 + jsonLength) / 4) * 4;
  const out = new Map<string, MeshField>();
  try {
    for (const e of entries) {
      if (typeof e?.key !== "string" || !triple(e.dims, whole) || !triple(e.mipDims, whole) || !triple(e.min, finite) || !finite(e.voxel) || !(e.voxel > 0)) return null;
      if (!whole(e.flags) || !whole(e.triangles) || !whole(e.offset) || !Array.isArray(e.bytes) || e.bytes.length !== 2 || !e.bytes.every(whole)) return null;
      if (e.mipDims.some((m, a) => m !== Math.ceil(e.dims[a]! / 2))) return null;
      const n = e.dims[0] * e.dims[1] * e.dims[2];
      const m = e.mipDims[0] * e.mipDims[1] * e.mipDims[2];
      let at = payloadStart + e.offset;
      if (at + e.bytes[0] + e.bytes[1] > bytes.length) return null;
      // One buffer for both levels, each padded to whole elements while decoding, then viewed at their true lengths.
      const levelBytes = elements(n) * 4;
      const buffer = new ArrayBuffer(levelBytes + elements(m) * 4);
      decoder!.decodeVertexBuffer(new Uint8Array(buffer, 0, levelBytes), elements(n), 4, bytes.subarray(at, (at += e.bytes[0])));
      decoder!.decodeVertexBuffer(new Uint8Array(buffer, levelBytes), elements(m), 4, bytes.subarray(at, (at += e.bytes[1])));
      out.set(e.key, {
        dims: e.dims,
        mipDims: e.mipDims,
        min: e.min,
        voxel: e.voxel,
        flags: e.flags,
        triangles: e.triangles,
        voxels: new Uint8Array(buffer, 0, n),
        mip: new Uint8Array(buffer, levelBytes, m),
      });
    }
  } catch {
    return null; // a stream the codec rejects
  }
  return out;
}
