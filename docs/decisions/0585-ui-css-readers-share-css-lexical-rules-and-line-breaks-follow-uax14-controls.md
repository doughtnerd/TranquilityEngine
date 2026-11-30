# 0585. UI CSS readers share CSS's lexical rules, and line breaks follow UAX #14's controls

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0077, 0356, 0422, 0423, 0519, 0076

## Context

A wave 20 review of `src/engine/ui/` found the UI's three CSS readers (the stylesheet parser over `css-tree`, the
selector query reader, inline `style` text) each applying CSS's lexical rules partly or not at all:

- `css-tree` keeps names and raw values as written, so `.hover\:bg`, `#\31 23` or `.w-1\/2` kept their backslashes
  and never matched; the query reader undid `\:` but read `\31 ` as `31 `, and ended a quoted attribute value at an
  escaped quote.
- Comments stayed in values: `color: red /* brand */` and `padding: 1px /* top */ 2px` were refused as invalid.
- Property names were case-sensitive (`COLOR: red` was an unknown property), unlike CSS.
- An inline style split on a `;` inside a comment, and kept `!important` in the value, which then failed to parse.

Line breaking (`ui/draw/lineBreak.ts`) ignored the zero-width space (authors' explicit break hint) and the word
joiner, and broke before `!`, `?` and closing brackets after a space ("Prêt !" left "!" alone on a line).

Separately, project font files whose paths read alike (`a/b.ttf`, `a-b.ttf`) got one generated family name, so two
faces shared a family and the browser chose between them.

## Decision

We will read CSS's lexical rules in one library module, `ui/document/cssTokens.ts`, which every UI CSS reader uses:

- `unescapeCss(text)`: escapes undone (`\:` → `:`, up to six hex digits and one whitespace → a code point, invalid
  code points → U+FFFD).
- `readCssIdent(text, at)` / `readCssString(text, at)`: an identifier (CSS Syntax's, `--x` included) or quoted string
  at an offset, escapes undone, with its end.
- `stripCssComments(value)`: comments out of a value (each a space; quoted strings and unquoted `url()` kept), trimmed.

The stylesheet parser undoes escapes in type, class and id selectors, lowercases property names (custom properties
keep their case), and strips comments from values and `@media` preludes (one `declarationOf` for rules and
keyframes). The query reader reads identifiers and quoted attribute values through the module. `inlineDeclarations`
skips comments when splitting, lowercases names and drops `!important`, as a stylesheet does.

`lineSegments` breaks after U+200B, never beside U+2060/U+FEFF, never before closing brackets, `!`, `?` and the infix
separators even after a space (UAX #14 LB13), and never after an opening bracket even before a space (LB14).

`fontFamilyOf` numbers a generated family (`-2`, `-3`) when another file already holds that name.

## Alternatives considered

- **Load css-tree's lexer/`ident.decode` for escapes** — the query reader and inline styles must work without css-tree
  (games using only Svelte UI never load it), so the rules live in a small pure module instead.
- **Full UAX #14** — far larger; the cases fixed here are the ones authors hit (French punctuation, explicit breaks).

## Consequences

**Positive**
- A selector matches the same element whether it comes from a stylesheet, a query or Svelte's scoped CSS.
- Commented CSS, uppercase property names and inline `!important` now apply instead of warning.

**Negative / costs**
- Behaviour changes on purpose: rules that previously failed (comments, uppercase names, escaped selectors) now apply;
  a line no longer breaks before `!`/`?`/`)` after a space, so such a line can be one word longer than before (it
  overflows rather than orphaning the mark); inline `!important` is dropped silently (stylesheets still warn).
- A second font file whose path reads like an earlier one gets a `-2` family; existing single-file names are unchanged.

## Deprecates

The query reader's own identifier regex and escape replacement, and the stylesheet's two copies of declaration
reading. Removed.

## Open questions

Soft hyphens (U+00AD) and breaks after hyphens are still not break opportunities; escapes in property names are not
undone.

## References

As built: `src/engine/ui/document/cssTokens.ts`, `stylesheet.ts`, `selectorQuery.ts`, `inlineStyle.ts`,
`src/engine/ui/draw/lineBreak.ts`, `src/engine/ui/fonts.ts`. Tests: `uiCascade.test.ts` (CSS lexical rules),
`uiSelectorQuery.test.ts`, `uiHasAndUnits.test.ts` (inline style), `lineBreak.test.ts`, `uiCore.test.ts` (font families).
