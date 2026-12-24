# Render core, proof stage: the build log

The coordinator's log for [the plan](2026-12-render-core-proof.md): each wave's merges, review findings and their
fixes, what the wave cost, every measurement with its raw file, and every gate raised with the reason.

## Planning (2026-12-23)

- The plan and the tree were written, then reviewed by a fresh agent: 23 findings (4 blocking, 12 major, 7 minor),
  all answered in the plan's section 13. Six were spot-checked against the repository and held.
- The design was corrected in four places: ruling R32 (the seam check is measured where cascades are drawn), ruling
  R33 (seven points from the plan and its review), the wgpu pin (api §7.3), and the proof's file layout (api §8).
- The owner pushed the wgpu v31 backport to the fork and pinned it (owner item O1).
- Nothing was built or measured. No typecheck, test or e2e run was made for this plan.

## Owner decisions

Quoted where a brief must state them as requirements.

- **2026-12-23, the wgpu pin:** "push the v31 backport branch to my fork and pin it". Done: `doughtnerd/wgpu`,
  `572386141d498821ceefde9d134a6e3cc5ba49a7`.
- **2026-12-23, O2 and O5:** asked whether to write record 0829 for the developer switch on `Graphics` and to merge
  each milestone to master as it passes its checks, the owner answered "Both items are fine. Start building".
  So: ADR 0829 is accepted; **each milestone is merged to master when its exit check and the milestone checks pass**
  (a standing instruction: no further ask for PM1 to PM5). Pushing was not asked for and is not covered.

## Gates

| Gate | Kind | Value |
|---|---|---|
| Check 1: renderer CPU saved, moved code's speed-up | the record's pass rule (ADR 0827) | 1.0 ms; 1.8 times |
| P3's write time | the design's stop rule | at most 1.5 times the spike's in-place write |
| P4a's speed-up in place | the design's stop rule | at least 1.3 times |
| Check 2: one seam | the record's pass rule | at most 0.1 ms; passMs and GPU time no higher |
| Check 3: a packet's cost to the page, added latency | the record's pass rule | at most 0.3 ms; at most one frame |
| The core's wasm size | a project tripwire, not a platform limit | recorded at each wave merge; raised with a reason |

## Wave 0
