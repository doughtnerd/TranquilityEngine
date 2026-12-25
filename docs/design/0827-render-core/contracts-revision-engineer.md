# Render core design, revision 2026-12: the senior engineer's contracts for the architecture

Author: senior engineer. These are what the architecture (`architecture.md`, revised 2026-12, ADR 0831) must satisfy
for the ABI, models and task table in [api-and-models.md](api-and-models.md) (revised 2026-12) to hold. They sit beside
the architect's [contracts-revision-architect.md](contracts-revision-architect.md) (CR-A1 to CR-A26), which I accept
except where a CR-E below narrows or moves one; the reasons are in
[review-revision-engineer.md](review-revision-engineer.md). The second half lists the owner's decisions with options,
my recommendation and the net effect in person-weeks (pw; "cal." = calibrated by the classes of `api-and-models.md`
§11, an estimate).

## Contracts

**CR-E1. One visibility answer a frame feeds every renderer's lists.** When the core draws a pass that a later
Babylon pass depends on (the geometry pass before Babylon's colour pass from c2; the depth group before Babylon's
leftovers), the instances, levels and crossfade values both draw come from one answer, the core's. OD-1's per-row
choice is between "the core's lists for both" and "Babylon's own pass", never a mix. Test: `api-and-models.md` §10.6,
task C30. (Review RR-E2.)

*Note (2026-12-24, second pass, R61):* the test asserts the **source**, not agreement: on every frame where the core
draws the geometry pass for a row, Babylon's colour pass draws from the core's lists through the adapter, whatever that
row's B19 default was; C30 builds it and is class I. My first wording ("the two hold the same instances") tested the
mix this contract forbids (RR-A1).

**CR-E2. Depth is bit-equal across renderers for every held batch.** From c2 until d4, the core's geometry pass and
Babylon's colour pass compute a vertex's clip position through the same inputs (R50: Babylon's matrices of this frame)
and the same operation order, with `@invariant` on the core's position output; the test is bit-equal depth (§10.2
(iv), task C29), per content kind in d2. If it fails, the geometry pass waits for the colour pass (OD-3 (b)). (RR-E1.)

*Note (2026-12-24, second pass, R60):* bit-equal is the target and is tested first; the acceptance is the ladder of
`architecture.md` §3.2 rule 7 and `api-and-models.md` §10.2 (iv): bit-equal; else never nearer, shown over the test set;
else a constant depth bias with a capture showing no visible gain in overdraw artefacts; else the failing object kind
stays Babylon's. The geometry pass waits for the colour pass (M3 (b)) only if plain static batches fail with the bias.

**CR-E3. One group call a game frame.** The architecture's "at most one hand-over each way" is enforced in the ABI by
one `execute_group` call a frame (layout revision 7) and read every frame from `Diagnostics.seams_last_frame`. No path
adds a second call in a game frame: a pass that cannot be in the group is a Babylon pass before it or after it, never
a second group. Editor and preview surfaces are not game frames until (e).

*Note (2026-12-24, second pass, R63):* what is enforced and gated is **hand-overs**, not calls: at most one pair (one
each way) in a game frame, read from `Diagnostics.seams_last_frame`, which counts hand-over pairs. In stage (c) that is
one `execute_group(group)` call; from d1, where the core hosts, the core's frame makes two calls around Babylon's one
slot (RR-A8).

**CR-E4. The seam's cost is gated net of the core's encode.** The gate on `FrameStats.coreSeamMs` (CR-A23) is applied
to `coreSeamMs` less `Diagnostics.seam_encode_us_last_frame`, against the proof's 0.53 ms p50 per frame; the encode is
the core's work moved out of Babylon and is counted in the per-row CPU table, not against the seam. (RR-E13.)

*Note (2026-12-24, second pass, R63):* no ABI word. The host times its own `execute_group` call around the wasm
boundary, as it already does for `coreSeamMs` (`coreCascades.ts`); the gate is `coreSeamMs` less that time, p50 no
higher than 0.53 ms. `seam_encode_us_last_frame` is removed from layout revision 7.

**CR-E5. Masks are per pass row, not per layer.** The `leave` and `done` bitsets cover the group's pass rows in row
order (a cascade layer, a point face, a spot map, a cache copy, the geometry pass); R59's 32-bit layer mask is retired
with the proof's seams. The architecture's per-face cache (ADR 0711 §2) and partial completion (`STATUS_PARTIAL`) rest
on this.

*Note (2026-12-24, second pass, R62):* the unit of fallback is a **chain** (a cached layer's or face's restore or stale
clear, stills, save and movers; every other row a chain of one), left or done whole. `done` and `STATUS_PARTIAL` report
only what the core decided before it encoded; GPU-side failures take the host's path (counted by the host, the group off
on that device, every cache redrawn), never a `done` bit.

**CR-E6. The core's device asks for what Babylon's does.** When the core creates the device (C1) it requests the
adapter's features and limits as `sharedDevice.ts` `deviceDescriptor` does today (lines 136 to 147), and wgpu's
`Limits` carry the same values, so a geometry pass with six colour targets and a depth validates. (RR-E12.)

**CR-E7. The host allocates import slots; the core releases them on request.** Slots are the host's (`ImportSlots`,
identity-keyed, released after a frame unused); the core holds a texture only while a slot names it, and
`seam_texture_release` ends the hold (layout revision 6, stage (b)). No core table stores a slot whose texture the host
has released. (RR-E8.)

**CR-E8. The worker's machinery is built beside (d) on a frame the core draws alone.** The architecture lets stage
(w)'s host, texture transfer, pacing policy, restart, export and input forwarding run on a core-drawn test frame from
c1 on; only wiring a game's writers, the test matrix and the gate wait for d4. (RR-E6.)

*Note (2026-12-24, second pass, R66):* from **c2**, not c1: W1 needs the core's frame graph v0 (C6) to draw a test
frame worth presenting; W1's acceptance is a core-only test frame in an exported build, with CR-E6's device request;
the UI hand-over (W3) waits for E1 (d1); W10 keeps the machinery passing on the test frame through (d). The gain is
1.6 to 6.8 weeks by staffing, not 6.8.

**CR-E9. Babylon's tasks around a group are split, not reordered ad hoc.** For the depth group: Babylon's remaining
clears, its stale-layer clears and still leftovers of a redrawn cached layer, and the distance field and GI world
tasks' new place (after the group) are fixed in `frameGraph.ts` `addTasks` by one rule the architecture states, and
each Babylon shadow task has a before and an after half (task C17). The same rule shape holds for d1's inverted seam
(D23) and d3's slot boundary (D28). (RR-E10.)

**CR-E10. "No row slower" also covers GPU-bound rows.** On a row whose GPU p50 is at or above its renderer CPU p50, a
step must not raise GPU p50 by more than 0.1 ms; a row that fails ships off. (RR-E4.)

*Note (2026-12-24, second pass, R64):* the comparison is GPU p50 against **the page thread's busy time** a frame, with a
1 ms margin (est.), not against renderer CPU; and on a row with dynamic resolution the median drawn scale must not fall
either. The wording is `architecture.md` §11's, which every gate row of `api-and-models.md` now uses.

**CR-E11. Every camera's chain ends in G4 from d1.** A frame with several cameras keeps one hand-over each way by
composing all cameras' finishes in the core's G4. (RR-E3.)

**CR-E12. A material is held only when the core composes its surface.** The geometry pass (c2) draws a batch only if
every material slot in it carries `core_composes` (layout revision 8); the rest stay Babylon's in the same pass. The
architecture's expected saving for c2 counts held draws only, measured first (C28). (RR-E5.)

**CR-E13. Public API.** The groups add no public field (CR-A12 agreed for them); `Graphics.deviceState` and the
optional `FrameStats` additions are the owner's (OE-10).

## Owner decisions

Costs are deltas against the plan in `api-and-models.md` §11.7.1 (204.5 pw cal. remaining, 28 reserve). Where the
architect's OD-n exists I cite it and add the cost.

| # | Decision | Options | Recommendation | Net effect |
|---|---|---|---|---|
| OE-1 | OD-1: main-view lists from the core only where faster | (a) per-row defaults from measurement; (b) on everywhere | (a), with CR-E1 (both passes from one answer) | in plan: B19, 2 days M (0.6 pw cal.); (b) saves that and risks slower rows |
| OE-2 | OD-2: no row slower | (a) CPU only, as CR-A21; (b) CPU, and GPU on GPU-bound rows (CR-E10) | (b) | 0 pw (the gate runs measure both) |
| OE-3 | OD-3: the geometry pass in (c) | (a) in c2 with the depth group; (b) in (d) with colour | (a), conditional on C29 (bit-equal depth) | (a) in plan: c2 11.6 pw cal.; (b) moves about 11 pw cal. to d2 (C28's 0.9 stays), path −5.3 weeks in (c) and about +5 in d2; the Low row's main per-draw saving then arrives in d2, not c2 |
| OE-4 | OD-4: interim pacing in the page build before (w) | (a) none, pacing comes with (w); (b) page pacing | (a): with CR-E8 the worker's pacing exists in (d), not after it | (b) +2 to 3 pw (outcome uncertain, `architecture.md` §7.4) |
| OE-5 | OD-5: transport | (a) T2 only; (b) T1 too, with COOP and COEP on every host | (a) | (b) +4 days raw R (about 1.0 pw cal.), plus the hosts' headers |
| OE-6 | OD-6: worker for exported games only | (a) games only; (b) the editor too | (a) | (b) about +3 to 5 pw (est.: the editor's picking, gizmos and previews over the page-side store) |
| OE-7 | OD-7: Android keeps the page build | (a) page build; (b) worker build | (a) until a device is measured | (b) adds Android to W6′'s matrix, about +1 pw (est.) |
| OE-8 | OD-8: a core-only frame per World before d4 | (a) no; (b) yes, for Worlds whose content the core draws | (a): it helps only mid-d4 | (b) about +2 to 3 pw (est.) |
| OE-9 | When (w) is built | (a) after d4 as `architecture.md` §11 has it; (b) machinery beside (d), wiring after d4 (CR-E8) | (b) | 0 pw; the worker build and its pacing ship about 6.8 weeks earlier (3.4 weeks after d4 instead of 10.2); the dependency chain barely moves, because (e) runs beside (w) either way; needs one person beside (d) |
| OE-10 | Public fields planned at (c) (R23) against CR-A12 | (a) none until (e); (b) `Graphics.deviceState` at (c), `FrameStats` additions at (w); (c) both at (c) | (b) | (b): C13 2 days (in plan) and about 2 days at (w) (0.5 pw cal., not in the plan's total); each a public API change with its record |
| OE-11 | The calibrated plan and reserve | (a) accept 204.5 pw cal. remaining with 28 reserve (about 232); (b) plan on raw 144.4 with the first plan's 21 | (a): the proof overran by about 1.85 overall (est.), most where the core meets Babylon's frame, and the groups plan is mostly that work | (a) +60 pw against raw; three people about 68 weeks, five reach the dependency chain of about 49 weeks |
| OE-12 | Multi-camera frames at d1 (CR-E11) | (a) every camera's chain ends in G4 (in D23); (b) d1 only for one-camera frames until d4 | (a) | (a) in plan (+0.5 pw raw in D23); (b) saves it and keeps two slots on split-screen frames |

**What this does to the totals if the recommendations are taken:** none of OE-1, OE-2, OE-3 (a), OE-4 (a), OE-5 (a),
OE-6 (a), OE-7 (a), OE-8 (a), OE-9 (b), OE-12 (a) changes the 204.5 pw; OE-10 (b) adds about 0.5 pw at (w); OE-9 (b)
brings the worker and its pacing gate about 6.8 weeks forward without lengthening the chain of about 49 weeks.

*Note (2026-12-24, second pass):* the owner decisions are now the merged list M1 to M12 of
[review-revision-architect.md](review-revision-architect.md); the figures in this table (204.5, 232, 68 weeks, 49 weeks,
6.8 weeks, 0.6 and 1.0 pw calibrated) are the first pass's. At R65's factors (est.): 236.9 pw calibrated remaining, 28
reserve, about 265; three people about 79 weeks; the dependency chain about 60 weeks; the worker's gain from building
beside (d) 1.6 to 6.8 weeks by staffing (R66); B19 0.7 pw and T1 1.04 pw calibrated (`api-and-models.md` §11.7.1,
§11.8).

## Second pass (2026-12-24): where the two documents still differ, and rulings I believe are wrong

Checked after applying R60 to R68 to `api-and-models.md`, against `architecture.md` as it stands at `d1c412c98`. I have
not edited `architecture.md`; each item names both passages so the coordinator can fix it. Line numbers are
`architecture.md`'s at that commit.

### Where `architecture.md` and `api-and-models.md` still say different things

1. **`execute_group`'s signature (ABI).** `architecture.md` §3.2 rule 5 (lines 554 to 556): "the call is
   `execute_group(group, masks)`; `masks` holds two bitsets"; its revision entry (line 24) says rule 5 follows "the ABI
   as the engineer laid it out". `api-and-models.md` §4.5 revision 7 and §5.1: `execute_group(group: u32)`, the masks
   block read at `seam_masks_ptr()` (R63, RR-A7).
2. **Who owns `group_failures_total` (ABI field or host counter).** `architecture.md` §9, last row (line 1239): counter
   `group_failures_total`, beside `gpuErrors` and `deviceLosses`, with no owner named. `api-and-models.md` §4.5
   revision 7: removed from the core's `Diagnostics` (the core never hears of a GPU-side failure, RR-A3, R62); the host
   counts it as `groupFailures` in the surface's diagnostics record. The name should be one of the two.
3. **The name of the left-passes count.** `architecture.md` §9, the row "A group cannot be the core's this frame"
   (line 1237): counter `groupPassesLeft (diagnostics)`; the next row (line 1238) and §12 (line 1650):
   `group_passes_left_last_frame`. `api-and-models.md` §4.5 revision 7 has only `group_passes_left_last_frame`.
4. **"One seam a frame" against hand-overs.** `architecture.md` §11, the (c) row's exit gate (line 1366): "**one seam a
   frame** (the diagnostics count)"; §0 item 3 (line 56): "one seam a frame". `api-and-models.md` §10.4, C2, C11a and
   CR-E3's note: at most one **hand-over pair** a game frame by `seams_last_frame` (R63). Equal in stage (c); the
   wording differs from d1 on, where rule 5 itself (line 568 to 570) already says pairs.
5. **The mirrored-instance fix.** `architecture.md` §3.2 rule 9 (lines 609 to 613): "Before c2 ships, the adapter's
   defect named in R54 is fixed". R68: it is fixed (`fda2cab40`, 2026-12-24; captures in
   `proof-data/mirrored-thin-instance-*.png`); `api-and-models.md` §10.6 keeps only c2's capture of a mirrored batch
   through both renderers and adds no task.
6. **When the d1-to-d2 fallback frequency is read.** `architecture.md` §12 (lines 1648 to 1650): "d1's gate run reads
   it from `group_passes_left_last_frame`". R67 and `api-and-models.md` task D30: measured **at d1's start**, so that
   the d1-before-d2 order can be reopened before d1 is built.
7. **(b)'s GPU line.** `architecture.md` §11, the (b) row's exit gate (line 1365): "GPU time no higher (+0.1; (b) adds
   no hand-over)" on every row, beside "No row slower"'s three conditions (line 1352 to 1359), which bound GPU only on
   GPU-bound rows. `api-and-models.md` B14 (§11.4) now carries both, as `architecture.md` §11 has them; the coordinator
   may want §11's preamble to say that (b)'s row is stricter on purpose.
8. **Names of the owner decisions.** `architecture.md` §3.2 rule 7 (line 600) and §4 (lines 822 to 828) cite OD-3 (b)
   and OD-8; the merged list is M1 to M12 (`review-revision-architect.md`). `api-and-models.md` now cites M3 (b), M5,
   M4, M8 in §10.2 (iv), §11.8 and the contracts' notes, and still OD-n where it quotes its first pass.
9. **The worker's test-frame job has no task id in `architecture.md`.** `architecture.md` §4, "What can be built before
   Babylon leaves" (lines 804 to 820): "tested every step on the core's test frames", no row. `api-and-models.md`
   §11.6.1: task W10 (3 days raw, M), R66's "about a day to set up, then upkeep inside each d step's gate".
10. **The worker's gain.** Neither document disagrees with R66's 1.6 to 6.8 weeks, but `api-and-models.md` §11.6.1 also
    gives 2.0 to 8.6 weeks at R65's factors (est.) and "ships 4.1 weeks after d4" (first pass 3.4); `architecture.md`
    §4 and §7.4 give no figure, and M4 and M9 in `review-revision-architect.md` say "about 3.4 weeks after stage (d)
    ends".
11. **The depth bias's sign.** `architecture.md` §3.2 rule 7 (lines 594 to 596): the bias's "sign follows the reverse
    depth buffer when that is on"; §10, Conventions (lines 1344 to 1347): depth is "not reversed … a change needs its own
    record". Not a difference with my document (§10.2 (iv) says "its sign following the depth convention in use"), but
    an internal one the coordinator may want worded once.

Nothing else I found differs: the stage (c) and (d) steps and their contents, the groups, the pass kinds 3 to 7, the
`group` and `load_mask` columns, the view row's `prev_view_projection`, `viewport`, `prev_jitter`, `origin_shift`,
`geometry_targets` and `target_slots` (u16×7), the material surface columns with `core_composes`, the import slots and
their release in (b) (revision 6), `leave` and `done` over pass rows decided per chain, `STATUS_PARTIAL` and
`STATUS_NOT_READY` at encode time, the GPU gate's three conditions, B22 in (b), W1 from c2 with C6 and CR-E6, W3 after
E1, C17 keeping Babylon's cache path through d2, and Night City Low's c2 figure (14.5 ms, est.) agree.

### Rulings I believe are wrong, applied anyway

- **R65's I band does not hold the readings it cites.** R65 rejects my first band because it "does not contain the two
  readings there are (3.4 and 3.75)", and sets the band at 2.0 to 3.5, which does not contain 3.75 either, nor the
  pooled I-type figure of 3.6 (P5 15 against 4, P7b 17 against 5: 32 against 9; `api-and-models.md` §11.2, est.). By
  R65's own test the upper end would be at least 3.75: at that end the remainder is 129.35 + 35.6 × 3.75 + 18.55 =
  281.4 pw (est.), not 272.5, and the dependency chain about 77.8 weeks before decisions, not 73.9. I applied 2.0 to 3.5
  as ruled; the owner may want the band's top at 3.75 (M11).
- **R66's figure is on the first pass's factors.** 1.6 to 6.8 weeks was computed at I 2.0 and M 1.5. At R65's factors
  the same arithmetic gives about 2.0 to 8.6 weeks (W2 → W6′ → W7′ 4.1 weeks after d4; all of (w) after d4 6.1 weeks with
  people free, 12.7 for one person). I state R66's range as ruled and give the recomputed one beside it, labelled an
  estimate (`api-and-models.md` §11.6.1). This is a number that went stale under R65, not a disagreement with the
  ruling's reasoning.

I object to nothing else in R60 to R64, R67 or R68.

### What is still ungrounded after this pass

- Every calibration factor (R65): estimates from my reading of the build log's task list; none is measured.
- Whether `@invariant` gives bit-equal depth through Tint and Direct3D 12 (C29), and whether a few steps of bias suffice
  at Night City's depth ranges; also what a biased depth does to the passes that read the geometry pass's depth before
  the colour pass rewrites it (the cluster late pass, ambient occlusion, contact shadows, the virtual shadow maps' mark):
  a few steps of `depth32float` are believed negligible, not shown.
- How the harness reaches the `GPUDevice` it destroys (R62) without an engine member: my proposal is that the harness
  page keeps the device it sees through WebGPU's own entry points; not built or checked against CLAUDE.md's spec rule.
- C30's place on the chain: I put it after C7b because its test needs a frame with the geometry pass on; if its code is
  built beside C7b and only its test waits, c2's chain is about 1.5 weeks shorter (est.).
- The 1 ms GPU-bound margin; which rows are GPU-bound; draws by pass (C28); how often a cached layer with Babylon still
  casters is redrawn between d1 and d2 (D30).
- Whether a `GPUDevice` or `GPUTexture` can be posted to a worker on Edge 159 and WebView2 (B22).
