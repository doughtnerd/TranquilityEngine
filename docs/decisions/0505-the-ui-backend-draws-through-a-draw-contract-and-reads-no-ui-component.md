# 0505. The UI backend draws through a draw contract and reads no UI component

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0076, 0130, 0140, 0154, 0422, 0428, 0429, 0430, 0432, 0061

## Context

ADR 0076 split the game UI into a renderer-neutral core (`ui/UICore.ts`) and a drawing layer (`render/babylon/ui.ts`). The split held for layout but not for dependencies: the render domain imported 11 UI modules over 18 file edges. `render/babylon/ui.ts` (2119 lines) read about 50 paint fields straight off the UI components (`instanceof UIButton`, `c.borderTopLeftRadius`, `c.placeholderFontStyle`…), resolved hover, press and focus colours itself through `uiInteractions`, parsed `backgroundImage` text, took border widths and padding through `layout.ts`, and subscribed to `fonts.ts` (which pulls in localisation and `Assets`). `uiFeature.ts`, `feature.ts` and `BabylonRenderer.ts` named the concrete `UICore` class; `editorViewport.ts` and `filterPixels.ts` named component and core types. Render (instability 0.58) depended on the less stable UI domain (0.88), and `uiCoreTypes.ts` imported `render/components` back for the `Camera` type. Separately, `render/babylon/previews/thumbnailScenes.ts` imported the editor runtime (`engine/editor/index.ts`) for `instantiateDocument`/`instantiateNodes`, a render → editor edge closing a cycle with the editor's seven edges into render.

## Decision

We will make the UI core define what it needs drawn, in a small module that depends on nothing but `core`, and have the Babylon backend draw only from that.

**The draw contract, `src/engine/ui/draw/contract.ts`** (types only; imports `core/math` and `core/World` types):

- The laid-out shapes, moved from `uiCoreTypes.ts` and made generic in the component handles they carry (`C` for elements, `K` for canvases; default `UIDrawnComponent`, `{ owner: { name } }`): `UILaidOutCanvas<K>`, `UILaidOutElement<C, K>`, `UITextRun<C>`, `UIInlineRun<C>`, `UIInlineBox<C>`, `UIScrollInfo<C>`, `UIScrollSnap<C>`, and the plain ones (`UIRect`, `UIAffine`, `UIFilterStep`, `UIInlineLayout` and its lines and fragments, `UIPart`, `UIBackgroundImage`, `PaintBox`, `UICorners`, `UIPickRay`, `TextMeasureRequest`, `UIKind`…). `uiCoreTypes.ts` names the core's instances (`UILaidOutElement = Draw.UILaidOutElement<UIComponentType, UICanvas>`), so the core and its other callers (the UI host, the editor) are unchanged.
- **`UIElementPaint`**: what an element looks like this frame, a union by how it is drawn: `box` (fill after hover, press and focus; border colour and widths; per-corner radii; box shadow; parsed background image; for input fields, selects and text areas a `field` with text colour, padding, text-area flag and the input's placeholder, typing and `::selection` state), `text` (colour, outline, shadow, box background and border, `::selection`), `image`, `svg`, `video` (the media element as a `UIVideoFrameSource`). Every paint also carries its clip radius, backdrop radii and scrollbar colours.
- **Ports**: `UIDrawSource` (`canvases()`, `elements()`, `paintOf(el)`), `UIViewportQueries` (the editor's `pickAll`, `pickCanvases`, `cornersOf`), `UICoreDriver` (a source and queries plus `sync`, `setInteractive`, `caretOf`, `selectionOf`, `release`, `dispose`), `UICoreHost` (its camera now a structural `UIViewCamera`, so `ui` no longer imports `render`), `UICoreSetup`, and `UIDrawProvider<D>` (`createCore`, `ready`, `fontEpoch`, `onFontLoaded`).

**Pure helpers both sides share sit beside it in `ui/draw/`**, each depending only on the contract and `core`: `affine.ts` (`multiply`, `invert`, `applyAffine`, `decompose`, from `transform2d.ts`), `filterSteps.ts` (`transformFilterSteps`, `filterText`, `filterReach`, from `filters.ts`), `gradients.ts` (`linearGradientLine`, `radialGradientCircle`, from `document/paintValues.ts`), `inlineFont.ts` (`INLINE_ASCENT`, `INLINE_DESCENT`, `INLINE_OBJECT`, `inlineFont`, from `text/inlineLayout.ts`) and `lineBreak.ts` (moved from `ui/text/`). The old modules re-export what moved, so UI-internal callers keep their imports.

**The UI side implements it**: `ui/drawPaint.ts` resolves `UIElementPaint` from a component (the focus, hover and press rules and the `backgroundImage` parse, cached per component and value, moved out of the backend); `UICore` implements `UICoreDriver` (`paintOf` delegates there); `ui/drawProvider.ts` exports `uiDrawProvider: UIDrawProvider<UICore>`. The UI plugin (`plugins/ui/runtime/uiFeature.ts`), the composition root, hands it to the renderer's feature as `BabylonUIHost.ui`.

**The backend draws only from the contract**: `BabylonUIFeature<D>` makes its cores with `host.ui.createCore` and takes font loading from `host.ui`; `BabylonUI.sync` takes a `UIDrawSource` and dispatches on `paint.kind`; `feature.uiCore()` and `BabylonRenderer.uiState()` return `UIViewportQueries<Component, Component>`; `editorViewport.ts` types the editor's UI picks as core `Component`s (the editor narrows with `isUIComponent`). `render/babylon/ui.ts` is split by responsibility: `ui.ts` (`BabylonUI`, mirroring elements into controls), `uiControls.ts` (the GUI controls and how they draw: matrices, filters, backdrops, inline text, the value cache, partial WebGPU uploads), `uiText.ts` (text measuring for the core) and `uiWorldCanvas.ts` (world canvases' planes and warm items).

**Thumbnails take the scene instantiation as a parameter**: `previewTypes.ts` defines `SceneInstantiator` (`document`, `nodes`); `ThumbnailOptions.scenes` is required; `previewRouting.createThumbnailRenderer(scenes, size?)`; the editor runtime's `createThumbnailRenderer(size?)` passes its own instantiation (problems ignored, as before).

## Alternatives considered

- **A barrel module re-exporting the UI internals the backend uses** — fewer file edges on paper, the same coupling; the barrel would depend on everything it hides.
- **The core publishing paint inside `elements()`** — the laid-out list is rebuilt only when layout changes, but hover, press and focus change every frame without a relayout; `paintOf` resolves on demand instead.
- **Moving the Babylon UI backend into `ui/`** — puts Babylon outside `render`, against ADR 0010's adapter boundary.
- **One file for the contract and every shared helper** — line breaking, affine maps and filter steps are separate concerns used separately by the core; a folder of focused modules keeps each small.

## Consequences

**Positive**
- `render` → `ui` file edges: 18 (into 11 UI modules) → 14, every one into `ui/draw/*` (contract 8, lineBreak 2, affine, filterSteps, gradients, inlineFont 1 each); `ui/draw/` itself depends only on `core`. No render file names `UICore`, a component class, `layout.ts`, `fonts.ts`, `interactions.ts` or `paintValues.ts`. `ui` → `render`: 1 → 0. `render` → `editor`: 1 → 0, so the editor ↔ render cycle is gone.
- A second backend draws from one documented contract; the rules for what an element looks like (focus, hover, press, placeholder, backgrounds) live once, in the UI core.
- The localisation panel's fit check now loads only `uiText.ts`, not Babylon GUI.

**Negative / costs**
- One paint object per drawn element per frame (the backend used to read fields in place).
- `UICoreDriver` is a second interface beside `UICoreLike`; they share the contract's queries.
- `ThumbnailOptions.scenes` is required, so every caller (and test) passes an instantiator.

Behaviour is unchanged: the paint carries exactly the values the backend read before, and the backend draws them the same way (the ui-css captures are the check).

## Deprecates

The backend's direct reads of UI components; `BabylonUIFeature`'s `isUIComponent` guard on `release` (cores and drawings ignore components that aren't UI); `ui/text/lineBreak.ts` (moved to `ui/draw/lineBreak.ts`).

## Open questions

None.

## References

- As built: `src/engine/ui/draw/` (`contract.ts`, `affine.ts`, `filterSteps.ts`, `gradients.ts`, `inlineFont.ts`, `lineBreak.ts`), `src/engine/ui/drawPaint.ts`, `src/engine/ui/drawProvider.ts`, `src/engine/render/babylon/{ui,uiControls,uiText,uiWorldCanvas,uiFeature}.ts`, `src/engine/render/previewTypes.ts` (`SceneInstantiator`).
- Tests: `engine/tests/babylonUI.test.ts` (the fake core resolves paint with `drawPaint.ts`), `uiFeature.test.ts`, `uiInlineRuns.test.ts`, `uiInlineText.test.ts`, the thumbnail tests (with `tests/sceneInstantiator.ts`), `drawPaint.test.ts`.
