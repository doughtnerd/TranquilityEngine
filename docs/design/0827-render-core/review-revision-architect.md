# Render core design, revision 2026-12: the architect's answer to the engineer's review, and cross-review

- **Author:** architect, 2026-12-24 (second pass of the revision after the proof, ADR 0831)
- **Answers:** [review-revision-engineer.md](review-revision-engineer.md) (RR-E1 to RR-E16) and
  [contracts-revision-engineer.md](contracts-revision-engineer.md) (CR-E1 to CR-E13, OE-1 to OE-12)
- **Reviews:** `api-and-models.md` as revised 2026-12 (its revision entry, §4.5, §5.1, §5.2, §5.5, §10.6, §10.7, §11 to
  §11.10.1)
- **Changed in this pass:** `architecture.md` (passages marked "second pass"; its revision entry lists them) and dated
  notes under the contracts in [contracts-revision-architect.md](contracts-revision-architect.md)

Checked against the code at `c47e49d2f`: `frameGraph.ts` `addTasks` and `viewTasks` (lines 627 to 700),
`geometryPasses.ts` (header and `ForceVertexOutputInvariant`), `coreCascades.ts` (the seam's fallback, lines 480 to 580),
`cascadeCache.ts`, ADR 0743, [proof.md](proof.md), rulings R50 to R59, and the build log's human-day passage
(`docs/plans/2026-12-render-core-proof-log.md`, "Human-day equivalents"). Nothing was run. "(est.)" marks an estimate.

## Answers

### Blocking

**RR-E1, depth equal across renderers: accepted with changes.** The engineer is right that R50 fixes the inputs and not
the arithmetic. Two changes. First, the condition the picture needs is one-sided: Babylon's colour pass tests
less-or-equal with depth writes on (ADR 0743, "The test stays less-or-equal"), so a held surface is lost only where the
core's depth is *nearer* than Babylon's for the same vertex; farther is harmless. Bit-equal stays the target, and is
reachable: the engine already relies on two different Babylon programs giving a vertex the same position
(`Material.ForceVertexOutputInvariant = true`, `geometryPasses.ts`), and WGSL's `@invariant` promises the same value
across programs whose data and control flow for the position match. Second, a failed first test should not stop c2
outright. `architecture.md` §3.2 rule 7 now says what is required and the fallback:
- *Required:* the same inputs bit for bit (instance matrices from the one list Babylon's colour pass also reads, rule 8;
  Babylon's own `Float32Array` matrices of this frame with the jitter inside the projection, `temporalAA.ts`; the render
  origin applied on the CPU, ADR 0786); the same expression for the clip position as Babylon's thin-instance vertex
  path, in its operation order; `@invariant` on the core's position output.
- *Test (C29):* the core's depth against Babylon's own geometry task's depth for the same batches in the same frame,
  read back and compared bit for bit; and ADR 0743's magenta-clear check for holes.
- *Fallback, in order:* (a) not bit-equal but never nearer: passes. (b) Differences both ways: a constant depth bias
  away from the camera on the core's geometry pipelines (WebGPU `depthBias`, a few steps; its sign follows the reverse
  depth buffer, which the engine can turn on), so the core's depth is never nearer; the colour pass then writes its own
  exact depth over every held surface, and the cost is early rejection lost inside that sliver. (c) A vertex path for
  which neither holds stays a Babylon leftover in the geometry pass, as an uncomposable material does. (d) Only if the
  plain static thin batches fail even with the bias does c2 stop and OD-3 (b) apply.
- *What it does to c2:* with (a) or (b), nothing to the schedule; the bias adds about a day to C29 (est.). With (c),
  the held share falls for that kind and c2's saving with it (C28 measures the share). Only (d) moves the geometry pass
  to d2 (OE-3 (b)'s cost).
- *Not a "depth-only re-lay":* having Babylon redraw held batches' depth would put back the per-draw cost c2 removes.

**RR-E2, one visibility answer: accepted.** `architecture.md` §3.2 rule 8. The consequence the engineer did not draw:
on Night City Low, where OD-1 keeps TypeScript's lists for Babylon in (b), c2 forces the core's lists onto Babylon's
colour pass too, so Low pays the main view's adapter from c2 (inferred about 1.2 ms on that row, §11.1). I recomputed
Low's c2: 14.5 ms (11.9 to 16.9), not 14.1. And the engineer's own test of it is wrong (RR-A1 below).

**RR-E3, several cameras in d1: accepted.** Checked: in `addTasks` every view's chain, its overlay and its UI follow the
one before (`frameGraph.ts`, the per-view loop after the shadow tasks). `architecture.md` §3.2 rule 6 and the G4 row:
from d1 every camera's Babylon work runs first in camera order, then the core composes every camera's G4 in camera
order. What makes it work, and belongs in D23's acceptance: the frame graph must not reuse a camera's post inputs before
G4 (its texture-allocation optimisation), and the finishes blend over the canvas in today's order. The engineer's
+0.5 pw raw is plausible (est.).

**RR-E4, a GPU line beside "no row slower": accepted with changes.** Two changes, now in `architecture.md` §11
("No row slower", as every gate below uses it). (1) "GPU-bound" compares GPU time with the page thread's busy time a
frame, not with renderer CPU alone, with a 1 ms margin (est.) so a row near the bound counts as bound. (2) On rows with
dynamic resolution (ADR 0780) a GPU rise does not show as a slower frame; it shows as a smaller drawn picture. So
those rows also gate the median drawn scale. That is the owner's standing rule that performance work never lowers
quality. One claim in RR-E4 is not supported: that Night City High is GPU-bound. Check 1's High reading has GPU p50
14.00 ms (`proof.md` §2) against a renderer CPU near 17 to 18 ms on that row, so High was CPU-bound in that
reading. The rule is right; which rows it bites on is read in each gate run.

### Not blocking

**RR-E5, held share rests on `core_composes`: accepted.** Already in the architecture's c2 arithmetic (a central 65 %
held share, est., with the band 50 to 80 %). C28's measurement replaces it, as proposed.

**RR-E6, the worker built beside (d): accepted with changes.** The engineer is right that I tied *building* the worker
to the point where it can *ship*. `architecture.md` §4 now has a table, "What can be built before Babylon leaves". The
rule is that a piece can be built and tested early when a frame the core draws alone and presents is enough to
exercise it.
- *Buildable and testable before d4:* the worker host on an `OffscreenCanvas` (W1), worker restart and device loss
  (W5′), export and loader (W8′), input forwarding (W9′), and the pacing policy (W4′), **with the pacing gate met on the
  proof's synthetic load**. All of these from **c2**, not c1: the core needs its own frame graph (C6, frame graph v0,
  a c2 task) to draw a test frame worth presenting, beyond the proof's spike. The UI handoff (W3) waits for E1 (d1),
  because before d1 the game UI is Babylon's GUI.
- *Not before d4:* wiring a game's writers to the page side (W2), the test matrix (W6′), and the gate on a game (W7′).
- *An earlier landing that ships:* only OD-8 (b), a World whose content the core fully draws running core-only. A 2D
  game could qualify mid-d4 at the earliest (D16, D11a and E1 built). A 3D lit game gains nothing, because it needs d4's
  lighting packages. Both of us recommend against OD-8 (b).
- *Where I disagree:* W1's acceptance ("an exported game presents from the worker") cannot be met before d4, so it
  contradicts building W1 beside (d). It should say "a core-only test frame in an exported build". The "6.8 weeks
  earlier" figure assumes one person builds (w) serially after d4. With people available after d4 the worker could
  ship about 5 weeks after d4 even if all of it were built then (est., RR-A5), so the gain from building early is
  between about 1.6 and 6.8 weeks, depending on staffing.

**RR-E7, the device check in (b): accepted.** `architecture.md` §4 and §11.2 item 8; B22 before c1, and §4 is reopened
if either object can be posted.

**RR-E8, the release call in (b): accepted.** `architecture.md` §11 (b) row, §11.2 item 8, §12; dated note under CR-A9.

**RR-E9, CR-A12 against R23's planned fields: accepted.** `architecture.md` §10: `Graphics.deviceState` is needed from
C1 (the core owns the loss path, so a game must learn that no device returned); the `FrameStats` additions first mean
something at (w). When each lands is the owner's (OE-10, merged below).

**RR-E10, Babylon's shadow tasks split: accepted.** `architecture.md` §3.2 rule 3. I add one consequence (RR-A9): from
d1 the core starts the frame, so the "before" half has no place until d2. The architecture now gives the fallback:
such a layer is Babylon's whole for that frame, drawn through Babylon's own cache path, which must therefore survive C17.

**RR-E11, skipping Babylon's geometry clear: accepted.** `architecture.md` §3.2 rule 3 (the hooks `viewDepthDrawn` and
`clusterViewDepthDrawn` still fire). C7b holds it.

**RR-E12, six colour targets: accepted with a narrower risk.** Six colour targets and a depth: corrected in §3.2's order
table, the G1 row and CR-A7's note. In the page build the host makes the device with the adapter's limits
(`sharedDevice.ts` `deviceDescriptor`) and wgpu attaches to that device, so the browser validates against the limits the
device actually has. The engineer's concern bites where the core makes the device itself: **in the worker** (W1) and on
the native host. CR-E6 is accepted for those places (`architecture.md` §4's table, W1 row).

**RR-E13, the table's arithmetic: accepted, both points.** (a) The way bands combine is now stated beside the table. (b)
The double count is real, and I checked it. `coreSeamMs` times the call, and the call encodes and submits the cascades'
147.5 draws a frame on High (`proof.md` §3). A new seam that encodes 50 to 128 geometry draws is therefore already
priced by the seam's measured range; I take its upper end as covering the dearer bind of a geometry draw (est.). Night
City High's c2 is now 16.1 ms (15.1 to 17.0), Ultra 18.7 (17.8 to 19.5), and the tech demo's High and Ultra net −0.16
(still ships off). Night City Low keeps its encode charge, because there c2 adds no seam: the draws join c1's seam,
whose measured cost held only the cascades' encode. I also checked the rest of the table. Every other cell in
`architecture.md` §11.1 reproduces from its inputs, including the bands' pairing of draw counts with encode. On
CR-A23's wording: accepted as CR-E4, with the host timing its own `execute_group` call (RR-A7), not a new diagnostic.

**RR-E14, claims checked: agreed.** I re-checked the first two: shadows and the first camera's geometry pass are
adjacent with only the cull between (`addTasks`, then `viewTasks`, whose first call is `addGeometryPasses`), and the
existing mid-frame flush is at `clusteredLightCulling.ts:222`.

**RR-E15, OD-3 (a) with C29 as its gate: agreed**, with RR-E1's fallback ladder in place of "c2 stops".

**RR-E16, points not grounded: agreed**, and listed in `architecture.md` §12 (second pass), with two more of mine at the
end of this file.

## Findings

Numbered RR-A1 onward, blocking first. "Blocking" means the task table or test plan as written would build or accept
something the architecture does not allow.

### Blocking

**RR-A1. The test of one visibility answer tests the mix it forbids.** Passage: `api-and-models.md` §10.6, "One
visibility answer (CR-E1): in a frame where the core's lists feed the geometry pass and TypeScript's lists feed the
colour pass, the two hold the same instances…", and C30's acceptance ("the core's lists for the geometry pass and the
TypeScript lists for the colour pass hold the same instances"). That is the mix CR-E1 rules out. Two answers can differ
for a frame (crossfades run on the real-time clock, `proof.md` §2), so a test that they agree on seeded frames does not
make the picture safe. *Proposal:* C30 makes Babylon's colour pass read the core's lists through the adapter on every
frame where the core draws the geometry pass, and its test asserts the source, not agreement: with the geometry pass
on, the colour pass's instance buffers are the core's. C30 meets Babylon's frame, so it is class I, not R (+3 days
calibrated, est.). B19's per-row default then holds only until c2 on rows where c2 ships on. The Low row's c2 figure in
`architecture.md` §11.1 now charges the adapter.

**RR-A2. A mirrored instance would leave a hole from c2, and no task fixes it.** Passage: none: the task table has no
row for it. R54 records that Babylon's adapter draws a mirrored thin instance back-faced while the core draws its front
faces. In the cascades that was a difference in shadows. Between the core's geometry pass and Babylon's colour pass it
is a hole, because Babylon's back faces lie behind the core's front-face depth and fail less-or-equal. Night City has
no such instances (R54), so no proof reading would show it. *Proposal:* a task before C7b fixes the adapter's winding
for mirrored thin instances (est. 2 days, class I), with a capture of a mirrored batch through both renderers.
`architecture.md` §3.2 rule 9.

**RR-A3. `done` and `STATUS_PARTIAL` claim to report what they cannot.** Passage: `api-and-models.md` §4.5 revision 7 ("a
row the core could not complete (a pipeline, mesh or texture not there, **or a device error mid-group**) has its
`done` bit clear") and §10.6 ("a pass made to fail mid-group returns `STATUS_PARTIAL`"). The core encodes one command
buffer and submits it before the call returns. A WebGPU validation error or a lost device is reported asynchronously
(`onuncapturederror`, `device.lost`), and a command buffer with a validation error runs none of its commands. So no
error the GPU finds can clear a `done` bit in the frame it happens. Separately, a row is the wrong unit for a cached
layer: a cache sequence half drawn by each side breaks the cache's order. My own §9 row ("fails after it drew some
passes") made the same mistake. *Proposal* (now `architecture.md` §3.2 rule 5 and §9): `done` reports what the core
decided before encoding. Readiness is decided per chain (a cached layer's or face's restore, stills, save and movers
together) before the first row is encoded: the proof's "ready, or nothing", applied per chain. GPU-side failures are a
separate path: the host counts them (`group_failures_total` cannot be the core's, which never hears of them), the group
goes off on that device and every cache redraws, as the proof's seam 1 does (`coreCascades.ts` `after`). The
render-null test keeps the encode-time case; the real-device case is a lost device provoked through the browser's own
`GPUDevice.destroy()`, not a test-only member.

### Not blocking

**RR-A4. C29's acceptance is all or nothing.** Passage: C29, "If it cannot be met, c2 stops and OD-3 (b) applies", and
CR-E2. See RR-E1: the acceptance should test bit-equal and, failing that, "never nearer", with the depth bias and the
per-kind leftover as steps before stopping. C29 also belongs before C7b's last step on the dependency chain, as its own
text says ("written test-first"), not after C7b as §11.7.1's chain has it. Cost: about one day for the bias (est.).

**RR-A5. Stage (w)'s order and figures.** Passage: §11.6.1's (w) table and its "Order" paragraph; OE-9.
- W1's acceptance needs a core-only test frame before d4 (RR-E6).
- W1 needs C6 (frame graph v0) as well as (b) and C1, so its earliest start is c2, not c1.
- W3 depends on E1 (d1), not on W1 alone.
- W1's device in the worker must follow CR-E6, which belongs in its acceptance.
- The "6.8 weeks earlier" holds only for one person building (w) serially. With people free after d4, all of (w)
  built after d4 takes about 25 calibrated days, about 5 weeks (W1 10 days, then the parallel W3 to W9′ at most 6, then
  W6′ 4.5 and W7′ 4.5; W2's 8 days run beside them). Building early saves between about 1.6 and 6.8 weeks, depending on
  who is free.
- Building early carries a cost the table does not show. The machinery must be kept green on test frames for months
  while (d) changes the core's frame. That means a CI job on the test frame (est. a day to set up; then upkeep inside
  each d-step's gate).

**RR-A6. The calibration's factors read lower than the proof log supports.** Passage: §11 "Calibration", §11.2's "What it
took", §11.7.1.
- *R ×1.2 is labelled "measured"; the log labels it an estimate.* The log's passage is headed "Human-day equivalents
  (estimates)": P1 3, P2 4, P2b 2, P7a 3, "about 12 against 10". It also includes P7a, the Babylon patch, which is
  I-type work.
- *The engineer's own per-chain figures* (§11.2, each an estimate) give R-type rows (foundations 12/10, P3 9/4, P4a to
  P4c 12/11, P8 6/5) **1.3**; I-type (P5 15/4, P7b 17/5) **3.6**; M-type (P6 7/4, P7c 4/2, the report 3/2) **1.75**.
- *The I factor's band (1.5 to 3) does not contain the proof's own readings of I work* (3.4 and 3.75). The case for 2.0
  is a learning effect: the next seam work reuses what P5 and P7b found. That is reasonable but unshown.
- *Arithmetic:* the parts listed in §11.2 add to 89 human-days, not 87 (12 + 9 + 12 + 15 + 7 + 17 + 4 + 6 + 3 + 4).
- *Classes:* B8 (palette copy) and B10 (queries) never meet Babylon's frame, so they are R, not I. B20 (import slots
  at the seam), C9 (a split pass's timer around the flush) and C30 (RR-A1) do meet it, so they are I. The net change is
  about zero calibrated pw (9 days I→R, 8 days R→I).
- *Proposal:* R 1.3, M 1.75, I central 2.5 with a band of 2.0 to 3.5. Over the raw split (R 99.3, I 35.3, M 9.8 pw, from
  the tables) that gives **about 235 pw calibrated (band 217 to 270)** against 204.5 (187 to 240). The reserve stays a
  separate line for named events (28). Three people take about 78 weeks rather than 68 (est.). The dependency chain also
  lengthens in its I links (C2, C7b, C29, D23, D25, D28, D29). I have not recomputed it. All of these are estimates on
  estimates, and the raw days should stay in the tables so others can apply their own factors. This is OE-11, merged
  below.

**RR-A7. `seam_encode_us_last_frame` is not needed in the ABI.** Passage: §4.5 revision 7's `Diagnostics` words. The host
already times the seam. Timing its own `execute_group` call around the wasm boundary gives the core's encode and
submit, with no clock import into the wasm (the core has none) and no reserved word spent. CR-E4 stands with host-side
timing. Also: `execute_group(group, masks)` passes an address the core already knows (`seam_masks_ptr()`); harmless,
but the argument can go.

**RR-A8. "One group call a frame" does not survive d1.** Passage: CR-E3 and §10.6's "`seams_last_frame` is 1 in every
game frame". From d1 the core hosts: it runs up to Babylon's slot, returns, and resumes after it. That is two calls
around one slot, and still one hand-over each way. *Proposal:* count and gate hand-overs, not calls;
`seams_last_frame` counts hand-over pairs (`architecture.md` §3.2 rule 5). D23's first task lays out the d1 revision
with that definition.

**RR-A9. From d1, Babylon's "before the group" work has nowhere to go until d2.** Passage: §11.6.1's step order (d1
before d2) and C17 ("the proof's two seams retired"). Rule 3 puts Babylon's still leftovers of a redrawn cached layer
before the group. In (c) Babylon starts the frame, so that is free. From d1 the core starts it, and any Babylon work
before G1 would be a second slot. Static blocks, per-object meshes, clusters and terrain stay Babylon's until d2.
*Proposal,* now `architecture.md` §3.2 rule 3: between d1 and d2 such a layer is Babylon's whole on the frames that
redraw it, through Babylon's own cache path (`cascadeCache.ts`, `cascadeCopy.ts`), into the cache texture the core
restores from. C17 must therefore keep Babylon's cache path working as the fallback, which R59's per-layer fallback
needs anyway, and D23's tests must cover a redraw frame. An alternative for the coordinator: ship d2 before d1. That
removes the case, moves E1 (and with it W3, the worker's UI) about one step later, and leaves the chain's length about
the same (est.).

**RR-A10. The GPU gate's condition** (CR-E10, OE-2): compare GPU time with the page thread's busy time, and add the drawn
scale on dynamic-resolution rows (RR-E4 above). §10.4 and every gate row in §11.4 to §11.6.1 should use the wording of
`architecture.md` §11.

**RR-A11. The c2 chain leaves out its own go/no-go.** Passage: §11.7.1, "c2: C7b → C29 → C11b, 5.3 (C6, C15, C16, C28
beside)". C28 decides, per row, whether c2 goes ahead ("c2 goes ahead on a row only where the held share makes it
faster"). A decision that can stop the step belongs on the chain before C7b: +0.9 weeks (est.). Set against that, C29
moves earlier (RR-A4), so the chain is about the same.

**RR-A12. Rows the architecture needs that the table lacks, or holds only implicitly:**
- the winding fix (RR-A2; about 2 days, I);
- the depth bias step in C29 (about 1 day);
- Babylon's cache path kept as the fallback from C17 through d2 (RR-A9; tests about 1 to 2 days in D23, est.);
- CR-E6 in C1's acceptance (a pipeline with six colour targets validates) and in W1's;
- the host counting GPU-side group failures (RR-A3; inside C2).

Together about 5 raw days, about 2 pw calibrated (est.). Nothing in the table assumes something the architecture does
not provide, beyond W1's acceptance (RR-A5) and C30's mix (RR-A1).

**RR-A13. The ABI additions: enough for the groups, with the changes above.**
- *Failure paths.* A failed seam is covered by the call's status. Per-pass fallback is covered by `leave` and `done`
  over pass rows (CR-E5 accepted), once the chain rule is added. Device loss mid-group is not the ABI's to report
  (RR-A3).
- *Rows and columns.* Pass kinds 3 to 7, the `group` column, `load_mask`, and the view row's `prev_view_projection`,
  `viewport`, `prev_jitter`, `origin_shift`, `geometry_targets` and `target_slots` (u16×7: six outputs and the depth)
  match what G1 needs. The material surface columns with `core_composes` match §11.2 item 5. The host-allocated
  `ImportSlots` table (CR-E7) is better than my core-side table and is accepted.
- *Not needed:* `seam_encode_us_last_frame` (RR-A7).
- *Laid out at the wrong stage:* nothing.

**RR-A14. The test plan, beyond RR-A1 and RR-A3.**
- §10.6 needs a case for a mirrored batch (RR-A2), a case for the depth bias (RR-A4), and a frame that redraws a cached
  layer between d1 and d2 (RR-A9).
- §10.7's early pacing check (W4′ on the synthetic load, from c2) should be listed as a test in its own right, so the
  gate is met twice: on the test frame, then on the game at (w).
- "A pipeline not ready in the worker skips its draws" is consistent with the page build after d4. Good.

**RR-A15. The totals' arithmetic: checked and right**, apart from the 89 and 87 of RR-A6.
- *Stage sums:* (b) 85 days (R 64, I 15, M 6; 115.8 calibrated); c1 91 (I 28, R 44, M 19; 137.3); c2 36 (R 14, I 16,
  M 6; 57.8); d1 to d4 14.6, 23.4, 9.6 and 24.6 raw pw, 72.2 in all, and (d)'s reconciliation 62.5 − 5.2 + 4 + 10.9;
  (w) 31 days.
- *Remaining:* 144.4 raw (R 99.3, I 35.3, M 9.8), 204.5 calibrated, band 186.8 to 239.8.
- *Chain:* 6.0 + 5.1 + 5.3 + 5.9 + 5.0 + 4.9 + 4.9 + 10.0 = 47.1 weeks.
- *People:* three people 68.2 weeks, 77.5 with the reserve.
- *Packages:* every package split across steps adds back to its original weeks.

## Owner decisions, merged

One entry per decision, merging my OD-1 to OD-8 with the engineer's OE-1 to OE-12. Costs are person-weeks (pw)
against the engineer's plan (`api-and-models.md` §11.7.1, 204.5 pw calibrated remaining plus 28 reserve), estimates
unless a file is named. Neither author has decided any of these.

**M1. Which list of objects the old renderer draws from in stage (b)** (OD-1, OE-1). The new core can build the lists of
what each camera sees. On some machines and settings, handing those lists to Babylon is faster than Babylon's own
TypeScript lists: about 1.1 ms faster on Night City High, measured. On others it is slower: about 1.2 ms slower on Night
City Low, inferred from two readings.
- *(a)* Use the core's lists only where measured faster.
- *(b)* Use them everywhere, for one code path.
- *(c)* Use them nowhere until the end of stage (d).

*Both recommend (a).* Cost: in the plan (B19, about 0.6 pw). (b) saves that and makes some machines about 1 ms slower
for several months. (c) gives up the measured 1.1 ms on High until (d) ends. *Note (second pass):* from step c2, any
row where the new geometry pass is on must use the core's lists anyway, so (a) matters only until c2 on those rows. *If
nothing is chosen:* the plan builds (a).

**M2. What "no machine gets slower" measures** (OD-2, OE-2). Each step ships switched off on any sample and quality tier
where it measures slower. The question is slower in what.
- *(a)* Processor time only.
- *(b)* Processor time, and graphics-card time where the graphics card limits the frame rate.
- *(c)* As (b), and also the picture's drawn size where the engine lowers resolution automatically to hold the frame
  rate.

*Engineer recommends (b); architect recommends (c).* Cost: 0 pw (the gate runs already record all three). Effect:
- (a) can let a step through that lowers frame rate on graphics-card-limited machines: each hand-over costs about
  0.3 ms of graphics-card time, measured (`proof.md` §3).
- (b) can let a step through that quietly lowers resolution where automatic resolution is on.
- (c) protects both, at the price of some steps shipping off on more machines.

*If nothing is chosen:* (a), as the first contracts wrote it.

**M3. Whether the geometry pass moves into the core in stage (c) or waits for stage (d)** (OD-3, OE-3). The geometry
pass draws every visible object's depth, normals and surface data. Moving it early brings part of the material work
forward.
- *(a)* In step c2.
- *(b)* In stage (d).

*Both recommend (a)*, conditional on the depth test (C29).
- *Where we differ: what happens if that test fails.* The engineer: c2 stops and (b) applies. The architect: first a
  small depth offset, then leaving the failing object kinds to Babylon; only if plain static objects fail even with the
  offset does (b) apply.
- *Cost of (a):* in the plan, c2 at 11.6 pw.
- *Cost of (b):* about 11 pw move to step d2, stage (c) about 5.3 weeks shorter, d2 about 5 weeks longer.
- *Effect:* (a) is expected to bring Night City High from 16.9 to about 16.1 ms and Low from 16.6 to about 14.5 ms of
  renderer CPU (est., `architecture.md` §11.1). Under (b) those gains arrive one step into (d).

*If nothing is chosen:* the plan builds (a).

**M4. Smoother frame pacing in the page build before the worker exists** (OD-4, OE-4). Today, when the graphics card
cannot keep up, frames arrive unevenly: frames over 90 ms hold 33 % of Night City High's time (ADR 0821 row 30).
Pacing fixes that in the worker build (measured: no long frames, `proof.md` §4).
- *(a)* Wait for the worker.
- *(b)* Build a predictive pacing for the page build now.

*Both recommend (a).* Cost of (b): +2 to 3 pw, with an uncertain outcome; an earlier attempt lost frame rate and was
reverted. Effect: under (a), players keep today's uneven frames under heavy load until the worker ships, about 3.4
weeks after stage (d) ends, if M9 (b) is taken. *If nothing is chosen:* (a).

**M5. How the page sends changes to the worker, and whether product builds turn on cross-origin isolation** (OD-5,
OE-5).
- *(a)* Copy the changes into a message each frame. Measured 0.15 ms for 10,000 changed objects; needs no special server
  headers.
- *(b)* Also use shared memory where the host allows it. This needs COOP and COEP headers on every host.

*Both recommend (a).* Cost of (b): about +1 pw plus the hosts' headers. Effect of (b): a web game under those headers
cannot load files from other sites that do not opt in, and cannot be isolated if it is embedded in another site's page.
*If nothing is chosen:* (a).

**M6. Whether the editor also runs its renderer in a worker** (OD-6, OE-6).
- *(a)* Exported games only.
- *(b)* The editor too.

*Both recommend (a).* Cost of (b): about +3 to 5 pw. Effect of (a): the editor keeps instant picking, gizmos and
previews, but gets no worker-side frame-time gain or pacing. *If nothing is chosen:* (a).

**M7. Android and the worker** (OD-7, OE-7).
- *(a)* Android keeps the page build until the worker is checked on an Android device.
- *(b)* Android ships the worker with the desktop.

*Both recommend (a).* Cost of (b): about +1 pw, with the risk of an unverified platform. Effect of (a): Android frames
stay unpaced until that check, which no stage schedules yet; scheduling it is about a day (est.). *If nothing is
chosen:* (a), with no date for Android pacing.

**M8. Letting a simple game run entirely on the new core before every feature is ported** (OD-8, OE-8). Exactly one
change could bring the worker to players before stage (d) ends: a game whose every object kind the core already draws
switches renderer at load time.
- *(a)* No.
- *(b)* Yes.

*Both recommend (a).* Cost of (b): about +2 to 3 pw. Effect of (b):
- A 2D game could get the worker and pacing part-way through step d4 at the earliest; a 3D lit game would not.
- Every World then has two complete renderers to test, and which one a game uses depends on its content, a switch
  players might notice.

*If nothing is chosen:* (a).

**M9. When the worker is built** (OE-9; owner's ADR 0831 item 4).
- *(a)* All of it after stage (d).
- *(b)* Its machinery (worker host, restart, export, input, pacing) beside (d) on the core's own test frames, from step
  c2. Only wiring a game into it waits for (d)'s end.

*Both now recommend (b).* Cost: 0 pw, but it needs one person beside (d), and the early machinery must be kept working
for months.
- *Where we differ: how much earlier it ships.* The engineer says 6.8 weeks earlier (3.4 weeks after (d) instead of
  10.2). The architect says 1.6 to 6.8 weeks, depending on how many people are free after (d).
- *Effect:* the pacing gate is first met on a synthetic load during (d); players get it about 3.4 weeks after (d) ends.

*If nothing is chosen:* the architecture now describes (b).

**M10. New public fields: when the game can see device state and new frame stats** (OE-10; contract CR-A12).
- *(a)* No new public field until stage (e).
- *(b)* `Graphics.deviceState` at stage (c), and the new `FrameStats` fields at (w).
- *(c)* Both at (c).

*Both recommend (b).* Cost: (b) about 0.5 pw at (w), outside the plan's total; (c) earlier fields that read 0 or mean
little until (w). Effect of (a): from stage (c) the new core owns the graphics device. If the device is lost and never
comes back, the game cannot tell the player; the picture just freezes. *If nothing is chosen:* (a), because each
public field needs its own decision record.

**M11. Which total the plan is held to** (OE-11). Raw estimates assume tasks go as planned. The proof took about 1.9
times its plan, est., mostly where the core meets Babylon's frame.
- *(a)* The engineer's calibrated plan: 204.5 pw (band 187 to 240) plus 28 reserve, about 232.
- *(b)* Raw 144.4 pw plus 21 reserve.
- *(c)* The architect's reading of the same proof log: about 235 pw (band 217 to 270) plus 28, about 263.

*Engineer recommends (a); architect recommends (c)* (RR-A6). Effect on the calendar, work-bound, est.: three people
take about 68 weeks under (a), about 78 under (c), 88 with (c)'s reserve. Five people reach the dependency chain of
about 49 weeks under (a), longer under (c), not recomputed. (b) is likely to be overrun by the proof's own
evidence. *If nothing is chosen:* plans and budgets are set on whichever figure a reader picks up, and a later overrun
will read as a slip.

**M12. Split-screen and picture-in-picture frames in step d1** (OE-12; review RR-E3).
- *(a)* The core finishes every camera's picture in one group.
- *(b)* d1 only for one-camera frames until d4.

*Both recommend (a).* Cost of (a): about +0.5 pw raw, in the plan. Effect of (b): split-screen frames pay a second
hand-over (about 0.3 ms of graphics-card time and 0.26 to 0.53 ms of processor time, measured per seam, `proof.md` §3)
for the whole of steps d1 to d4. *If nothing is chosen:* the plan builds (a).

## What the architect and the engineer still disagree about (for the coordinator)

1. **A failed depth test at C29.** Engineer: c2 stops and the geometry pass waits (CR-E2). Architect: a fallback ladder
   first: never-nearer passes, then a depth bias, then per-kind leftovers; stop only if static batches fail with the
   bias (`architecture.md` §3.2 rule 7).
2. **How one visibility answer is tested, and what it costs on Night City Low.** Engineer: C30 checks that the core's
   and TypeScript's lists agree (§10.6). Architect: the colour pass reads the core's lists whenever the core draws the
   geometry pass, so c2 on Low pays the adapter (14.5 ms rather than 14.1) and C30 is class I (RR-A1).
3. **The calibration factors.** Engineer: R 1.2, I 2.0 (1.5 to 3), M 1.5, giving 204.5. Architect: R 1.3, I 2.5 (2.0 to
   3.5), M 1.75, giving about 235, from the engineer's own per-chain figures (RR-A6).
4. **How much earlier the worker ships if built beside (d).** Engineer: 6.8 weeks. Architect: 1.6 to 6.8 weeks by
   staffing, and W1 tested on a core-only frame from c2, not c1 (RR-A5).
5. **What the GPU gate compares.** Engineer: GPU p50 against renderer CPU p50. Architect: against the page thread's busy
   time, with a 1 ms margin, plus the drawn scale on dynamic-resolution rows (RR-E4, RR-A10).
6. **What `done` and `STATUS_PARTIAL` mean.** Engineer: includes a device error mid-group. Architect: encode-time only,
   per chain; GPU errors arrive asynchronously and take a separate path (RR-A3).
7. **The seam's encode time.** Engineer: a new core diagnostic word. Architect: the host times its own call (RR-A7).
8. **The cache's "before" work between d1 and d2** (new in this pass; the engineer has not seen it). Architect: Babylon's
   cache path as a fallback on redraw frames; or ship d2 before d1 (RR-A9).

## What I could not ground

- Whether WGSL `@invariant` plus an identical expression gives bit-equal depth against Babylon's generated WGSL through
  Tint and the D3D12 shader compiler. The engine's own reliance on it between two Babylon programs (ADR 0743) is
  evidence, not proof. C29 is the measurement.
- Whether a few steps of constant depth bias suffice for every held surface at Night City's depth ranges (est.).
- Which rows are GPU-bound at each tier: check 1 gives one reading on High; the rest is read per gate run.
- The 1 ms margin in the GPU-bound test, and the 0.8 to 1.6 ms band on Night City Low's adapter cost: both estimates.
- How often a cached layer with Babylon still casters is redrawn between d1 and d2 (RR-A9).
- Whether a `GPUDevice` can be posted to a worker on Edge 159 and WebView2: believed not; B22.
