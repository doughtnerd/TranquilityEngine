# 0666. UI elements with `will-change` draw in their own layer, composited as a quad

- **Status:** Accepted, amended by 0667 (layers composite their opacity)
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0076, 0120, 0422, 0423, 0505, 0561, 0568

## Context

Screen UI draws with Babylon GUI into one canvas-sized 2D canvas (0076), shared by every screen canvas, and is
uploaded to the GPU after each redraw. Babylon GUI keeps one dirty rectangle: the union of everything that changed.
0075 made the upload partial (read back the dirty rectangle, `writeTexture` it), which covered about 17 % of the
texture on average in the Pirates HUD then.

A HUD that changes in a few small, far-apart places still redraws and uploads most of the screen: the union of the
minimap (top right), the edge markers (wherever the flag is) and the clock (top middle) spans the screen. Measured in
the Pirates sample (Island Bay, headless Edge, vsync off, median of 3 runs, 2026-12-01):

| | HUD shown | HUD hidden (its `UIView` disabled) |
| --- | --- | --- |
| Ultra (2220 × 1248 canvas) | 44.0 FPS | 89.8 FPS |
| Low | 61.1 FPS | 91.1 FPS |

The CPU profile at Ultra puts about 14 % of the frame in the HUD (5.3 % reading back and writing the redrawn pixels,
1.9 % redrawing the GUI canvas, 6.1 % UI sync); the rest of the doubling is GPU and driver time outside JavaScript,
mostly the per-frame upload of a near-screen-sized region (about 11 MB at Ultra).

Other engines draw what changes apart from what doesn't. In Unity's uGUI, a nested `Canvas` isolates rebuilds, and the
standard advice is to put moving or frequently changing elements on their own canvas; UI Toolkit's
`VisualElement.usageHints` (`DynamicTransform`, `GroupTransform`) marks an element whose transform changes often so it
moves on the GPU without being rebuilt. Browsers composite: an element with CSS `will-change` (CSS Will Change Module
Level 1: `auto`, `scroll-position`, `contents`, or property names such as `transform` and `opacity`) is promoted to its
own compositor layer, rasterised apart from the page and moved or faded on the GPU.

## Decision

**`will-change` promotes an element to its own layer.** It's a UI property like any other (a field on `UIElement`,
from CSS, inline style, scripts or the inspector), so it works for any game's UI, from Svelte or not:

```css
.marker  { will-change: transform; }   /* its own quad: moving it never redraws */
#minimap { will-change: contents; }    /* its own texture: its changes redraw only it */
```

- **`auto`** (the default): the element draws into the layer it is in (its canvas's base texture, or a promoted
  ancestor's layer).
- **Any other value** gives the element its own layer: a texture the size of its drawn bounds holding it and its
  descendants, drawn as a quad. A change inside it redraws and uploads only that texture.
- **`transform`, `left`, `top`, `opacity`** (any of them in the list) also make those changes cheap: when only the
  element's position, transform or opacity changes, and not its size or contents, the layer's quad moves or fades and
  nothing is redrawn. Without them a move redraws the layer (but still not the base texture).
- **Not inherited.** Descendants of a layer draw into it unless they have their own `will-change`.

**Order.** Each layer draws over its canvas's base texture; layers draw among themselves in the core's draw order
(`order`: document order and `z-index`). Base content that the core orders above a layer draws below it: give it
`will-change` too to keep it on top (browsers do the same by promoting what overlaps a layer). Canvases keep their
`sortOrder`: consecutive screen canvases without layers share one base texture as now; a canvas with layers gets its
own base texture, drawn with its layers in order, so a higher canvas still covers them.

**Clip and hit testing.** A layer is clipped by its ancestors' `overflow` (the clip is applied when the quad is
drawn). Hit testing runs on the layout, as now, so a layer changes nothing for input.

**Core and contract.** The core resolves, per element, the layer it draws into (`layer`: the nearest promoted
ancestor-or-self, or null for the base) and, for each promoted element, which changes are cheap. Both join
`UILaidOutElement` in the draw contract (0505), so a backend needs no UI component.

**Babylon.** A layer is its own `AdvancedDynamicTexture` (standalone, sized to its bounds in device pixels, with the
same partial upload as the screen texture), holding the layer element's controls and its members', placed relative to
the layer's origin. The UI pass draws each canvas's base texture and its layers' quads in order (an affine and an
opacity per quad). A cheap change updates the quad and nothing else. World canvases get layers the same way later;
they aren't in the first build.

**Diagnostics.** The Stats overlay reports how much of each base texture redrew last frame and which elements caused
it, and names an element that redraws its base texture most frames as a candidate for `will-change`. Promotion stays
explicit: the engine never promotes on its own.

**Pirates.** The HUD marks its edge markers `will-change: transform` and its minimap, clock and battery bars
`will-change: contents`.

## As built (2026-12-01)

- **Core:** `UIElement.willChange` (a free string; anything but `auto` or empty promotes); `UILaidOutElement.layer` set in
  `coreResults.ts` from each entry's parent, and compared, so a change of layer publishes a new version.
- **Babylon:** `ui.ts` keeps a layer per promoted screen-canvas element: a standalone `AdvancedDynamicTexture` sized
  to the union of what its elements draw plus 2 UI pixels, at its canvas's scale, with the partial upload of
  `uiTextureUpload.ts`, and a Babylon `Layer` (`layerMask` 0) as its quad. Its elements, clips and scrollbars are
  placed relative to its corner, so moving it changes none of their controls. `frameLayers()` updates the textures
  and returns the screen texture and the quads (cut to the canvas and the element's clip, through the layer's uv scale
  and offset); the frame graph's UI task (`FrameGraphDrawTask`, `screenLayers.ts`) draws each in its viewport.
- **Simpler than decided:**
  - Any promoted layer moves without redrawing, whatever its `will-change` lists; `transform`, `left`, `top` add
    nothing yet. A change of opacity redraws the layer (opacity isn't applied at compositing yet).
  - Layers draw above the whole screen texture, in their canvas's `sortOrder` and the core's order. A canvas with
    layers doesn't get its own base texture yet, so a higher screen canvas's base content draws under a lower
    canvas's layers.
  - A clipper outside a layer clips its quad by the layer element's clip only.
- **Not built:** the Stats overlay's redraw report, layers in world canvases.
- **Pirates:** `ui/Hud.svelte` gives the clock, the batteries and the minimap `will-change: contents` and the edge
  markers `will-change: transform`.
- **Measured** (Pirates, Island Bay, headless Edge, median of 3, the build before layers against this one): Ultra 46.0 →
  53.8 FPS, Low 53.4 → 68.0; with the HUD hidden 93.1 and 83.8. The readback fell from 6.0 % of the frame to 1.2 %, the
  GUI texture's update from 12.0 % to 2.8 %. The rest of the HUD's cost is the UI sync each frame (about 7 %: layout,
  Svelte, styles), base-texture redraws (the edge banner's pulsing opacity, the per-second countdowns) and time outside
  JavaScript not yet attributed.
- **Tests:** `uiLayers.test.ts` (the core's layer per element, from CSS, a layer inside a layer, a changed value);
  `babylonUI.test.ts` "layers on Babylon GUI" (own texture and quad, placed from the layer's corner; moving changes
  only the quad and leaves its controls clean; back to the screen texture; cut to the clip and the canvas).

## Alternatives considered

- **A list of dirty rectangles instead of their union.** Smaller and contained in the existing Babylon GUI patch; it
  would cut the redraw and upload to the changed regions. But a moving marker would still redraw and upload every
  frame, and it gives authors no control. The layers can use it later inside each texture.
- **Our own mesh-based UI** (quads, an atlas and MSDF text drawn directly, as Unity draws its UI). No canvas and no
  upload at all, but the engine would own text shaping, the glyph atlas, clipping and every CSS paint feature; 0076
  rejected it for that reason, and it still applies.
- **Automatic promotion** (the engine watches what changes and promotes it). No authoring, but the cost model is
  invisible and changes from frame to frame. The diagnostics point authors at candidates instead; automatic
  promotion can come later on top of the same layers.
- **A Svelte action or attribute** (`use:layer`). Svelte only; `will-change` is the web's existing answer and works
  for any UI source.
- **One texture per canvas only.** Splitting the HUD into several canvases by hand would work today, but each
  canvas is a full-screen texture, and it makes authors restructure their UI around a drawing detail.

## Consequences

**Positive**
- A moving element costs a quad update; a changing one costs its own small texture. The Pirates HUD stops
  redrawing and uploading most of the screen each frame.
- A standard, documented CSS property, the same meaning as in browsers; usable from any UI source.
- The base texture redraws only when static content changes.

**Negative / costs**
- More GPU textures and draws: one texture and quad per layer (tens at most in a HUD; each layer is a canvas, so
  thousands would be slow, as in browsers).
- Base content ordered above a layer draws below it unless promoted too.
- A layer with a filter or shadow is sized to its drawn bounds including their reach; an animating filter still
  redraws its layer.
- A second compositing path in the UI pass, and the core carries layer membership through the contract.

## Deprecates

Nothing. Without `will-change` everything draws as now.

## Open questions

- Whether layers inside world canvases are worth it (their textures have mipmaps and keep Babylon's full upload).
- Whether `scroll-position` should promote a scrolling container's content (scrolling by moving its quad).
- Texture memory caps for layers on the low end (Android).

## References

- Measurements: this record's Context (headless runs, 3 per variant).
- `src/engine/ui/draw/contract.ts`, `src/engine/ui/coreResults.ts`, `src/engine/render/babylon/{ui,uiFeature,uiTextureUpload}.ts`,
  `src/engine/render/babylon/frameGraph.ts` (`FrameGraphDrawTask`), `samples/pirates/ui/Hud.svelte`.
- CSS Will Change Module Level 1 (W3C); Unity uGUI canvas-splitting guidance; Unity UI Toolkit `UsageHints`.
