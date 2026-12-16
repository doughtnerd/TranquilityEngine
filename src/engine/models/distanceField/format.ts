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
/** `MeshField.flags`: the mesh was wound inside out (negative signed volume) and its faces were flipped. */
export const FIELD_FLAG_FLIPPED = 4;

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

/** `entries` as a `.sdf` file (T4). */
export async function encodeMeshFields(entries: readonly StoredMeshField[]): Promise<Uint8Array> {
  void entries;
  throw new Error("encodeMeshFields: T4");
}

/** The entries of a `.sdf` file by key, or null for bytes that aren't one (or are cut short or corrupt) (T4). */
export async function decodeMeshFields(bytes: Uint8Array): Promise<Map<string, MeshField> | null> {
  void bytes;
  throw new Error("decodeMeshFields: T4");
}
