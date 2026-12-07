/**
 * A model mesh's lightmap UVs (ADR 0690 §2): what the generator takes from a `ModelMesh`, and its result put back, every
 * stream (skin, morph targets and tangents too) gathered through the same table. Internal: not public API.
 */
import type { ModelMesh, SurfaceInfo, TextureInfo } from "../../scene/models";
import { lodSourceOf, meshWithStreams } from "../lod/meshLods";
import { applyLightmapUvs, type GeneratedLightmapUvs, type LightmapUvSource } from "./layout";

const TEXTURE_KEYS = ["map", "emissiveMap", "normalMap", "metalRoughMap", "occlusionMap"] as const;

/** True when a texture of `surface` reads the second UV set. */
function readsUvs2(surface: SurfaceInfo): boolean {
  const reads = (t: TextureInfo | null | undefined) => t?.uvSet === 1;
  return TEXTURE_KEYS.some((k) => reads(surface[k])) || Object.values(surface.layerMaps ?? {}).some(reads);
}

/** `mesh` as the lightmap UV generator takes it. */
export function lightmapUvSourceOf(mesh: ModelMesh): LightmapUvSource {
  const d = mesh.data;
  const surfaces = [...mesh.surfaces, ...Object.values(mesh.variantSurfaces ?? {}).flat()];
  return { positions: d.positions, normals: d.normals, uvs2: d.uvs2 ?? null, indices: d.indices, uvs2InUse: surfaces.some(readsUvs2) };
}

/** `mesh` with a generated layout as its `uvs2`, its vertices split where the layout's charts meet. */
export function meshWithLightmapUvs(mesh: ModelMesh, generated: GeneratedLightmapUvs): ModelMesh {
  const { streams, indices } = applyLightmapUvs(lodSourceOf(mesh).streams, generated);
  return meshWithStreams(mesh, streams, indices, mesh.data.groups);
}
