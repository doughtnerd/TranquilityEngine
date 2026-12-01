# 0632. The tile import writer is one module per format over a shared part

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0438, 0103

## Context

ADR 0438's native writer, `src/plugins/tilemaps/editor/import/nativeWriter.ts` (966 lines), did three jobs in one file. It held the shared writing (the import options and result, the `Writer` that owns files, image sidecars and tilesets matched to a previous import's, Tilemap layer encoding, property values as JSON), the Tiled writer (maps, object and image layers, standalone tilesets) and the LDtk writer (levels, worlds, the IntGrid tileset). The parsers were already split by format (`tiled.ts`, `ldtk.ts`). The writer wasn't, so each format's writer could reach every other format's helpers, and the file was the plugin's largest.

The wave 30 review of the area also found two bugs, fixed with this record:
- The brush's flood fill stopped at 20 000 cells and painted the part of the region its depth-first search had reached. On a big map, filling an open area left a ragged patch whose shape came from the search order.
- A chunk key in another spelling (`"-0,0"`, `"01,2"` in a hand-edited scene) passed `parseChunkKey`, but cells are looked up under `chunkKey`'s spelling. That chunk didn't read, and painting there made a second chunk beside it, so both were saved.

## Decision

We will write each format in its own module over one shared module. `nativeWriter.ts` stays the interface its callers import (`importJob.ts`, `ImportDialog.tsx`, the tests), with the same names:

```ts
// nativeWriter.ts: the interface
export function writeNative(source: ImportSource, options: NativeImportOptions, existing: ExistingText, newUuid?: () => string): NativeImportResult;
export { defaultPixelsPerUnit, intGridKey, type ExistingText, type IntGridCollision, type NativeFile, type NativeImportOptions, type NativeImportResult } from "./nativeFiles";
export { ldtkIntGridLayers, writeLdtkProject } from "./ldtkWriter";
export { writeTiledMap, writeTiledTileset } from "./tiledWriter";
```

- `nativeFiles.ts`: options and result types, `Writer`, `encodeLayer`, `tilemapComponent`, `jsonProps`, the small file and id helpers. It imports neither format writer.
- `tiledWriter.ts`: Tiled maps (`tiledSpace`, object and image layers) and standalone Tiled tilesets.
- `ldtkWriter.ts`: LDtk levels, worlds and the IntGrid tileset.

Dependencies point one way: `nativeWriter` → `tiledWriter`, `ldtkWriter` → `nativeFiles`.

The two bugs:
- `floodCells` (`runtime/brushes.ts`) returns null when the region has more cells than its limit. The brush fills a region of up to 100 000 cells whole. For a larger one it fills nothing and says why in the status bar.
- `migrateLayer` (`runtime/format.ts`) writes each chunk key as `chunkKey` spells it. Two spellings of one chunk keep the later one.

## Alternatives considered

- **Leave the file whole.** It was three jobs with separate collaborators (the Tiled writer needs Tiled's object space, the LDtk writer the IntGrid tileset), not one algorithm.
- **Put `writeNative` in `nativeFiles.ts`.** That would make the shared part import both writers, which import it: a cycle.
- **Fill the first N cells of a large region, or raise the limit without a cap.** A partial fill is never what was asked. With no cap, a click outside a large sparse map would walk millions of cells.

## Consequences

**Positive**
- Each format's writer imports only what it uses. `nativeWriter.ts` is a 34-line interface; its callers didn't change.
- A fill paints the region it was aimed at or nothing, never a fragment. Regions of 20 000 to 100 000 cells now fill completely.
- A layer's chunks have one key each, so hand-edited files read and save consistently.

**Negative / costs**
- Behaviour changes on purpose: a fill of more than 100 000 cells now paints nothing, where before 20 000 cells of it were painted.

## Deprecates

Nothing. `nativeWriter.ts` keeps every name it exported.

## Open questions

- The tile shape editor's point and rectangle drags (`TileShapeEditor.tsx`) end only on `pointerup` or `pointercancel`. Escape doesn't drop a drag, and a release missed after the window lost focus leaves the drag following a pointer whose button is up. ADR 0603's `followPointer` isn't in the editor SDK that plugins import from. Exposing it there would settle this drag and the canvas drags 0603 lists as open.

## References

- Tests: `nativeWriter.test.ts` (unchanged, through `nativeWriter.ts`); `runtime/tilemap.test.ts` (flood fill over its limit, chunk key spellings); `editor/brush.test.ts` (an over-limit fill paints nothing, a smaller one fills whole).
- As built: `nativeFiles.ts` 462 lines (11 imports), `tiledWriter.ts` 269 (9), `ldtkWriter.ts` 225 (7), `nativeWriter.ts` 34, against one file of 966 lines with 14 imports.
