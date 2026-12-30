# CM3 wave 4 (the exit): the briefs

Wave 4 is the milestone's exit ([the plan](2026-12-core-frame-cm3.md), "Wave 4, the exit"): F12's profile, F11's
two timed rows, the comparison kind by kind, the smoke spec with a case a kind on the page and in the worker,
both browser projects, `npm test`, the exit entry, the merge. Everything that draws or times runs on the owner's
laptop. This file is what is **built here first**, so that the laptop's part is a list of commands that print
what the exit needs. It is cut from [the survey](2026-12-core-frame-cm3-wave4-survey.md) (read at the commit
titled "CM3 wave 3: FX31 merged (the review's fixes in the core); wasm; records"; nothing in it was run) and
rulings R155 to R157. Where this file and the survey differ, this file decides; the survey's `file:line`
citations are a guide to check.

## What holds for every task of wave 4

Wave 3's rules stand, in [its briefs](2026-12-core-frame-cm3-wave3-briefs.md): "What holds for every task of
wave 3", "From step 2 on: each agent its own cargo build directory", "From D14b on: logs in a folder of the
agent's own" (with the rule for host tests beneath it). Read them first. In short, and where it differs:

- **Base:** the commit your launch names by its title; your branch as named here; never push.
- **No GPU, no browser, no timing here.** `cargo test`, the null device, `node --test`, `tsc`, named Vitest
  files. A tool or spec you write runs first on the laptop, by someone who cannot ask you what you meant: so it
  **fails loudly and says what it could not do** (a wrapper that found nothing to wrap, a counter that is
  absent, a fixture file that is missing), it never prints a figure it did not measure, and your report gives
  the literal command lines and the line each must print.
- **The contract of R156** (frozen by this file; X1 builds it; the tools read it, X2's and the harness's;
  **no Playwright spec reads it**: corrected after X4's first report, see the ruling): on a core surface,
  `World.render.diagnostics().features.coreFrame` gains
  - `counters`: `{ gpuCulledInstances, indirectDraws, skinnedVertices, terrainPatches, terrainTiles,
    clusterShadowInstances, clusterShadowLayers, meshesHeld, texturesLive }`, numbers, the last frame's;
  - `stagesUs`: `{ log, bounds, cull, lists, streams, casters, occlusion, lod, lights, skin, gpu, pipeline }`,
    whole microseconds of the last plan;
  - `passUs`: a number, the cascade planner's microseconds.
  On a worker surface the same three sit in the worker surface's own part beside what it reports today. A
  reader treats an absent field as "this build does not report it" and says so; it does not read 0.
- **Heavy commands** (`npm run build:render`, `npx tsc`, the end checks) under
  `flock -w 3600 /tmp/myco-heavy.lock timeout 1800 <command>`: five agents share 4 cores and 15 GB.
- **Tests go through the interface callers use** (CLAUDE.md, `tests/e2e/README.md`): a spec reads the public
  `myco` API, the editor's UI, captures and saved files; never the renderer (`world.render`, its diagnostics)
  and never an internal by property name. (This line first allowed the diagnostics to a spec: wrong.)
- **Report:** at most 450 words, gaps first; branch and commits; what was built; the checks with counts; how
  each new test was seen failing; the laptop's commands and expected lines; deviations; what the owner might
  decide. Say plainly that nothing was seen on a GPU.

## X1 — the exit's numbers in the diagnostics (Opus; about 2 days, est.). Branch `cm3/x1-diagnostics`. After FX32 merges

R156's contract, built: `CoreHost` reads the plan's six other stages (`stage_us_more`) and `pass_us` (the
generated layout names them already); `CoreFrameDiagnostics` gains `counters`, `stagesUs`, `passUs`, filled
without allocating in a frame (the diagnostics object is made when asked, not each frame); the same on a
worker surface (the figures cross with what the worker already sends: a protocol change is a new protocol
number with its tests, said in the report). Then K48's second half: `tools/render-core-frame`'s report prints
one line a station of the nine counters, and a fixture's `kinds/*.mjs` may wait on one (a counter above 0)
where it now waits on pixels alone. And the host test of K-c: `Graphics.frameStats.clusters`,
`clusterTriangles`, `clusterInstances` read what a `Counters` record of kind `COUNTERS_KIND_CLUSTERS` holds
(X3 publishes it in the core).

Files: `src/engine/render/core/CoreHost.ts`, `frame/CoreSurface.ts`, `worker/{protocol,WorkerCore,WorkerSurface}.ts`,
their tests, `tools/render-core-frame/{page,report}.mjs` and `kinds/`, their tests. Not `Graphics.frameStats`'
keys, not `src/engine/index.ts`.

## X2 — F12's profile: `--profile` in the timing tool (Opus; about 4 days, est.). Branch `cm3/x2-profile`

Survey section 1, "Smallest change", items 2 and 3, in `tools/render-core-timing/` only (`args`, `run`, `page`,
`report`, a new `profile.mjs`, tests, README; the README's stale "Not yet run" corrected). One page load an arm
(the core's frame; Babylon's frame), no A/B claim. An init script wraps WebGPU's prototypes as
`tools/render-core-frame/core/page.mjs` and `babylon/page.mjs` do, and records by pass label: draws, indirect
draws, dispatches, each draw's `(indexCount, instanceCount)`, CPU from the encoder's creation to its finish,
time in `queue.submit`, and the time from the frame's start to its first encoder. Each sampled frame it reads
R156's `stagesUs`, `passUs` and `counters` (absent: said once, and the profile prints the shares it has).

The report, per row: (1) each stage's **share** of the core's own CPU time in a frame, by means over the
sampled frames (stage timers truncate to whole microseconds): sync, each of the twelve plan stages, the plan's
remainder, setup and compile (to the first encoder), encoding by pass, submit, remainder; (2) a draw table by
pass, the core against Babylon, at fixed path frames, with the draws only one side has listed by
`(indexCount, instanceCount)`: "the extra draws explained" is that list. The wrappers cost time: the report
says in its first line that absolute times are F11's and only shares are this tool's.

Pure parts (the label grouping, the shares' arithmetic, the two sides' draw matching, the report's text) are
modules with `node --test` tests; the page part is thin. Every option is exercised by a test of the argument
parser.

## X3 — K-c: the clusters' counters published, the draw log's indirect flag (Opus; about 1.5 days, est.). Branch `cm3/x3-cluster-counters`

Register K-c. The late cut's counters are read back (`ClustersLate::counters`) and nothing publishes them: a
`Counters` record of kind `COUNTERS_KIND_CLUSTERS` (record, kind and constant exist: no layout change; a need
for one is reported, not made) each frame an answer is held, with what the record's doc says each word is.
And `render-wasm/src/exports/drawlog.rs` writes the `INDIRECT` flag for an indirect draw. Tests on the null
device with a readback latency of more than one frame too (`NullDevice::set_readback_latency`): the record is
the last answer's, never a frame's that was not heard. Rust only (`render-core`, `render-wasm`); the host's
test is X1's. Your own cargo directory `/tmp/myco-target-x3`. Do not commit the wasm.

## X4 — the smoke spec: a case a kind, on the page and in the worker (Opus; about 3 days, est.). Branch `cm3/x4-smoke`

Survey sections 3 and 4. Missing page cases: `terrain3d` (with details), `skinned3d`, `skinmorph3d`,
`occluded3d` as **GPU-culled instances** (corrected: by its picture and `Graphics.frameStats`' triangles with
and without the occlusion buffer; the kernel's counter is the harness's to print, not a spec's to read), `clustershadows3d`. Missing worker cases: those, with `crowds3d`, `impostor3d`,
`hairskineye3d`, in `render-core-w12a.spec.ts`, whose loader must read binary bakes as bytes (the loader of
`render-core-d24.spec.ts` or `-d8c.spec.ts`). New specs are `tests/e2e/render-core-x4-*.spec.ts`; the models to
follow are `-d3`, `-fx8`, `-o1`, `-device`, `-d24`, `-d8c` as they stand, and "What the first GPU run taught"
in wave 3's rules. Each case waits for the thing (a share of pixels that is the kind's, a counter above 0),
then compares: page against Babylon's frame where a reference stands, worker against the page. (Corrected:
no case reads a counter from the diagnostics.) Slow cases are tagged `@slow` as
`-d8b`'s is. Checks here: `npx tsc -p tsconfig.node.json` (or whichever project types `tests/e2e`: say which)
and nothing else can run: so read each API you call at its source, and list in your report every assumption a
laptop run must confirm.

## X5 — one command for the kind-by-kind run (Sonnet; about 2 days, est.). Branch `cm3/x5-all`

A new `tools/render-core-frame/all.mjs` with `all.test.mjs` (and a README paragraph): for each fixture of
`fixtures/index.mjs` (or those named), export it to a new empty folder, run `run.mjs` with the fixture's own
options (a table in `all.mjs`: `--warm 300` for `clustertangents3d` and `clustershadows3d`; the extra runs
[the GPU run's list](2026-12-core-frame-cm3-wave3-gpu-run.md) names for `skinned3d` and `terrain3d`), keep
going after a failure, and print at the end one table: a row a fixture and target, with the status words
`compare.mjs` gives and the counters' line where the report has one. Exit code 1 when any run failed to
produce a report (a difference is recorded, not a failure: rows are not gated). It spawns the two existing
commands; it does not reimplement them. Tests: the options table, the summary's text from canned reports, the
exit code. Only those files.

## X6 — two slow tests (Sonnet; about 1 day, est.). Branch `cm3/x6-slow-tests`. After FX32 merges

`frame/staticBlockFade.test.ts`' allocation case takes 87 s alone against a 120 s limit (survey section 5:
the helper samples again, up to 40 times of 400 frames, until under 8 bytes a frame, while the case accepts up
to 64). Give `steadyAllocations` the caller's own rate so it stops at the first sample the assertion would
accept; the assertion is unchanged and an over-rate still runs every try. Say the file's time before and
after (one run each, alone; a duration of a unit test is not a benchmark). `WorldPartition.test.ts`' steady
streaming case gets a time limit of its own that its 1,600 warm steps fit under load. No other test's
behaviour changes: run every test file that calls the helper.

## X7 — the two missing fixtures (Opus; about 3 days, est.). Branch `cm3/x7-fixtures`. After X4 and X5 are launched

R157. `tools/render-core-frame/fixtures/plugin3d` (a surface a plugin registers, drawn by the core: the
geometry outputs) and `fixtures/lodfade3d` (a model whose mesh level fades to another mesh level across the
stations, and a streamed cell that fades with its HLOD proxy: the survey says the harness's tiers do not fade
HLOD, so say what the fixture sets to make it fade). Each with its README (what its report must show, what is
expected to differ and why), its line in `fixtures/index.mjs`, a `kinds/*.mjs` wait where it needs one, and a
unit test on the null device that the World it loads makes the rows the kind needs (the pattern of the
existing fixtures' tests). Fixture data is authored as the existing fixtures' is (scripts under the fixture
import `"myco"`).

## S0k — revision 14: a fade clock of its own (K68), what the core holds (K63), the pipelines' counts (K45) (the strongest model; about 2 days, est.). Branch `cm3/s0k-rev14`

A layout revision, made as S0j made revision 13 ([wave 3's briefs](2026-12-core-frame-cm3-wave3-briefs.md),
"S0j": the layout crate, `layouts.md`, the generated TypeScript, the ABI number, the worker's protocol number
where a message changes; read how its commits did each). Alone in `native/render/crates/render-abi` and
`native/common/wire`. Base: the commit your launch names.

1. **K68 (the register's row; read it whole).** `FrameSettings` gains a fade clock, in seconds, beside `time`:
   the LOD stage's crossfades advance by it and nothing else reads it; `time` stays the game's clock for the
   shaders and the details' wind. The host writes it from the clock the visibility service gives the selection
   (`visibility/service.ts`: real time, a 60th of a second in a World that is drawn and not stepped), on the
   page and across the worker (the worker's frame message carries it: a new protocol number with its tests).
   Tests that fail first: on the null device, a World at a time scale of 0 whose camera crosses a level's
   switch distance finishes the crossfade in the crossfade's own seconds of real time (step the World's real
   clock, not a frame count); at a time scale of 2 it takes the same real seconds; the same through the worker's
   packet. In Rust: the LOD stage reads the fade clock and not `time` (two settings that differ only in each).
   Then the fixture `tools/render-core-frame/fixtures/lodfade3d/scripts/HoldFades.ts`: its clock line is
   written around the fault (its README and X7's commit say where); change it and its test
   (`frame/harnessFixtures.test.ts`) with the fix, and say what `impostor3d`'s `@fade0.375` station now holds.
2. **K63's last third.** `Diagnostics` gains a word of its own for the host's buffers live (`render-wasm`'s
   instance holds them: count there, report through the diagnostics), and words 2 and 3 of `reserved_kinds`
   move to named fields (`meshes_held`, `textures_live`) with the host reading them by name; the reuse test
   (`frame/coreReuseMeshes.test.ts` "(K63)") gains the buffers.
3. **K45's core half.** `results.rs` fills `pipelines_*` from the core frame's own pipelines (FX32's report:
   the old counts were always 0, so the host reads a boolean it derives); the host's `pipelinesSettled` then
   reads the real counts, same meaning, its test unchanged or tightened.

The host edits are small and last: before them, `git merge --no-edit claude/quirky-bell-s3hug7` (X1 is in
`CoreHost.ts`, `CoreSurface.ts` and the worker beside you; keep both sides). Your cargo directory
`/tmp/myco-target-s0k`. Build the wasm to run the host's tests; do not commit it. Report the new ABI number and
protocol number first.

## FX33 — what the host's fixes left to the core (Opus; about 2 days, est.). Branch `cm3/fx33-core`

FX32's report, "Rust side" (the register's rows K57, K60, K33 say what each is). Rust only, no layout change,
not `render-abi`, not `results.rs`, not `lod/` (S0k is in them); your cargo directory `/tmp/myco-target-fx33`.

1. **K57:** the cluster kernels' pipelines are asked for once a model row and a view that draws clusters exist,
   not at the first cluster draw, so the first cluster mesh does not show a hole while they are made. Test: a
   frame with the rows and no draw yet has the kernels pending or made (through the pipeline service's own
   interface the kinds' tests use).
2. **K60:** the `FADE` variant of a batch's pipelines (main passes and every shadow map the batch casts into)
   is asked for whenever a batch has a `fade_batch`, whichever renderer stands first; a skinned batch's twin
   too if the kind draws one (say if skins have no twin by design: R154). Test: the first frame of a fade draws
   both sides in every pass the whole batch drew in.
3. **K33:** slot code gets a define for `KIND_OWN_TANGENT` (the composer's define set, beside the kinds it has),
   so a graph's placement can tell a mesh with its own tangents from one without; the host's test then uses it
   (one line in `frame/graphPlacement.ts` and its "(K33)" test is granted). naga accepts every composed module
   (the workspace's shader tests).

Each with a test seen failing first. If a kernel's WGSL or its CPU twin changes, say so first in the report.

## FX34 — K57's last gap: a cluster mesh is drawn plain until its kernels can draw it (Opus; about 1.5 days, est.). Branch `cm3/fx34-clusters`

The register's row K57, whole, with FX32's and FX33's parts. What is left: when a model's page bytes are in
memory already, `frame/clusterRows.ts` writes the cluster rows and the drawable's `CLUSTERED` flag in one
frame; the cluster kernels' pipelines are asked for from that frame (FX33's `ask_ahead`) and made at the
service's budget over the next ones, so for those frames the mesh draws through neither path: a hole.

The fix is the host's, by the rule the fades already follow (`corePipelines.ts`: what cannot draw whole yet is
not shown as if it could): the host writes the cluster rows (so the kernels are asked for) and keeps the
drawable **plain** (its fallback mesh level, as it draws where clusters are off) until the core has no
pipeline left to make for a frame that had those rows (`corePipelines(context.host)`, which answers for a
core on the page and for a worker's alike), then sets `CLUSTERED`. A device made again starts the wait again.
A row whose records the core refused stays plain (K57's earlier part) as now.

Tests, failing first, on the null device with the pipeline budget held low so the kernels take several
frames: in every frame from the model's first row to the kernels' readiness the mesh has a draw (plain), and
from the frame after it draws through clusters only (never both, never neither); the same through the
worker's page half (`worker/` tests' way); after `deviceLoss`' restore the same again. Nothing allocated in a
steady frame by the wait.

Files: `src/engine/render/core/frame/clusterRows.ts` and its tests, `worker/pageClusters.ts` only if the
worker's half needs it. Not the Rust crates (if the core needs to tell the host more than "nothing left to
make", say what, do not build it), not the layout, not `CoreHost.ts`, `CoreSurface.ts`, `worker/protocol.ts`
(S0k is in them). Base: the commit your launch names.

## FX35 — K57's end: a bin's pipelines asked ahead; a kernel that failed is said (the strongest model; about 2 days, est.). Branch `cm3/fx35-bins`

The register's row K57, whole, to its last paragraph (FX34's report). Two things are left, both the core's
first:

1. **A bin's own pipelines** (its material's: the cluster draw of each pass and of each shadow view the bin
   casts into) are first asked for by the bin's first clustered draw, so a cluster mesh with a material not
   yet drawn through clusters has neither draw for the frames those compiles take. Ask for them **ahead**, as
   FX33's `ask_ahead` does the kernels': from the frame a model row, its surfaces' materials and a view that
   draws clusters exist, whether or not the drawable is flagged `CLUSTERED` yet (the host holds the flag back
   until the core has settled: `frame/clusterRows.ts`, FX34). Then the host's wait covers them with no host
   change; if it does need one (the wait's mark), the lines in `frame/clusterRows.ts` are granted. Test, on
   the null device with the pipeline budget low: from the model's first row to its first clustered draw the
   mesh has a draw in the geometry pass, the colour pass and each shadow map every frame (plain, then
   clusters; never neither), with a material no other mesh uses; the same after a device is made again.
2. **A cluster kernel that failed** (its pipeline refused by the device) counts as settled, so the host flags
   the mesh and it stays a hole. The core says it: an error record naming the kernel (it may say one
   already: read first), and a way for the host to know the kernels cannot draw (prefer what exists: the
   `PipelineDone` records FX34 reads, or the refusal the cluster rows already hear); the host then keeps the
   mesh plain for that device and says once why. Test with the null device refusing a kernel's pipeline (find
   how the existing tests make a pipeline fail).

Also read, and test or fix if it is real: FX34's third gap (a first `Graphics.clusters` or cascades
switch-on after the wait).

Rust: the cluster kinds, the pipeline manager's asking; not the layout (revision 14 is merged: a need for a
word is reported, not made). Host: `frame/clusterRows.ts`, `worker/pageClusters.ts` and their tests. Your
cargo directory `/tmp/myco-target-fx35`. Base: the commit your launch names.

## FX36 — K57's two leftovers: a hidden renderer's bins asked ahead; the worker hears a refused kernel (FX35's agent, continued). Branch `cm3/fx36-bins`

1. **A renderer hidden and shown later.** `clusters/plan.rs` `instances_of` passes over a row that is `LIVE`
   and not `VISIBLE`, so the bins of a disabled renderer (pooled, spawned hidden) are asked for only once it
   is shown, and the host, which found nothing asked since the row named its model, has flagged it by then:
   a hole for those compiles. By Unreal's rule (a component's pipelines are precached when it is registered,
   seen or not), ask for the bins of every `LIVE` row that names a cluster model, flagged `CLUSTERED` or not,
   while it is not `VISIBLE`. Test in Rust (a hidden row with a material of its own: shown and flagged, its
   first clustered frame has nothing pending) and through the host (`clusterWait.test.ts`: a renderer
   disabled from its first frame and enabled later is never without a draw from its first shown frame).
   Nothing allocated in a steady frame by a hidden row.
2. **The worker.** A refused kernel reaches the page's host as a failed `PipelineDone` of the early range;
   no such record crosses from a worker, so there the mesh is flagged and stays a hole. Granted: one word in
   the worker's `framed` answer (the next protocol number, 16) that says the cluster kernels were refused on
   this device, and the page half keeping every cluster mesh plain on it, said once, as the page does. Test
   through the worker's tests' way; the two protocol-number tests fail first.

Files: as FX35's, with `worker/protocol.ts`, `worker/WorkerCore.ts`, `worker/pageFrame.ts`,
`worker/pageClusters.ts` and their tests for part 2. Not the layout.

# After run 1: the fixes

Run 1 (the laptop, 2026-12-29, at `a91494b60`) and two independent reviews (of K57's work, FX33 to FX36, and of
layout revision 14) found what follows. The reviews' proving tests are commits of their own, on local branches that
are never merged: **take their tests** (`git show <commit> -- <file>`), make them pass, and name them as the file's
other tests are named (no "REVIEW" in a name).

## FX37 — the review of K57. Branch `cm3/fx37-bins`

Proving tests: commit `378f732ab431043ab9ce5f83237512e479c122a8`. All four fail at your base.

1. **A mesh on screen goes when a mesh it shares a bin with goes.** `clusters/plan.rs` `bins_to_come` asks for the
   keys of `own | now`, so a mesh whose bin is keyed by others as well never has its own key asked for; when they go
   the bin is keyed anew and nothing draws it until that is made. Ask for each instance's own key (`1 << own`) too,
   flagged instances included. Nothing pending in the frame the other goes.
2. **A renderer whose material property is set every frame never draws by its clusters**: `worldRows.ts` (about 995)
   resets `flagged` and `since` whenever the row is resolved. Carry them over while the mesh, its run of rows and its
   handle are the ones they were.
3. **One material that changes how it draws sends every cluster mesh back to its plain mesh** (`worldRows.ts`, about
   467): the same carry-over. But a material change that gives a mesh a key of its own that is not made must still
   wait: say how you tell the two apart, with a test for each.
4. **In a worker a wait can go on for good.** `clusterRows.ts` (about 717 and 841) keeps one `namedMark`, which each
   `linked()` overwrites, so rows that keep naming models move the mark the first is waiting for. Hold the mark a wait
   is on until it is answered, and queue the next behind it.
5. **Bins past the room are dropped and nobody says so**: `plan.rs` (about 513) keeps at most 1,024 pairs of material
   and winding. Say it once through the results, as the kinds say what they refuse, and keep the meshes of the pairs
   dropped from being flagged for a pipeline nobody asked for (plain, not a hole). If the second half needs a new word
   between core and host, report it instead of adding it.
6. **Bins asked for that nothing will draw** (by the review, unproved): rows of a LODGroup's levels, of decals with
   decals off, and lightmapped rows. Read each; fix what is real if it takes a line or two, else say why it stays.

Files: `clusters/plan.rs` and the cluster kinds, `frame/clusterRows.ts`, `frame/worldRows.ts`,
`worker/pageClusters.ts`, their tests. Not the layout, not `passes/kinds/skin.rs` (FX39), not
`render-wasm/src/lib.rs` or `worker/WorkerSurface.ts` (FX38). No allocation in a steady frame.
Cargo directory `/tmp/myco-target-fx37`.

## FX38 — the review of layout revision 14. Branch `cm3/fx38-counts`

Proving tests: commit `bb3134e9229e3f5d4225cf1c6125c8d0a5664d62`. Both fail at your base.

1. **`meshes_held` keeps a mesh freed while there is no device** (`render-wasm/src/lib.rs`, about 747): the free returns
   before the count's owner hears of it. Check `textures_live` and `buffers_live` for the same, with a test each.
2. **After a worker is started again, `features.coreWorker` gives the dead worker's report** until the new one answers
   (`worker/WorkerSurface.ts`, about 520, `killWorker`): forget it there. Check what else of the dead worker's answers
   the surface keeps, and list it in your report.
3. (By reading, unproved.) **`pipelinesSettled` is weaker than the `drained` it replaced**: decide whether it can say
   "settled" while a pipeline asked for this frame is not yet counted. If so, a failing test and the fix; if not, the
   argument, in the code's own comment.
4. The comment at `CoreSurface.ts` (about 908) and `service.ts` `tick()` disagree about who polls: read, correct the
   one that is wrong.

Files: `render-wasm/src`, `CoreHost.ts`, `worker/WorkerSurface.ts`, `frame/CoreSurface.ts` (the comment, and 3 if it
is there), their tests. Not the layout, not FX37's files. Cargo directory `/tmp/myco-target-fx38`.

## FX39 — the skins' caster tables do not grow (the coordinator's own). Branch: the integration branch

Run 1's worst: on `skinned3d` and `skinmorph3d` the whole core frame fails (`execute_frame returned Device`) once
shadows are switched on during play. `Skin::reserve` lengthens the casters' tables with the instances' capacity,
`look_after` makes the buffers again only when the *vertices* need more, and `write_casters` then writes past the end
of the old ones. The kind's null-device tests never grew the instances after the outputs were made.

## FX40 — the core's frame number stands still in a World not stepped (the coordinator's own). Branch: the integration branch

Run 1: the kept cascades of `clusters3d` and `terrain3d` lack the clusters and the terrain after shadows are switched
on in play. The surfaces give the core `Time.frameCount`; the engine draws unstepped frames while a surface gets ready.
The register's K71.
