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

**CR-E2. Depth is bit-equal across renderers for every held batch.** From c2 until d4, the core's geometry pass and
Babylon's colour pass compute a vertex's clip position through the same inputs (R50: Babylon's matrices of this frame)
and the same operation order, with `@invariant` on the core's position output; the test is bit-equal depth (§10.2
(iv), task C29), per content kind in d2. If it fails, the geometry pass waits for the colour pass (OD-3 (b)). (RR-E1.)

**CR-E3. One group call a game frame.** The architecture's "at most one hand-over each way" is enforced in the ABI by
one `execute_group` call a frame (layout revision 7) and read every frame from `Diagnostics.seams_last_frame`. No path
adds a second call in a game frame: a pass that cannot be in the group is a Babylon pass before it or after it, never
a second group. Editor and preview surfaces are not game frames until (e).

**CR-E4. The seam's cost is gated net of the core's encode.** The gate on `FrameStats.coreSeamMs` (CR-A23) is applied
to `coreSeamMs` less `Diagnostics.seam_encode_us_last_frame`, against the proof's 0.53 ms p50 per frame; the encode is
the core's work moved out of Babylon and is counted in the per-row CPU table, not against the seam. (RR-E13.)

**CR-E5. Masks are per pass row, not per layer.** The `leave` and `done` bitsets cover the group's pass rows in row
order (a cascade layer, a point face, a spot map, a cache copy, the geometry pass); R59's 32-bit layer mask is retired
with the proof's seams. The architecture's per-face cache (ADR 0711 §2) and partial completion (`STATUS_PARTIAL`) rest
on this.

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

**CR-E9. Babylon's tasks around a group are split, not reordered ad hoc.** For the depth group: Babylon's remaining
clears, its stale-layer clears and still leftovers of a redrawn cached layer, and the distance field and GI world
tasks' new place (after the group) are fixed in `frameGraph.ts` `addTasks` by one rule the architecture states, and
each Babylon shadow task has a before and an after half (task C17). The same rule shape holds for d1's inverted seam
(D23) and d3's slot boundary (D28). (RR-E10.)

**CR-E10. "No row slower" also covers GPU-bound rows.** On a row whose GPU p50 is at or above its renderer CPU p50, a
step must not raise GPU p50 by more than 0.1 ms; a row that fails ships off. (RR-E4.)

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
