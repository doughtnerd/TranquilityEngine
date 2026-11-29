# 0522. The UI host skips unchanged attribute writes and plays keyframes through the declared-value pipeline

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0422, 0423, 0432, 0515, 0519, 0520

## Context

After wave 10 split the UI core (0515), the UI host (0519) and the cascade (0520), the e2e frame-time tripwire "the Pirates HUD in a running match" (`tests/e2e/ui-css.spec.ts`, limit 14 ms) read a median 9.0 ms against 6.3 ms before the split (7 runs each, ranges 3.7–12.4 and 2.1–11.4), which might have been a ~40% regression per frame.

Measured without the browser's noise: a Vitest harness (not committed) played the sample headless from its bootstrap into a practice match and counted, over 1200 frames after a 600-frame warm-up, calls into the host and the cascade, with call counters put in temporarily at d840d151 (before the split) and 024a4ec8 (after it). Per frame: `resolveStyle` 16.36 → 16.45, `matchSelector` 2601 → 2615, `parseDimension` 325 → 326, `substituteVars` 112 → 112, element restyles 14.6 → 14.6, attribute writes 5.7 → 5.7, late syncs 2 → 2. The differences are under 1%, within the match's own randomness, so they aren't a regression. A CPU profile of the same 2400 frames gave equal inclusive time to the UI core's `sync` (3.76 s → 3.67 s) and the cascade's `resolveStyle` (1.81 s → 1.81 s). The split's modules hold no new per-frame work and no cache was lost. The browser figures came from runs on a loaded machine (load average 8–11 on 4 CPUs while measuring), with the median of only 3 or 4 Stats readings per run.

The counts did show waste that was there before the split as well. Of the HUD's 5.7 attribute writes a frame, many write the attributes an element already has: the Svelte renderer hands the host an element's whole attribute set whenever a `style:` or `class:` directive writes, often with the value it already has. Each write restyled the element and its whole subtree (the hidden leave dialog, 11 elements, every frame), so the HUD restyled 14.6 elements a frame where 4.3 changed.

Separately, `UIHostElement.animate` (Svelte transitions' keyframes, ADR 0423) had its own copy of the declared-value steps (`substituteVars`, then `withElementUnits`) and skipped the math step, so a transition's `calc()`, `min()`, `max()` or `clamp()` was warned about and dropped, where the same value in a stylesheet or `@keyframes` works. ADR 0520 made `prepareValue`/`prepareElementValue` the one pipeline but left this copy in place.

## Decision

1. **An unchanged attribute write changes nothing.** `UIHostTree.setAttributes` returns at once when the attributes and the written attributes are the same as the element's, with the same values in the same order (the order an inline style's declarations cascade in). No restyle, no `:has()` marking, no change noted for `layoutNow`. This is the DOM's behaviour: setting an attribute to the value it has restyles nothing.
2. **`animate` takes the declared-value pipeline.** Each keyframe declaration goes through `prepareElementValue(raw, field, vars, units)` (variables, the element's relative lengths, math functions), then `keyframeValues`, as `@keyframes` do. The cascade exports `prepareElementValue` in place of `substituteVars` and `withElementUnits`; `withElementUnits` is removed (no caller left). A warning is still given once per tag, property and reason. The reason is the problem text without the value it quotes, because a transition's keyframes hold a new value every frame.

Guard tests:

- `engine/tests/uiHostSteadyFrame.test.ts` drives a hosted tree with frames as the player runs them (the World steps, then a UI core lays it out). Its sheets use pseudo-classes, `:has()`, sibling and structural selectors, `@media`, viewport lengths and variables. It counts restyles with a spy on `UIHostStyler.resolve`, the styler the tree's late sync restyles through. A frame with no changes restyles nothing. A class change restyles in its frame, and then nothing again. Writing the same attributes again restyles nothing, and a changed inline style restyles. Without the change in decision 1 the third test fails.
- `plugins/ui/runtime/uiViewTransitions.test.ts`: a Svelte transition whose CSS is `opacity: calc(t * var(--peak)); width: min(t * 200px, 100px)` plays both fields with no warning. Before decision 2 it failed: the values were warned about and dropped.

## Alternatives considered

- **Revert the wave 10 splits or the cascade fixes.** Rejected: the work counts and the profile show that they cost nothing per frame.
- **Dedupe in the Svelte renderer** (`hostAttributes.ts`). Rejected: every caller of `setAttributes` (the renderer, `UIView`'s `first-selected`, the editor) gains from the check in one place, and the host already holds the attributes it compares against.
- **Restyle only the element (not its subtree) when only its inline style changed.** Left for later. Its descendants' selectors can't match differently unless a sheet has an attribute selector on `style`, and what it passes on already restyles its children. That would bring the HUD's moving markers from 4 restyles to 1, but it needs a new "sheets select on `style`" query.

## Consequences

**Positive**
- The Pirates HUD restyles 4.3 elements a frame instead of 14.6 (−70%), measured with the harness above.
- A Svelte transition's math functions work as in stylesheets and `@keyframes`. There is one declared-value pipeline, with no copy left in the host.

**Negative / costs**
- Behaviour change: writing an element's attributes again unchanged no longer restyles it. If a script wrote a field that the cascade also sets straight onto a hosted component, an unchanged attribute write used to put the cascade's value back. It doesn't now, as setting an unchanged attribute wouldn't in the DOM. Any real change still restyles as before.
- Behaviour change: transition keyframes with math functions now play instead of being warned about and dropped. Warning text for a keyframe value that can't be prepared now quotes the value as the pipeline reports it (the same wording as `@keyframes` warnings).

## Deprecates

`withElementUnits` (removed), and `substituteVars` as a cascade export (it stays in `declaredValue.ts`, which the cascade and `animationCascade` use).

## Open questions

The e2e tripwire's own noise: it reads the median of a few Stats readings with the views on and then off, on a shared machine. More readings, or a work-count check like the guard test above, would make it a better tripwire.

## References

- `tests/e2e/ui-css.spec.ts` ("frame time"), `src/engine/tests/uiHostSteadyFrame.test.ts`, `src/plugins/ui/runtime/uiViewTransitions.test.ts`.
