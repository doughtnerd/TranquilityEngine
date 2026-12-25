# Render core stages: wave 4

Eight tasks (plan §10): B3, C2, T8 (B14's harness rows), B8, B10, B12, A10, C3. Each is one agent in its own worktree.
Two start ahead of the rest because they depend on no seam: **A10** and **T8**. The others start when seam T10's
follow-ups are merged ([T10b and T4r](2026-12-render-core-stages-t10b.md)); their sections are added then.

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
