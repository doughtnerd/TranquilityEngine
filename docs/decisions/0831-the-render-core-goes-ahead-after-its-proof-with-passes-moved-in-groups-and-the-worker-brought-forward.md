# 0831. The render core goes ahead after its proof, with passes moved in groups and the worker brought forward

- **Status:** Accepted (owner, 2026-12-24: "I agree with your recommendations", on the seven decisions of the proof
  report); amended by 0832 (the worker lands after Babylon leaves the game frame, its machinery built beside stage (d);
  a hand-over gate counts pairs)
- **Date:** 2026-12-24
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Amends:** 0827 (the order of its stages after the proof; how its proof checks are read), 0828 (the worker build
  is decided; the pacing gate has numbers), 0830 (a second frame stat beside `drawListsMs`)
- **Related:** 0545, 0824, 0825, 0829

## Glossary

- **Render core:** the engine's own renderer, Rust on wgpu compiled to WebAssembly, that ADR 0827 puts in Babylon's
  place in stages.
- **Proof stage:** ADR 0827's first commitment: three checks, after which the owner decides whether the rest goes
  ahead. Its report is `docs/design/0827-render-core/proof.md`.
- **Hybrid frame:** a frame Babylon hosts in which the core draws some passes.
- **Seam:** a point in a hybrid frame where Babylon's commands so far are submitted to the GPU, the core draws, and
  Babylon carries on.
- **Hand-over cost:** the GPU time a seam adds to the pass after it. Measured at about 0.3 ms; its cause is not known.
- **Adapter:** the TypeScript that writes the core's lists into Babylon's buffers so that Babylon can draw them.
- **Worker build:** the core running in a web worker, presenting to the canvas from there, fed by the page.
- **Pacing:** the worker waiting for the GPU to finish a frame before starting another, so frames arrive evenly.
- **Moved code:** the work the proof took out of TypeScript and put in the core: per-view instance lists, shadow
  caster lists and the virtual shadow maps' caster table.

## Context

The proof stage is built and measured (`proof.md`, final readings at commit `8c97e97b4`, on LudumVitae):

- **Check 1, extraction in place.** Renderer CPU about 1.1 ms lower on Night City High (five readings from 0.95 to
  1.24 ms; the rule is 1.0). The moved code runs 2.07 to 2.44 times faster than its TypeScript; the public list-time
  stat, which also holds work that was not moved, 1.60 times (the rule is 1.8 on the moved code). The picture is
  inside ADR 0827's bound; the harness's own stricter rule failed one view of four on 21 pixels of 2 million.
- **Check 2, the seam.** The same picture. Renderer CPU 2.90 ms lower on Night City Low and 0.32 ms lower on High.
  GPU time 0.17 and 0.39 ms higher, against a rule of 0.1: the hand-over cost. One line, a seam's own CPU cost, could
  not be measured through the public frame stats.
- **Check 3, the worker and pacing.** Passes: one frame of added latency, a packet of 10,000 changed rows 0.15 ms
  at the median, cross-origin isolated under Tauri. Paced frames spend no time in long frames, against 25 % unpaced.

Two things the proof found bear on the design's order. Each seam costs GPU time, and ADR 0827's stage (c) moves
passes into the core one at a time, a seam around each. And most of what the core's arm still costs on the page is
the adapter, which goes only when the core draws a pass itself.

## Decision

1. **The render core goes ahead.** The proof's results are accepted as the basis.
2. **How the proof's lines are read.**
   - Check 1's CPU saving is recorded as **between** (the design's word for a result the owner decides on), not as
     a pass: about 1.1 ms with single readings on both sides of 1.0.
   - The 1.8 line is read on **the moved code**, as the rule is worded: met.
   - Check 2's GPU line **does not gate** the decision to go ahead. It shapes the plan (item 3).
3. **Passes move into the core in contiguous groups, with as few seams as possible.** Stage (c) of ADR 0827 is
   replanned on that rule before its tasks are planned: a group of passes that follow one another in the frame
   moves together, so that a frame has one hand-over each way where the design had one around each pass. The design's
   own fail rule for a seam's cost already points this way.
4. **The worker build is in scope, and it and pacing come forward.** ADR 0828 left the worker to be decided after
   the proof. It is decided: the replanned design schedules the worker and its pacing as early as what they depend
   on allows, not after the last stage.
5. **The pacing gate** (owner item O3). Under a GPU load longer than the refresh period, a paced build spends **at
   most 1 % of its time in frames longer than twice the median interval**, and its **p99 interval is within 5 % of
   the median**. The proof measured 0.00 % and 40.11 ms against 39.99 ms.
6. **The proof harness's picture rule compares against the baseline's spread.** A view passes when the change's
   median over the loads is no higher than the largest value the unchanged path shows against itself over those
   loads, in mean difference and in the share of pixels over 8 levels. ADR 0827's bound (13 % of pixels) is
   unchanged.
7. **Frame stats carry the CPU time of a frame's seams.** One field on `FrameStats`, beside `drawListsMs`:

   ```ts
   /** The page thread's time in this frame's seams with the render core (ms). */
   readonly coreSeamMs: number;
   ```

   It is the wall time on the page thread of what a seam adds: submitting Babylon's open commands, the call into
   the core, and handing the frame back. It is 0 in a frame with no seam and with `Graphics.renderCore.cascades`
   off. It is a developer stat, as `drawListsMs` is; it exists so check 2's line "one seam at most 0.1 ms" can be
   measured, and it stays useful for as long as hybrid frames exist.
8. **SIMD is the default** (owner, 2026-12-24: "unless it's a significant slowdown, we should always prefer simd").
   The `simd128` build is the one that ships; a scalar build is a measurement arm and a test oracle. A reading in
   which the two are equal is a fact about that code path, not a reason to ship scalar.

## Alternatives considered

- **Stop after the proof.** Not chosen: the worker and pacing result is clear, the boundary works, and the hybrid's
  thin CPU saving is the adapter's cost, which the later stages remove.
- **Keep stage (c) as designed, one pass at a time.** Not chosen: each pass would pay the hand-over cost on the GPU
  until the last one moves, and the proof's High reading shows little CPU back for a single pass.
- **Find and remove the hand-over cost first.** Not chosen as a gate: its cause is unknown and may be in the
  browser's WebGPU implementation. It stays an open question, and fewer seams bound it either way.
- **Read the 1.8 line on the whole list-time stat.** Not chosen: the stat times work the proof did not move.
- **Leave the picture rule as it was.** Not chosen: a rule with no allowance for its own baseline's spread fails
  on noise where both differences are near zero.
- **Measure a seam's cost from a profile instead of a stat.** Not chosen, for ADR 0830's reason: the profiler slows
  TypeScript and WebAssembly by different amounts.

## Consequences

**Positive**
- The rest of the render core is committed, with its order set by what was measured.
- Hybrid frames pay the hand-over cost once a frame, not once a pass.
- Frame-rate stability work (the worker, pacing) arrives earlier.

**Negative / costs**
- `architecture.md` and `api-and-models.md` need their stage (c) and worker sections, the stage table and the task
  table revised before planning; the estimate changes with them.
- A group of passes is a larger step than one pass: more to build before a stage shows a picture, and a failure is
  harder to place.
- One more public field to keep. It reads 0 once no frame is hybrid, and can go then.
- Check 1's result stands on the record as "between".

## Deprecates

- ADR 0827's order "one pass at a time, at seams" for stage (c).
- ADR 0828's "the worker build is decided after the proof": it is decided.

## Open questions

- Which passes form the first group, and where the worker's work lands among the stages. The design revision settles
  both.
- Why a submit boundary costs the next pass about 0.3 ms of GPU time.
- Whether the editor's Play stats line shows `coreSeamMs`. Not built here.

## References

- `docs/design/0827-render-core/proof.md` and `proof-data/` (the readings), `rulings.md` (R57: a seam without a
  submit, measured and declined).
- `docs/plans/2026-12-render-core-proof-log.md`, `2026-12-render-core-proof-decisions.md`.
- `src/engine/render/frameStats.ts`, `tools/render-core-proof/picture.mjs`, `tools/render-core-proof/seam.mjs`.
