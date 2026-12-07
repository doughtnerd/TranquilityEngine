/**
 * The one module that talks to xatlas (ADR 0690 §2), through the npm `xatlas-wasm` build (MIT; xatlas by Jonathan
 * Young, MIT). Everything else calls `unwrap` with plain arrays and gets plain arrays back, so the library can be
 * swapped without touching the pipeline. The wasm loads on first use (beside `xatlas-wasm`'s module: Vite emits it
 * as an asset, Node reads it from disk). Runs in the editor's import worker and inline in the export; games never
 * load it. Its version, part of the cache key, is `version.ts`. Internal: not public API.
 */
import createXAtlas, { type XAtlasModule } from "xatlas-wasm";

/** How charts are packed. */
export interface UnwrapOptions {
  /** Texels across the atlas the charts are packed into (xatlas estimates its texel density from it). */
  readonly resolution: number;
  /** Texels of space xatlas leaves around each chart at that resolution. */
  readonly padding: number;
}

/** A mesh unwrapped: new vertices (each a copy of an input vertex, split where charts meet) with their UVs. */
export interface Unwrapped {
  /** u, v per new vertex, in [0, 1]: xatlas's texel coordinates over its atlas's larger side, so texels stay square. */
  readonly uvs: Float32Array;
  /** Per new vertex, the input vertex it copies. */
  readonly source: Uint32Array;
  /** The input's triangles, in the same order, over the new vertices. */
  readonly indices: Uint32Array;
}

let module: Promise<XAtlasModule> | null = null;

/** The xatlas module, loaded once (a failed load is retried next time). */
function xatlas(): Promise<XAtlasModule> {
  if (!module) {
    module = createXAtlas({ print: () => {}, printErr: () => {} });
    module.catch(() => (module = null));
  }
  return module;
}

/** Unwraps the triangles `indices` over `positions` (x, y, z per vertex) into one chart atlas. */
export async function unwrap(positions: Float32Array, normals: Float32Array | null, indices: Uint32Array, options: UnwrapOptions): Promise<Unwrapped> {
  const x = await xatlas();
  const atlas = x.createAtlas();
  try {
    const error = atlas.addMesh({ positions, indices, ...(normals ? { normals } : {}) });
    if (error !== x.AddMeshError.Success) throw new Error(`xatlas couldn't take the mesh: ${x.addMeshErrorString(error)}`);
    atlas.generate({}, { resolution: options.resolution, padding: options.padding, bilinear: true });
    const mesh = atlas.getMesh(0);
    if (mesh.indexCount !== indices.length) throw new Error(`xatlas returned ${mesh.indexCount / 3} triangles for ${indices.length / 3}`);
    const scale = 1 / Math.max(1, atlas.width, atlas.height);
    const uvs = new Float32Array(mesh.vertexCount * 2);
    const source = new Uint32Array(mesh.vertexCount);
    mesh.vertices.forEach((v, i) => {
      // A vertex only degenerate triangles use is in no chart: it stays at the origin, covering nothing.
      if (v.chartIndex >= 0) {
        uvs[i * 2] = v.uv[0] * scale;
        uvs[i * 2 + 1] = v.uv[1] * scale;
      }
      source[i] = v.xref;
    });
    return { uvs, source, indices: Uint32Array.from(mesh.indices) };
  } finally {
    atlas.destroy();
  }
}
