# 0473. One module reads CSS numbers, lengths, angles and ratios in the UI

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0077, 0422, 0430, 0432

## Context

The UI's CSS readers (ADR 0422, 0430, 0432) model CSS. Each of them had its own copy of the number regex, and the copies
disagreed:

- `px` lengths were read in `cascade.ts`, `paintValues.ts`, `filterValues.ts`, `transformValues.ts`, `mediaQuery.ts`,
  `elementKinds.ts` and `host/UIHost.ts`. `10PX` worked in paint but not in the cascade. `1e2px` and `+5px` worked in
  `calc()` but not in the cascade.
- Angles were read in `transformValues.ts` and `paintValues.ts`. `rotate(45)` meant 45°, but `linear-gradient(45, …)`
  was invalid. `filter: hue-rotate(90)` took the transform reader's bare degrees.
- Aspect ratios were read in `cascade.ts` and `mediaQuery.ts`. Percentages were read in `cascade.ts`, `paintValues.ts`,
  `transform2d.ts` and `animatedValues.ts`. Number-token regexes were in `filterValues.ts`, `transformValues.ts`,
  `animationValues.ts` (which took a leading `+`) and `cssMath.ts`.
- A bare non-zero number was a valid length in the cascade but an error in a media query.

## Decision

We will read UI numbers in one module, `src/engine/ui/document/cssNumbers.ts`, and follow CSS Values and Units 4:

- A `<number>` has an optional sign, an integer and/or a fraction, and an optional exponent (`+.5`, `1e2`, `2E-1`). A
  trailing dot (`5.`) is not a number, as in CSS.
- A unit matches ASCII case-insensitively (`10PX`, `0.5TURN`).
- A length or an angle needs a unit, except 0.
- A ratio is `a / b` or one number. A ratio that is negative or divides by 0 is not a ratio.

```ts
NUMBER                              // the <number> token as regex source (no anchors, no capture groups)
parseNumber(raw)                    // number | undefined
parseDimension(raw)                 // { value, unit } with the unit lowercased ("" bare, "%"), or undefined
parsePercent(raw)                   // 40 for "40%", or undefined
parsePx(raw, { bareOk?, em? })      // UI pixels: px, a bare 0, any bare number with bareOk, em/rem × `em` when given
parseAngle(raw, { bareDegrees? })   // degrees: deg, grad, rad, turn, a bare 0, any bare number with bareDegrees
parseRatio(raw)                     // a / b as one number, or undefined
```

Every reader uses this module: the cascade, paint, transform, filter, animation timing, media queries, `calc()`
(`cssMath.ts` builds its scanners from `NUMBER`), the form-part style in `UIHost.ts`, `pixelsOr` in `elementKinds.ts`,
`resolveTransformLength` and the animated length reader.

Two engine rules depart from CSS. The caller names each one as an option:

- **`bareOk`: a bare number is UI pixels.** Fields hold UI pixels, and attributes (`width="100"`) share the cascade's
  converter with declarations. Tests and the UI guide depend on this. It applies to number and length fields, shadow
  offsets and corner radii (`box-shadow="2 2 4 #000"`, `border-radius="4 8"`, already tested in `uiPaint.test.ts`),
  transform lengths (`translate-x="30"`), and the field readers in `UIHost.ts` and `elementKinds.ts`.
- **`bareDegrees`: a bare number is degrees in transforms.** `rotate="45"` appears in the UI guide and in the transform
  and editor tests. It applies to the `rotate` property, attribute and function, and to `skew*()`.

Everything else follows CSS. This covers media query lengths (em and rem are 16px), gradient angles, `blur()` and
`hue-rotate()`.

## Alternatives considered

- **Follow CSS everywhere** — this would break `width="100"` and `rotate="45"` attributes, which documents and tests depend on. The converter cannot tell an attribute from a declaration.
- **Accept bare numbers everywhere** — this would turn CSS errors into silent px or degrees, and the engine models CSS
  (ADR 0422).

## Consequences

**Positive**
- Every reader takes the same numbers: `10PX`, `+5px`, `1e2px` and `2.5E0` work in declarations and attributes too.
- An engine convenience is visible at its call site as a named option.

**Negative / costs (user-visible stylesheet changes)**
- Stylesheets now accept `width: 10PX`, `min-width: 1e2px`, `max-width: +5px`, `aspect-ratio: 1e1 / 5`, and
  `(min-width: 1E2PX)` in a media query. Before, these were warned about and left alone.
- `filter: hue-rotate(90)` and `filter: blur(4)` are now refused with a message. Write `90deg` and `4px`. A bare 0 still
  works.
- `linear-gradient(45, …)` now fails with "an angle needs a unit" instead of "isn't a colour stop".
- `5.` (a trailing dot) is no longer read as 5 anywhere.
- A length field's percentage is stored in normal form (`50.0%` becomes `50%`).
- `drop-shadow()` inside `filter` still takes bare px, because it shares `box-shadow`'s reader. Inside one property,
  `blur(4)` is refused while `drop-shadow(2 2 4 red)` is read.

## Deprecates

The local number regexes and the private `parseNumber`, `length`, `angle` and `parseAngle` copies in the readers named
above. They are removed. `transformValues.ts` no longer exports `parseAngle`.

## Open questions

- Whether a future record splits the attribute path from the declaration path, so that declarations can follow CSS for
  bare lengths and angles.

## References

- CSS Values and Units 4, §4 (numeric data types), §5 (`<ratio>`), §6.1 (angle units).
- Tests: `src/engine/tests/uiCssNumbers.test.ts`.

## As built

`cssNumbers.ts` has no imports. Without the change, `uiCssNumbers.test.ts` fails 5 of its 8 tests. The 3 that pass
anyway check the conveniences that were kept (bare px, bare transform degrees) and the rejection of a bare media length.
