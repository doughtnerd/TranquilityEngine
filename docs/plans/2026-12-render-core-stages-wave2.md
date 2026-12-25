# Render core stages: what every wave 2 agent reads

This page is shared by the fourteen briefs of wave 2 (the plan: [2026-12-render-core-stages.md](2026-12-render-core-stages.md),
section 10). A brief names the task, its model, its base commit, its branch and its files; everything else is here.
Where a brief and this page disagree, the brief wins.

## First

1. `git rev-parse --show-toplevel` must contain `/worktrees/agent-`. If it does not, stop and report.
2. Your brief names a base commit and a branch. Run `git merge-base --is-ancestor <base> HEAD`. If that fails and you
   have no commits of your own, `git checkout -B <branch> <base>`; otherwise `git checkout -b <branch>`.
3. Node is not on PATH. In Git Bash: `export PATH="/c/Users/chris/AppData/Roaming/fnm/aliases/default:$PATH"`. A fresh
   worktree has no `node_modules`: run `npm install`, then `npx patch-package`, before any TypeScript check or
   `node native/render/build.mjs`.
4. Run commands from your worktree's root with relative paths. Write files with the edit tools, never a heredoc. One
   command a call where you can. Never write under another checkout's path.

## Read before you write

- `CLAUDE.md`.
- `docs/plans/2026-12-render-core-proof-ground-rules.md` and `docs/plans/2026-12-render-core-stages-ground-rules.md`,
  whole.
- The plan's sections 7 (single-writer files), 8 (seams) and 10 (wave 2's table), and your row of
  `docs/plans/2026-12-render-core-stages-tree.md`.
- Your task's row in `docs/design/0827-render-core/api-and-models.md` section 11, and the design sections it cites.
- `docs/plans/2026-12-render-core-stages-log.md`: "Wave 1, the pilot" and "Seams T3, T4 and T7". They say what was
  built under you and which shapes were chosen where the design was silent.

## What wave 1 and the seams left you

- **`src/engine/render/feature/`** is the plugin-facing render interface (A1). It imports no backend, and
  `src/engine/tests/renderFeatureImports.test.ts` guards that through everything it imports.
- **`src/engine/render/babylon/featureHost.ts`** is the adapter. Two tasks edit it in wave 2, by region: **A3** owns the
  class `BabylonRenderHost` (the services); **A2** owns everything after it (`UNROUTED`, `asBabylonFeature`,
  `babylonDrawn`, `buildFeature`, `buildWarm`). Neither touches the other's region, and neither reorders the file.
- **Layout revision 6 is frozen** (`native/render/crates/render-abi/src/**`, `src/engine/render/core/abi.generated.ts`,
  the layout tests). If you need a field, a table, a flag or a constant that is not there, do not add it: say exactly
  what you need in your report (name, type, where). Revision 7 is declared before wave 4.
- **A new wasm export is the coordinator's to add.** Every export is listed in `render-abi/src/exports.rs`, and the
  generated TypeScript follows that list. If your task needs one, write its Rust body as a plain `pub fn` in your own
  module (not `#[no_mangle]`), test it there, and name the export, its arguments and its class (section 5.1) in your
  report. The coordinator exports it at your merge.
- **Stage modules** `lod`, `occlusion`, `lights`, `skin` exist in `render-core` with `reserve` and `run` and their
  outputs (`LodOut`, `OcclusionOut`, `LightsOut`, `SkinOut`) behind `published::Published<T>`. The frame's order is
  scene, cull, occlusion, lod, batch, lights, casters, skin, passes (`frame.rs`, which you do not edit). **An output's
  fields are a contract two tasks build against in parallel:** fill them as declared. If a field must change, stop,
  say why in your report, and leave the declared shape compiling.
- **The page host** (`src/engine/render/core/`): `CoreHost` delegates to `Handles.ts`, `Results.ts`, `ViewRequests.ts`,
  `ImportSlots.ts` and `DrawableWriter.ts`. A task fills its own file; it does not edit `CoreHost.ts`, `CoreMemory.ts`
  or `feeds.ts`. If `CoreHost` needs a line changed for you, give the exact change in your report.

## Rules

- **Your files are the ones your brief lists.** A file another task or the coordinator owns is read, never edited; a
  change you need there goes in your report as exact text. `docs/**`, `package.json`, lockfiles, `Cargo.toml`,
  `Cargo.lock`, `native/render/build.mjs`, `render-core/src/{lib,frame}.rs`, `render-wasm/src/lib.rs`,
  `render-plan/src/lib.rs`, `Graphics.ts`, `flags.ts`, `tests/e2e/**` are the coordinator's.
- **Never commit `src/engine/render/core/wasm/**`** (or any other committed wasm folder). You may rebuild locally to run
  a test; run `git checkout -- src/engine/render/core/wasm` before each commit.
- **Behaviour unchanged for a game.** Every `Graphics.renderCore` switch is off by default and stays so. With the
  switches off the engine does what it did; with one on, the picture is the same. An acceptance that says "the picture
  unchanged" is covered by the coordinator's browser run at the wave's end: say in your report what that run must look at.
- **Data layout.** State in columns; on a per-frame path no heap object, hash lookup or comparison per drawable.
  `reserve` allocates; `run` and every per-frame TypeScript path allocate nothing. Keep per-frame TypeScript state in
  typed arrays or whole numbers (a number read from a field in unoptimised code is boxed). A typed-array view of the
  core's memory is never kept across a call that can grow it.
- **SIMD is the default path.** Add no scalar-only loop over drawables; no fused multiply-add; no new Cargo or npm
  dependency.
- **Equals the TypeScript.** Where your acceptance says a result equals an existing implementation, test against
  vectors produced from that implementation (committed under `native/render/testdata/<stage>/`, with the script that
  wrote them), not against numbers you derived yourself.
- **No test-only member, export, getter, flag or hook.** No new public API (`src/engine/index.ts` unchanged) unless your
  brief says so. No two files in a folder differing by case alone. Navigation is frozen (`native/nav/`,
  `src/engine/nav/`, `src/plugins/navigation/`, the navigation samples): report a fault, do not fix it.
- **Show a new test fails without your change** for every behaviour you add or fix: revert the source, run the test,
  restore, and say in your report which tests you showed this for and how.
- **Timing in a test reads the product's own clock** (frames run, the frame counter), never a wall-clock tolerance.
- **Every wait has a time limit.** No dev server, no Playwright, no bench, no `npm run build`, no full `npm test`.
- **Commit early and often** on your branch; a restart loses uncommitted work. Messages end with
  `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>` and name no model anywhere else. Never push.

## Checks you run

- TypeScript tasks: `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit` (no output is a pass); `npm run
  check:filenames`; `npx vitest run` on the test files of what you touched; and the guards
  `src/engine/tests/renderFeatureImports.test.ts`, `coreImports.test.ts`, `babylonImports.test.ts`,
  `domainImports.test.ts` (the last can time out on a cold cache: run it again alone before reporting it).
- Rust tasks, in `native/render`: `cargo test -p <your crate>` as you go and `cargo test --workspace` before you finish
  (240 pass at the wave's base). If you changed what the built module does: `node native/render/build.mjs`, then
  `node native/render/test.mjs` (37 pass at the base), then revert the wasm folder.
- Before your last commit, report the size of `native/render/target` and run `cargo clean` there.

## Report (at most 450 words)

Branch and commits. Every file touched. What you built, by name. The checks, with their numbers. Which tests you showed
fail without the change. Each place the design was silent or wrong and what you chose. **Each export, layout field or
line in a coordinator's file you need,** as exact text. What no task owns that you found. What you could not verify.
What the coordinator's browser run should look at. The days a person would have taken (human-days, not agent time).
