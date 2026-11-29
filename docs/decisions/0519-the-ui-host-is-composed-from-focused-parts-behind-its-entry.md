# 0519. The UI host is composed from focused parts behind its entry

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0077, 0340, 0422, 0423, 0426, 0427, 0428, 0429, 0432, 0512, 0515

## Context

`src/engine/ui/host/UIHost.ts` was 1855 lines with 22 imports and 17 exports. One file held the cascade loader and selector matching, the shared stylesheet registry with module-level "what the sheets use" flags, the event class with its propagation and renderer hooks, the element class (DOM-like members, a 75-line computed style, keyframe conversion), the cross-tree registries, and the tree class, whose private state mixed DOM operations, the late sync, restyling, `::before`/`::after` generation, id references and attribute handling. Selector parsing with its error wrap was written twice (one module cache, one per-tree cache), the "a synthetic label stands for its parent" climb twice, and the "laid-out canvas of a component" lookup three times. The Svelte renderer split inline styles on every `;` (`attributeViews.ts`, `svg.ts`) while the host split them outside quotes and parentheses, and three files spelled the CSSOM camel-to-CSS property name rule.

## Decision

We will keep `UIHost.ts` as the host's one entry (the same 17 exports; every importer unchanged) and its frame wiring (the event front end and the five built-in systems), and compose the host from parts beside it in `engine/ui/host/`, each passed what it needs:

- `hostCascade.ts` — `loadUIHostSupport`, `requireCascade`, `loadedCascade`, `selectorList(selector, anyTag)` (one cache and error wrap), `matchesUISelector`.
- `hostStyles.ts` — `setUIHostStyles`, `hostSheets()` / `lastSheets()` returning a `HostSheets` snapshot (`version`, `sheets`, `pseudo`, `lang`, `structure`, `media`, `viewport`, `has`, `pseudoElements`) instead of module-level flags.
- `hostEvents.ts` — `UIHostEvent`, `UIHostEventType`, `UIHostListener`, the renderer hooks (`onUIHostBubbleOut`, `onUIHostEdit`, `onUIHostFrame`), `propagateHostEvent`, `eventElementOf`, `dispatchHostRecord(world, record, el, related)`.
- `hostRegistry.ts` — live trees, `registerElement`/`uiHostElementOf`, `onUIHostChanged`, `noteHostChange`/`relayoutOnce`, `laidOutCanvas`, `uiHostViewport`, `uiHostCanvas`, `uiHostFocused`.
- `hostElement.ts` — `UIHostElement`, `UIHostSource`, style targets (`targetOf`, `pseudoTarget`), `walk`/`walkAll`/`depthOf`.
- `hostTree.ts` — `UIHostTree`: DOM operations, query, flush, the late sync; it owns a `UIHostStyler` and a `UIHostReferences`.
- `hostStyler.ts` — `UIHostStyler(tree, shapeChanged)`: dirty, `:has()` and fresh sets, `resolveDirty`, `resolve`, applying styles through the animator, generated content, `animatedWrite`.
- `hostReferences.ts` — `UIHostReferences`: `attributesChanging`, `forget`, `removed`, `resolve(root)`.
- `hostMarkup.ts` — content attributes (`contentAttributesOf`, `writeContentAttributes`) and `markupOf`.
- `hostPseudoElements.ts` — `applyPseudoElementStyles` (`::placeholder`, `::selection`, form parts) and `generatesContent`.
- `hostComputedStyle.ts` (`computedStyleOf(comp, box)`), `hostValues.ts` (`defaultOf`, `sameValue`, `passesOnSame`, `animatedFieldsOf`), `hostWarnings.ts`.

`engine/ui/document/inlineStyle.ts` (`inlineDeclarations`, `cssPropertyName`) is the one reader of inline style text and CSSOM property names, for the host and the Svelte renderer's `style` object, keyframes and SVG shapes. None of these is a contract for other domains.

## Alternatives considered

- **Leave it whole** — the jobs are separable: the styler needs the tree only as the animator's owner and element maker, references need only the tree's root, the element needs no tree internals.
- **Make the parts classes on one shared state object** — that keeps every part reading every field; passing each its collaborators keeps them small.

## Consequences

**Positive**
- `UIHost.ts` 1855 → 82 lines and 22 → 4 imports; the largest parts are `hostElement.ts` (421 lines, 19 imports), `hostTree.ts` (388, 16) and `hostStyler.ts` (351, 16).
- One selector-list cache, one synthetic-label climb, one laid-out-canvas lookup, one inline style splitter and property namer.
- Bugs fixed, each with a test:
  - A parent's transitioning inherited value (`color`) didn't reach its `::before`/`::after`: they showed the end value at once while the parent and its children eased (`engine/tests/uiHostParts.test.ts`).
  - Disposing a tree left its generated `::before`/`::after` alive, so `uiHostElementOf` still answered for them (`uiHostParts.test.ts`).
  - The Svelte renderer's `style` object split declarations on every `;`: reading or setting a property on an element whose inline style held a data URL or quoted `;` corrupted it (`plugins/ui/svelte/attributeViews.test.ts`). SVG shapes' style reading uses the same splitter.
- Behaviour chosen on purpose: `cssPropertyName` keeps custom properties (`--x`) as written and maps `cssFloat` to `float` in all three callers (keyframes in `animation.ts` didn't map `cssFloat`; the host's `animate` lowered capitals in custom property names).

**Negative / costs**
- The tree and the styler reach each other's elements' `_` members; the wiring is in `UIHostTree`'s constructor.

## Deprecates

Nothing.

## Open questions

- A generated box's label keeps the language it was made with after a locale change (the late sync walks elements, not generated ones); harmless today, as pseudo-element targets match through their originating element.

## References

- As built: `src/engine/ui/host/UIHost.ts`, `src/engine/ui/host/host{Cascade,Styles,Events,Registry,Element,Tree,Styler,References,Markup,PseudoElements,ComputedStyle,Values,Warnings}.ts`, `src/engine/ui/document/inlineStyle.ts`.
- Tests: `engine/tests/uiHostParts.test.ts`, `plugins/ui/svelte/attributeViews.test.ts`, and every existing UI host test.
