# Render core stages: what every wave 3 agent reads

This page is shared by the briefs of wave 3 (the plan: [2026-12-render-core-stages.md](2026-12-render-core-stages.md),
section 10) and of the two seam tasks before it (T11, T12). A brief names the task, its model, its base commit, its
branch and its files; everything else is here. Where a brief and this page disagree, the brief wins.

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
- The plan's sections 7 (single-writer files), 8 (seams) and 10 (wave 3's table), and your row of
  `docs/plans/2026-12-render-core-stages-tree.md`.
- Your task's row in `docs/design/0827-render-core/api-and-models.md` section 11, and the design sections it cites.
- `docs/plans/2026-12-render-core-stages-log.md`, section "Wave 2": what each wave 2 task built under you, the
  shapes chosen where the design was silent, and what each left undone. **Search it for your task's id**: several
  entries end "for B2", "for A6", "for wave 3".

## What waves 1 and 2 left you

- **`src/engine/render/feature/`** is the plugin-facing render interface. It imports no backend
  (`src/engine/tests/renderFeatureImports.test.ts`), and names no canvas type (`surfaceHandleGuard.test.ts`).
- **The features' hooks carry ids** (A2): `casters(out: Sink<DrawableId>)`, `fit(view: ViewInfo)`,
  `fitView(view: FeatureView)`, `prepareViews(views, casters)` returning a `ViewDrawing`, `drawn()` giving
  `DrawnShape`, `afterPlan(plan, arena)`. The Babylon backend resolves an id to its mesh in
  `babylon/drawableIds.ts` (`drawableOf`, `meshOfDrawable`); a view in `babylon/featureViews.ts`.
- **The host's services exist on Babylon** (A3): `BabylonRenderHost` in `babylon/featureHost.ts` over
  `babylon/host{Drawables,Meshes,Materials,Textures,Passes,Lighting,Layers}.ts`, and `makeBuiltin` for eight drawer
  kinds (`hostBuiltins.ts`, `builtin*.ts`; `terrain` throws until A6 gives its shape). Limits: declared passes draw
  nothing on Babylon; graph materials ignore `setValue` and `setTexture`.
- **Plugin features are built through the host** (`featureSet.ts` calls `buildFeature`/`buildWarm`): a factory marked
  with `defineRenderFeature` gets the `RenderHost`; any other gets the Babylon host as before. Decals, lines and
  tilemaps are moved (A4): read one of them as the pattern, and `pluginRenderFeatureImports.test.ts` as the guard a
  moved plugin must pass.
- **Shader slots** (A11): `SlotContribution` and the 47 slots in `render/feature/slots.ts`, `slotRegistry.ts`
  (`lintContribution`), `babylon/slotInjection.ts`, `babylon/babylonSlots.ts`; `MycoMaterialPlugin` takes an optional
  `slotContribution()`. The move script is `tools/render-core-stages/movePlugin.mjs` and the three lists are
  `tools/render-core-stages/materialPluginLists.json`. A contribution carries no uniforms or textures yet, and
  `prepareDefines` has no neutral form.
- **Layout revision 6 is frozen** (`native/render/crates/render-abi/src/**`, `src/engine/render/core/abi.generated.ts`,
  the layout tests). If you need a field, a table, a flag or a constant that is not there, do not add it: say exactly
  what you need in your report (name, type, where). Revision 7 is declared before wave 4.
- **A new wasm export is the coordinator's to add.** Write its Rust body as a plain `pub fn` in your own module (not
  `#[no_mangle]`), test it there, and name the export, its arguments and its class (section 5.1) in your report.
- **The stages** `lod` (B4), `occlusion` (B5), `lights` (B9) run in `render-core` and are **off** in the built module
  until revision 7 gives them their inputs (`set_selecting`, `set_occluding`, `set_lighting` are plain functions, not
  exports). `batch/lists.rs` (B6a) builds the lists from `CullOut`, `LodOut`, `OcclusionOut`. The frame's order is
  scene, cull, occlusion, lod, batch, lights, casters, skin, passes (`frame.rs`, which you do not edit).
- **The page host** (`src/engine/render/core/`): `Handles.ts` (`reserve`), `Results.ts` (all eight result kinds,
  `frameStats`), `ViewRequests.ts` (`add`, `plan`, `planned`), `ImportSlots.ts`, `DrawableWriter.ts` (B2's, stubs
  today: `hostSurface.test.ts` lists them; the coordinator removes a line when its method is built). A task fills its
  own file; it does not edit `CoreHost.ts`, `CoreMemory.ts` or `feeds.ts`.
- **Packets** merge (B17: `scene/packet/merge.rs`, export `packet_merge`).

## Rules

- **Your files are the ones your brief lists.** A file another task or the coordinator owns is read, never edited; a
  change you need there goes in your report as exact text. `docs/**`, `package.json`, lockfiles, `Cargo.toml`,
  `Cargo.lock`, `native/render/build.mjs`, `render-core/src/{lib,frame}.rs`, `render-wasm/src/lib.rs`,
  `render-plan/src/lib.rs`, `CoreHost.ts`, `CoreMemory.ts`, `feeds.ts`, `BabylonRenderer.ts`, `Graphics.ts`,
  `flags.ts`, `tests/e2e/**` are the coordinator's.
- **A fake of an interface is a caller of it.** If you rename, remove or add a member that existing code reads on an
  interface (a host, a surface, a feature, a hook), run
  `grep -rln "<member or type name>" src --include=*.test.ts` and run every test file that fakes it. Two tests broke
  at wave 2's end this way.
- **Never commit `src/engine/render/core/wasm/**`** (or any other committed wasm folder). You may rebuild locally to run
  a test; run `git checkout -- src/engine/render/core/wasm` before each commit.
- **Format only the files you edited** (`rustfmt <file>`), never `cargo fmt --all`: it rewrites files no task touched.
- **Behaviour unchanged for a game.** Every `Graphics.renderCore` switch is off by default and stays so. With the
  switches off the engine does what it did; with one on, the picture is the same. An acceptance that says "the picture
  unchanged" is covered by the coordinator's browser run at the milestone's end (SM2, after this wave): say in your
  report what that run must look at.
- **Data layout.** State in columns; on a per-frame path no heap object, hash lookup or comparison per drawable.
  `reserve` allocates; `run` and every per-frame TypeScript path allocate nothing. Keep per-frame TypeScript state in
  typed arrays or whole numbers (a number read from a field in unoptimised code is boxed). A typed-array view of the
  core's memory is never kept across a call that can grow it.
- **SIMD is the default path.** Add no scalar-only loop over drawables; no fused multiply-add; no new Cargo or npm
  dependency.
- **Equals the TypeScript.** Where your acceptance says a result equals an existing implementation, test against
  vectors produced from that implementation (committed under `native/render/testdata/<stage>/`, with the script that
  wrote them and its own `vitest.config.mts`; the check compares lines, not bytes), not against numbers you derived.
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
  check:filenames`; `npx vitest run` on the test files of what you touched **and of every folder that imports what you
  changed**; and the guards `src/engine/tests/renderFeatureImports.test.ts`, `pluginRenderFeatureImports.test.ts`,
  `surfaceHandleGuard.test.ts`, `coreImports.test.ts`, `babylonImports.test.ts`, `domainImports.test.ts` (the last can
  time out on a cold cache: run it again alone before reporting it).
- Rust tasks, in `native/render`: `cargo test -p <your crate>` as you go and `cargo test --workspace` before you finish
  (308 pass at the wave's base). If you changed what the built module does: `node native/render/build.mjs`, then
  `node native/render/test.mjs` (37 pass at the base), then revert the wasm folder.
- Before your last commit, report the size of `native/render/target` and run `cargo clean` there.

## Report (at most 450 words)

Branch and commits. Every file touched. What you built, by name. The checks, with their numbers. Which tests you showed
fail without the change. Each place the design was silent or wrong and what you chose. **Each export, layout field or
line in a coordinator's file you need,** as exact text. What no task owns that you found. What you could not verify.
What the coordinator's browser run should look at. The days a person would have taken (human-days, not agent time).
