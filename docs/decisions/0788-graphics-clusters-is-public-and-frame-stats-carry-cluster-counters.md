# 0788. `Graphics.clusters` is public, and `FrameStats` carries the cluster counters

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-17
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0780, 0781

## Context

ADR 0781 §9 asks the night-city bench for a cluster station: the same views drawn with cluster meshes on and off, gated
on "on is not slower than off" and "triangles drawn stay within 1.5×". The station exists (`scenes/station.scene.json`,
`tools/nightcity-bench/run.mjs --station clusters`, `compare.mjs`), but two of its three gates always skip:

- The on/off switch is `Graphics._clusters` (`src/engine/render/Graphics.ts`), marked `@internal`. A game build's
  bench page can't rely on an internal member, so the bench can't flip it through the public API.
- The counters the triangles gate needs are in the editor's `RenderStats` (`clusterInstances`, `clusters`,
  `clusterTriangles`, `RenderSurface.ts`), filled from the readback in `render/clusters/counters.ts`. The public
  `Graphics.frameStats` (`render/frameStats.ts`), which the bench reads in a game build, has none, so `compare.mjs`
  skips with "this build's frame stats carry no cluster counters".

The render log (2026-12-17, M3 T17 and wave 4) and decision notes list both as "needs public API (proposal)".

## Decision

We will make the switch and the counters public.

- **`Graphics.clusters: boolean`** (get and set, default `true`). `true`: cluster meshes draw through the GPU-culled
  cluster pipeline where the platform can (WebGPU); `false`: their classic levels everywhere. Read every frame; no tier
  change, no rebuild. It replaces `Graphics._clusters`. It is a debugging and benchmarking switch, like Unreal's
  `r.Nanite 0`; the tier's settings stay the way to tune clusters.
- **`FrameStats` gains three fields**, filled where `RenderStats` is today from the same readback, zero where clusters
  don't draw (WebGL2, the null engine, `clusters` false):
  - `clusterInstances`: instances with at least one visible cluster;
  - `clusters`: clusters drawn;
  - `clusterTriangles`: triangles drawn through clusters.
  They lag the frame by the readback's 2–3 frames, as `RenderStats` does; the doc comment says so. Updated in place
  (no per-frame allocation).
- **The bench** sets `Graphics.clusters` for each side of a pair and records the counters; `compare.mjs`'s triangles
  gate reads them.

- **Many-lights counters** (added for ADR 0783's gates, owner-approved 2026-12-17, while this record was still
  proposed): `sampledLights`, `lightGridIndices`, `lightPagesRequested`, `lightEnergy`, `lightReferenceFrames`,
  `lightCountersLate`, all numbers. All but `sampledLights` and `lightReferenceFrames` are read back and lag by
  `lightCountersLate` frames. `lightEnergy` is measured only while read (a luminance-sum pass, with `gpuMs`'s 1 s
  linger). The bench turns 0783's reference mode on through a frozen `globalThis.__mycoBench` the player sets only
  when the page URL has `bench`; it is not engine API.

Per-pass GPU time on `FrameStats` (also in the log's list) is left out: no gate needs it, and its shape (which passes,
how named) wants its own record.

## Alternatives considered

- **Keep the switch internal and read `_clusters` from the bench page.** Works today, but makes a game-build tool
  depend on a member the API marks as subject to change, and leaves the counters missing.
- **Put the counters only on `RenderStats`.** That's the editor's diagnostics surface; a game build has no `RenderStats`
  reader, and the bench runs a game build.
- **A tier field instead of a switch.** Tier changes rebuild pipelines and are saved with the project; an A/B switch
  must flip between frames without either.

## Consequences

**Positive**
- The cluster station's three gates all run on a WebGPU laptop.
- Games and tools can show cluster counts in their own overlays.

**Negative / costs**
- Two more public members to keep. `clusters` false is a global debug switch a game could ship with by mistake.

## Deprecates

`Graphics._clusters` (removed; its callers move to `Graphics.clusters`).

## As built (2026-12-17)

- `Graphics.clusters` replaces `_clusters`; `clusterDraws.ts` reads it every frame.
- `BabylonRenderer.writeFrameStats` copies `clusterStatsOf(scene)` (the totals `clusterDraws` gathers from the
  readback) into `clusterInstances`, `clusters` and `clusterTriangles`, and writes 0 while `Graphics.clusters` is false.
  WebGL2 and the null engine read 0 because nothing fills the totals there. Test: `src/engine/tests/frameStatsClusters.test.ts`.
- The bench: `ClusterStation` keeps the "Clusters On" twin active on both sides and flips `Graphics.clusters`
  (`true` again at the end and on destroy). The "Clusters Off" twin was then removed from the generator, the station scene and its files (no-GPU W3-B).
  `benchReport.ts` reads the counters from `FrameStats`. `compare.mjs`'s gate 3 also checks that the off side drew
  no cluster triangles. `run.mjs` is unchanged (`--station clusters`).
- No guide page documents `Graphics` or `FrameStats`, so no guide page changed.

## Open questions

- Per-pass GPU time on `FrameStats`.

## References

- `src/engine/render/Graphics.ts`, `src/engine/render/frameStats.ts`, `src/engine/render/RenderSurface.ts`,
  `src/engine/render/clusters/counters.ts`, `tools/nightcity-bench/compare.mjs`
- `docs/plans/2026-12-render-program-decisions.md` (the proposal), render log 2026-12-17
- Unreal: `r.Nanite` console variable
