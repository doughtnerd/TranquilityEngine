# The render core's proof stage: results

**Draft, 2026-12-25.** The numbers are the readings of record at commit `aec14b41e`. Two fix tasks from the
review are still in work (P5h, P7h); the final readings are taken after they merge, and this page is then updated.

This is the report ADR 0827 asks for before the rest of the render core is committed: three checks, each with a
pass rule, and the owner's go or no-go after them (owner item O4). The pass rules are quoted from ADR 0827 and from
`architecture.md` §8. Every number names its raw result file. The build's history is in
[the build log](../../plans/2026-12-render-core-proof-log.md).

Machine: LudumVitae (Ryzen AI Max+ 395, Radeon 8060S), Edge 159 and Tauri's WebView2, the built player, 1920×1080,
cross-origin isolated, no agent or build running during a reading of record.

## 1. Summary

| Check | Pass rule | Result | Verdict |
|---|---|---|---|
| 1. In place: the core's lists feed today's draw path | Night City High: the same picture; renderer CPU p50 at least 1.0 ms lower; the moved code at least 1.8 times faster than its TypeScript | The same picture. **1.24 ms lower** (every load 1.15 to 1.36). The moved code **2.07 to 2.44 times** by an unprofiled split; the public list-time stat, which also holds work never moved, 1.61 times | **Passes on picture and CPU. The 1.8 line passes on the moved code and not on the whole stat: the owner's reading** |
| 2. The seam: the core draws the cascades inside Babylon's frame | The picture within noise; renderer CPU lower; `passMs` and GPU time no higher; one seam at most 0.1 ms of CPU | The same picture. CPU **2.97 ms lower** on Low, **0.26 ms lower** on High. GPU time **0.18 and 0.21 ms higher**. The seam's own CPU cost not measurable without a new public stat | **Picture and CPU pass; GPU time fails; one line unmeasured** |
| 3. The worker, and pacing | Frames present from a worker under Tauri at the display rate with at most one frame of added latency; a packet of 10,000 changed rows costs the page at most 0.3 ms; `crossOriginIsolated` true under Tauri | All three hold: one frame added, never two; a packet **0.15 ms** at the median (0.37 at p99); isolated, and the shared-memory path runs. Paced frames: no time in long frames, against 25 % unpaced | **Passes** |

**What the proof shows.**
- The core can sit beside Babylon, be fed from the engine's scene, and produce the lists and one pass that draw the
  same picture. The boundary (tables, a change log, a frame call, seams, packets) works as designed.
- Moving list building into the core saves about what the design's model said (1.2 ms modelled, 1.24 measured).
- A worker presents under Tauri's web view, and pacing by GPU completion removes the long frames.

**What it does not show, and what it found against the design.**
- **SIMD did not matter on check 1's path.** The scalar build reads the same (1.17 against 1.24 ms). The wasm is
  0.62 ms of the core's 1.39 ms frame; the rest is JavaScript writing the core's results into Babylon's buffers.
  Culling, where SIMD is 5 to 11 times faster in its own bench, is not on this path (decision 17).
- **A hybrid frame costs GPU time.** Each point where Babylon's commands are submitted early so the core can draw
  costs the next pass about 0.3 ms on the GPU. The cause is not known. It goes away only when the core draws the
  whole frame; until then every pass moved one at a time pays it.
- **On the tier that matters most (High), moving one pass saved little CPU**: 0.26 ms, at the noise floor, against a
  modelled 0.5 to 0.9 ms.
- **Most of the core arm's remaining cost is the adapter** that writes the core's lists into Babylon's buffers.
  Stage (b) of the design still feeds Babylon's draw path this way; the adapter goes only as the core draws the
  passes itself (stages (c) and (d)). The proof measures the hybrid, not the end state.

**Decisions for the owner** (section 7): which reading the 1.8 line takes; whether the GPU line of check 2 gates;
a frame stat for the seam's cost; the pacing gate's numbers; go or no-go.

## 2. Check 1: extraction in place

Switches `Graphics.renderCore.extraction` and `casterFeed` on against off, toggled inside one page every 30 frames
along Night City's camera path; 5 page loads, 7,500 kept frames an arm. Tier High (virtual shadow maps).

| core − TypeScript | SIMD | scalar | SIMD, toggled every 300 frames | Rule |
|---|---|---|---|---|
| Renderer CPU p50 (`cpuMs`), median of loads | **−1.24 ms** | **−1.17 ms** | −1.73 ms | at least 1.0 lower |
| The loads | −1.24, −1.24, −1.36, −1.15, −1.26 | −1.25, −1.02, −1.23, −1.17, −1.16 | −1.56 to −1.79 | |
| List time p50 (`drawListsMs`), TypeScript / core | 4.03 / 2.50 ms: 1.61 times | 4.03 / 2.52: 1.60 times | 4.18 / 2.49: 1.68 times | see below |
| GPU time p50 | 13.99 / 13.91 ms | 14.13 / 14.13 | 13.88 / 13.55 | |
| Picture, four views of the path | pass | not taken | not taken | the same picture |

Files: `proof-data/check1-fifth-ab-2026-12-25.json`, `check1-fifth-ab-scalar-2026-12-25.json`,
`check1-fifth-ab-block300-2026-12-25.json`. Noise floor: an A/A run reads −0.03 ms (sd 0.18) on this station
(the log, "the noise floor").

**The picture.** Mean difference in levels, core against TypeScript: 0.82, 0.84, 0.73, 0.07 at the four views;
TypeScript against itself: 0.97, 0.99, 0.87, 0.07. The core differs from TypeScript less than TypeScript differs
from itself.

**The 1.8 line.** The rule says "the moved code". The public stat `drawListsMs` (record 0830) times the whole of
list building, and the proof moved only part of it. An unprofiled split with temporary timers
(`tools/render-core-proof/probes/stage-split.cjs`; two paired loads, means a frame):

| ms a frame | TypeScript arm | Core arm |
|---|---|---|
| Lists | 2.71 | 2.11, of it the core's frame 1.39 |
| The virtual shadow maps' caster table | 2.05 | 0.56 |
| Both | 4.76 | 2.66 |

- The whole stat by these means: 1.79 times.
- The moved code: lists 1.99 against 1.39 (1.43 times), the caster table 2.05 against 0.56 (3.7 times); together
  **2.07 to 2.44 times**, by how much of the caster table's 0.56 is casters the core does not cover (0 to 0.5 ms).
- One assumption: the 0.72 ms of list work that was not moved costs the same in both arms.
- The core's 1.39 ms: `plan` (wasm) 0.62, writing the lists into Babylon's buffers 0.58, the scene's rows 0.19.

**What the station adds.** Each toggle makes a new host and refills every list, which a product does not do. With a
toggle every 300 frames the saving reads 1.73 ms. The 1.24 is the conservative figure.

**Caveats.**
- Crossfades run on the real-time clock, so the faster arm draws about 0.15 more instances a frame.
- A host's first frame costs 21 to 31 ms (16,032 rows written once). It is a load-time cost, outside the medians.
- The engine's profiler misleads on this path; the split above uses unprofiled timers.

## 3. Check 2: the seam

Switch `cascades` on against off, the same station. Measured where cascades are drawn (ruling R32): Night City Low,
and Night City High with `shadows=cascades`. 5 loads each. On − off, medians:

| | Low | High | Rule |
|---|---|---|---|
| Picture | pass | pass | within noise |
| Renderer CPU p50 | **−2.97 ms** (sd 0.24) | **−0.26 ms** (sd 0.26) | lower, past the ±0.25 noise floor |
| of it: sync / prepare / passes | −0.94 / +1.11 / −3.18 | +0.43 / +1.15 / −1.81 | |
| Draw calls | 1738 → 1370 | 613 → 460 | |
| The shadow passes' `passMs` | +0.121 | +0.024 | no higher (+0.1) |
| All passes' `passMs` | +0.180 | +0.258 | no higher (+0.1) |
| GPU time p50 | **+0.178** | **+0.210** | no higher (+0.1) |
| One seam's CPU cost | not measurable | not measurable | at most 0.1 ms |

Files: `proof-data/check2-low-fourth-2026-12-25.json`, `check2-high-fourth-2026-12-25.json`.

- **What each side drew:** the core draws the instanced casters (thin batches, opaque and cutout) into every
  cascade; Babylon draws the rest (plain meshes, crowds, static blocks, clusters, blended casters, the batches the
  core does not hold). For a batch both could draw, the counts were compared instance for instance and agree.
- **The GPU time** is the hand-over. Skipping the early submit was built and measured (ruling R57): the cost moves
  to the core's own pass. Of the two seams, the second is skipped when the core has no moving caster to draw.
- **The seam's CPU cost** is inside the core (`PlanSummary.pass_us`) and is not a public frame stat; the harness
  cannot read it without one. The design's fail rule (over 0.3 ms: move passes in groups) cannot be judged either.
- **High's CPU saving is thin.** The passes give back 1.81 ms and preparing the core's frame costs 1.15 ms of it.

**All three switches together** (what a product would run), against all off:

| | Low | High |
|---|---|---|
| Renderer CPU p50 | −1.33 ms (sd 0.28) | −0.26 ms (sd 0.17) |
| GPU time p50 | +0.140 | +0.427 |
| Draw calls | 1738 → 1530 | 612 → 494 |
| Picture | pass | pass |

Files: `proof-data/check2-low-all-second-2026-12-25.json`, `check2-high-all-second-2026-12-25.json`. On High the
three together save no more than `cascades` alone: with cascaded shadows the caster table that carries check 1 does
not exist, and 27 % of frames leave one cascade to Babylon because its decision changed late in the frame.

## 4. Check 3: the worker, and pacing

A standalone page (`spikes/render-core/worker/`) under Tauri's WebView2 and in Edge: the core in a worker on an
`OffscreenCanvas`, fed by packets and by shared memory.

| Rule | Result |
|---|---|
| Frames present from the worker at the display rate, at most one frame of added latency | The stamp drawn is 18.4 to 18.9 ms old at the median (max 22.0; the refresh is 20.0 ms), none drawn twice, none skipped, in five runs: one frame, never two |
| A packet of 10,000 changed rows costs the page at most 0.3 ms | p50 **0.150 ms** (Tauri), 0.140 (Edge); p99 0.370 and 0.390; max 0.560 and 0.525. Met at the median, not at p99 |
| `crossOriginIsolated` true under Tauri | true, with the proof's headers; the shared-memory consumer runs |

**Pacing** (the worker waits on GPU completion, two frames in flight, under a GPU load of 1.5 refresh periods;
about 4,200 frames a mode; frame intervals in ms):

| Host | Mode | p50 | p99 | p99.9 | max | Time in frames over twice the median |
|---|---|---|---|---|---|---|
| Tauri | unpaced | 20.49 | 80.11 | 101.19 | 139.55 | 24.75 % |
| Tauri | paced | 39.99 | 40.11 | 40.36 | 79.97 | 0.00 % |
| Edge | unpaced | 20.46 | 80.24 | 100.24 | 120.94 | 28.64 % |
| Edge | paced | 39.99 | 40.11 | 40.28 | 40.38 | 0.00 % |

Both modes deliver the same 31 frames a second; paced delivers them evenly. Files:
`spikes/render-core/worker/results/` (sessions `tauri-2026-12-24T10-11-49` and the `msedge` one after it; the
packet rows in the log, "The packet … idle").

**Not judged:** tearing and how the two modes look (nobody watched); when a frame reached the glass (a worker's
WebGPU canvas gives no presentation feedback); shared memory with the presenting module (the comparison's module
has no wgpu). At 100,000 changed rows a packet costs 0.67 ms.

## 5. The design's stop rules

| Rule | Reading | |
|---|---|---|
| Culling in place at least 1.3 times TypeScript's | SIMD 5.5 to 11.2 times; scalar 1.8 to 3.4 (one cell at 1.29) | met |
| A row's write at most 1.5 times an in-place write | after the write-window change (R55): 0.78 to 0.87 at 10,000 rows; two cells over at 100,000 rows (2.41, 2.04) | met at the proof's sizes |

## 6. What the build found

- **Rulings R34 to R59** (`rulings.md`) record where the design changed. The ones that bear on the rest: the write
  window (R55); no cull on a frame whose lists feed Babylon (decision 17); the host kept idle while switches are
  off (R56); a flush-free seam declined (R57); the fallback by cascade (R59).
- **Five layout revisions**, all additions (`proof-layouts.md`).
- **The core's module:** 335 KB (the tripwire is recorded at each merge; no platform limit applies).
- **An independent review** of where the pieces meet found seven defects, none of which loses a shadow or a batch on
  an ordinary frame; being fixed (P5h, P7h). Not reviewed: the Rust side, device loss, clusters and statics.
- **A defect in the engine as it is today**, outside the proof: the cascaded shadow fit reads a box of the instanced
  casters that is refreshed only when their buffer grows. Needs a ticket.
- **Not tested on a real device:** the per-cascade mask of R59 (the null device covers it). **Not run:** the
  browser suite since milestone 1 (it runs at each milestone's end).

## 7. Decisions for the owner

1. **Which reading the 1.8 line takes.** The rule's words are "the moved code" (2.07 to 2.44 times: passes). The
   stat the harness reports is the whole of list building (1.61 times: does not). The design's own fail line is 1.3
   times; between the two "the owner decides".
2. **Whether check 2's GPU line gates.** It fails by 0.08 to 0.11 ms, and the cause is the hybrid's hand-over, which
   every pass moved before the core owns the frame will pay. The design's stage (c) moves passes one at a time.
3. **A frame stat for the seam's cost** (`coreSeamMs`, public API): yes or no. Without it one line of check 2 stays
   unmeasured.
4. **The pacing gate's numbers** (item O3), from section 4.
5. **Go or no-go** (item O4), and if go, whether stage (c) keeps its order: the proof says the saving is in owning
   whole passes and the adapter's work, and that each seam costs GPU time.
