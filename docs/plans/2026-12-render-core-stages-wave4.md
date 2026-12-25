# Render core stages: wave 4

Eight tasks (plan §10): B3, C2, T8 (B14's harness rows), B8, B10, B12, A10, C3. Each is one agent in its own worktree.
**A10** and **T8** started first (they depend on no seam); **B3, B10, B12 and C3** once the page host's surface
(T4r) merged; **B8 and C2** when the stages' follow-ups ([T10b](2026-12-render-core-stages-t10b.md)) merge.

## First, read, rules, checks, report

As [the wave 3 page](2026-12-render-core-stages-wave3.md): its "First", "Read before you write" (for "wave 3's table"
read wave 4's; for "section Wave 2" read every section of the log, searching it for your task's id), "Rules", "Checks
you run" and "Report" bind you, with these changes:

- **A worktree with no `node_modules` resolves the parent checkout's. Do not stop for it, do not run `npm install`
  unless a check cannot find a package, and never link or junction to another checkout's `node_modules`.** Tests that
  construct a `BabylonRenderer` may fail in your worktree for the missing Babylon patch: report them, they are the
  coordinator's on the merged result.
- **Never `git stash`.** To show a test fails without your change: `git checkout <base> -- <files>`, run, restore.
- **Layout revision 7 is declared and frozen** ([its specification](2026-12-render-core-stages-rev7.md)):
  `native/render/crates/render-abi/**` and `src/engine/render/core/abi.generated.ts` are read, never edited. What you
  need that is not there goes in your report as exact text.
- **A fuzz or property test loops over several seeds.**
- **A lost GPU device does not recover today,** with every switch off either (Babylon's own rebuild throws; the
  owner decides the approach before milestone SM4). An acceptance that says "recovers" is met by "counted, and the
  core's part turned off on that device"; say what you could not show.
- Commit messages name no model; never push; no Playwright, dev server, bench run, `npm run build` or full `npm test`.

## A10: the plugin guard (Sonnet)

Branch `stages/a10-plugin-guard`. Stage (a)'s last task: **no file under `src/plugins/**` imports `@babylonjs/*` or
anything under `src/engine/render/babylon/`**, tests and editor code included (plan finding G4), **but the audio
plugin** (`src/plugins/audio/**`: its three Babylon files and its tests are task E6's).

- **The guard:** a new test, `src/engine/tests/pluginBackendImports.test.ts`, that walks every `.ts` and `.tsx` file
  under `src/plugins/` (not a list of plugin names: a new plugin is covered the day it is added), reads its import and
  export-from statements and dynamic `import()` calls (not comments: several files name `render/babylon/` in a
  comment, which is fine), and fails naming the file and the import. The audio allowance is a short, explicit list of
  path prefixes in the test, with "until E6" beside it. Show the guard fails on a file that imports the backend (the
  test writes its own fixture in a temporary folder, as `pluginRenderFeatureImports.test.ts` does).
- **What it finds today, which you fix:** `src/plugins/renderPlugins.test.ts` (imports `PROBES_SPEC` and `FOG_SPEC`
  from the backend and reads `BabylonRenderer.ts`'s source: move those cases to a test beside the backend, under
  `src/engine/render/babylon/`, and keep in the plugin's test what tests the plugins) and
  `src/plugins/ui/runtime/uiWarm.ts` (imports `BabylonWarmFactory` and `worldCanvasWarm`: read how A5 to A7 moved the
  other plugins' warm factories onto the host, `featureSet.ts`'s `buildWarm` and `hostBuiltins.ts`, and do the same).
  Anything else the guard finds: fix it the same way, or report it with the reason you could not.
- **Yours:** the new guard test; `src/plugins/renderPlugins.test.ts` and the backend-side test file you move cases
  into; `src/plugins/ui/runtime/uiWarm.ts` and, only if the UI's warm needs a line there, `src/engine/render/babylon/
  hostBuiltins.ts` (say so). Not yours: any other file of `src/engine/render/babylon/`, `src/plugins/audio/**`.
- **Checks:** `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit`; `npm run check:filenames`; `npx vitest run
  src/plugins src/engine/tests/pluginBackendImports.test.ts src/engine/tests/pluginRenderFeatureImports.test.ts
  src/engine/tests/renderFeatureImports.test.ts src/engine/tests/babylonImports.test.ts` and the test file you moved
  cases into.
- **For the coordinator, in your report:** the two or three sentences stage (a)'s status row should say (what a plugin
  may import, what guards it, what waits for E6).

## T8: the bench harness's rows for stage (b) (Opus)

Branch `stages/t8-bench-rows`. B14 (the coordinator's timed runs, wave 6) measures stage (b) against the TypeScript
builders on every sample and tier. You make the harness ready for it; **you run no browser and no bench**. Every part
is tested with `node --test` against recorded or synthetic inputs, as the tools' existing tests are.

- **Read:** `docs/design/0827-render-core/architecture.md` §11.1 (the single source of what each stage removes and the
  renderer CPU expected: stage (b)'s row and columns) and `api-and-models.md` §11.4 (stage (b)'s tasks and the words
  B14's report uses); the proof plan's seam
  S5 (`docs/plans/2026-12-render-core-proof.md` §8: the bench contract, the result file's shape); the proof log's last
  sections for how the A/B table ran and what went wrong (`docs/plans/2026-12-render-core-proof-log.md`, its lines that begin "Lesson" and its last section:
  a wait loop without a time limit ran for 11 hours; balanced arms in one page; a control launch); the plan's §3
  (the three measures of "no row slower") and §11; every file under `tools/render-core-proof/` and
  `tools/nightcity-bench/`.
- **Build:** the rows the proof did not measure, **the Ultra tier and the tech demo**, beside the proof's (every
  sample at Low, Medium, High, Ultra, as §11.1 lists them); stage (b)'s columns in the result's shape and schema
  (`schema.mjs`), keeping the proof's fields so its result files still read; the arms for (b): the lists from the
  TypeScript builders against the lists from the core, **interleaved in one page with a control launch**, the
  switches set through `Graphics.renderCore` (the flags file is `src/engine/render/core/flags.ts`; read it, do not
  edit it), and whatever switch name the lists take is one constant in the harness; the report (`report.mjs`) in
  §11.4's words with the per-row CPU table, a row marked "on", "off (slower)" or "not measured", never blank.
- **Rules of the harness:** every wait has a time limit and a failed row is recorded and skipped, never retried without
  bound; a run prints what it is doing and how long the rest will take; a row that could not run says why in the
  report; results are written after every row, so a stopped run keeps what it measured; no quality setting is lowered
  to make a row pass.
- **Yours:** `tools/render-core-proof/**`, `tools/nightcity-bench/**`, the bench scripts they call. Not yours:
  anything under `src/`, `tests/e2e/`, `package.json` (a script line you need goes in the report).
- **Checks:** `node --test tools/render-core-proof/ tools/nightcity-bench/`; `NODE_OPTIONS=--max-old-space-size=6144
  npx tsc -p tsconfig.node.json --noEmit` if a `.d.mts` changed.
- **Report adds:** the command line B14 will run for one row and for all, how long all rows should take (an
  estimate, said to be one), and what the coordinator must check on the first real run.

## What the seams left you (B3, B8, B10, B12, C2, C3)

- **Layout revision 7** ([specification](2026-12-render-core-stages-rev7.md)): its §1 lists every table, column, flag
  and export; §2 the exports' arguments and which are stubs; §5 how `frame.rs` feeds the stages from the tables; §6
  what each of you can now do. The committed module is built from it.
- **The page host** (`src/engine/render/core/`, seam T4's refresh): `CoreHost.transforms` (`Transforms.ts`, B12),
  `.palettes` (`Palettes.ts`, B8), `.queries` (`Queries.ts`, B10), each with its signatures and stub bodies;
  `DrawableWriter` is made with the first two (`DrawableParts.ts`). Until its task is built, `Transforms.write` and
  `Palettes.write` do what the proof did (the matrix as given, no palette), so a game is unchanged; only the new
  methods throw, and `hostSurface.test.ts` names the task for each (remove your lines when your methods are built).
  `CoreHost.executeGroup(group, leave)` is real over the stub export (`GroupResult { status, done, ms }`);
  `CoreMemory.seamLeave` and `seamDone` are the masks block; `feeds.ts` declares `DepthGroupFeed`. The glue for every
  revision 7 export is typed in `CoreMemory.ts`. **You do not edit `CoreHost.ts`, `CoreMemory.ts` or `feeds.ts`:** a
  line you need there goes in your report as exact text.
- **A record your exports need that the layout does not declare** (B10's query records): keep it a `repr(C)` struct in
  your own module with its stride as a constant, write the TypeScript reader against that, and give the declaration in
  your report; the coordinator moves it into the layout at revision 8.
- **The feature set** loads a registration's `warmBuiltins` alone for its warm-up (the UI's light path).

## B3: the parity list on the writer (Opus)

Branch `stages/b3-parity`. Design §11.1 ("Parity list") and task row B3: every item of the list has a test that holds
the core's rows equal to what `meshes.ts` and `meshBatches.ts` do today, with the writer B2 built (`DrawableWriter.ts`,
`coreMeshRows.ts`). Read the log's B2 entry (what it left: nothing calls `setMaterials`; three casts between
`FeatureView` and the batch code's views, whose fix it names) and the new drawable columns of revision 7
(`occlusion_role`, `occluder`, `BOUNDS_PENDING`, `lod_group` as a row of table 19): you write them.

- **Yours:** `src/engine/render/babylon/meshes.ts`, `coreMeshRows.ts`, `src/engine/render/core/DrawableWriter.ts`,
  `MeshWriter.ts`, and the files the parity list names that no other task of this wave owns (say which in your first
  commit's message). **Not yours:** `Transforms.ts` (B12), `Palettes.ts` and the skinning folder (B8),
  `coreCascades.ts`, `createEngine.ts`, `sharedDevice.ts`, `frameGraph.ts` (C2), `meshBatches.ts`'s upload path only
  if the list needs it (say so first).
- **Acceptance:** each parity item has a test, named for the item, that fails without your change or (for an item
  already right) pins it against a dump from the TypeScript path; with every switch off nothing changes; with
  `extraction` on, the oracle dump of the five tables B2 left still matches where you did not mean to change it.
- **Checks:** the TypeScript set of the wave 3 page, with `npx vitest run src/engine/render/core
  src/engine/render/babylon/core src/engine/render/babylon/meshes src/engine/render/babylon/meshBatches`.

## B12: ECS to columns, origin-relative (Opus)

Branch `stages/b12-transforms`. Design row B12 and ADR 0786 (large worlds): `Transforms.ts` writes a drawable's world
matrix into the core's columns **relative to the frame's origin** in f32, from the engine's doubles, and marks the
transform dirty only when it changed. `setOrigin(origin)` and `writeWorld(handle, localToWorld, from)` are declared
(T4r); B2 left the call in `coreMeshRows.ts` (`DrawableTransforms`), so you edit neither that file nor `meshes.ts`.

- **Yours:** `src/engine/render/core/Transforms.ts` and its tests. Nothing else.
- **Acceptance (the design's):** a large-world scene stays exact: a drawable 1,000 km from the world's origin, with
  the frame's origin near the camera, has the same origin-relative matrix as one at the origin, to f32 of the
  *relative* value (a test with numbers that fail if the subtraction is done in f32); an origin change rewrites every
  row once and no row after; a still drawable writes nothing. Per-frame path: no allocation, no boxed number.
- **Checks:** the TypeScript set, with `npx vitest run src/engine/render/core`.

## B10: queries (Opus, one Sonnet leaf)

Branch `stages/b10-queries`. Design row B10, §5.1's "Queries are live (R10)" paragraph and the query exports' rows:
ray, bounds with on-demand recompute of dirty rows, rect, `castRaysDown`, and the CPU geometry store they read
(§5.4, `keptForPicking`). A query sees every write made before it, in the same frame.

- **Yours:** `native/render/crates/render-plan/src/query.rs` (and files beside it you add),
  `render-wasm/src/exports/queries.rs`, `src/engine/render/core/Queries.ts`, and the editor's picking file, which you
  name in your first commit's message before editing it. **Leaf (Sonnet), if you split:** the CPU geometry store's
  tests to the design's cases, in a test file of its own.
- **Acceptance (the design's):** the editor's picking uses it behind the existing core switch, and with every switch
  off picking is what it is today; a moved selection picks at its new place in the same frame (a test through
  `CoreHost`: write, then query, no `plan` between); results equal the TypeScript picker's on seeded scenes (vectors
  written from it, committed with their script).
- **Checks:** the Rust set and the TypeScript set of the wave 3 page.

## C3: `GpuContext` (Opus, one Sonnet leaf)

Branch `stages/c3-gpu`. Design row C3 and R24: buffer and texture pools, the bind-group cache, a label on every
object. `render-core/src/gpu/` is a stub stage today (`reserve`, `run`, its timer slot 4).

- **Yours:** `native/render/crates/render-core/src/gpu/**` and its tests. **A change to the device trait
  (`render-device/src/lib.rs`) is C2's file this wave: make it your last step, after C2 merges, or report it as exact
  text.** **Leaf (Sonnet), if you split:** labels on every object, with the test that finds one missing.
- **Acceptance (the design's):** every GPU object the context makes has a label (a test over the null device's log
  that fails for one without); pools reuse a freed buffer or texture of the same description and never hand out a
  live one; the bind-group cache returns the same group for the same entries and a new one when an entry's
  generation changes; `run` allocates nothing once warm.
- **Checks:** the Rust set.

**B8 and C2 start when T10b merges** (both touch files it holds: `skin/mod.rs`, `frame.rs`).

## B8: skin palettes (Opus)

Branch `stages/b8-palettes`. Design row B8, §4's "Skin and instance arenas" and R13: the core's palette arena
(`Capacities.palette_joints` joints, 12 floats a joint) is filled by **one copy a frame** from the animation module's
memory; the page writes each skinned drawable's offset. T4r declared `Palettes.ts` (`joints`, `allocate`, `free`,
`writePalette`, 12 floats a joint) and B2 left its call (`setPalette(handle, owner, skinned)`, `DrawablePalettes`);
revision 7 declared `skin_palette_ptr` (a stub in `render-wasm/src/exports/skin.rs`).

- **Yours:** `native/render/crates/render-core/src/skin/**`, `render-wasm/src/exports/skin.rs`,
  `src/engine/render/core/Palettes.ts`, `src/plugins/animation/runtime/features/skinning/**` (the palette path only;
  A8 moved this folder onto the render interface: keep its imports inside it, `pluginBackendImports.test.ts` guards
  them). **Not yours:** `coreMeshRows.ts`, `meshes.ts`, `DrawableWriter.ts` (B3), `frame.rs`.
- **Acceptance (the design's):** the palettes in the arena equal the animation module's output, joint for joint, for
  single characters and for the crowd path; the copy's cost is recorded by a bench file beside the code (a Vitest
  `*.bench.ts`, as `core/batch.bench.ts`: joints copied a frame against time; the coordinator's timed run in the
  browser confirms it), and **the modules are linked only if the copy costs over 0.1 ms p50 (R13): do not link**;
  a skinned drawable freed gives its joints back; `reserve` allocates and the frame's copy allocates nothing.
- **Checks:** the Rust set and the TypeScript set, with `npx vitest run src/plugins/animation src/engine/render/core`.

## C2: the group call (Opus)

Branch `stages/c2-group`. Design row C2, §4.5's revision 7 text (the table, the `execute_group` paragraph, the three
"Revision 7" bullets on the feed) and §5.2: one call a frame, `execute_group(GROUP_DEPTH)`, runs every pass row of the
depth group in row order into one command buffer and submits it; the host writes `leave` after `plan`, the core
answers `done`; chains the core could not encode are decided **before encoding anything** (`STATUS_PARTIAL`, R62) and
Babylon draws those whole. At this task the group's rows are the cascade passes the proof draws (kind 2): kinds 3 to 6
are declared and belong to C7a and C17.

- **Read first:** [the revision 7 specification](2026-12-render-core-stages-rev7.md) §1.1, §2 (the masks block is
  sized from `Capacities.passes`, `leave` then `done`); how the proof draws the cascades through two seams
  (`babylon/coreCascades.ts`, `render-wasm/src/seam.rs`, `render-core/src/passes/`); `CoreHost.executeGroup` and
  `DepthGroupFeed` (T4r); the log's C1 entry ("For C2: widen `sharedDeviceOf` to `DeviceProvider` to reach
  `addRestoreStep`, and update the two fakes") and "Milestone SM2's exit" (one core host a page; a renderer takes the
  core only for a switch it can serve).
- **Build:** the core's `execute_group` (`render-core/src/frame.rs`'s `execute_group` and `SeamMasks`,
  `render-wasm/src/exports/group.rs`, `seam.rs`); the feed `babylon/coreDepthGroup.ts` in place of `coreCascades.ts`'s
  two seams, calling `executeGroup` through `runSeam` at **one task placed before the first shadow task**
  (`frameGraph.ts` `addTasks`: that hunk is yours); the texture wrap and re-wrap on resize and dynamic resolution; the
  two diagnostics words (`seams_last_frame` counts hand-over pairs: 1 in a game frame); the pass time rule (#12);
  **the host's path for GPU-side failures** (R62, R68): the device's `onuncapturederror` and `lost` counted as
  `groupFailures` in the host's own diagnostics, the group turned off on that device, every cache marked for a
  redraw. **A lost device does not recover on Babylon today** (the wave's rules): show "counted, and the group off";
  leave recovery to C22.
- **Yours:** `src/engine/render/core/gpu/**`, `babylon/createEngine.ts`, `sharedDevice.ts`, `coreCascades.ts`,
  `coreDepthGroup.ts` (new), the `addTasks` hunk of `frameGraph.ts`, `native/render/crates/render-wasm/src/seam.rs`
  and `src/exports/group.rs`, `render-device/src/lib.rs`, `render-wgpu/src/**`, `render-null/src/**`,
  `render-core/src/passes/**`, and `execute_group` with `SeamMasks` in `render-core/src/frame.rs` (no other part of
  that file). You may add cases to `tests/e2e/render-core-device.spec.ts` (typecheck them with
  `npx tsc -p tsconfig.node.json --noEmit`; you do not run them: the coordinator does, and the cascades case there is
  the picture check). **Not yours:** `CoreHost.ts`, `CoreMemory.ts`, `feeds.ts`, `BabylonRenderer.ts`, `flags.ts`,
  `render-core/src/gpu/**` (C3).
- **Acceptance (the design's):** `seams_last_frame` is 1 in every frame the group runs (a test through the built
  module and the null device); `done` names exactly the rows encoded, and a row the core cannot encode is refused
  before any is encoded (`STATUS_PARTIAL`; Babylon draws that chain whole); a `leave` bit keeps a row Babylon's; the
  cascades' picture with `Graphics.renderCore.cascades` on equals the proof's (the coordinator's browser run: say
  what it must look at); a failure on the device is counted and turns the group off.
- **Checks:** the Rust set and the TypeScript set, with `npx vitest run src/engine/render/core
  src/engine/render/babylon/core src/engine/render/babylon/shadowPasses.test.ts src/engine/render/babylon/frameGraph`.
