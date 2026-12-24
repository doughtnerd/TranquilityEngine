# Render core, proof stage: ground rules for every agent

Every brief of [the plan](2026-12-render-core-proof.md) points here. Read this whole file before you start.

## Where you work

- You work in your own git worktree. Run every command from its root with relative paths. Don't `cd` to an absolute
  path, don't use `git -C`, don't write files with shell heredocs (use the edit tools), and never write under another
  checkout's path.
- **First command:** check that HEAD is the base commit your brief names, or a descendant
  (`git merge-base --is-ancestor <base> HEAD`). A new worktree is often cut from an older commit: if yours is, and it
  has no commits of your own, run `git checkout -B <your branch> <base>` and go on. Stop and report only if it has
  commits you didn't expect.
- Commit early and often on your own branch; work-in-progress commits are fine. Uncommitted work is lost if the
  session restarts. Never push. Never commit to another branch. Never use bare `git stash`.
- Commit messages say what changed and why, end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`, and
  name no model anywhere else.
- Node is not on PATH. Put it there for each command:
  `export PATH="/c/Users/chris/AppData/Roaming/fnm/aliases/default:$PATH"` (Git Bash). Typecheck needs
  `NODE_OPTIONS=--max-old-space-size=6144`.
- **A fresh worktree has no `node_modules`.** Run `npm install`, then `npx patch-package` (the install skips the
  postinstall step; without it typecheck reports 14 svelte errors that aren't yours).
- Temporary files go in the scratch directory your brief names, never in the repository.
- A Rust `target/` directory is large. Build only the crates you need (`cargo build -p <crate>`), and tell the
  coordinator its size in your report.

## Files

- Touch only the files your brief lists. If you need another file changed, say so in your report with the exact
  change; don't make it.
- The coordinator alone edits: `docs/**`, `package.json` and `package-lock.json` (after P1), `native/render/Cargo.toml`
  and `Cargo.lock` (after P1), every committed wasm folder (`src/engine/render/core/wasm/`,
  `src/engine/render/visibility/occlusion/wasm/`, `src/plugins/animation/runtime/wasm/`, `src/engine/tween/wasm/`),
  `src/engine/render/Graphics.ts` and `src/engine/render/core/flags.ts`.
- **Navigation is frozen:** nothing under `native/nav/`, `src/engine/nav/`, `src/plugins/navigation/` or the navigation
  samples. Report a bug there; don't fix it.

## Project rules that bind this work

- Read `CLAUDE.md` first. It overrides this file where they differ.
- **No test-only code:** no member, export, getter, flag or hook that exists so a test can see inside. Tests go through
  the interface callers use. A check that interface can't express belongs in a unit test of the module that owns the
  behaviour.
- **Babylon** is imported module by module, never from the `@babylonjs/core` barrel, and only under
  `src/engine/render/babylon/` (`src/engine/tests/babylonImports.test.ts` enforces it). Nothing under
  `src/engine/render/core/` imports Babylon. No Babylon, wgpu or Rust type appears in the public API (ADR 0010).
- **Off by default.** Everything the proof adds does nothing until a field of `Graphics.renderCore` (ADR 0829) is true.
  With all three false the engine behaves exactly as before and doesn't load the core's module. You never flip a
  default.
- **The data-layout rule** (architecture §1.2): on a per-frame path, no heap object for a drawable, no hash lookup for
  a drawable, no per-row hash or comparison where the dirty log says what changed. State lives in columns.
- **The memory rule:** after any call into the core that can grow its memory, a typed-array view over that memory is
  stale. Re-acquire views; never keep one across such a call.
- **Coordinates:** left-handed, +Y up, +Z forward (ADR 0164). Matrices and their layout must match the TypeScript
  side's; say in your report which convention each new matrix uses.
- **Timing in a test** reads the product's own clock or counters, never a wall-clock tolerance.
- No new dependency (npm or Cargo) beyond those your brief names. No new public API beyond ADR 0829's member.
- Two files in one folder never differ by case alone.

## Checks you run

- `npm run typecheck`.
- The Vitest files of the modules you changed: `npx vitest run <files>`; and the guard tests
  `src/engine/tests/babylonImports.test.ts`, `domainImports.test.ts`, `coreImports.test.ts`.
- `cargo test -p <crate>` for each crate you changed, in its workspace; for wasm-only code, the command your brief
  gives.
- **You don't run:** Playwright, the full Vitest suite, `npm run build`, any bench or timed run, or a dev server. The
  coordinator runs those after the wave merges.
- A test you add for a fix or a rule must fail without it. Say in your report how you showed that.
- Failures in files you don't own: report them, don't fix them.

## Your report

At most 300 words unless your brief says otherwise:

1. Branch and commits.
2. What you did, in plain terms.
3. Every file touched.
4. Checks run and their results (the numbers, not "passed").
5. Where you departed from the brief or the design, and why.
6. Each choice you made that the design left open.
7. What you could not verify.
8. Changes you need in files you don't own.
