# 0642. UI CSS math, font lists and state restyles follow CSS; text entry and hit-testing keep graphemes whole

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0076, 0356, 0422, 0429, 0432, 0449, 0520, 0522, 0585

## Context

A wave 32 second look at the UI document, text and Svelte host (`ui/document/`, `ui/text/`, `ui/host/`, `fonts.ts`,
`textEntry.ts`) found behaviour that differs from CSS and the DOM:

- A pseudo-class state change (`:hover`, `:focus`, `:pressed`…) restyled only the element and its subtree, so
  `.a:hover + .b` never restyled `.b`. Attribute and class changes already restyled the parent's subtree when the
  sheets use sibling combinators or structural selectors.
- `calc()`, `min()`, `max()` and `clamp()` refused angles or times written in different units (`calc(1s + 500ms)`,
  `min(90deg, 0.5turn)`), and an overflowing result came out as `Infinitypx`, accepted as a value.
- `var(` was found case-sensitively (`VAR(--x)` stayed in the value), unlike CSS function names.
- `font-family` took the first name of a list, so `Roboto, monospace` warned and drew in Inter instead of the
  monospace font a browser falls back to; generic family names were case-sensitive (`Monospace` was read as a path).
- Text entry cut a value over `maxLength` with `slice`, which can split a surrogate pair (a lone surrogate) or leave a
  combining mark without its letter.
- A press in editable text (`indexAt`) walked code points, so the caret could land between a letter and its accent or
  inside an emoji ZWJ sequence.
- `ui/draw/lineBreak.ts` kept its own copy of `graphemes()` beside `localisation/graphemes.ts`.

## Decision

We will make each follow CSS, the DOM and grapheme boundaries:

- **State restyles.** `UIHostStyler.restyleWithSiblings(el)` is the one rule for "something sibling selectors can see
  about `el` changed": `el` restyles, and with sibling combinators or structural selectors its parent's subtree. The
  tree's attribute changes and its late sync's pseudo-class state changes both call it.
- **Math units.** Values of one angle family (`deg`, `rad`, `grad`, `turn`) or time family (`s`, `ms`) in different units
  are written in the family's base unit (`deg`, `s`) before they're added or compared; values in one unit keep it. A
  non-finite result is refused ("the result is too large") with the usual warning.
- **`var()`** is found in any case, never as the end of another name (`myvar(`).
- **Font lists.** `font-family` takes the first entry the UI can use: a CSS generic family (any case, stored lowercase)
  or a font file (`.ttf`, `.otf`, `.woff`, `.woff2`, or `url()`), else the first entry as before (which warns).
  `fontFamilyOf` and `isGenericFontFamily` read generic names in any case.
- **`maxLength`** still counts UTF-16 code units, as HTML's `maxlength` does (the browser's hidden input enforces the
  same limit, and an IME composition must not be cut by a different count). When the core has to cut a value, it keeps
  the longest start within the limit that ends between graphemes (`localisation/graphemes.ts`).
- **Hit-testing** in inline layout walks graphemes.
- `lineBreak.ts` imports `graphemes()` from `localisation/graphemes.ts`; its copy is gone.

## Alternatives considered

- **Count `maxLength` in graphemes (as localisation's `maxLength` does, ADR 0357).** It would disagree with the hidden
  DOM input's own `maxlength`, so the core would have to drop the DOM limit and cut values itself while an IME composes.
  Kept the DOM's count; only the cut point respects graphemes.
- **Restyle only the later siblings on a state change.** Cheaper, but `:nth-child(… of :hover)` and `:nth-last-*`
  reach earlier siblings; the parent's subtree is what attribute changes already use.

## Consequences

**Positive**
- `:hover`/`:focus` sibling rules, mixed-unit durations and angles, `VAR()`, and font fallback lists work as in a browser.
- No lone surrogates or orphaned accents in an input field's value; the caret never lands inside a grapheme.
- One grapheme segmenter for the UI and localisation.

**Negative / costs**
- With sibling or structural selectors, a hover change restyles the parent's subtree (a frame where the state changes;
  steady frames still restyle nothing, ADR 0522).

## Deprecates

`graphemes()` in `ui/draw/lineBreak.ts` (it had no importers outside the module).

## Open questions

- `min()`/`max()`/`clamp()` mixing `%` and `px` (`min(100%, 400px)`) still can't resolve without layout and is refused.
- A project font that failed to load is never retried (an asset imported after a text named it needs a reload).

## References

- As built: `ui/host/hostStyler.ts` (`restyleWithSiblings`), `ui/document/cssMath.ts` (`inOneUnit`),
  `ui/document/declaredValue.ts`, `ui/document/fieldValues.ts`, `ui/fonts.ts`, `ui/textEntry.ts` (`withinLength`),
  `ui/text/inlineLayout.ts`. Tests: `tests/uiStateSiblings.test.ts`, `tests/uiSelectors.test.ts`,
  `tests/uiTextEntry.test.ts`, `ui/text/inlineLayout.test.ts`.
