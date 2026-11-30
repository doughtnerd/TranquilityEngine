# 0556. The Camera, MeshRenderer and Tilemap runtime are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0014, 0043, 0056, 0089, 0103, 0107, 0392, 0439, 0441, 0444, 0527, 0542

## Context

Two files were near 900 lines (wave 15):

- `engine/render/components.ts` (956 lines, 11 collaborators). Most of it is a table of render components whose bodies are decorated fields (SpriteRenderer, 2D lights and shadow casters, Light, PostProcessing, Environment, Fog, ReflectionProbe, ParticleSystem). Two classes are not table rows: `Camera` carries the projection maths (viewport rectangle, pixel-perfect size and snap, screen/viewport rays, world-to-screen) with its own collaborators (`pixelPerfect`, `RenderSurface`), and `MeshRenderer` with `LODGroup` carries material slots, per-renderer property overrides and LOD visibility (`Material`, `scene/models`, `visibility/*`). Unlike `ui/components.ts` (ADR 0527), these classes share no base class beyond `Component`, so splitting them makes no cycle.
- `plugins/tilemaps/runtime/Tilemap.ts` (885 lines) held four jobs: decoding the `layers` scene data into chunk arrays and palettes and encoding them back; loading and caching tileset assets; assembling and caching the 2D collision, voxel and shadow shapes; and the scripting API (cells, layers, coordinates).

Copied knowledge: the viewport rectangle rule (clamp the corner into the canvas, the size to what's left, at least 0.001) was written in both `Camera` and the Babylon camera rig; a chunk cell's coordinates from its index were written in four tilemap modules (`Tilemap`, `tileShapeCache`, `mesh`, `tilemapRenderer`); and a layer's scene encoding (non-empty chunks in row-then-column order, palette pruned to the used numbers) was written in both `Tilemap.toLayerData` and the native import writer, each with its own chunk-key sort.

## Decision

We split along those jobs and keep every exported name where it was:

- `engine/render/camera.ts`: `Camera`, `Projection`. `engine/render/meshRenderer.ts`: `MeshRenderer`, `LODGroup`, `LodFade`, `MaterialPropertyValue`. `components.ts` keeps the field-table components and re-exports both modules, so its importers are unchanged.
- `engine/render/viewportRect.ts`: `viewportRect(position, size): ViewportRect`, the one viewport rule; `Camera` and `babylon/cameraRig.ts` call it.
- `plugins/tilemaps/runtime/format.ts` gains `chunkCellX(cx, index)`, `chunkCellY(cy, index)` (`cellToChunk` the other way), `compareChunkKeys` and `encodeLayerCells(chunks, uuidOf)`; the four modules and the native import writer use them.
- `plugins/tilemaps/runtime/runtimeLayers.ts`: `RuntimeLayer`/`RuntimeChunk`, `decodeLayers(raw, old, where)`, `layerData(l)`, `tileIdFor(l, n, ts, gone)`, `paletteNumber(l, uuid)`, `storedCells(l)`, layer offsets and the shared `newVersion()` counter. No node or World.
- `plugins/tilemaps/runtime/loadedTilesets.ts`: `loadTileset(path)`, `tilesetToken(ts)`, `warnOnce`.
- `plugins/tilemaps/runtime/tilemapShapes.ts`: `TilemapShapes`, built over a `TilemapShapeView` (layers, grid, grid key, cell size, tileset path and asset, tile-id lookup), owns the shape caches and the collision/shadow signatures. `Tilemap` keeps the `CollisionShapeSource2D`/`ShadowShapeSource2D` methods and forwards them.

None of the new modules is a contract for other domains.

## Alternatives considered

- **Split `components.ts` by every family** (2D, environment, particles): those parts are field tables with the same few collaborators; splitting them would scatter one table without fewer collaborators anywhere.
- **Move Camera's maths into pure functions** beside a thin component: the maths reads the component's fields, transform and World surface on every call; a pure layer would pass all of them in for no second caller.

## Consequences

**Positive**
- `components.ts` 956 → 481 lines, 11 collaborators → 5 plus the two modules it re-exports (`camera.ts` 198, `meshRenderer.ts` 296). `Tilemap.ts` 885 → 546 lines; it no longer reaches `Assets`, the shape cache or the collision module.
- One place each for the viewport rule, a chunk cell's coordinates and a layer's scene encoding.

**Negative / costs**
- Three more files in the tilemap runtime and two in render.

Behaviour is unchanged: no bugs were found in either file on inspection.

## Deprecates

Nothing.

## Open questions

- `Camera.viewportPointToRay`/`worldToScreenPoint` use the canvas rectangle's aspect even for a camera drawing into a render texture, while the rig draws it at the texture's aspect. Whether rays of such a camera should follow the texture needs the render texture's size on the Camera's side; left as is.

## References

- As built: `src/engine/render/{components,camera,meshRenderer,viewportRect}.ts`, `src/engine/render/babylon/cameraRig.ts`, `src/plugins/tilemaps/runtime/{Tilemap,runtimeLayers,loadedTilesets,tilemapShapes,format}.ts`, `src/plugins/tilemaps/editor/import/nativeWriter.ts`.
