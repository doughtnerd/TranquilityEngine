# 0643. Audio budget rules have one owner; Studio sample edits keep their time base and their render

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0342, 0351, 0597

## Context

A second look at the Studio's Samples, Packages, encoding and runtime code (wave 32) found one rule copied and five
small bugs:

- The audio budget warnings (their words and thresholds) and the static memory bound (preload packages plus the largest
  other package) were written out twice: in the export's `processAudio` and in the Packages Report's `reportModel.ts`.
- A loop that reaches the end of the file (allowed with no trim) blocked trimming the file's start, and a loop from 0 blocked
  trimming its end: `setTrim` asked for `LOOP_GAP` against both trim ends even where the trim end is the file's end.
- Flatten rendered the edits as it began, then pointed the sample's *current* edits at that render. An edit made while
  the render ran was saved pointing at a render that doesn't hold it.
- Hear as kept serving a sound's first conversion for a platform after its encoding settings changed (the Encoding
  section or the Profiles tab): a settings change was never heard until the platform was chosen again.
- The Samples Inspector's time fields (trim, marker, loop ends) show timeline time (closed gaps removed) but committed what
  was typed as source time, so with a closed gap before it, typing a shown time moved the item.
- A package entry typed with spaces was stored untrimmed: the glob reading trims it and catches the sound, but the
  sound couldn't be removed as its own entry and could be listed twice.

## Decision

- `engine/audio/packaging/budget.ts` owns the budget rules: `audioMemoryBound(packages)` and
  `audioBudgetWarnings(platform, budget, shippedBytes, memoryBytes) → { warnings, overDownload, overMemory }`. The export
  and the Packages Report both call them; their copies are deleted.
- Loops live in `loopRoom`: inside the trim, `LOOP_GAP` from each trim end that lies inside the file. An end at the
  file's own end cuts nothing. `setTrim`, `loopGaps` and `loopBounds` all use it.
- `flattenSample` refuses ("the sample changed while it rendered; Flatten again…") when the edits (other than the render
  pointer) or the source changed while it rendered. The render stays in the cache.
- Hear as remembers what each served conversion was planned as (codec, resolved settings, ambisonic). A `prepare` whose plan
  differs converts again.
- The Inspector's `TimeField` takes source seconds and the edits. `timeFieldText` and `typedSourceTime` (`sampleView.ts`)
  write it on the timeline and read what is typed back to source seconds.
- `addToPackage` stores the entry trimmed.

## Consequences

**Positive**
- The export's report and the Studio's Report can't drift apart in their budget words or memory bound.
- Each of the bugs above has a Vitest test that fails without its fix (`samples.test.ts`, `sampleFlatten.test.ts`,
  `encoding.test.ts`, `packagesModels.test.ts`). The Inspector fix is tested through its two helpers. Its wiring is in a
  view that has no node-side test.

**Negative / costs**
- Behaviour changes on purpose: a trim from 0 no longer keeps a 10 ms pad before the first loop (no cut there). A
  Flatten that an edit outran now asks to be run again instead of saving a mismatched render.

## Deprecates

`budgetWarnings` and `memoryBound` in `studio/screens/packages/reportModel.ts`, which are removed. Their callers use the
engine module.

## As built

- Files: `src/engine/audio/packaging/budget.ts` (new); `src/export/audio.ts`; `src/studio/screens/packages/reportModel.ts`,
  `packagesModel.ts`; `src/studio/screens/samples/sampleEditing.ts`, `sampleFlatten.ts`, `sampleView.ts`,
  `InspectorPanel.tsx`; `src/studio/encoding/hearAs.ts`.
