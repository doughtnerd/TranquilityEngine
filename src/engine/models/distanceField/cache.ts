/**
 * Where mesh fields are built and how they are kept (ADR 0784 §1), as lightmap UVs are (`lightmapUv/cache.ts`, ADR
 * 0695). Internal: not public API.
 *
 * The editor installs a host (`setDistanceFieldHost`): a generator (the import worker, `lod/workerGenerator.ts`), a cache
 * and a store that writes the model's fields beside it as `<model>.sdf` (`format.ts`). Model loading reads that file
 * first and builds only through an installed host, so a game, which installs none, never loads the builder. The export's
 * bake passes its own inline host.
 *
 * The key hashes what a field depends on: the positions and triangles the builder reads, the setting, and the builder.
 */
import type { DistanceFieldBuild } from "../../scene/distanceField/types";
import { hashArrays } from "../lod/streams";
import type { MeshFieldSource } from "./build";
import type { MeshField } from "./format";

/** Builds one mesh's field (`build.ts`'s `buildMeshField`, inline or through a worker). */
export type DistanceFieldGenerator = (source: MeshFieldSource, setting: DistanceFieldBuild) => Promise<MeshField>;

/** Built fields by key. `get` resolves undefined for a miss. */
export interface DistanceFieldCache {
  get(key: string): Promise<MeshField | undefined>;
  set(key: string, value: MeshField): Promise<void>;
}

/** Where builds run, their cache, and (the editor's) where a model's fields are stored beside it. */
export interface DistanceFieldHost {
  readonly generate: DistanceFieldGenerator;
  readonly cache: DistanceFieldCache;
  /**
   * Keep `bytes` (a `.sdf` file) at `path` beside its model, or remove that file for null. Called when the stored file is
   * missing, stale or no longer wanted; the editor writes it only into a project it can save.
   */
  readonly store?: (path: string, bytes: Uint8Array | null) => Promise<void>;
}

let installed: DistanceFieldHost | null = null;

/** @internal Installs the host model loading builds mesh fields through (the editor); null removes it. */
export function setDistanceFieldHost(host: DistanceFieldHost | null): void {
  installed = host;
}

/** @internal The installed host, or null (a game: fields come only from the model's `.sdf` or its baked file). */
export const distanceFieldHost = (): DistanceFieldHost | null => installed;

/** A cache in memory, for this session. */
export function memoryDistanceFieldCache(): DistanceFieldCache {
  const entries = new Map<string, MeshField>();
  return {
    get: async (key) => entries.get(key),
    set: async (key, value) => void entries.set(key, value),
  };
}

/**
 * What the builder makes, beyond its input: bumped whenever the same input would give another field (`msdf-core`'s
 * rules, the packed layout), so an entry made by an older builder is stale, never wrong.
 */
const MESH_FIELD_BUILDER_VERSION = 1;

/** The cache key of `source` built with `setting`: what a `.sdf` entry's `key` stores. */
export function distanceFieldCacheKey(source: MeshFieldSource, setting: DistanceFieldBuild): string {
  const shape = JSON.stringify({ resolution: setting.resolution, twoSided: setting.twoSided, builder: MESH_FIELD_BUILDER_VERSION });
  return `${hashArrays([source.positions, source.indices, new TextEncoder().encode(shape)])}:${source.positions.length / 3}:${source.indices.length}`;
}

/** `source`'s field from `host`'s cache (under `key`), building and caching it on a miss. */
export async function cachedMeshField(host: DistanceFieldHost, source: MeshFieldSource, setting: DistanceFieldBuild, key = distanceFieldCacheKey(source, setting)): Promise<MeshField> {
  const hit = await host.cache.get(key);
  if (hit) return hit;
  const field = await host.generate(source, setting);
  await host.cache.set(key, field);
  return field;
}

/**
 * Whether the editor and the export build mesh fields on import (ADR 0784 §1). On since GI reads them (M6 wave 3, D47):
 * a build takes seconds a mesh and model loading waits for it, so it was off until then (render program decision D47).
 */
export const BUILD_MESH_FIELDS = true;
