# 0496. Stored colours through one codec

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0461, 0362

## Context

ADR 0461 made `colorSpace.ts` the one hex codec, but copies remained. The Studio colour picker's `readHex` and
`hsvToHex` parsed and wrote hex by hand, and refused `#abcf` and `#rrggbbff` though `parseHex` reads them.
`themeFile.hexOf` wrote hex by hand. The speaker colour setter had its own `#rrggbb` regex.

The audio formats store two kinds of colour. A mark colour is a token name or `#rrggbb` (`markColour.ts`). A series
colour is an index 1–8 or `#rrggbb` (tracks, a sample's note markers). Series colours had no owner: two format readers
had their own check, and four Studio views had their own `var(--series-n)` CSS. The Samples Inspector and the
sequence Inspector each had their own CSS→stored decoder. The sequence Inspector's decoder took any digits and any
string, so a saved `var(--series-9)` was stored as 9 and `var(--danger)` as is. The playlist format drops both on the
next read and falls back to series 1.

## Decision

- `colorSpace.opaqueHex(text): string | null` returns lower-case `#rrggbb` for an opaque hex colour in any form
  `parseHex` reads, else null. A translucent colour gives null: these colours are stored without alpha, and dropping a
  typed alpha silently would change the colour. The picker reads typed and current values with it. `hexToHsv` and
  `hsvToHex` use `parseHex` and `formatHex`. Speaker colours use `opaqueHex`. `themeFile` writes with `colorMath.toHex`.
- `markColour.ts` owns both stored kinds, both ways. It adds `SeriesColour`, `SERIES_COUNT`, `isSeriesColour(v)`,
  `seriesColourCss(c)` and `seriesColourOf(css)`, which returns null for anything a file would drop. The playlist and
  sample readers use `isSeriesColour`. The Samples Inspector, the sequence Inspector, `TrackHeader`, `ClipHoverCard`
  and `TimelineClip` use the CSS codec. The sequence Inspector ignores a pick that has no stored form.

## Consequences

**Positive**
- Fixed: the sequence Inspector no longer stores a colour that the file reader throws away (`markColour.test.ts`).
- The picker and the speaker colour accept every opaque hex form (`#abcf`, `#6aa8ffff`, `fc0`), stored as `#rrggbb`
  (`colorSpace.test.ts`, `settingsModels.test.ts`).

**Negative / costs**
- Behaviour change: a speaker colour can now be typed as `#fc0` or without `#`. `seriesColourCss` lower-cases a hex.

## Deprecates

Removed: `colourPickerModel.readHex` (use `opaqueHex`), `sampleView.colourCss` and `colourValue`, the sequence
Inspector's `colourOf` and `colourValue`, and both formats' `HEX_COLOUR`.

## As built

- `colorMath.ts` already parsed through `colorSpace` and needed no change. `EntryList`'s series CSS class (index
  modulo 8) and the curve editor's `laneColor` are a different scheme (classes and lane indices), so they are left as
  they are.
