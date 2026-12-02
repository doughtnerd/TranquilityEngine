# 0667. UI work follows what changed: elements report their changes, and an unchanged UI costs nothing a frame

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0076, 0423, 0434, 0505, 0515, 0519, 0522, 0568, 0666

## Context

Game UI is authored in Svelte, rendered onto the UI core's components (0423), laid out by Taffy (0434) and drawn with
Babylon GUI into textures (0076, 0666). Ultralight, an HTML engine for games built on WebKit, takes the same path from
markup to a texture. Its documentation (ultralig.ht/docs/2.0: "Your First Game UI", "Updating and Rendering",
"Optimizing Performance", "GPU Renderer Overview") rests its frame cost on a few rules:

- **Unchanged costs nothing.** "A View repaints only when its content changes — a static page costs nothing to
  render." `Renderer::Render()` repaints only views that need it, and the game uploads a texture only when
  `Surface::dirty_bounds()` is non-empty.
- **Style and layout are the big cost**, and run only for what changed. Animating `transform` and `opacity`
  "avoid[s] per-frame engine work — the renderer advances them without recalculating styles, updating layout, or
  repainting". Changing `opacity` from script skips layout.
- **Only changed values cross from the game.** Data bindings' `Sync()` "synchronizes only the values that changed".
- **Draw content that changes every frame into a `<canvas>`** (minimaps, radars), which repaints "without
  recalculating styles or updating layout".
- **Cap or pause secondary views**: `View::set_max_render_fps()`, and `set_visible(false)` views are skipped.

We already follow some of these. Babylon GUI redraws its invalidated rectangle and we upload only that (0075).
`will-change` layers move without redrawing (0666). The Svelte renderer skips unchanged attribute writes (0522).
`applyProperties` sends Taffy only the values that changed. But the UI core has no way to learn what changed, so it
**polls every element every frame**. `UICore.sync` rebuilds the entry tree, compares about 37 layout properties per
element, rebuilds every text run, walks the whole laid-out tree (boxes, clips, transforms, filters, scroll), then
builds a new list of every element and compares it with the last one. Its cost grows with the size of the UI, not
with what changed.

Measured on the Pirates HUD's steady frame (headless, the `piratesHudSteadyFrame` harness under a 100 µs sampling
profiler, 600 frames, 2026-12-02, after this round's indexed rule matching and per-class kind lookup):

| Work a frame | ms | Of which |
| --- | --- | --- |
| `UICore.sync` | 0.73 | reading layout 0.23, applying properties 0.18, rebuilding the tree 0.08, text runs 0.06, Taffy 0.05, publishing 0.04 |
| The host's restyle | 0.40 | about 7 elements restyled a frame, nearly all for an inline `style:` change (markers' and minimap dots' `left`/`top`) |

Taffy itself is about 0.05 ms. The rest is our own polling, which a frame where nothing changed pays in full.

## Decision

**1. UI elements report their changes.** `UIElement`'s and `UICanvas`'s `@field`s become auto-accessors
(`@field(Number) accessor gap = 0`). `field()` accepts accessor fields as well as plain ones (same metadata). On a UI
component, a write that changes the value records the change on the component, in one of three classes named in a
table beside the fields (`ui/fieldChanges.ts`):

- **layout**: anything Taffy reads (sizes, flex, insets, padding, margin, border widths, `display`, text and font
  fields for texts);
- **place**: what moves or fades a box without resizing it (`transform*`, `opacity`, `visible`, filters, `zIndex`,
  scroll offsets);
- **paint**: everything else drawn (colours, radii, images, shadows).

Component additions and removals, re-parenting and activation already move `World.structureVersion`.

**2. `UICore.sync` works from the changes.** A frame with no recorded changes, the same viewport and no scroll
motion returns at once, and `layoutVersion` stays the same, so the backend draws nothing new. With changes:
`applyProperties` and `updateRun` run only for elements with a layout change, Taffy computes as now (it caches what
didn't change), and placement is read again only for subtrees whose layout or place changed (a layout change
re-reads the boxes Taffy may have moved, the changed element's parent's subtree). `publish` replaces only the
changed elements' entries and bumps the version only when one changed. Paint-only changes skip layout and placement
and only republish the element.

**3. Inline style changes skip selector matching.** When the host sees an element's attributes change only in
`style`, and the sheets have no attribute selector on `style` and no `:has()`, the element restyles alone with the
rules it matched last time (WebKit's matched-properties reuse); siblings aren't restyled.

**4. Layers composite opacity.** The part of 0666 that was left out: a layer's own opacity is drawn by its quad,
and changing it redraws nothing. The Pirates edge banner, whose opacity pulses and redraws the screen texture now,
gets `will-change: opacity`.

**5. A `<canvas>` element draws content that changes every frame.** `UICanvasElement` (tag `canvas`) has a fixed
size and a `getContext("2d")` facade drawn into its own layer texture (0666). Drawing into it touches no styles,
layout or other elements. The Pirates minimap draws its dots into one instead of moving about 30 `<div>`s.

**6. Views can update less often.** `UIView.maxUpdateRate` (updates a second, 0: every frame) caps how often a view's
host restyles and its UI lays out, as Ultralight's `max_render_fps` does. Input, a resize and showing the view
update it at once. A disabled view already costs nothing.

**Tripwires.** `piratesHudSteadyFrame` gains a count of the elements whose properties are applied a frame, and a
test that a UI with no changes does no layout work in a frame.

## As built (2026-12-02)

- **§1 Field changes:** `field()` (`core/registry.ts`) also decorates auto-accessors; a write of a different value calls
  the component's `_fieldChanged(name, before, after)`. Every UI `@field` is an `accessor`. `UIComponent` ignores an equal
  `Color`/`Vector2` (the host stores fresh copies) and stamps a global change count on `_layoutChanged`, `_placeChanged`
  or `_paintChanged`; `ui/fieldChanges.ts` holds the place and paint lists (layout is the default). Paint is colours and
  `willChange` only.
- **§2 `UICore.sync`:** nothing to lay out when the shape (World, size, fonts, text direction, canvases' design sizes)
  and the stamps since the last sync say so. When the World's `structureVersion` moves (any node, a projectile or a
  splash), the core rebuilds its entry tree, which reports whether the UI's own tree changed, and checks which elements
  are active; only then is everything laid out. A layout change applies the changed elements' properties and their
  subtrees' (`applyProperties`), then lays out and reads the layout whole as before. A place change re-places only the
  changed subtrees from where the last read left them (`UILayoutReader.replace`; `Entry.readFrom`); a paint change
  rebuilds texts' runs and lays out only if one must be measured again. An external `release` makes the next sync mirror
  the World again; a sibling reorder now moves `structureVersion`.
  - **Simpler than decided:** after a layout change the whole layout is read, not just the changed elements' parents'
    subtrees, and `publish` still builds the whole element list and compares it.
- **§3 Inline style:** `UIHostTree.setAttributes` treats a write where only `style` differs (attributes and written ones,
  in order) as style-only when no selector names `style` in an attribute selector (`usesStyleAttribute`, inside
  `:is`/`:not`/`:has`/`:nth-child(of)` too) and the sheets use no `:has()`. The element joins the styler's `styleDirty`
  set and resolves alone, top-first, after deep restyles, reusing the rules it matched last time (`matchRules`,
  `UIMatchedRules`, `UIHostElement._matched`, `ResolveStyle`'s optional `matched`); its subtree restyles only when what it
  passes on changed. Button `:hover`/`:pressed` colours and pseudo-element generation still match each time.
- **§4 Opacity:** a layer's Babylon `Layer` carries the layer element's cumulative opacity as `color.a` (the frame
  graph's `Layer.render` multiplies the non-premultiplied texture by it); controls in a layer, scrollbars included, draw
  at `el.opacity / layerOpacity`. A change of the layer element's opacity alone touches no control. A layer at opacity 0
  isn't drawn and its controls keep their alpha. As with moves, every layer composites opacity whatever its
  `will-change` lists. The Pirates `#edge-box` has `will-change: opacity`.
- **§5 `<canvas>`:** `UICanvasElement` (kind `drawing`, markup tag `CanvasElement`, HTML `canvas`), laid out like an
  image; `width`/`height` attributes set its box (unless styles do) and its pixel size (`pixelWidth`/`pixelHeight`,
  300 × 150). `getContext("2d")` (on the component, the hosted element and the Svelte node) returns `UICanvasContext2D`
  (`ui/canvasContext.ts`): colours, line width, alpha, font, text align and baseline, save/restore, transforms, rects,
  paths (moveTo, lineTo, arc, rect), fill, stroke, `fillText`, `drawImage` of a project image. Calls record a display
  list (`UICanvasCommand` in the draw contract) with a version; the first call of a frame starts a new list. It always
  has its own layer; `render/babylon/uiCanvasControl.ts` replays the list when the version changes. The Pirates minimap
  draws its dots on one canvas (`#dots`). **Not built:** `measureText`, gradients, curves, image source rectangles,
  canvases on world canvases.
- **§6 `UIView.maxUpdateRate`:** `ui/host/hostUpdateRate.ts` gates a view's host flush (Svelte's frame flush) and late
  sync (restyles) to at most `rate` updates a second of the World's unscaled time; leftover time carries over, a long
  frame buys one update. Input on its elements, a change of its canvas's laid-out size or scale, and a new tree update
  it at once; edit mode and 0 update every frame. **Not capped:** running transitions and animations (the animator
  advances a World's animations together), `requestAnimationFrame` callbacks, and Svelte writes applied outside the
  view's flush (its microtask, another view's flush); the restyles they cause still wait.
- **Pirates HUD:** edge markers move with `transform` instead of `left`/`top`.
- **Game data into Svelte (the pattern, 2026-12-02):** stores at the boundary, runes inside. The Pirates HUD script no
  longer formats a view model and deep-diffs it into a `$state` props proxy each frame. It reports the game's facts in
  Svelte stores (`svelte/store` `writable`) split by how often they change (`samples/pirates/scripts/hudModel.ts`: this
  ship, the match, its clocks, the scores, the chart's marks, the edge markers, the banners, the controls, the dialog),
  one model per client World, handed to the component once; it sets a store when its facts changed (compared by value).
  A plain script importing `svelte/store` gets the engine's one Svelte instance (the project linker treats any module
  importing a UI runtime specifier as UI code). `ui/Hud.svelte` mounts `ui/HudScreen.svelte` once the model has arrived
  (a view can mount before its script starts); it derives everything it shows with `$derived` from the stores it reads,
  formatted by pure functions in `samples/pirates/scripts/hudFormat.ts` (no state, so a copy in the UI's bundle would be
  harmless), and derives strings and numbers where bindings read them, so a value that comes out the same wakes nothing.
  Measured as below: `Hud.update` 0.49 → 0.14 ms a frame, Svelte's runtime 0.35 → 0.11 ms, HUD script and UI together
  1.3 → 0.8–0.9 ms, the whole headless frame 3.3 → 2.7–2.9 ms. A first version that published formatted parts from the
  script measured the same; this one keeps presentation in the UI. Bundling fast and slow facts in one store (the clock
  with the match's phase, the edge markers with the banners) re-ran the slow parts' bindings every frame (attribute
  writes 12 a frame, most of them unchanged); split, 8.
- **Measured** (Pirates HUD steady frame, headless, the `piratesHudSteadyFrame` harness under a 100 µs sampling
  profiler, 600 frames, idle machine): `UICore.sync` 0.97 → 0.34 ms a frame, the host's systems 0.72 → 0.41 ms, the
  whole headless frame 4.30 → 3.1–3.3 ms. Work a frame: restyles 6.8 → 1.6, selector matches 1090 → 5, property
  applies (every element) → 0.6. Remaining layouts come from texts whose words change (countdowns, the hull label) and
  the hull bar's width. The browser-side draw and upload cost isn't measured headless.
- **Tests:** `uiChangeDriven.test.ts`, `uiInlineStyleRestyle.test.ts`, `uiCanvasElement.test.ts`,
  `plugins/ui/runtime/uiViewUpdateRate.test.ts`, `babylonUI.test.ts` (layer opacity; a `<canvas>` on Babylon GUI),
  `piratesSample.test.ts` (minimap dots counted on the canvas), and `piratesHudSteadyFrame.test.ts`, which now counts
  property applies and has tighter bounds (restyles and resolutions < 4, attribute writes < 12, selector matches < 12,
  property applies < 3).

## Alternatives considered

- **Keep polling and make it cheaper.** This round did that (indexed rule matching, per-class kind lookup, a
  declaration parse cache: UI JavaScript 1.49 → 1.13 ms a frame). What remains is the walk over every element, and
  only knowing what changed removes it.
- **A Proxy around each component.** Catches every write without changing declarations, but each field read and
  write goes through a trap, slower than accessors on the hottest path, and components stop being plain classes.
- **Svelte-only tracking** (the host marks what it writes). Misses writes from scripts, tweens, clips and the
  inspector, which change the same fields.
- **A dirty bit on all components, engine-wide.** Every component would pay for the accessor; only UI needs it now.
  The `field()` change allows it later.
- **Our own mesh UI on the GPU** (Ultralight's GPU renderer, Unity's UI). Removes texture uploads, but 0076 and 0666
  rejected owning text shaping, clipping and every CSS paint feature; nothing has changed that.

## Consequences

**Positive**
- A HUD frame where nothing changed costs a check, not a walk over the whole UI. A frame where one marker moved
  costs that marker.
- Script and tween writes are seen the same way Svelte's are.
- A canvas and composited opacity remove the HUD's remaining base-texture redraws.

**Negative / costs**
- About 100 field declarations change (`accessor`), and the change classes must be kept right: a field in the wrong
  class gives a stale layout. A guard test checks that every UI field is in exactly one class.
- Accessors keep their values in private storage: code that copies components with `Object.keys` or spread (if
  any) must read fields through `getFields`. To check before building.
- Mutating a `Vector2` or `Color` field in place (`comp.referenceResolution.x = 5`) records no change. The fields
  are documented as replaced, not mutated; the editor and the cascade already replace them. A dev-mode check warns
  when a held value changed without a write.
- `<canvas>` is a new element and public API (a 2D context facade over Canvas2D, not Babylon types, ADR 0010).

## Deprecates

Polling every UI element each frame in `UICore.sync`. Nothing user-facing.

## Open questions

- Whether the change classes should move to the field metadata (`@field(Number, { ui: "layout" })`) rather than a
  table.
- Whether world canvases get the same treatment in the first build.
- How much of the `<canvas>` 2D API to cover first (rects, arcs, paths, images, text).

## References

- Ultralight 2.0 docs: "Your First Game UI", "Updating and Rendering", "Optimizing Performance", "GPU Renderer
  Overview" (ultralig.ht/docs/2.0/…).
- Profiling harness: `src/engine/tests/piratesHudSteadyFrame.test.ts` with an inspector CPU profile around the measured
  frames.
- `src/engine/ui/UICore.ts`, `coreProperties.ts`, `corePlacement.ts`, `coreResults.ts`, `host/hostStyler.ts`,
  `document/cascade.ts`, `core/registry.ts` (`field`), `render/babylon/ui.ts`, `samples/pirates/ui/Hud.svelte`.
