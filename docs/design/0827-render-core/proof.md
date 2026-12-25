# The render core's proof stage: results

**2026-12-24.** Final readings at commit `8c97e97b4`, after the review's fixes. **The owner decided the same day**
(section 7, ADR 0831): the render core goes ahead. Two readings follow from those decisions and are marked as later:
the picture re-judged under the rule the owner set, and the seam's CPU cost through the new stat (commit `084304929`).

This is the report ADR 0827 asks for before the rest of the render core is committed: three checks, each with a
pass rule, and the owner's go or no-go after them (owner item O4). The pass rules are quoted from ADR 0827 and from
`architecture.md` §8. Every number names its raw result file. The build's history is in
[the build log](../../plans/2026-12-render-core-proof-log.md).

Machine: LudumVitae (Ryzen AI Max+ 395, Radeon 8060S), Edge 159 and Tauri's WebView2, the built player, 1920×1080,
cross-origin isolated, no agent or build running during a reading of record.

## 1. Summary

| Check | Pass rule | Result | Verdict |
|---|---|---|---|
| 1. In place: the core's lists feed today's draw path | Night City High: the same picture; renderer CPU p50 at least 1.0 ms lower; the moved code at least 1.8 times faster than its TypeScript | Renderer CPU **about 1.1 ms lower** (the last five readings: 0.95 to 1.24; the final one 0.96). The moved code **2.07 to 2.44 times** by an unprofiled split; the public list-time stat, which also holds work never moved, 1.60 times. The picture: all four views pass the harness's rule as the owner set it (one failed the first rule by 21 pixels) | **CPU: between (the owner's reading: recorded as between, not a pass). The 1.8 line: met, read on the moved code. Picture: passes** |
| 2. The seam: the core draws the cascades inside Babylon's frame | The picture within noise; renderer CPU lower; `passMs` and GPU time no higher; one seam at most 0.1 ms of CPU | The same picture. CPU **2.90 ms lower** on Low, **0.32 ms lower** on High. GPU time **0.17 and 0.39 ms higher**. One seam costs **0.26 to 0.53 ms** of CPU (later reading, `coreSeamMs`) | **Picture and CPU pass; GPU time fails on High (the owner: it does not gate); one seam's CPU cost fails** |
| 3. The worker, and pacing | Frames present from a worker under Tauri at the display rate with at most one frame of added latency; a packet of 10,000 changed rows costs the page at most 0.3 ms; `crossOriginIsolated` true under Tauri | All three hold: one frame added, never two; a packet **0.15 ms** at the median (0.37 at p99); isolated, and the shared-memory path runs. Paced frames: no time in long frames, against 25 % unpaced | **Passes** |

**What the proof shows.**
- The core can sit beside Babylon, be fed from the engine's scene, and produce the lists and one pass that draw the
  same picture. The boundary (tables, a change log, a frame call, seams, packets) works as designed.
- Moving list building into the core saves about what the design's model said (1.2 ms modelled, about 1.1 measured).
- A worker presents under Tauri's web view, and pacing by GPU completion removes the long frames.

**What it does not show, and what it found against the design.**
- **A hybrid frame costs GPU time.** Each point where Babylon's commands are submitted early so the core can draw
  costs the next pass about 0.3 ms on the GPU. The cause is not known. It goes away only when the core draws the
  whole frame; until then every pass moved one at a time pays it.
- **On the tier that matters most (High), moving one pass saved little CPU**: 0.32 ms, at the noise floor, against a
  modelled 0.5 to 0.9 ms.
- **Most of the core arm's remaining cost is the adapter** that writes the core's lists into Babylon's buffers.
  Stage (b) of the design still feeds Babylon's draw path this way; the adapter goes only as the core draws the
  passes itself (stages (c) and (d)). The proof measures the hybrid, not the end state.
- **SIMD and scalar read alike on check 1's path.** The wasm is 0.62 ms of the core's 1.39 ms frame; the rest is
  that adapter. Culling, where SIMD is 5 to 11 times faster in its own bench, is not on this path (decision 17).
  This is a fact about the path, not a case for scalar: the SIMD build is the one that ships (owner, 2026-12-24).

**The owner's decisions** (section 7, ADR 0831): **go**, with passes moved into the core in contiguous groups with
few seams, and the worker and pacing brought forward. Check 1's CPU line is recorded as "between"; the 1.8 line is
read on the moved code; check 2's GPU line does not gate.

## 2. Check 1: extraction in place

Switches `Graphics.renderCore.extraction` and `casterFeed` on against off, toggled inside one page every 30 frames
along Night City's camera path; 5 page loads, 7,500 kept frames an arm. Tier High (virtual shadow maps).

**Renderer CPU p50 (`cpuMs`), core − TypeScript, the readings of record** (each the median of 5 paired loads):

| Reading | Commit | SIMD | The loads | scalar |
|---|---|---|---|---|
| first | `02fb3ad01` (the feed as first built) | **+1.88 ms: the core arm slower** | +1.81, +1.93, +1.97, +1.80, +1.88 | |
| second | `9dcef5ebd` | −0.95 | −0.73, −0.95, −1.32, −0.86, −0.95 | |
| third | `bc6a2500b` | −1.18 | −1.36, −0.73, −1.11, −1.18, −1.29 | −1.16 |
| fourth | `e342cbf87` | −0.98 | −0.91, −1.11, −0.99, −0.81, −1.10 | |
| fifth | `aec14b41e` | −1.24 | −1.24, −1.24, −1.36, −1.15, −1.26 | −1.17 |
| **final** | `8c97e97b4` | **−0.96** | −1.30, −0.82, −0.97, −0.93, −1.21 | −0.81 |

- The first reading is the feed before its per-frame uploads were cut (the log, P5d to P5g): the saving is the
  result of that work, not of the first build.
- Over the 20 loads of the last four readings: mean **−1.10 ms**, deviation about 0.19; 13 loads at or past −1.0.
- The rule's line is 1.0. **The saving is about 1.1 ms and single readings fall on both sides of the line.**
- The final reading differs from the fifth in no part that moved in both the SIMD and the scalar run, and the
  list time did not move (2.50 → 2.53 ms): it reads as spread between loads, not as a change the fixes made.
- Noise floor: an A/A run on this station reads −0.03 ms (deviation 0.18).

Final reading, the other lines:

| core − TypeScript | SIMD | scalar | Rule |
|---|---|---|---|
| List time p50 (`drawListsMs`), TypeScript / core | 4.04 / 2.53 ms: 1.60 times | 3.97 / 2.57: 1.55 times | see below |
| GPU time p50 | 13.97 / 14.00 ms | 13.95 / 13.96 | |
| Picture, four views of the path | all four pass under the rule as decided (first rule: one failed by 21 pixels) | not taken | the same picture |

Files: `proof-data/check1-final-ab-2026-12-24.json`, `check1-final-ab-scalar-2026-12-24.json`; the earlier
readings `check1-{second,third,fourth,fifth}-ab*-2026-12-24.json`. With the switch toggled every 300 frames in
place of 30 (fifth reading's commit) the saving reads 1.73 ms: each toggle makes a new host and refills every list,
which a product does not do (`check1-fifth-ab-block300-2026-12-24.json`).

**The picture.** The harness's rule is stricter than the record's: the core must differ from TypeScript no more
than TypeScript differs from itself, in mean difference and in the share of pixels over 8 levels. As first built
it compared the medians over the loads (the table's last column).

| View | Core against TypeScript | TypeScript against itself, median | its largest load | First rule (median) | Rule as decided (largest) |
|---|---|---|---|---|---|
| 0.083 | 0.817 levels, 0.72 % | 0.964, 1.11 % | 0.986, 1.26 % | pass | pass |
| 0.250 | 0.835, 1.37 % | 0.987, 2.08 % | 1.033, 2.51 % | pass | pass |
| 0.500 | 0.741, 0.58 % | 0.851, 0.62 % | 0.870, 0.76 % | pass | pass |
| 0.723 | 0.0757, 0.007 % | 0.0783, 0.006 % | 0.0831, 0.010 % | **fail**: 145 pixels against 124, of 2,073,600 | **pass** |

The record's own bound is 13 % of pixels. In the fifth reading the same view read 0.004 % against 0.013 % (pass).
The first rule compared against the baseline's median with no allowance for its spread. **The owner decided
(2026-12-24, ADR 0831)** that the change's median is read against the baseline's largest value over the loads. On
view 0.723 the baseline's five loads read 0.010, 0.006, 0.006, 0.006 and 0.006 % of pixels. The last column is the
final reading's own captures re-judged under that rule (`proof-data/check1-final-ab-whole-2026-12-24.json`, which
keeps each load's numbers); no new run was taken.

**The 1.8 line.** The rule says "the moved code". The public stat `drawListsMs` (record 0830) times the whole of
list building, and the proof moved only part of it. An unprofiled split with temporary timers
(`tools/render-core-proof/probes/stage-split.cjs`; two paired loads at the fifth reading's commit, means a frame;
the list time has not changed since):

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
- The design's fail line is 1.3 times; between 1.3 and 1.8 "the owner decides".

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
| Renderer CPU p50 | **−2.90 ms** (deviation 0.15) | **−0.32 ms** (deviation 0.37) | lower, past the ±0.25 noise floor |
| of it: sync / prepare / passes | −0.98 / +1.09 / −3.19 | +0.33 / +1.11 / −1.80 | |
| Draw calls | 1739 → 1371 | 612 → 461 | |
| The shadow passes' `passMs` | +0.127 | +0.026 | no higher (+0.1) |
| All passes' `passMs` | +0.135 | +0.447 | no higher (+0.1) |
| GPU time p50 | **+0.168** | **+0.387** | no higher (+0.1) |
| One seam's CPU cost (later reading, below) | **0.27 to 0.53 ms** | **0.26 to 0.52 ms** | at most 0.1 ms: fails |

Files: `proof-data/check2-low-final-2026-12-24.json`, `check2-high-final-2026-12-24.json`. The reading before the
review's fixes agrees: CPU −2.97 and −0.26 ms, GPU +0.18 and +0.21 (`check2-*-fourth-2026-12-24.json`).

- **What each side drew:** the core draws the instanced casters (thin batches, opaque and cutout) into every
  cascade; Babylon draws the rest (plain meshes, crowds, static blocks, clusters, blended casters, the batches the
  core does not hold). For a batch both could draw, the counts were compared instance for instance and agree.
- **The GPU time** is the hand-over. Skipping the early submit was built and measured (ruling R57): the cost moves
  to the core's own pass. Of the two seams, the second is skipped when the core has no moving caster to draw.
- **The seam's CPU cost** was not a public frame stat when the final reading was taken. The owner said yes to one
  (`Graphics.frameStats.coreSeamMs`, ADR 0831), and a later reading used it: see below.
- **High's CPU saving is thin.** The passes give back 1.80 ms and preparing the core's frame costs 1.11 ms of it.

**The seam's CPU cost, a later reading** (commit `084304929`, 2026-12-24 night, quiet, 5 loads each, the same
station). `coreSeamMs` is the page thread's time in a frame's seams: the decision, ending Babylon's open GPU work,
the core's encode and submit, and handing the frame back.

| | Low | High | Rule |
|---|---|---|---|
| `coreSeamMs` per frame, p50 / p99 | 0.530 / 0.780 ms | 0.515 / 0.805 ms | |
| One seam | 0.27 to 0.53 ms | 0.26 to 0.52 ms | at most 0.1 ms: **fails** |
| Renderer CPU p50, on − off | −2.53 ms (deviation 0.20) | −0.43 ms (deviation 0.16) | lower: passes |
| GPU time p50, on − off | −0.011 (deviation 0.14) | +0.325 (deviation 0.13) | no higher (+0.1) |
| Picture (rule as decided) | pass | pass | |

Every frame of the "on" side ran a seam (2,000 of 2,000). The public stats do not say whether a frame ran one seam
or two, so one seam is between half the frame's figure and all of it. The design's fail rule for this line (over
0.3 ms: passes must move in groups) lies inside that range; the owner's decision already moves passes in groups.
The renderer CPU figures above include this cost. **Low's GPU line moved between readings** (+0.17, then −0.01):
it is at the noise. High's is over in every reading (+0.21, +0.39, +0.33).
Files: `proof-data/check2-low-seamstat-2026-12-24.json`, `check2-high-seamstat-2026-12-24.json`.

**All three switches together** (what a product would run), against all off:

| | Low | High |
|---|---|---|
| Renderer CPU p50 | −1.66 ms (deviation 0.38) | −0.23 ms (deviation 0.18; inside the noise floor) |
| GPU time p50 | +0.251 | +0.352 |
| Draw calls | 1738 → 1531 | 612 → 493 |
| Picture | pass | pass |

Files: `proof-data/check2-low-all-final-2026-12-24.json`, `check2-high-all-final-2026-12-24.json`. On High the
three together save no more than `cascades` alone: with cascaded shadows the caster table that carries check 1 does
not exist, and about a quarter of frames leave one cascade to Babylon because its decision changed late in the
frame.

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
  an ordinary frame; all fixed, each with a test that failed first (P5h, P7h). Not reviewed: the Rust side, device
  loss, clusters and statics.
- **Open in the proof's code:** the core has no call that releases a texture import slot (a freed slot keeps its
  handle until the id is used again); the `casterFeed` switch does nothing without `extraction`.
- **A defect in the engine as it is today**, outside the proof: the cascaded shadow fit reads a box of the instanced
  casters that is refreshed only when their buffer grows. Needs a ticket.
- **The browser suite on the final tree** (switches off, the default): 263 pass, 46 fail, against 254 and 56 before
  the proof. Two tests failed that passed before: one passes alone (load); the other (`cameras.spec.ts:52`) fails
  on `master` too, three of three.
- **Not tested on a real device:** the per-cascade mask of R59 and a failed second seam (the null device and the
  feed's tests cover them).

## 7. The owner's decisions (2026-12-24)

Put to the owner with a recommendation each; the answer to all seven: "I agree with your recommendations". Recorded
in [ADR 0831](../../decisions/0831-the-render-core-goes-ahead-after-its-proof-with-passes-moved-in-groups-and-the-worker-brought-forward.md).

| | Question | Decided |
|---|---|---|
| 1 | Check 1's CPU line: about 1.1 ms against a rule of 1.0, single readings from 0.95 to 1.24 | Recorded as **between** (the design's word for a result the owner decides), not as a pass |
| 2 | Which reading the 1.8 line takes: the moved code (2.07 to 2.44 times) or the whole list-time stat (1.60) | **The moved code**, as the rule is worded: met |
| 3 | The picture rule's allowance | The change's median against **the baseline's largest value over the loads**. Built; the final reading passes on all four views |
| 4 | Whether check 2's GPU line gates | **It does not gate.** It shapes the plan (item 7) |
| 5 | A public frame stat for the seam's cost | **Yes**, a developer stat like `drawListsMs`: `coreSeamMs`. Built; one seam reads 0.26 to 0.53 ms and fails its line |
| 6 | The pacing gate's numbers (item O3) | Under GPU load, at most **1 %** of time in frames over twice the median interval, and p99 within **5 %** of the median |
| 7 | Go or no-go (item O4) | **Go.** Passes move into the core in contiguous groups with as few seams as possible (stage (c) is replanned), and the worker and pacing come forward |

**What follows.** The design's stage (c), its worker section, the stage table and the task table are revised to
that order before the next stage is planned. Milestones 2 to 5 of the proof are merged to `master` on these
readings, with every switch off by default.
