/**
 * The mesh-field builder's wasm boundary (ADR 0784 §1): `native/meshsdf`'s `msdf-wasm`, committed in `./wasm/` (built
 * by `npm run build:meshsdf`), loaded on first use. Runs in the editor's import worker (`lod/workerGenerator.ts`'s
 * `distanceField` request) and inline in the export; games never load it. Internal: not public API.
 *
 * The module returns one packed buffer (`msdf-core/src/packed.rs`): a 16-word header, then level 0's voxels, then the
 * mip's. `unpackMeshField` reads it into a `MeshField` whose two arrays view that buffer, so a worker reply transfers it
 * whole.
 */
import { wasmModuleSource } from "../../wasm/moduleSource";
import type { DistanceFieldBuild } from "../../scene/distanceField/types";
import { FIELD_BAND_VOXELS, type MeshField } from "./format";

/** What the builder takes: a mesh's positions (x, y, z per vertex, model space) and its triangles. */
export interface MeshFieldSource {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
}

/** `packed.rs`'s magic ("MSDF" read little-endian), layout version and header words. */
const PACKED_MAGIC = 0x4644534d;
const PACKED_VERSION = 1;
const HEADER_WORDS = 16;

type Glue = typeof import("./wasm/myco_meshsdf.js");
let loading: Promise<Glue> | null = null;

/** The wasm module, loaded once (a failed load is tried again next time). */
function meshSdf(): Promise<Glue> {
  loading ??= (async () => {
    const glue = await import("./wasm/myco_meshsdf.js");
    await glue.default({ module_or_path: await wasmModuleSource(new URL("./wasm/myco_meshsdf_bg.wasm", import.meta.url)) });
    return glue;
  })().catch((err: unknown) => {
    loading = null;
    throw err;
  });
  return loading;
}

/** A packed field (`packed.rs`) as a `MeshField` viewing `bytes`' buffer; throws for bytes that aren't one. */
export function unpackMeshField(bytes: Uint8Array): MeshField {
  if (bytes.byteLength < HEADER_WORDS * 4) throw new Error("the packed mesh field is cut short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u = (i: number) => view.getUint32(i * 4, true);
  const f = (i: number) => view.getFloat32(i * 4, true);
  if (u(0) !== PACKED_MAGIC || u(1) !== PACKED_VERSION || u(13) !== FIELD_BAND_VOXELS) throw new Error("the packed mesh field has another layout");
  const dims = [u(2), u(3), u(4)] as const;
  const mipDims = [u(5), u(6), u(7)] as const;
  const n = dims[0] * dims[1] * dims[2];
  const m = mipDims[0] * mipDims[1] * mipDims[2];
  const start = bytes.byteOffset + HEADER_WORDS * 4;
  if (HEADER_WORDS * 4 + n + m !== bytes.byteLength) throw new Error("the packed mesh field's length doesn't match its sizes");
  return {
    dims,
    mipDims,
    min: [f(8), f(9), f(10)],
    voxel: f(11),
    flags: u(12),
    triangles: u(14),
    voxels: new Uint8Array(bytes.buffer, start, n),
    mip: new Uint8Array(bytes.buffer, start + n, m),
  };
}

/**
 * The field of `source` built with `setting` (`msdf-core`'s `build`). Rejects when the module can't load, or for a mesh
 * the builder refuses (lengths that aren't whole vertices or triangles, an index out of range, no triangle with area).
 */
export async function buildMeshField(source: MeshFieldSource, setting: DistanceFieldBuild): Promise<MeshField> {
  const glue = await meshSdf();
  return unpackMeshField(glue.build(source.positions, source.indices, setting.resolution, setting.twoSided));
}
