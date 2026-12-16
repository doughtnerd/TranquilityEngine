# G0 spike kit: standalone WebGPU micro-benchmarks for ADRs 0781–0785

A measurement kit, not engine code. It answers the wave-0 spike questions of the render program's records that a raw
WebGPU page can answer (no Babylon, no engine), so gate G0 can correct each record's budgets from numbers measured on
the owner's machine. Nothing in `src/` is touched or imported.

## Run it (one command)

From the repository root, on the machine to measure (plugged in, other apps closed):

| OS | Command |
|---|---|
| Windows (PowerShell or cmd) | `node tools/g0-spikes/run.mjs` |
| macOS | `node tools/g0-spikes/run.mjs` |
| Linux | `node tools/g0-spikes/run.mjs` |

- It needs the repository's `node_modules` (`npm ci` once) and Chrome or Edge installed. Without either browser it
  falls back to Playwright's Chromium (`npx playwright install chromium`).
- It takes 3–5 minutes. It serves the kit with Vite, opens the browser with WebGPU flags, runs every spike, and saves
  **`spikes/g0/results/<date>-<adapter>.json`**. **Paste that file back.** The same table is printed in the terminal.
- If headless Chrome gets no hardware adapter, the runner reopens it with a window; keep that window in front until the
  run ends.
- On Windows laptops with two GPUs, set Chrome (or Edge) to "High performance" in Settings > System > Display >
  Graphics first; the report names the adapter it used.

Options: `--browser chrome|msedge|chromium`, `--headed`, `--only caps,hzb` (spike ids), `--profile full|smoke`,
`--port N` (or `G0_PORT`; default 3794), `--out DIR`, `--timeout SECONDS`, `--no-default-caps`, `--software`
(SwiftShader, for the container and CI).

**Any other browser** (Safari, Firefox): `node tools/g0-spikes/run.mjs --serve` (or `npx vite spikes/g0`), open the
printed URL, wait for "done", press **Copy report JSON** and paste it back. The page also logs the report as one
console line, `[g0-report] {json}`.

## What the runner records

- **Adapter:** vendor, architecture, description, fallback flag, every feature, every limit, WGSL language features.
- **Without flags** (`defaultFlags`): the `caps` spike in the same browser started with no flags at all, i.e. what the
  browser ships with. The main run uses `--enable-unsafe-webgpu` and `--enable-webgpu-developer-features` (which turns
  off timestamp quantisation), so its feature list can be longer than what users get.
- **Per case:** GPU ms (sum of the case's passes, from `timestamp-query`) as median, p95, min, max, mean, stdev; CPU ms
  from submit to `onSubmittedWorkDone` (the fallback timer, and the only one that sees copies outside passes); CPU
  encode ms; per-pass medians; rates (`Mrays/ms`, `Mtri/ms`, `pages/ms`, `Mvoxels/ms`); read-back counters.
- **Bounds:** warm-up 5 runs, then up to 30 timed runs or 1 s per case; at most 20 s a spike (cases past it are listed
  as skipped); the first run of every case (pipeline creation) is never a sample. Scenes are generated from fixed seeds,
  so every machine draws the same work.
- **Profiles:** `full` (the record's sizes) on a hardware adapter, `smoke` (small sizes, same code) on a software one.

## The spikes, what each answers, and how to read it

Thresholds are the records' budgets (owner's Radeon 8060S, 1440p output, upscaling Quality, so 1707 × 960 internal)
unless marked *derived*, which is this kit's arithmetic from a record's numbers. All budgets are provisional until G0;
G0 corrects them from these numbers rather than failing a feature outright.

| id | Answers | Feeds | Pass / fail |
|---|---|---|---|
| `caps` | Features and limits: `indirect-first-instance`, `timestamp-query`, `clip-distances`, `subgroups`, `texture-formats-tier1` (and a real r8unorm 3D storage-write probe), `atomic-vec2u-min-max`, `rg11b10ufloat-renderable`, `primitive-index`, `chromium-experimental-multi-draw-indirect`; `maxTextureDimension3D`, `maxBindGroups`, storage buffers per stage, and the rest | 0781 S2 and §9 table, 0782 S2, 0783 S1, 0784 S1 | `indirect-first-instance` is **required** by 0781 (D7). `clip-distances` absent: 0782 uses the discard fallback. `texture-formats-tier1` absent: 0784's merge writes through `buffer + copy` or `render slices` (S1 picks). `atomic-vec2u-min-max` exposed by default on the shipped browsers opens 0781's visibility-buffer gate. `rg11b10ufloat-renderable` absent: 0783's textures are 145 MB, not 105. `maxTextureDimension3D` ≥ 256 for 256³ clipmaps. `maxStorageBuffersInVertexStage` ≥ 4 for vertex pulling |
| `indirect` | GPU and CPU cost of one `drawIndirect` / `drawIndexedIndirect` / `dispatchWorkgroupsIndirect` against direct forms at 100–8,192 commands, an empty bin (`instanceCount` 0), the same draws replayed from a bundle, and `multiDrawIndirect` where exposed | 0781 S2: cost per indirect draw and dispatch; bins as the unit of drawing | *Derived:* 0781 §9 gives the cluster geometry pass 2.0 ms; command overhead should stay a small part of it, e.g. ≤ 2 µs a draw keeps 500 bins under 1 ms. The empty-bin row is what an unused bin costs |
| `clusterDraw` | 2 M triangles, 128 a cluster: indexed draw with vertex buffers vs unindexed pulled draw vs one instanced indirect draw of clusters (with 12 % degenerate tail slots), off screen (vertex stage only) and on screen | 0781 S2: vertex cost of unindexed pulled draws, degenerate triangles | 0781 §9: 3–4 M triangles drawn in a 2.0 ms geometry pass, so *derived* ≥ 2 Mtri/ms on screen including raster. Pulled vs indexed off screen is the vertex-pulling tax; G0 corrects §9 if it's large |
| `overshading` | The screen tiled with triangles of 32, 8, 4, 2, 1 px legs; a heavy and a trivial fragment shader each; `overshade` = fragment cost ÷ the same at 32 px | 0781 S2's "main number" (§5: how modest overshading is at several pixels of error) | No fixed threshold. It feeds §5's visibility-buffer gate: if the cluster bins' share of the render pass exceeds 1.5× an id pass plus resolve, a visibility-buffer record is written. Expect about 1 at 8 px, rising towards 4 or more at 1 px |
| `hzb` | Farthest-depth pyramid from 1080p, 1440p and 960p depth: full chain from half resolution vs the existing 512 × 256 pyramid | 0781 S2: the pyramid's size and cost | 0781 §9: pyramid, both builds a frame, 0.3 ms, so one build ≤ 0.15 ms |
| `vsm` | Marking a 1440p depth buffer into 14 clipmap levels of 128² page entries and allocating pages (cold: all new; warm: all resident); clearing and drawing 64/256/512 pages of a 4096² `depth32float` pool with page-routed instanced draws (clip distances vs discard; encoded vs a bundle replayed over GPU-written arguments); composing 256 pages by `frag_depth` | 0782 S2 | 0782 §9: mark 0.15 ms; invalidate, allocate, lists, cull 0.25 ms; raster 0.05 ms still, 0.5 ms walking (10–40 new pages), ≤ 3 ms on a cut at the tier's pages a frame (Medium 64, High 256, Ultra 512). Pages requested at 1440p must fit High's 1,024 pool (`allocationFailures` 0). D10: 0782 + 0783 + 0784 ≤ 8 ms at High or High steps down |
| `lightGrid` | Light grid (coarse 8× pass, then 32-px × 32-slice cells, 51,840 at 960p, ascending indices by workgroup scan), per-pixel sampling (one pixel of each 2 × 2, 4 samples, visible list + every N-th grid light, two reservoirs with the unlisted 20 % clamp), visible lists by 16 rounds of workgroup `atomicMin`, at 520, 1,000 and 4,000 lights | 0783 S1 | 0783 §9: light table and grid 0.3 ms, sampling 0.7 ms, visible lists 0.1 ms; meant to be flat in the light count except the grid. `overflowCells` 0 at 4,000 lights |
| `screenTrace` | The depth chain (nearest and farthest view depth, `rg32float`, 6 levels) and one shadow ray per 960p pixel marched through it, linear at 16/24/32 steps and hierarchical at 16/32, with the thickness rule (0.05 m growing to 0.25 m); blocked / clear / unknown shares | 0783 S2 | 0783 §9: depth chain 0.15 ms; screen traces 0.8 ms before M6 (`medium`: 24 steps) and 0.45 ms with M6 (12 steps) |
| `fieldWrite` | One 256³ `r8unorm` clipmap written three ways (compute storage with `texture-formats-tier1`; staging buffer + `copyBufferToTexture`; a render pass per slice), each merging the brick's instances (a mesh field sampled from a 64³ atlas, bounded by the box distance): a camera cut (all bricks), a scroll step (one slab), 40 movers (stash read plus two movers a region) | 0784 S1: which write path, and the merge costs | 0784 §10: scroll and movers 0.3 ms while walking; a cut ≤ 1.0 ms a frame for 15–20 frames. *Derived:* 4 × 256³ = 67 M voxels in 15–20 ms means ≥ 3.4–4.5 Mvoxels/ms on the cut row. The `buffer + copy` GPU time leaves out the copy; read its CPU ms |
| `fieldRays` | Four camera clipmaps (51.2 m × 2^k, Lumen's extents) of 256³, 192³ and 128³ plus a quarter-resolution coarse field each, on an analytic city: 1.64 M shadow rays at 64 and 32 steps, 205,000 radiance rays of 16 m, 65,536 of 205 m; and the shadow rays read through a brick page table (sparse's extra load) | 0784 S2 (0783 §8's budget) and S1's dense vs sparse | 0784 §3: 0783's 1.6 M shadow rays in **1.2 ms** (the low end of 1.2–2.4 ms): read `ms per 1.6M rays`. Above 2.4 ms the levers are `fieldSteps` and the coarse mip past 8 m, or a smaller field (192³: 33 MB). Sparse costs its extra load per step; dense is kept unless that load is near free |
| `post` | At 1440p output: tone-map finish with and without film grain; Panini with a bilinear vs a 9-tap Catmull-Rom read; screen-space lens flare at quarter and half resolution (threshold, ghosts and halo, two streak blurs, composite); lens flare occlusion (64 × 16 depth reads) and draw (64 flares × 6 elements). At 960p: DBuffer draw of 600 decals covering a third of the frame twice into four `rgba8unorm` targets, and its resolve (7 reads, 4 writes) | 0785 S4, and 6.10's estimate | 0785 §4: flares 0.05–0.3 ms, SSLF 0.15 ms (quarter), Panini 0.1 ms, grain "a few ALU" (the difference of the two finish rows). 6.10: DBuffer draw 0.25 ms, resolve 0.15 ms, about 0.45 ms with the material read |

## Needs engine integration (not in this kit)

Listed in every report under `needsIntegration`:
- **0781** S1 (the cluster build over meshoptimizer: a worker build, not a GPU page); S3 (pulled vertex inputs in a
  Babylon PBR material, the fourth bind group, bundles in Babylon's passes).
- **0782** S1 (Sundial in the night city); S2's Babylon half (Babylon's own buffers in Babylon's encoder; pages a frame
  at stations 1–5); S3 (receivers in PBR, SMRT in materials).
- **0783** S2's captures (leaks, false shadows in the night city); S3 (receivers, the clustered loop's cost at 520 and
  1,000 lights); S4 (visible lists vs ReSTIR against a reference).
- **0784** S0 (the Rust mesh-field build); S2's captures; S3 (the gather and its look); S4 (receivers, what §10
  removes); S5 (reflections).
- **0785** S1 (DBuffer in Babylon's frame graph); S2 (the planar view); S3 (LTC tables and cookie atlas rectangles in
  Babylon); S4's look captures.

## Caveats

- The scenes are synthetic (analytic streets and cities, generated casters and lights). They size the work like the
  records' scenes; station numbers come from the night city later.
- `smoke` numbers (software adapters, the container) are for checking the kit runs. They say nothing about a GPU.
- GPU time is the sum of a case's passes; gaps between passes and copies outside passes aren't in it.

## Files

| file | what |
|---|---|
| `index.html`, `main.ts` | the page: runs the spikes, shows the table and JSON, logs `[g0-report] {json}` |
| `lib/harness.ts` | warm-up, timed iterations, timestamps per pass, time bounds, error scopes |
| `lib/gpu.ts` | device with every feature and maximum limits, shader errors, buffers, the pass timer |
| `lib/report.ts`, `lib/stats.ts`, `lib/rng.ts` | the report shape and table, statistics, the seeded generator (pure; unit-tested) |
| `spikes/*.ts` | one module per spike, WGSL inline; `spikes/index.ts` lists them and the integration-only spikes |
| `vite.config.ts`, `vitest.config.mts`, `tsconfig.json`, `package.json` | serving (`typescriptTranspile()`, `oxc: false`), tests, typecheck (`@webgpu/types`, installed with `npm install --prefix spikes/g0`) |
| `../../tools/g0-spikes/run.mjs` | the one-command runner |
| `results/` | reports saved by the runner. `2026-12-16-container-swiftshader-smoke.json` is the container's software run, kept as a sample of the format: its numbers mean nothing about any GPU |

Checks: `npx vitest run --config spikes/g0/vitest.config.mts`;
`npm install --prefix spikes/g0 && npx tsc -p spikes/g0/tsconfig.json`.
