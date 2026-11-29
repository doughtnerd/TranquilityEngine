# 0494. CSS drop-shadow() takes CSS lengths

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0422, 0430, 0473

## Context

`filter`'s `drop-shadow()` (ADR 0430) reused `box-shadow`'s reader, `parseShadow`, which reads a bare number as px, as
the fields do. So `filter: drop-shadow(2 2 4 red)` was accepted while `blur(4)` in the same property was refused. ADR
0473 recorded this gap.

Four lengths gave "has a drop-shadow() that a spread isn't supported". CSS's `drop-shadow()` has no spread, so that was
the wrong message, and its grammar was broken too. The wrapper also had a no-op `.replace(/^takes/, "takes")`.

## Decision

We will give `parseShadow(raw, options?)` two options, both defaulting to `box-shadow`'s behaviour:

```ts
interface ShadowOptions {
  bareLengths?: boolean;  // true: a bare number is px. false: CSS lengths only (a bare 0 still)
  allowSpread?: boolean;  // true: a 4th length is CSS's spread, refused as unsupported. false: "takes at most three lengths"
}
```

`filterValues.ts` passes `{ bareLengths: false, allowSpread: false }` and reports `has a drop-shadow() that can't be
read: <problem>`. A bare non-zero length in strict mode says `"2" needs a unit (2px).`

## Consequences

**Positive**
- `drop-shadow()` reads like CSS and like the rest of `filter`. `box-shadow` and `text-shadow` are unchanged.

**Negative / costs**
- Behaviour change: a stylesheet with a unitless non-zero `drop-shadow()` length now fails to parse. The guide's example
  (`drop-shadow(0 2px 3px #0008)`) and the samples use units or 0, so nothing in the repo changes.

## Deprecates

The gap ADR 0473 noted ("`drop-shadow()` still takes bare px").

## As built

- `src/engine/ui/document/paintValues.ts` (`ShadowOptions`), `src/engine/ui/document/filterValues.ts`.
- Test: `uiFilters.test.ts` ("reads drop-shadow() as CSS does").
