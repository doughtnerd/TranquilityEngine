/**
 * A model mesh's distance field (ADR 0784 §1): which meshes get one, the triangles it is built from, and how a stored,
 * built or baked field rides on the mesh (`ModelMesh.distanceField`, declared here so the scene's types don't import
 * the models domain). Loading picks between the baked file (`bakedModel.ts`), the model's `<model>.sdf` and the host
 * in `parse.ts`. Internal: not public API.
 *
 * A field is built from LOD0 (the welded, reordered streams the LOD pipeline leaves), so it goes after the levels: the
 * key the editor stores is the one the export's bake and the game compute.
 */
import type { DistanceFieldSetting } from "../../scene/distanceField/types";
import type { ModelData, ModelMesh, SurfaceInfo } from "../../scene/models";
import type { ModelLods } from "../../scene/lod/types";
import type { MeshFieldSource } from "./build";
import { cachedMeshField, distanceFieldCacheKey, type DistanceFieldHost } from "./cache";
import { decodeMeshFields, encodeMeshFields, type StoredMeshField } from "./format";

declare module "../../scene/models" {
  interface ModelMesh {
    /** ADR 0784 §1: the mesh's field and the key it was built under; absent: the mesh is left out of the field. */
    readonly distanceField?: StoredMeshField;
  }
}

/** Why a mesh gets no field: it deforms, or nothing of it is drawn opaque (the field holds only what blocks light). */
export type FieldIneligibility = "skinned" | "morphs" | "blended" | "empty";

/** A surface the opaque or cutout queue draws (ADR 0779): blended and transmissive surfaces don't block light. */
const opaque = (s: SurfaceInfo | undefined): boolean => {
  if (!s) return true;
  const mode = s.alphaMode ?? (s.transparent ? "blend" : "opaque");
  return mode !== "blend" && !(s.physical && s.physical.transmission > 0);
};

/**
 * The triangles of `mesh` its field is built from: those of its opaque and cutout groups (all of them when every group
 * is, without a copy), with its positions. Empty indices when none is.
 */
export function fieldSourceOf(mesh: ModelMesh): MeshFieldSource {
  const d = mesh.data;
  const groups = d.groups.length ? d.groups : [{ start: 0, count: d.indices.length, materialIndex: 0 }];
  let kept = 0;
  for (const g of groups) if (opaque(mesh.surfaces[g.materialIndex])) kept += g.count;
  if (kept === d.indices.length) return { positions: d.positions, indices: d.indices };
  const indices = new Uint32Array(kept);
  let at = 0;
  for (const g of groups) {
    if (!opaque(mesh.surfaces[g.materialIndex])) continue;
    indices.set(d.indices.subarray(g.start, g.start + g.count), at);
    at += g.count;
  }
  return { positions: d.positions, indices };
}

/** Why `mesh` gets no field, or null when it gets one. */
export function fieldIneligibility(mesh: ModelMesh): FieldIneligibility | null {
  if (mesh.skin) return "skinned";
  if (mesh.morphTargets?.length) return "morphs";
  if (mesh.data.indices.length < 3) return "empty";
  const groups = mesh.data.groups.length ? mesh.data.groups : [{ materialIndex: 0 }];
  if (groups.every((g) => !opaque(mesh.surfaces[g.materialIndex]))) return "blended";
  return null;
}

/** `mesh` with `field` on it (and on LOD0, which is the mesh itself). */
export function meshWithField(mesh: ModelMesh, field: StoredMeshField): ModelMesh {
  const out = { ...mesh, distanceField: field } as { -readonly [K in keyof ModelMesh]: ModelMesh[K] };
  if (mesh.lods) {
    const lods: ModelLods = { ...mesh.lods, levels: [{ ...mesh.lods.levels[0]!, mesh: out }, ...mesh.lods.levels.slice(1)] };
    out.lods = lods;
  }
  return out;
}

/** Where `withDistanceFields` reads the model's stored fields and says what went wrong. */
export interface FieldStore {
  /** `<model>.sdf`. */
  readonly path: string;
  /** The stored file's bytes, or null when there is none (read only when a mesh needs it). */
  readonly read: () => Promise<Uint8Array | null>;
  /** Whether there is a stored file, without reading it. */
  readonly exists: boolean;
  readonly warn: (message: string) => void;
}

/**
 * `data` with each eligible mesh's field (ADR 0784 §1) when `setting` asks for them: a mesh that already has one (a
 * baked model's) keeps it; any other is found by its key in the model's `<model>.sdf`, else built through `host`
 * (cached). The host's `store` (the editor's) then writes the file again when an entry was built or the file kept one
 * no mesh uses. Without a host (a game) a mesh without a current entry is left out of the field, and a stale file says
 * so once. `off` removes a stored file through the host. A mesh whose build fails is left out, with a warning.
 * `parse.ts` doesn't call this for a load with no host and without the LOD levels its sidecar asks for: its meshes
 * aren't LOD0, so no stored entry is theirs.
 */
export async function withDistanceFields(data: ModelData, setting: DistanceFieldSetting, host: DistanceFieldHost | null, store: FieldStore): Promise<ModelData> {
  if (setting === "off") {
    if (store.exists) await host?.store?.(store.path, null);
    return data;
  }
  const wanted = data.meshes.map((m) => !m.distanceField && fieldIneligibility(m) === null);
  if (!wanted.some(Boolean)) return data;
  if (!host && !store.exists) return data;
  let stored: Map<string, StoredMeshField["field"]> | null = null;
  if (store.exists) {
    const bytes = await store.read().catch(() => null);
    stored = bytes ? await decodeMeshFields(bytes) : null;
    if (!stored) store.warn(`${store.path} can't be read as stored distance fields; ${host ? "they're built again" : "the model's meshes are left out of the distance field"}.`);
  }
  const entries: (StoredMeshField | null)[] = new Array(data.meshes.length).fill(null);
  const stale: string[] = [];
  let built = false;
  const meshes = await Promise.all(
    data.meshes.map(async (mesh, i) => {
      if (!wanted[i]) return mesh;
      const source = fieldSourceOf(mesh);
      const key = distanceFieldCacheKey(source, setting);
      let field = stored?.get(key);
      if (!field) {
        if (!host) {
          stale.push(mesh.name);
          return mesh;
        }
        try {
          field = await cachedMeshField(host, source, setting, key);
          built = true;
        } catch (err) {
          store.warn(`${store.path}: couldn't build ${mesh.name}'s distance field (${(err as Error)?.message ?? err}); it's left out of the field.`);
          return mesh;
        }
      }
      entries[i] = { key, field };
      return meshWithField(mesh, entries[i]!);
    }),
  );
  if (stale.length) store.warn(`${store.path} is out of date for ${stale.join(", ")} (the model or its import settings changed since the editor stored its distance fields): ${stale.length === 1 ? "that mesh is" : "those meshes are"} left out of the distance field, so light leaks through. Open the project in the editor to store them again.`);
  const kept = entries.filter((e): e is StoredMeshField => e !== null);
  if (host?.store && (built || !stored || stored.size !== kept.length)) await host.store(store.path, kept.length ? await encodeMeshFields(kept) : null);
  return kept.length ? { ...data, meshes } : data;
}
