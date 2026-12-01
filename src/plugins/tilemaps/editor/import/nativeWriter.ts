/**
 * The native writer (ADR 0438, 0632): turns a parsed Tiled map, Tiled tileset or LDtk project (`model.ts`) into Myco files.
 * Pure: it takes the parsed model, the import options and a reader for the project files it would merge with (image
 * sidecars, the tilesets a previous import wrote), and returns the files to write and every warning. The editor's
 * import job (`importJob.ts`) reads the sources and writes the result. This module is the writer's interface: each
 * format's writer is its own module (`tiledWriter.ts`, `ldtkWriter.ts`), over the shared part (`nativeFiles.ts`).
 *
 * - **Tilesets** → `<folder>/<tileset>.tileset.json`. A grid image's tiles become slices `<tileset>_<index>` in the
 *   image's sidecar (ADR 0040), reusing a slice with the same rectangle; a collection's tiles name their whole images.
 *   Tile ids are the source index + 1; re-importing matches tiles by sprite (image and slice) to the tileset already
 *   there and keeps their `uuid` and `id` (ADR 0392).
 * - **Tiled maps** → `<folder>/<map>.prefab.json` (`tiledWriter.ts`).
 * - **LDtk projects** → a prefab per level and per world, and an IntGrid tileset (`ldtkWriter.ts`).
 */

import { randomUuid } from "../../../../engine/core/uuid";
import type { ImportLdtkProject, ImportTiledMap, ImportTiledTilesetFile } from "./model";
import type { ExistingText, NativeImportOptions, NativeImportResult } from "./nativeFiles";
import { writeLdtkProject } from "./ldtkWriter";
import { writeTiledMap, writeTiledTileset } from "./tiledWriter";

export { defaultPixelsPerUnit, intGridKey, type ExistingText, type IntGridCollision, type NativeFile, type NativeImportOptions, type NativeImportResult } from "./nativeFiles";
export { ldtkIntGridLayers, writeLdtkProject } from "./ldtkWriter";
export { writeTiledMap, writeTiledTileset } from "./tiledWriter";

// Re-exported for the import job: which writer reads which parse.
export type ImportSource = ImportTiledMap | ImportTiledTilesetFile | ImportLdtkProject;

/** Write any parsed source. */
export function writeNative(source: ImportSource, options: NativeImportOptions, existing: ExistingText, newUuid: () => string = randomUuid): NativeImportResult {
  if (source.format === "tiled") return writeTiledMap(source, options, existing, newUuid);
  if (source.format === "tiledTileset") return writeTiledTileset(source, options, existing, newUuid);
  return writeLdtkProject(source, options, existing, newUuid);
}
