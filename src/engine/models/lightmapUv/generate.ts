/**
 * A second UV set for lightmaps (ADR 0690 §2), renderer-neutral: whether a mesh's own `uvs2` can hold a lightmap
 * (`check.ts`), and when it can't, a generated one (xatlas, behind `xatlas.ts`). Plain arrays in, plain arrays out, so
 * it runs in the editor's import worker beside LOD generation and inline in the export; games never load it. Internal:
 * not public API.
 *
 * It runs before LOD generation, so every level shares LOD0's layout: simplification only drops vertices, never makes
 * new ones.
 */
import { checkUvLayout } from "./check";
import { LIGHTMAP_UV_OPTIONS, type GeneratedLightmapUvs, type LightmapUvOptions, type LightmapUvResult, type LightmapUvSource } from "./layout";
import { unwrap } from "./xatlas";

/**
 * True when `uvs` over `indices` can hold a lightmap: in [0, 1], no overlaps, and `padding` texels between charts
 * (charts told apart by `positions` as well, `checkUvLayout`).
 */
export function isLightmapLayout(uvs: Float32Array, indices: Uint32Array, positions: Float32Array, padding: number, resolution = LIGHTMAP_UV_OPTIONS.resolution): boolean {
  const report = checkUvLayout(uvs, indices, { resolution, padding, maxOverlaps: 1, positions });
  return report.outOfRange === 0 && report.overlaps === 0 && report.minPadding >= padding;
}

/** A generated layout for `source` (xatlas), whatever its own. */
export async function generateLightmapUvs(source: Pick<LightmapUvSource, "positions" | "normals" | "indices">, options: LightmapUvOptions = LIGHTMAP_UV_OPTIONS): Promise<GeneratedLightmapUvs> {
  const out = await unwrap(source.positions, source.normals, source.indices, { resolution: options.resolution, padding: options.padding });
  return { kind: "generated", ...out };
}

/** `auto` for one mesh: its own `uvs2` when it can hold a lightmap, else a generated layout (unless textures read it). */
export async function lightmapUvsFor(source: LightmapUvSource, options: LightmapUvOptions = LIGHTMAP_UV_OPTIONS): Promise<LightmapUvResult> {
  if (source.uvs2 && isLightmapLayout(source.uvs2, source.indices, source.positions, options.keepPadding, options.resolution)) return { kind: "kept" };
  if (source.uvs2 && source.uvs2InUse) return { kind: "inUse" };
  return generateLightmapUvs(source, options);
}
