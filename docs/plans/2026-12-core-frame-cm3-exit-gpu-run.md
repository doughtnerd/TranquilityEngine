# CM3's exit: the laptop's runs

Everything wave 3 and wave 4 built was written in a cloud container with no GPU: every kernel, shader path,
picture, spec and tool below is unseen and unrun. This list replaces
[the run before R131](2026-12-core-frame-cm3-wave3-gpu-run.md), which was never taken. There are two runs.

- **Run 1, correctness,** at the commit titled **"CM3 wave 4: the laptop's run list (run 1)"** on
  `claude/quirky-bell-s3hug7`: sections 1 to 4. Before R131 (the exact sRGB curve) changes most pictures, so a
  difference found here has one cause. What it finds goes to a fix round.
- **Run 2, the exit,** at the merge titled **"Merge cm3/r131-srgb (R131): the core decodes colours by the sRGB
  curve"** or later (run 1's fixes K72 and K77 are in it, unseen on a GPU yet: read `terrain3d` first. To see them
  without R131's change of colours, take `terrain3d` at `19276f247`): section 1 again (R131's
  no-reference entries are read from it), then sections 5 and 6.

The register is [the review findings](2026-12-core-frame-cm3-review-findings.md); each fixture's README says
what its report must show.

## Set-up, once a run

```sh
npm ci
set NODE_OPTIONS=--max-old-space-size=8192
npm run build
```

(`$env:NODE_OPTIONS = "--max-old-space-size=8192"` in PowerShell.) The committed wasm is the merged source's
(`node native/render/build.mjs --check` says so); no Rust is needed. `test-results/` is emptied by Playwright:
copy sections 1 and 5's folders out before section 3 or 6.

## 1. Kind by kind: one command

```sh
node tools/render-core-frame/all.mjs
```

It exports and runs all 22 fixtures (`--warm 300` for the two cluster fixtures that need it, the second runs
of `skinned3d` and `terrain3d`), keeps going after a failure, and ends with one table: a row a fixture, run
and target with the comparison's status words, then **the core's counters a station**, the reports' PROBLEM
lines, and the command to repeat any run that left no report. It refuses an `--out` folder that is not empty
(default `test-results/render-core-frame-all`). It has never run: if it fails at once, the two lines it wraps
still work a fixture (`npm run export -- tools/render-core-frame/fixtures/<name> --out test-results/<name>-export`,
then `node tools/render-core-frame/run.mjs --project <name>`).

Wanted back: the whole console output, and the `report.txt` of every row that is not `EQUAL WITHIN` or
`WITHIN THE NOISE FLOOR`, with its `diff/` folder.

What the counters line must show, on the core's arm (0 where the fixture has none of the kind):

| Fixture | Counter above 0 | It is the first sight of |
|---|---|---|
| `occluded3d` (tier `Occluded`) | `gpuCulledInstances`, `indirectDraws` | the instance cull's kernels, the region binding (F25, F25b, F25c) |
| `skinned3d`, `skinmorph3d` | `skinnedVertices` | the skin kernel, posed bounds, morphs then joints |
| `terrain3d` | `terrainPatches`, `terrainTiles` | the terrain, its matrix, the details and their wind |
| `clustershadows3d` | `clusterShadowInstances`, `clusterShadowLayers` in a frame that draws a layer (0 once every layer is kept: its README) | the three shadow kernels, the kept layers (K64) |
| `clusters3d`, `clustertangents3d` | `indirectDraws` | the clusters after the vertex seam |
| every fixture | `meshesHeld`, `texturesLive` | what the core holds (K63) |

A wait that ends at its bound prints a PROBLEM line naming the counter: that is a finding, not a tool fault.

New fixtures (R157): `plugin3d` must match Babylon as `graph3d` does, with rippled shadows and no magenta.
`lodfade3d`: the model between its two mesh levels equal on both arms; the fading cell **differs by design**
(Babylon draws the cell whole under its proxy, the core draws exact complements: R154): ground showing through
the core's cell is a fault. `impostor3d`'s `@fade0.375` station: its README says what it holds since K68's fix.

## 2. The smoke specs: a case a kind, page and worker

```sh
npx playwright test --project=chromium tests/e2e/render-core-x4-kinds.spec.ts tests/e2e/render-core-w12a.spec.ts tests/e2e/render-core-d8c.spec.ts tests/e2e/render-core-o1.spec.ts tests/e2e/render-core-device.spec.ts --trace off
npx playwright test --project=chromium-slow tests/e2e/render-core-x4-clustershadows.spec.ts tests/e2e/render-core-d8b.spec.ts --trace off
```

`render-core-x4-kinds` (4 cases: terrain, skinned, morphed, GPU-culled instances) and 7 of W12a's 12 cases
are new and were written without a browser: a failure in one may be the spec's own (its thresholds are
guesses: area ratio 0.75 to 1.33, overlap above 0.7, under 0.5 % of pixels differing in the worker). Wanted
back: the output whole. It must print four `[render-core-x4] <fixture>:` lines, twelve `[render-core-w12a]
<fixture>: worker against page: …` lines with equal draw calls and triangles, then `[render-core-x4]
clustershadows3d page:` and `worker:`. It must not print: `this World's core frame draws on the page
instead`, `a new worker takes its place`, `still has not taken a mesh, a texture, a cluster page or a
buffer`, `the worker still does not draw them`, `records did not reach`, `the device refused`, `has no memory
to take a cluster mesh's bytes`, or `the core frame does not draw … yet` where the page path does not print
it too.

## 3. Unit tests that only a real machine settles

```sh
npx vitest run src/engine/render/babylon/coreBatchFeed src/engine/render/babylon/coreCascades src/engine/render/babylon/coreCasterFeed src/engine/render/babylon/meshesSteadyFrame src/engine/render/babylon/viewVisibilitySteadyFrame src/engine/render/babylon/coreRowsSteadyFrame src/engine/scene/partition/recycle.test.ts src/plugins/crowds/runtime/sim.test.ts
```

Register T-g and T-p: sampled allocation tests that fail in the container. Wanted back: which fail here.

## 4. By eye, in the editor on the core's frame

**Recorded for the owner, who is not at the machine (2026-12-31).** `node tools/render-core-frame/record.mjs --build <the fixture's
export> --view NAME` plays a view, writes a short video and pictures of it to `test-results/recordings/`, and says what to look
for; `--help` lists the views (`views.mjs`). They cover K68, K60, K57, K64, K65 and K38 in the exported player, and K114's flicker.
`--frame babylon` records the same on Babylon's frame. `--watch 3` plays the view three
times for someone at the screen, with a line that says what to look for, and keeps nothing. Not covered: K57's refused page, K30 (no fixture has a hashed cutout on a
moving mesh), K52 (a time), and the editor's own checks.

- K68: with the game paused (or `Time.timeScale = 0`) and the camera flown across a model's LOD switch
  distance, the crossfade finishes in its usual time; at `timeScale = 2` it takes the same time.
- K60: the first frame of a fade (a model's level, a static cell with its HLOD proxy, on a tier that fades)
  shows both sides: nothing pops at either end, no hole mid-fade, in the picture or in the shadow.
- K57: a cluster mesh's first appearance shows no hole (it draws as its plain mesh for the frames its
  pipelines take, then by clusters: a change of detail, never a gap), also one enabled after being hidden,
  and its shadow with it; a page refused and sent again fills.
- K64: cluster shadows stay whole while the camera stands still and after a caster moves and stops.
- K65: no smear of motion blur or TAA on a skinned character the frame it is spawned where another was freed.
- K30: a hashed cutout on a skinned or wind-bent mesh does not swim.
- K38: a terrain's shadow at a distance against the ground it falls on.
- K52: the cost of grass that casts (the second `terrain3d` run's frame time against the first's).
- FX26, FX27, FX30's editor checks, still owed from wave 2.

## 5. Run 2 only: the timed rows (F11) and the profile (F12)

```sh
npm run export -- samples/nightcity --out test-results/timing/nightcity-build
npm run export -- samples/techdemo --out test-results/timing/techdemo-build
node tools/render-core-timing/run.mjs --build test-results/timing/nightcity-build --project samples/nightcity
node tools/render-core-timing/run.mjs --build test-results/timing/techdemo-build --project samples/techdemo --control 0
node tools/render-core-timing/run.mjs --profile --build test-results/timing/nightcity-build --project samples/nightcity
node tools/render-core-timing/run.mjs --profile --build test-results/timing/techdemo-build --project samples/techdemo
```

The first two are CM2's rows again (Edge headed, 1920×1080; the tech demo without the A/A control, which
crashed there at CM2: its report then lists "no A/A launch" and exits 1, as expected). Wanted back:
`test-results/render-core-timing/<sample>-High/report.txt`. The rows are recorded, not gated, and not whole
(the report lists what the core does not draw yet); neither sample uses clusters or crowds.

`--profile` has never run. Its `report.txt` (`test-results/render-core-profile/<sample>-High/`) starts
`# Render core profile (F12): <sample>, High. Only the shares and the draws are this tool's` and ends
`Problems: none.` or lists them. It refuses to print what it did not measure: a problem line naming a wrapper
that saw nothing, a pass label with no group, or an absent diagnostics field is the answer to send back.

## 6. Run 2 only: the exit's suites

```sh
npm run typecheck
npm test
npx playwright test --project=chromium --project=chromium-slow tests/e2e/render-core- --trace off
```

`npm test`: known before it runs, `babylon/coreCascades.test.ts` "allocates nothing in a steady frame…"
failed three of three here on 2026-12-28 (a real allocation in the mixed mode's host, which goes at CM4; the
owner's to open). Wanted back: every other failure by name.

## 7. Two readings for CM4, when the laptop is next there

- **The adapter's limits** (R160): open `chrome://gpu` or `edge://gpu`, or run in a page's console
  `(await navigator.gpu.requestAdapter()).limits`: wanted back `maxSampledTexturesPerShaderStage`,
  `maxSamplersPerShaderStage`, `maxStorageBuffersPerShaderStage`, `maxStorageTexturesPerShaderStage`, and `features`.
  **Taken 2026-12-31** (Edge 159, AMD RDNA 3, Windows): 48 sampled textures, 16 samplers, 16 storage buffers, 8 storage textures a stage;
  `texture-formats-tier1` and `tier2`, `float32-filterable`, `timestamp-query`, `clip-distances`, `subgroups`. Everything CM4 asks for is there.
- **K78, done 2026-12-31** (the log): not the clusters' detail. The brief was: `clusters3d` on a copy of its export whose High tier has `clusterPixelError` 0.25, Babylon's arm alone. If the
  ridge's dark area shrinks, the virtual maps' casters are cut too coarsely for the page they are drawn into.
- **CM4's fixtures on Babylon alone, first:** each of the 15 that H8 wrote, `--arms babylon`, to see that a picture shows
  what its README says before the core is judged by it. Export each as its README says; extra runs `sky3d --tier harness`
  and `gi3d --tier GIGather`.
- **Decals on the core** (D15a with S3, after an update and `npm run build`):
  `npm run export -- tools/render-core-frame/fixtures/decals3d --out test-results/decals3d-export`, then
  `node tools/render-core-frame/run.mjs --project decals3d`. Wanted: `scene_colour`, `finish` and `canvas` within
  tolerance, no device error. The normal, reflectivity and albedo compared are the unpatched ones until a pass reads
  the patched (D11c), so differences under the decals there are expected.
- **S3's own risk is the bind group on a real device** (20 bindings, 11 textures): any earlier fixture run again (`basic3d`,
  `shadows3d`) must give the picture it gave at `8bfeda5fb`, with no device error in the report.
- **The environment on the core** (D13a): `environment3d`, `environmentexr3d` and `nolights3d` as above, and any fixture with lit
  materials again, whose ambient light and reflections are there now. Wanted: the map turned by 0° and 90° alike on both arms;
  the studio room's light alike in a World with no map; a load's first picture already lit by its map; no device error.
  By eye in the editor: a lossless-WebP `.env` beside the same map as PNG.
- **Local shadow maps' own depth** (D9s, before the lights are joined too): the harness on `localshadows3d`, then `shadows3d`
  with `--sets shadows` and plain, and `shadowplane3d`. Wanted: every `shadow.spot/*` and `shadow.point/Bulb/face0..5` row
  "equal to the scene".
- **Lightmaps** (LM): `lightmap3d` now, `lightmapdir3d` once D9a is in (its green lamp is a local light). Wanted: within
  tolerance, no console line about lightmaps, no seam at a chart's edge by eye.
