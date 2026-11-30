# 0559. Component names, warn-once and authored texture sizes get one owner each, and the camera wireframe draws at the camera's aspect

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0119, 0533, 0548, 0555, 0558

## Context

Wave 15 left four follow-ups:

- `engine/editor/componentCatalog.ts` copied the component short-name rule that `editor/componentNames.ts` owns
  (ADR 0533), because the engine can't import the editor.
- ADR 0555's `onceWarner()` owned the warn-once rule only for the Animation plugin; about 25 other modules (net
  replication, UI, fonts, localisation, models, input, audio mixer and plugin, render, physics, tilemaps, ragdoll)
  each kept a `Set` and the same four lines, most adding the `[myco] ` prefix, and the audio core had a second
  owner (`codecs.ts` `createWarnOnce`) with its own `WarnOnce` type.
- `BabylonRenderer.textureSize` and `BabylonQuadBatches.textureSize` (and sprites) each read a loaded texture's base
  size and applied the import sidecar's `sourceSize` (ADR 0119).
- ADR 0558's open question: the editor's camera wireframe drew every camera at the project display's aspect, so a
  camera drawing into a render texture, or into part of the canvas (`viewportSize`), showed the wrong frustum.

## Decision

- **Component names:** `engine/core/componentNames.ts` owns `componentTitle` and `componentShortName`. The engine
  folder `engine/editor` re-exports them; `componentCatalog` names types with `componentShortName`;
  `editor/componentNames.ts` re-exports both from `engine/editor` and keeps `sameComponent`. The editor SDK's
  `componentShortName` export is unchanged (it reaches the same function).
- **Warn-once:** `onceWarner(options?)` in `engine/core/onceWarnings.ts` takes
  `{ prefix?: string; log?: (message: string) => void }` (default no prefix, `console.warn`). Every module that warns
  once per key makes its warner there and keeps its own key space (one warner per former `Set`; per-instance sets
  became per-instance warners; a set that was cleared becomes a fresh warner). `createWarnOnce` and the audio
  core's `WarnOnce` type are gone; audio imports `onceWarner`/`WarnOnce` from core.
- **Authored texture size:** `engine/render/babylon/authoredTextureSize.ts`,
  `authoredTextureSize(path, texture): [number, number]`, used by the renderer, the quad batches and sprites.
  (`render/renderTextureAsset.ts` owns render texture *assets*; this is any loaded texture, so it didn't fit there.)
- **Camera wireframe:** `Camera._aspectOn(canvas)` (internal) is the aspect the camera draws at on a canvas of that
  size: its render texture's when it draws into one in the project, else its viewport rectangle's on that canvas.
  It shares `pixelGrid`/`pixelRect` with `Camera.aspect`. The wireframe passes the project's display (the camera's
  own surface in the editor is the editor's canvas, so `Camera.aspect` there would be the editor's).

## Consequences

**Positive**
- One owner each; the warn-once rule is tested once (`onceWarnings.test.ts`), including prefix and sink.
- The wireframe shows what a texture camera, or a split-screen camera, actually sees.

**Negative / costs**
- Behaviour change (bug fix): a texture camera's wireframe follows the texture's aspect, a camera with a
  `viewportSize` other than 1×1 follows its rectangle on the display (both used the display's aspect).
- A few warnings now build their message before the once-check (mixer labels, playlist refusals, shader variant
  warnings); they are on error paths only.

## Deprecates

`createWarnOnce` and `WarnOnce` in `plugins/audio/runtime/core/codecs.ts` (removed). The private `warnOnce`
methods and `warned` sets listed in As built (removed).

## Open questions

- The wireframe still uses `orthographicSize`, not the pixel-perfect size a `pixelPerfect` camera draws at.
- Left on purpose: `input/profiles.ts` (the warned set is profile state, cleared with it), `lines/runtime/trails.ts`
  (a `WeakSet` per component, not keys).

## As built

- New: `src/engine/core/componentNames.ts`, `src/engine/render/babylon/authoredTextureSize.ts` (+ test).
- Warners: `engine/net/replication/{layout,strings}.ts`, `engine/ui/{UICore,media,fonts}.ts`,
  `engine/ui/host/hostWarnings.ts`, `engine/scene/models.ts`, `engine/models/three.ts`,
  `engine/localisation/{Locale,runtime/strings}.ts`, `engine/input/bindingTable.ts`, `engine/audio/mixer.ts`,
  `engine/render/babylon/{BabylonRenderer,renderTextures,lighting,uiPainter,materialLibrary,effectPlayer,warmUp}.ts`,
  `engine/render/babylon/previews/common.ts`, `plugins/ui/svelte/warn.ts`, `plugins/projectAnimationNodes.ts`,
  `plugins/audio/runtime/{babylonVoice,core/handle,core/clipRegistry,core/coreBackend,playlists/playlistSystem}.ts`,
  `plugins/physics/runtime/{backend,core/PhysicsCore}.ts`, `plugins/tilemaps/runtime/{tilemapRenderer,loadedTilesets}.ts`,
  `plugins/ragdoll/runtime/bodies.ts`.
- Tests: `engine/core/onceWarnings.test.ts` (prefix and sink), `engine/render/babylon/authoredTextureSize.test.ts`,
  `engine/tests/babylonEditorDrawing.test.ts` "draws each camera's frustum at its own aspect" (fails before: the
  texture camera's half-width was 1.333, the display's, not 4).
