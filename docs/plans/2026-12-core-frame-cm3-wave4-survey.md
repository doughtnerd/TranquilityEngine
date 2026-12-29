# CM3 wave 4 (the exit): what must be built first

Read at `8165013de`; nothing was run. Shorthand: `RC` = `native/render/crates/render-core/src`, `CO` = `src/engine/render/core`, `HF` = `tools/render-core-frame`, `TT` = `tools/render-core-timing`, `PL` = `docs/plans/2026-12-core-frame`. "Inferred" = read from code, not measured.

## 1. F12, the profile

**What is timed today**

| Figure | Written | Read by the host |
|---|---|---|
| Plan stages 0-5 (log, bounds, cull, lists, streams, casters) | `RC/frame.rs:336` `stage_end` | yes: `CO/CoreHost.ts:300`, `:937`. Only stages 3-5 surface, summed as `drawListsMs` (`CO/FrameStatsWriter.ts:44`, `:101`) |
| Plan stages 6-11 (occlusion, LOD, lights, skin, gpu, pipeline) | `RC/frame.rs:608-647` into `stage_us_more` | **no**: only the generated layout names it (`CO/abi.generated.ts:2057`) |
| `pass_us` (the cascade planner) | `RC/passes/mod.rs:749` | **no** |
| Page clock on the core frame: `syncMs`, `prepareMs` (features' `beforeFrame` + `host.frame`), `passesMs` (presenter + `execute_frame`), `cpuMs` | `CO/frame/CoreSurface.ts:852-868`, `:903-935`. `submitMs` is always 0 | yes |
| GPU time a pass, `passMs` | `PassTime` ring records (`CO/frame/frameStats.ts:9`) | yes |
| Execute: kinds' `setup`, graph compile, pipeline service, each pass's encoding, submit | **no CPU timer in Rust** (`RC/passes/mod.rs:433-578`) | no |

`coreMs` belongs to the hybrid frame (`src/engine/render/babylon/BabylonRenderer.ts:283`, `:1037`), not the core frame.

**The tools**

- `tools/nightcity-bench/run.mjs --station core` and `tools/render-core-proof/run.mjs` flip only `extraction`, `casterFeed` (and `cascades`) in one page (`samples/nightcity/scripts/bench/CoreStation.ts:1-30`). They cannot flip `renderCore.frame`, which is read once when a World's surface is made. `--cpu-profile` exists only in these two.
- **`TT/run.mjs` (F9) does run the core frame itself.** It records any numeric `frameStats` key starting with `core` (`TT/page.mjs`, `add`), and `--method loads --order core` runs the core alone in a page. Its README's "Not yet run" is stale: CM2 ran it.

**How stage (b) was measured** (`docs/plans/2026-12-render-core-stages-log.md:669` and SM3's exit entry below it)

- The tool's documented form is `node tools/render-core-proof/run.mjs --stage b --rows nightcity-High --browser msedge`. The literal command used is not in the log: not found.
- Results are in `docs/design/0827-render-core/stage-b-data/{nightcity,techdemo}-High/`.
- +0.88 and +1.33 ms are **list-building p50** differences (4.42 → 5.27; 0.80 → 2.13), not frame CPU.
- 447/441, 189/185 and 62/58 are three of Night City's four captured views, core lists against TypeScript lists, both drawn by Babylon. "The cause not looked for."

**Why the extra draws cannot be explained today**

- The draw log exists on the null device only; on a GPU build `DrawLog.last` answers undefined (`CO/DrawLog.ts`, "Memory"; exporter `native/render/crates/render-wasm/src/exports/drawlog.rs`).
- `frameStats.drawCalls` is one total per frame. On the core frame it is what the device recorded (`RC/passes/mod.rs:573-576`).
- `indirectDraws` and `gpuCulledInstances` reach `CO/Results.ts:90`, `:298` but no public key (register K48, `PL-cm3-review-findings.md:393`: a new public key is the owner's decision).
- Cluster counters are read back but never published, so `frameStats.clusters*` read 0 (K-c, `:332`; `RC/passes/kinds/clusters_late.rs:188`). The host already decodes them.

**Smallest change: TypeScript and `.mjs` only, no Rust**

1. Read `stageUsMore` and `passUs` in `CoreHost.plan()`; the fields already exist. Put all 12 stages, `passUs` and the seven kind counters in the core's part of the surface diagnostics (`CO/frame/CoreSurface.ts:1101`, `features.coreFrame`). `TT/page.mjs` already reads that object once, at the end; a profile run would read it each sampled frame (it allocates, so not in F11's rows).
2. `TT/run.mjs --profile`: one page load per arm, no A/B claim. An init script wraps WebGPU's prototypes, as `HF/core/page.mjs` and `HF/babylon/page.mjs` do (bundles included), and records by pass label:
   - per pass: draws, indirect draws, dispatches, `(indexCount, instances)`, and CPU from encoder creation to submit;
   - time in `queue.submit`;
   - time from the start of execute to the first encoder: setup + graph compile + pipeline service, as one figure.
3. The report prints the shares of `cpuMs` (sync, each plan stage, plan remainder, setup/compile, encoding per pass, submit, remainder) and a draw table per pass, core against Babylon, at fixed path frames, with unmatched draws listed.

Use **means** for shares: stage timers truncate to whole µs (`render-wasm/src/lib.rs:190`). The wrappers cost time, so absolute times come from F11 and only shares from F12.

**Rust, only if wanted**

- Publish K-c's cluster counters: `RC` only. Record, kind and constant all exist: no layout change.
- Split setup / compile / pipelines, or time each kind: needs new timers plus somewhere to put them. All 12 stage slots are taken. A `Counters` record with a new kind avoids a new field, but constants are hashed into `ABI_VERSION` too (`native/common/wire/src/abi.rs:126-145`), so it is **still a layout revision**. Not needed for the exit.

## 2. F11, the two rows

CM2's entry: `PL-log.md:936-952`. Results: `docs/design/0827-render-core/cm2-data/timing-{nightcity,techdemo}-high.txt` (copied from `test-results/render-core-timing/<sample>-High/report.txt`). Edge headed, 1920×1080, four A/B launches; order aa,ab,ba,ba,ab,aa.

- The same command works at CM3's state (read, not run): the runner sets the frame switch and the tier. No code is needed.
- **The A/A control:** two Babylon Worlds crashed 6 of 6 on the tech demo and 1 of 2 on Night City (`PL-log.md:953`). Use `--control 0` on the tech demo; without it the report lists "no A/A launch" as a problem and exits 1. That is expected.
- The project's High is not like for like: Babylon draws at scale 0.667, the core at 1 (`CoreSurface.ts`, `s.scale = 1`).

| Kind | Night City (`main.scene.json`) | Tech demo |
|---|---|---|
| Skinned | yes: 250 walkers | yes: townsfolk, vendor, fiddler |
| Crowds | **no**: `Crowd Agents` is inactive | no |
| Clusters | **no**: only `models/station/on/`, used by `station.scene.json` | no (no `clusters` in its import settings) |
| Terrain, details | no | yes (`terrain/bay.terrain.json`) |
| LOD groups | yes | yes; one impostor model (`island_tree_01`) |
| HLOD / static blocks | not found | not found |

So **neither row times clusters or crowds**; that is for the exit entry to say.

Still undrawn, by `CO/frame/cannotDraw.ts:54-109` and the scenes: particles, decals, sky, fog, local lights and their shadows' receiving, virtual shadows, many-lights, probes, reflections, post, TAA, upscaling, transparent and physical materials on both; also water, lines, UI, sprites, tilemaps, 2D lights and probe volumes on the tech demo. The rows are not whole; the report prints the list itself (`TT/drew.mjs`).

## 3. Kind by kind

`node tools/render-core-frame/run.mjs --project <fixture>` writes `report.txt`, `report.json` and `diff/`. For each station / set / camera / target it prints a status (`HF/compare.mjs:351-361`: `EQUAL WITHIN §10.2 (I)`, `WITHIN` or `ABOVE THE NOISE FLOOR`, `MISSING…`, `SIZES DIFFER`), then core vs Babylon, Babylon vs Babylon and core vs core. Shadow rows are also judged against the scene where the entry has a `reference` (shadows3d, shadowplane3d). `kinds/*.mjs` adds waits and "what drew" lines. **Rows are recorded, not gated:** exit 0 does not mean equal. `expected.mjs` knows cameras3d only; other expected differences are in the READMEs.

There is **no worker arm** in the harness. The worker is compared with the page only by `tests/e2e/render-core-w12a.spec.ts:94` (W12a).

| Kind | Fixture | Page case (spec) | Worker case |
|---|---|---|---|
| Per-object | basic3d, cameras3d | frame:88 | frame:214 |
| Instanced | instances3d | d24:87 | W12a |
| Static blocks, HLOD | static3d | d24:87, d24b:129 | W12a |
| LOD crossfade | impostor3d (mesh to card only) | d24b:157 | **none** |
| Mesh-to-mesh and HLOD crossfade | **none** (harness tiers do not fade HLOD) | **none** | **none** |
| Impostors | impostor3d | d24:87 | **none** |
| Skinned, morphed | skinned3d, skinmorph3d | **none** | **none** |
| Clusters | clusters3d, clustertangents3d, clustershadows3d | d8b:134 (`@slow`) | W12a (clusters3d) |
| Crowds | crowds3d | d8c:106 | **none** |
| Terrain, details | terrain3d | **none** | **none** |
| Graph | graph3d (no normal map: X11, register `:219`) | d6:83 | W12a |
| Plugin surface | **none** found | **none** | **none** |
| Hair, eye, skin | hairskineye3d | d18:96 | **none** |
| Glass | none: R116 moved it to CM5 (`PL-cm3.md:186`), though the exit text still names it | – | – |
| GPU-culled instances | occluded3d | **none** (o1:101 checks occlusion with occluders) | **none** |
| Shadow maps | shadows3d, shadowplane3d | c20:74, c21:80, d2:77, s0f:80 | **none** |

Also: vertexcolour3d (d3:100), lightmap3d (d5a:101, W12a; its colour rows differ until CM4 by design), straightalpha3d (fx8:92).

## 4. The smoke spec

The original smoke spec is `render-core-frame.spec.ts`: three page cases (`:78`, `:88`, `:163`) and six worker cases (`:214`, `:286`, `:333`, `:403`, `:484`, `:508`), none about a kind. The kinds' cases are the `render-core-*` specs above. Others: d21:92 (material overrides), device:129-213 (one `fixme` at `:213`), d8a:245-310 (host passes), lists:152-167 (the hybrid's lists).

**Missing for "a case a kind, page and worker":**
- page: terrain, skinned and morphed, GPU-culled instances (and clusters' shadows, plugin surface);
- worker: the same, plus crowds, impostors, hair/skin/eye.

W12a is a loop over fixture names, but its file loader reads all but `.png` as text (`:28-39`); fixtures with binary bakes need the loader of `render-core-d24.spec.ts` or `-d8c.spec.ts`.

**"Both browser projects"** = `chromium` and `chromium-slow` (regular and `@slow`; `PL-wave4.md:108`, "regular and slow"), at `playwright.config.ts:87-88`. The two `webkit` projects are on demand.

## 5. `npm test`

| Test | State |
|---|---|
| `CO/frame/staticBlockFade.test.ts:201` | 87 s alone, 163 s under load, limit 120 s (`PL-log.md:2436`). **Will trip.** |
| `src/engine/render/babylon/coreCascades.test.ts`, "allocates nothing in a steady frame…" | **fails 3 of 3 on the laptop**, a real allocation in the hybrid host; open by the owner's word (T-g, register `:312`). **Will fail the exit unless ruled on.** |
| `scene/partition/WorldPartition.test.ts:236` | T-k fixed; the case has 1,600 warm steps and up to 40 samples but no time limit of its own (default 5 s) |
| `babylon/coreMaterialRowsOracle.test.ts` | will fail once `cm3/r131-srgb` merges (K62, `:407`) |

**Why staticBlockFade is slow (inferred).** `steadyAllocations` runs 400 whole World frames a sample and samples again, up to `tries: 40`, until a sample is under 8 bytes a frame (`src/engine/tests/allocationProfile.ts`). The last sample (`:227`) moves the fade every frame. The test itself accepts boxed numbers there, up to 64 bytes a frame (`:228`), so the helper's 8-byte stop may never be met and all 40 samples run: 16,000 full frames with a 32-byte heap sampler.

**Fix without weakening:** give the helper the caller's own rate (e.g. `rate: 64`) so it stops at the first sample the assertion would accept. The assertion is unchanged and an over-rate still runs every try. Time each part before and after.

## 6. The exit entry and the merge

CM2's entry is `PL-log.md:1009-1047`: the plan's seven exit points answered one by one, human-days, "Open at the exit" (owner / next milestone / later), then the commit on `master`. CM3's exit check is `PL-cm3.md:21-23`.

Rules for the merge:
- `PL.md:41-63`: switch off changes nothing; developer switch only; warns once a missing thing; `typecheck`, `npm test`, `cargo test --workspace --locked`, `build.mjs --check`, `npm run build`, both browser projects.
- `PL-log.md:31`: merge to **local** `master` when the checks pass. `:22-25`: `master` is pushed to `origin` only when a milestone merges ("ask if unsure"); no pull request unless asked.
- `master` (`5186e57a2`) is an ancestor of the branch today, so a fast-forward is possible.

## To build in the cloud before the laptop run (hours are guesses of agent time)

| # | Item | Files | Hours |
|---|---|---|---|
| 1 | Host reads the six other stages and `passUs`; stages and counters in `features.coreFrame`, page and worker | `CO/CoreHost.ts`, `CO/frame/CoreSurface.ts`, `CO/worker/{protocol,WorkerCore,WorkerSurface}.ts`, tests | 2 |
| 2 | F12: `--profile` (wrappers, shares, draw table) | `TT/{args,run,page,report}.mjs`, new `TT/profile.mjs`, tests, README | 4 |
| 3 | K-c: publish the cluster counters (Rust, no layout change; wasm rebuilt) | `RC/passes/kinds/clusters_late.rs`, results | 1.5 |
| 4 | Page smoke cases: terrain3d, skinned3d, skinmorph3d, occluded3d | new spec(s) in `tests/e2e/` | 2 |
| 5 | Worker cases: add terrain3d, skinned3d, skinmorph3d, occluded3d, crowds3d, impostor3d, hairskineye3d | `tests/e2e/render-core-w12a.spec.ts` | 1.5 |
| 6 | One command for all fixtures: export, run, one table a kind | new `HF/all.mjs`, test | 2 |
| 7 | staticBlockFade's stop rate; a limit for WorldPartition's case | `allocationProfile.ts`, the two tests | 1 |
| 8 | Plugin-surface and mesh-to-mesh crossfade fixtures, or a ruling that unit tests suffice | `HF/fixtures/` | 3 |

**To rule on first:** glass in the exit text (R116); T-g's `coreCascades` failure; whether R131 merges before the exit (it changes most pictures); item 8.

## Laptop commands

`--profile` and `all.mjs` do not exist until items 2 and 6 are built. Set `NODE_OPTIONS=--max-old-space-size=8192` before `npm run build` (`PL-log.md:2461`). Export folders must be new or empty. Copy results out of `test-results/` before Playwright runs: it empties the folder.

```
npm ci
npm run build
npm run export -- samples/nightcity --out test-results/timing/nightcity-build
npm run export -- samples/techdemo --out test-results/timing/techdemo-build
node tools/render-core-timing/run.mjs --build test-results/timing/nightcity-build --project samples/nightcity
node tools/render-core-timing/run.mjs --build test-results/timing/techdemo-build --project samples/techdemo --control 0
node tools/render-core-timing/run.mjs --profile --build test-results/timing/nightcity-build --project samples/nightcity --out test-results/render-core-profile/nightcity
node tools/render-core-timing/run.mjs --profile --build test-results/timing/techdemo-build --project samples/techdemo --out test-results/render-core-profile/techdemo
node tools/render-core-frame/all.mjs
npm run typecheck
npm test
npx playwright test --project=chromium --project=chromium-slow tests/e2e/render-core- --trace off
npm run test:e2e
npm run test:e2e:slow
```

Without item 6, for each fixture: `npm run export -- tools/render-core-frame/fixtures/<name> --out test-results/<name>-export`, then `node tools/render-core-frame/run.mjs --project <name>` (`--warm 300` for clustertangents3d and clustershadows3d).
