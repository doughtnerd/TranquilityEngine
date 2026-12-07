/**
 * Lightmap UVs' shapes and defaults (ADR 0690 §2), and a generated layout applied to a mesh's streams. Everything here
 * is light: model loading (which games run too) imports it, while the checker and xatlas (`generate.ts`) load only
 * where generation runs. Internal: not public API.
 *
 * Generation splits vertices where charts meet, so its result is a gather table (`source[new] = old`) with the new
 * triangles: every other stream (normals, UVs, colours, tangents, skin, morph targets) follows the same table, the
 * triangles keep their order (so submesh groups are unchanged), and the generated layout becomes `uvs2`.
 */
import type { LightmapUvSetting } from "../../scene/importSettings";
import { gatherStreams, type VertexStreams } from "../lod/streams";

export type { LightmapUvSetting };

/** Where the layout's texel measures come from. */
export interface LightmapUvOptions {
  /** The reference resolution padding is measured at: texels across the unit square. */
  readonly resolution: number;
  /** Texels xatlas leaves around each generated chart at that resolution (so about twice that between two charts). */
  readonly padding: number;
  /** The least space between a model's own charts, in texels at that resolution, for `auto` to keep them. */
  readonly keepPadding: number;
}

/**
 * The defaults: about 4 texels between generated charts at 512 (Unity's default pack margin is 4 texels at 1024); a
 * model's own layout needs 2 to be kept (the built-in shapes' hand-written ones have 4).
 */
export const LIGHTMAP_UV_OPTIONS: LightmapUvOptions = { resolution: 512, padding: 2, keepPadding: 2 };

/** A mesh as the generator takes it. */
export interface LightmapUvSource {
  readonly positions: Float32Array;
  readonly normals: Float32Array | null;
  /** The mesh's own second UV set, or null. */
  readonly uvs2: Float32Array | null;
  readonly indices: Uint32Array;
  /** True when one of the mesh's textures reads `uvs2`, so replacing it would break that texture. */
  readonly uvs2InUse: boolean;
}

/** A generated layout: new vertices copied from the old ones, their UVs and the triangles over them. */
export interface GeneratedLightmapUvs {
  readonly kind: "generated";
  /** u, v per new vertex, in [0, 1]. */
  readonly uvs: Float32Array;
  /** Per new vertex, the old vertex it copies. */
  readonly source: Uint32Array;
  /** The old triangles, in order, over the new vertices. */
  readonly indices: Uint32Array;
}

/**
 * What `auto` decided for a mesh: its own layout kept; its own layout left alone because textures read it, though it
 * can't hold a lightmap; or a generated one.
 */
export type LightmapUvResult = { readonly kind: "kept" } | { readonly kind: "inUse" } | GeneratedLightmapUvs;

/** `streams` with a generated layout: every stream gathered through its table, the layout as `uvs2`, and its triangles. */
export function applyLightmapUvs(streams: VertexStreams, generated: GeneratedLightmapUvs): { streams: VertexStreams; indices: Uint32Array } {
  return { streams: { ...gatherStreams(streams, generated.source), uvs2: generated.uvs }, indices: generated.indices };
}
