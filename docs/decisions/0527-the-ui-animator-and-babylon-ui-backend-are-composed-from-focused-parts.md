# 0527. The UI animator and the Babylon UI backend are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0422, 0424, 0430, 0432, 0505, 0515, 0519, 0520, 0522

## Context

Three UI files were still over 1000 lines after waves 9 and 10: `ui/components.ts` (1173), `ui/animation/UIAnimator.ts` (1074) and `render/babylon/ui.ts` (1143, already split once by ADR 0505).

- `UIAnimator.ts` did three jobs: the CSS timing model (iterations, directions, segments between keyframes, the value at a time, eased progress for reversing), driving the tween backend (opening it, columns, curve references, create/pause/kill ops, decoding output rows), and the animator itself (what restyles start and stop, element state, the frame, events, played keyframes). The timing model needs only curves and value pairs; the backend driver needs the tween wire; the animator needs the World and the owners.
- `render/babylon/ui.ts` mirrored the core's canvases and elements into controls (where each control sits and in what order: canvases, clips, scrollbars, transforms) and also drew each element's look onto its controls (boxes, borders, background images, text, images, SVG, video, input fields, carets, selections, form parts, line spacing), with its own texture loading and warnings.
- `components.ts` is the table of UI component classes with their decorated fields: one concept, the public `myco` API.
- Copied knowledge: field-value copying and equality (colours and vectors by parts) existed three times (`UIAnimator`'s `clone`/`same`, `fieldValues.cloneValue`, `hostValues.sameValue` and `defaultOf`'s copy); `UIVideo` and `UIAudio` each carried the same media state getters and the same activate/deactivate/detach sequence; the backend's texture-to-URL load with its two warnings was written out twice; a form part's colour was formatted as CSS by hand twice (`Color.toCss`'s format).
- A bug: an element whose canvas changed kept its old `ElementEntry.canvas`. Input fields drew their shadows at the old canvas's scale, and removing the old canvas disposed the element's control though it now drew in the new one. Clips and scrollbars already rebuilt on a canvas change.

## Decision

We will keep `UIAnimator` and `BabylonUI` as the classes callers use (their interfaces and every exported name are unchanged) and compose them from focused modules:

- `ui/animation/keyframeTimeline.ts` (pure): `RunTiming`, `TimelineTrack`, `TimelineStop`, `Segment`; `endOf(run)`, `segmentAt(run, track, t)`, `valueAtTime(run, track, t, others)`, `startValue(run, track)`, `easedProgress(run, time)`.
- `ui/animation/segmentTweens.ts`: `UISegmentTweens` (`open`, `live`, `start(slot, timing, reversed, duration, delay)`, `stop`, `forget`, `pause`, `update(dt, unscaledDt)`, `dispose`) over a `TweenSlot` (`handle`, `curve`, `column`, `pair`, `out`) that the animator's tracks extend. Only this module speaks the tween wire.
- `ui/animation/timingCurves.ts` gains `cachedTimingCurve(tf, reversed)`, the one curve cache both use.
- `ui/document/valueIdentity.ts`: `cloneValue`, `sameValue` (depends only on `core/math`, so the host uses it without loading the cascade). `cascade.ts` still exports `cloneValue`; `fieldValues.ts` and `hostValues.ts` lose their copies.
- `render/babylon/uiPainter.ts`: `BabylonUIPainter(scene, options)` with `create(el, paint)` (an element's controls by kind) and `paint(e, el, paint, extra, scale)` (its look this frame), `fontsChanged()`, the texture loads (`loadImage`, warning once), inline images and line spacings; `DrawnElement`, `UIDrawExtra` (re-exported from `ui.ts`). `BabylonUI` keeps canvases, element entries, clips, scrollbars and placement.
- `ui/media.ts`'s `UIMediaPlayer` owns the media element API state (`paused`, `ended`, `currentTime` get/seek, `duration`) and its life with the World (`activate`, `deactivate`, `release`); `UIVideo` and `UIAudio` forward to it.

`components.ts` stays one file: it is a cohesive table of component classes (its size is their documented fields), and its exports are unchanged. None of the new modules is a contract for other domains.

## Alternatives considered

- **Split `components.ts` by component family** (media, form controls, text) — every family shares `UIElement`/`UIPanel`/`UIFocusable` bases and the registry decorators; a split would scatter one table across files with a cycle through the bases, for no fewer collaborators.
- **Move the transition-starting rules (reversing, discrete) out of the animator too** — they read and write the element state the frame uses on every line; a module for them would take the whole state as a parameter.
- **A mixin for the media classes** — standard decorators on mixin classes complicate the registry; forwarding to the player keeps the classes plain.

## Consequences

**Positive**
- `UIAnimator.ts` 1074 → 850 lines, 14 → 10 imports (no tween-wire imports). `render/babylon/ui.ts` 1143 → 541 lines; `uiPainter.ts` 652. `components.ts` 1173 → 1166 (media forwarding).
- One field-value copy and equality, one curve cache, one texture-URL load, one media state.
- Bug fixed (`engine/tests/babylonUI.test.ts`, "draws an input field moved to another canvas at that canvas's scale"): an element whose canvas changes is made again in the new canvas, as its clip and scrollbars are, so it draws at that canvas's scale and goes with it. Before, the input field's shadow stayed at the old canvas's scale (2, 4, 6 instead of 6, 12, 18 at scale 3).

**Negative / costs**
- Behaviour change on purpose: an element moved between canvases gets new controls (its cached textures load again), as clips and scrollbars already did.
- Two dead pieces removed: `ui.ts`'s unused `ScreenRect` export and `ElementEntry.last`.

## Deprecates

`UIAnimator`'s local `clone`/`same`/`curveOf`; `hostValues.sameValue` (now `valueIdentity.sameValue`); `components.ts`'s `mediaPlay`.

## Open questions

None.

## References

- As built: `src/engine/ui/animation/{UIAnimator,keyframeTimeline,segmentTweens,timingCurves}.ts`, `src/engine/ui/document/valueIdentity.ts`, `src/engine/render/babylon/{ui,uiPainter}.ts`, `src/engine/ui/media.ts`, `src/engine/ui/components.ts`.
- Tests: `engine/tests/babylonUI.test.ts`, `uiAnimation.test.ts`, `uiAnimationCurves.test.ts`, `uiAnimationPerf.test.ts`, the UI host and cascade tests, `plugins/ui/svelte` media tests.
