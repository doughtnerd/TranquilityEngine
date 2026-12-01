# 0621. Every search box uses the shared search rule; copied path, name, number and dB helpers go

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0022, 0117, 0454, 0465, 0466, 0481, 0584, 0620

## Context

ADR 0620 added `src/editor/searchText.ts` (`foldForSearch`, `searchWords`, `matchesSearch`: case and accents fold,
every typed word must appear in one of an item's fields) and used it only in Add Component. About 25 other search
boxes in the editor and the Studio each lower-cased text their own way, and not the same way: some split the query
into words, others matched the whole trimmed query as one substring; none folded accents. Typing "echo" found
"Écho" in Add Component and nowhere else; "camp emitters" found nothing in the Spatial outline although both words
were there.

Wave 27 also found other knowledge copied across `src/editor`, `src/studio` and the plugins' editor halves, where a
shared module already holds it: about 45 local `folderOf`/`fileName` copies (`core/projectPath`, ADR 0466), six
local project-path joiners, hand-written free-name loops (`core/uniqueName`, ADR 0465), number boxes reading text
with `Number(text.replace(",", "."))` or `Number(text)` instead of the editor's one rule (`parseNumberText`, ADR
0584), local gain-to-dB conversions (`dbScale.gainToDb`) and hand-formatted dB figures instead of `formatDb` (ADR
0481), which wrote a hyphen-minus where the rule writes "−".

## Decision

- **One search rule.** Every search or filter box reads its query with `searchWords(query)` and keeps an item when
  `matchesSearch(words, ...fields)`: the hierarchy filter (words and `t:` type fragments, folded), the Assets search
  (file and slice names), graph find and the node search popup, the Projects window, Move to, the shortcuts list, the
  Strings table and key picker (an exact key, folded, still sorts first), and in the Studio the sound picker,
  snapshots, dialogue lines and events, scenes and the Spatial outline, captures and profiler messages, the
  playlists library, tree, generators and Add dialog, the sample library, folder combo, outline and effect search.
  Paths are matched as one field per path: the words may fall anywhere in it.
- **Kept apart on purpose:** the Input action picker (its query is also the name Create makes, an identifier, and
  the highlight needs one contiguous match) and menu type-ahead (first letter, not a search).
- **Path parts come from `projectPath`.** `fileName`/`folderOf` from `engine/core/projectPath` (through
  `editor/projectPath` in the editor and Studio); new `pathIn(folder, name)` there is the one project-path joiner
  (`""` is the root). The Studio's `sampleLibrary.folderOf/nameOf`, `captureRecorder.takeName` and the timeline's
  `refName` re-statements are removed; callers import the shared names.
- **Free names go through `uniqueName`** (the Studio's package names, dialogue keys, move-up renames, extracted
  material names, new clip curves), each with its existing numbering.
- **Number text reads through `parseNumberText`** in `PanelFields`' number box, the Spatial inspector's fields and
  the widgets' slider/scrub/curve/gradient number boxes (NaN still stands for "not a number" where those used it).
- **dB through the shared helpers:** `gainToDb` for the mixer board's lanes and peak and the Spatial voices table;
  `formatDb` for the seam warning and Seam panel, the clip hover card's gain, the Inspector's Normalize row (through
  `normalizeTargetText`/`normalizeGainText`) and the clip warning.

## Alternatives considered

- **Leave phrase-matching boxes as they were** — the user can't tell which kind of box they are typing in; one rule
  is the point of ADR 0620.
- **A shared clamp module** — the copies are one-line `Math.min/max` with different argument shapes; a module would
  add an import for no knowledge saved. Left as they are.

## Consequences

**Positive**
- Every search box behaves the same: case and accents fold, words in any order across an item's fields.
- One place each for path parts, free names, number text and dB text; about 70 local copies removed.

**Negative / costs**
- Boxes that matched the whole query as one substring now match its words separately, so they can keep more items
  ("a b" keeps "b … a"). Deliberate.
- Behaviour changes, each tested: number boxes now take `−3`, `1,5` where they didn't, arithmetic, and refuse `0x10`;
  a NaN runtime gain reads as silence (−∞), not a NaN lane; the seam warning, hover card gain and Normalize row write
  dB with a true minus sign (and the hover card signs its gain: "+3.0 dB").

## Deprecates

The local copies listed above (removed). `sampleLibrary`'s `folderOf`/`nameOf` exports, `captureRecorder.takeName`
and `timelineModelLogic.refName` are removed; their importers use `projectPath`.

## As built

- `src/editor/searchText.ts` is listed among the widgets' building blocks (`widgetImports.test.ts`), since the
  shortcuts list and Move to models use it.
- Tests: `src/editor/searchBoxes.test.ts`, additions to `hierarchyFilter.test.ts`, `kitModels.test.ts`,
  `core/projectPath.test.ts`, the Studio's `samples.test.ts`, `spatialGeometry.test.ts` and `mixerEdits.test.ts`.
