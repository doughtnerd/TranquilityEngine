# Render core, the stages after the proof: ground rules for every agent

Every brief of [the plan](2026-12-render-core-stages.md) points here. **Read
[the proof's ground rules](2026-12-render-core-proof-ground-rules.md) whole first: they all hold.** This file is what
changed since, and what the proof's build taught.

## What changed

- **The coordinator alone edits** (replacing the proof's list): `docs/**`; `package.json`, `package-lock.json`,
  `playwright.config.ts`; `native/render/Cargo.toml`, `Cargo.lock`, `native/render/build.mjs`; every committed wasm
  folder; `render-core/src/lib.rs` and `frame.rs`, `render-wasm/src/lib.rs`, `render-plan/src/lib.rs`;
  `src/engine/render/core/CoreHost.ts`, `CoreMemory.ts`, `feeds.ts`, `flags.ts`; `src/engine/render/Graphics.ts`; the
  per-frame call site in `BabylonRenderer.ts`; `tests/e2e/render-core-lists.spec.ts`. Your module's line in a `lib.rs`
  and your method's signature in `CoreHost.ts` are already there (the plan's seams T3 and T4): fill your own file. If
  a signature is wrong, stop and report.
- **`render-abi` has one writer a wave**, named in your brief or not you. A layout you need that isn't declared is a
  report, not an edit.
- **You may rebuild the core's wasm locally** (`node native/render/build.mjs`, Node on `PATH`) to run TypeScript tests
  against your Rust change. **Never commit `src/engine/render/core/wasm/`**: the coordinator rebuilds it after the
  merge. Its source-hash test will fail in your worktree after a Rust change; say so in your report.
- **Off by default** now means: until a field of `Graphics.renderCore` (ADR 0829) or a row of the default table turns
  it on. You never flip a default and never edit the table.
- **Stage (a) changes no behaviour.** A plugin migrated to `render/feature` draws the same picture; a difference is a
  defect in the migration.
- **No new public API** beyond what your brief names with its record's number.

## What the proof taught (each cost a round)

- **A test that shows a fix fails on the old source.** Say how you showed it (the source file checked out at the base
  commit, the test run, the file restored). "It would fail" is not a showing.
- **Exercise every option a switch or call offers,** not the default alone, and every row kind your code handles
  (static, skinned, mirrored, instanced, cluster).
- **An allocation on a steady frame is a defect even when the test passes alone.** V8's lower tiers box a number read
  from a field or produced by arithmetic. Keep per-frame state in typed arrays or whole numbers; run a steady-frame
  test with `--no-maglev` and with `--no-turbo-inlining` before you report it green.
- **A view over the core's memory is stale after any call that can grow it.** Re-acquire it; a test forces a growth
  between two frames.
- **Ids, indices and units are stated at every boundary** between Rust and TypeScript: which side owns the id, whether
  an index is into the table or the frame's list, metres or the origin-relative frame.
- **A wait has a time limit.** Any loop that waits (a build, a process, a file) gives up after a stated time and says
  so.
- **Don't start a browser, a dev server, a bench or the full Vitest suite.** One agent's timed run is noise in every
  other agent's checks.

## The worktree

- Check your top level contains `/worktrees/agent-` before your first edit, and branch from the commit your brief
  names (`git merge-base --is-ancestor <base> HEAD`).
- Build only the crates you need (`cargo test -p <crate>`); report your `target/` size.
- No `cd` to an absolute path, no `git -C`, no heredoc that writes a file, nothing written outside your worktree but
  the scratch directory your brief names.

## Your report

As the proof's ground rules have it (at most 300 words), with two additions: the human-days you judge a person would
have taken for the task, beside its planned days; and each place the design or your brief was wrong or silent.
