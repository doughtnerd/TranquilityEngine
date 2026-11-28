# 0482. One byte-size text rule

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0481

## Context

Byte counts were written by nine formatters: `editor/netPlay.ts` `formatBytes` (base 1000), `editor/playStats.ts`
`megabytes`, `editor/ui/Assets.tsx` `formatSize`, identical `sizeOf` copies in `StartScreen.tsx` and
`appProjects/MycoProjectsScreen.tsx`, `studio/components/effectChainModel.ts` `memoryText`,
`studio/encoding/estimate.ts` `formatBytes`, the pose database tool's `describeSize`, and two export build-log
one-liners (`export/animationClips.ts`, `export/images.ts`). They disagreed and had bugs:

- None had a GB tier (Play stats wrote a 4 GiB heap limit as "4096.0 MB").
- `estimate.ts` wrote just under 1 MiB as "1024 KB" (it rounded into the next unit's range).
- `memoryText(500)` was "0 KB"; the Start screen wrote an empty sample as "1 KB" (`Math.max(1, …)`).
- `netPlay` divided by 1000 but labelled KB/MB like the rest, so 1 MiB read "1.05 MB" there and "1.0 MB" elsewhere.

Nothing marked netPlay's base 1000 as a deliberate network-rate convention (its rates are labelled bytes, "KB/s", not
bits), so it joins the binary base.

## Decision

We will write every byte count with `formatBytes(bytes, { decimals })` from `src/engine/core/byteSize.ts` (pure,
internal, not a `myco` export).

- Binary steps of 1024, labelled B, KB, MB, GB (the labels the UI already used).
- Bytes are whole ("812 B"); KB and up have `decimals` places (default 1), none once the figure is 100 or more ("340
  KB", "150 MB": `estimate.ts`'s rule, now for every unit).
- The unit is chosen after rounding, so a count just under a step reads as the next unit ("1.0 MB").
- Not finite, or negative: "—".

## Alternatives considered

- **Keep base 1000 as an option for netPlay** — no caller needs it once the network panel uses the binary base the
  rest of the editor uses; an option nobody passes is dead code.
- **Fixed decimals at every size** — "512.0 KB of 1 MB" reads worse than the estimate screens' "512 KB".

## Consequences

**Positive**
- Every editor and Studio size reads the same; sizes past 1 GiB read in GB.

**Negative / costs (behaviour changed on purpose)**
- Network panel figures are about 2.4% (KB) to 4.9% (MB) lower than before (binary base) and MB has one decimal, not two.
- Estimates and plugin memory under 100 KB gain a decimal ("12.4 KB", "64.0 KB"); counts under 1 KB read in bytes.
- The asset list, the pose database tool and the build logs drop the decimal at 100 or more.
- The Start and Projects screens show "0 B" for an empty sample, not "1 KB".

## Deprecates

Removed: `netPlay.ts` `formatBytes`, `playStats.ts` `megabytes`, `effectChainModel.ts` `memoryText`, `estimate.ts`
`formatBytes` (its `figureText` now calls the engine's), `summaryLogic.ts` `describeSize`, and the inline formatters.

## As built

`src/engine/core/byteSize.ts` with `byteSize.test.ts`; about 35 call sites in `src/editor/`, `src/studio/`,
`src/plugins/animation/editor/` and `src/export/`. Left alone: budget and warning text that states a size in a fixed
unit on purpose (`reportModel.ts` "audio download 41.3 MB is over the budget of 40 MB", where the unit matches the budget).
