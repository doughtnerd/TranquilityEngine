/**
 * Where a scene's partition build lives (ADR 0786 §1.3), for the build (`editor/partition/build.ts`, which writes it)
 * and the player (`runtime.ts`, which streams it): the files' names, the export's folder beside the scene, and
 * the editor's cache folder. A resolver port lets the editor point a scene at its cache (`.myco/partition/<hash>/`)
 * while the export ships `<scene>.partition/`. Renderer-free. Internal: not public API.
 */
import { Assets } from "../Assets";

/** The files a build writes, in its output folder. */
export const PARTITION_FILES = { manifest: "partition.json", cells: "cells.mycocells", persistent: "persistent.scene.json", hlod: "hlod.mycocells" } as const;

/** Where the editor caches a build (§1.3): `.myco/partition/<hash>/`. */
export const partitionCacheFolder = (hash: string): string => `.myco/partition/${hash}`;

/** Where an export ships a scene's build (§1.3): `<scene>.partition/` beside the scene. */
export const partitionFolderOf = (scenePath: string): string => `${scenePath.replace(/\.scene\.json$|\.json$/, "")}.partition`;

/** Answers the folder (an asset path) holding a scene's build, or null when it has none. */
export type PartitionFolderResolver = (scenePath: string) => string | null;

let resolver: PartitionFolderResolver | null = null;

/** @internal The editor's play mode points scenes at its cache; null restores the default (`<scene>.partition/`). */
export function setPartitionFolderResolver(next: PartitionFolderResolver | null): void {
  resolver = next;
}

/** A scene's build as asset paths, when its manifest is in `Assets`. */
export interface PartitionBuildPaths {
  readonly folder: string;
  readonly manifest: string;
  readonly cells: string;
  readonly persistent: string;
  /** The HLOD proxies' archive (§2.3; present once HLODs are built). */
  readonly hlod: string;
}

/** The build of `scenePath` (the resolver's folder, else `<scene>.partition/`) when `Assets` holds its manifest; else null. */
export function partitionBuildPaths(scenePath: string): PartitionBuildPaths | null {
  const folder = resolver?.(scenePath) ?? partitionFolderOf(scenePath);
  const manifest = `${folder}/${PARTITION_FILES.manifest}`;
  if (!Assets.has(manifest)) return null;
  return { folder, manifest, cells: `${folder}/${PARTITION_FILES.cells}`, persistent: `${folder}/${PARTITION_FILES.persistent}`, hlod: `${folder}/${PARTITION_FILES.hlod}` };
}
