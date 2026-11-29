# 0520. The UI cascade is composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0077, 0422, 0423, 0429, 0430, 0432, 0515

## Context

`src/engine/ui/document/cascade.ts` was 1580 lines with 47 exports and 20 imports. It did seven jobs: selector matching and specificity, the "what do these sheets use" queries the UI host restyles by, property and attribute naming, converting values to field types, shorthand expansion (plain and typed, with the typed shorthands' longhands listed a second time for `transition-property`), `var()`/relative-length/math preparation, and the transition, animation and keyframe cascade, around the cascade itself. Two pieces of knowledge were copied inside it: the declared-value pipeline (`var()` → relative lengths → math, with its three warnings) was written out in `resolveStyle` and again in `keyframeTracks`, and "a declaration becomes field values" (typed shorthand, plain shorthand or one field) in `resolveStyle` and again in `keyframeValues`. Field-name-to-CSS-name conversion was copied in `UIAnimator.ts`, `editor/uiFieldSources.ts`, and the Svelte renderer's `animation.ts` and `attributeViews.ts`.

The cascade also diverged from CSS in edge cases: no CSS-wide keywords (`color: inherit` warned and was dropped, so an earlier rule's value stayed); custom properties were substituted at the use site, so a child's own `--b` changed the `--a: var(--b)` it inherited; a `var()` whose variable had an invalid value (naming a missing variable, or a cycle) failed instead of taking its fallback; an invalid later `font-size` set `em` to the parent's size while the field kept the earlier valid size; and an invalid inherited declaration on an element without the field (a panel's `color: bogus`) replaced an earlier valid one.

## Decision

We will keep `cascade.ts` as the module callers import (every one of its 47 names is still exported from it, and through `stylesheet.ts` and `host/hostSupport.ts`), holding the cascade itself (`resolveStyle`: order, user-agent tag defaults, CSS-wide keywords, inheritance, `INHERITED_FIELDS`, `passedOnFields`), and compose it from focused modules in `engine/ui/document/`:

- `selectorMatch.ts` — `matchSelector`, `selectorSpecificity`, `groupSpecificity`, `compareSpecificity`, `sameTag`, `selectorUses`, `isKnownTag`, `UI_TAGS`, `PSEUDO`, `PSEUDO_ELEMENTS`, `SelectorGroup`. The selector readers (`stylesheet.ts`, `selectorQuery.ts`) import it directly.
- `sheetUse.ts` — `usesPseudo`, `usesLang`, `usesStructure`, `usesMedia`, `usesViewportUnits`, `hasUse`/`couldAnchorHas`/`UIHasUse`, `pseudoElementsUsed`.
- `propertyNames.ts` — `camelCase`, `kebabCase`, `propertyField`, `attributeField`, `referenceField`. The UI animator, the editor and the Svelte renderer use `kebabCase`/`camelCase` instead of their copies.
- `fieldValues.ts` — `convertValue`, `parseFieldNumber`, `fieldsOf`, `cloneValue`.
- `shorthands.ts` — every shorthand carries its longhands (typed ones too, so `longhandsOf` reads one table); `declaredFields(field, value, fields, file, alsoKeep?)` is the one way a declaration becomes field values (rules, attributes, keyframes); `isTypedShorthand`, `shorthandApplies`, `longhandsOf`, `isKnownProperty`, `isPaintShorthand`, `expandPaintShorthand`, `backdropField`, `BACKDROP_FIELDS`.
- `declaredValue.ts` — `prepareValue(raw, vars, units)` / `prepareElementValue(raw, field, vars, units)` (the one declared-value pipeline), `substituteVars`, `computeVariables`, `isVariable`, `UNITS_KEY`, `UIElementUnits`, `unitsOf`, `withElementUnits`.
- `animationCascade.ts` — `AnimationCascade`, `TRANSITION_KEY`, `ANIMATION_KEY`, `isAnimationProperty`, `transitionFields`, `keyframeTracks`, `keyframeValues`, `UIKeyframeStop`.

None is a contract for other domains; they are the document's internals. The cascade fixes, each tested in `engine/tests/uiCascade.test.ts`:

1. **CSS-wide keywords.** In a rule, `inherit`, `initial` and `unset` (on a field or a shorthand's longhands) override earlier declarations: `inherit` takes the parent's value (for any field), `initial` leaves the field to its default (no inheritance, no tag default), `unset` is `inherit` for inherited fields and `initial` otherwise; a later declaration overrides the keyword. In an attribute (or inline style) a keyword counts only where it isn't a valid value of the field, so `text="initial"` stays text. `font-size: inherit`/`unset` is the parent's size for `em`, `initial` 16px. `!important` stays unsupported (reported by the parser, ADR 0423).
2. **Custom properties compute where declared** (`computeVariables`): an element's variables have their own `var()`s substituted against its variables before children inherit them; a variable that can't be substituted (a missing variable without fallback, or one in a cycle, fallbacks or not) is invalid and dropped, so `var()`s naming it take their fallbacks.
3. **`em` follows the font size the element ends up with:** the last *valid* `font-size` decides it; an invalid one is dropped, as the field's own cascade drops it.
4. **An invalid inherited declaration on an element without the field is dropped** (checked with a text element's field type), so an earlier valid one still passes on, and it is warned about.

## Alternatives considered

- **Re-export barrel only, callers moved to the new modules** — would change `UIHost.ts` (another agent's file this wave) and widen the `hostSupport` surface; the explicit re-exports keep the 47 names exactly.
- **Keep the typed shorthands' longhand list in the animation code** — that was the copy; one table with longhands removes it.

## Consequences

**Positive**
- `cascade.ts` is 370 lines with 13 imports; the biggest part is `shorthands.ts` (447 lines, one table of related expansions).
- One declared-value pipeline and one declaration-to-fields path for rules, attributes and keyframes; one name conversion.

**Negative / costs**
- Behaviour changes on purpose (the fixes above). Also: `transition-property: white-space`/`text-wrap` now covers their longhands (`whiteSpaceCollapse`, `textWrapMode`), as CSS does, because every typed shorthand lists its longhands; before, they covered nothing. A resolved map's variable values are their computed text (`var()` substituted), not the text as declared.
- `UIHost.animate` still writes out its own declared-value steps (without math functions); it should call `prepareElementValue` (left for the UI host's owner).

## Deprecates

The local kebab/camel helpers in `UIAnimator.ts`, `editor/uiFieldSources.ts` (`kebab`), `plugins/ui/svelte/animation.ts` and `attributeViews.ts` (now wrappers over `kebabCase`/`camelCase` where they keep custom properties or `cssFloat`).

## Open questions

- `revert` and CSS-wide keywords in custom properties (`--x: inherit`) and keyframes are not read.

## References

- `src/engine/ui/document/`, `src/engine/tests/uiCascade.test.ts`.
