---
name: architecture
description: Myco Engine's rules for module design and dependencies - deep modules, few explicit dependencies that point toward stable code, contracts and ports at boundaries, guard tests - plus the measuring tools (npm run deps) and the wave process for architecture refactor rounds. Use whenever you add a feature, a module or a folder, move or split code, add an import across folders or domains, review a design, or the user asks for a refactor, an architecture or dependency pass, "another wave/round", maintainability or code-quality work, or the dependency map.
---

# Module design and dependencies in Myco Engine

This is how the codebase is kept changeable. It applies to every change, not only to refactor rounds: a new
feature should land already shaped this way, so later rounds don't have to untangle it. Read `CLAUDE.md` and
`docs/README.md` first; decisions are recorded with the `adr` skill.

## The mindset

**Deep modules.** A module puts a lot of behaviour behind a small interface. When knowledge (a format, a rule, a
calculation, a constant) is copied across files, move it behind one interface, delete the copies and make every
caller use it. Prefer one module that owns a concept over helpers sprinkled where they were first needed.

**Outgoing dependencies: few, explicit, toward stable code.** The owner's guidance:
- *Depend on abstractions.* Define the interface your code needs (a port: types plus a setter or a constructor
  parameter) and let outside code provide the implementation. Examples: `ModelImporter` (ADR 0504), the UI draw
  contract (0505), `SceneInstantiator`, `registerImportSection`.
- *Keep boundaries clear.* Core rules stay apart from frameworks, IO, services, and Babylon/three/Rapier/Howler.
- *Pass in what you need.* Parameters and constructor arguments, not reaching into globals or building
  collaborators deep inside.
- *Avoid unnecessary libraries.* Check what the repo already has before adding a dependency (that needs an ADR).
- *Keep modules focused.* Split unrelated responsibilities so each part needs fewer collaborators. A file that
  imports from many folders, or runs past ~1000 lines, is usually doing several jobs.
- *Hide external details* behind small adapters (one module talks to the library; the rest talks to the adapter).

The goal is not zero dependencies. It is dependencies that are few, explicit and point toward stable parts.

**Incoming dependencies aren't bad.** The owner's note: "Incoming dependencies are other modules that depend on
your code. Many incoming dependencies can make your code important and harder to change, but they aren't inherently
bad." Never cut them for their own sake. A heavily used module (core, scene, the plugin SDK, `myco`) is fine if it
is stable: a small deliberate interface, few outgoing dependencies of its own, little churn. When you touch one,
keep its interface stable (move internals, not callers' names) and make what it exposes narrower, not wider.

**Direction rules** (each enforced by a guard test; extend the guard when you add a rule):
- `engine/core` depends outward only through listed edges (ADR 0503) — `engine/tests/coreImports.test.ts`.
- The composition root is `engine/boot/`; no engine domain imports it but the apps over the Engine (`engine/editor`,
  `engine/debugLink`), and the former cycles sky→render, scene→localisation, plugins→projectCode stay gone (0511) —
  `engine/tests/domainImports.test.ts`.
- The scene depends on neither animation nor audio (0504); three.js only in `engine/models/` — `threeImports.test.ts`.
- The UI backend draws through `engine/ui/draw/` and reads no UI component (0505).
- Editor widgets read no app state (0506) — `editor/widgets/widgetImports.test.ts`.
- Top-level apps and tools depend one way (0507): `node`, `projectCode`, `launcher`, `export`, `server`, `studio`.
- Babylon is imported module by module — `babylonImports.test.ts`; saved JSON goes through `formatJson` (0500).

**No cycles.** Two folders that import each other are one module in disguise. Break the cycle by moving the shared
piece down (into the more stable side, or a small new module both import), or by turning one direction into a port.

**Splitting a view into components** (Preact with signals): a component whose props are unchanged isn't drawn
again, and the project object and its lists change in place, so a child that reads project state (files, folders,
nodes) must read the version signal that announces the change itself (`docVersion`, `scriptsVersion`…), as its
parent did; otherwise it goes stale (ADR 0550's folder tree did). Check each split-out component for this.

**Tests through the real interface** (CLAUDE.md): no test-only exports, members, flags or hooks. A pure helper that
tests want goes in its own library module that the real code imports.

## Before you add an import across folders

1. Is the target more stable than you (fewer outgoing dependencies, more dependents)? If not, you are pointing the
   wrong way: introduce a port in the stable side, or move the piece you need down.
2. Does it create a cycle? `npm run deps -- edges <target> <you>` shows the reverse edges.
3. Are you reaching into internals? Import the folder's interface (its `index.ts`, contract or public module), not
   a file deep inside another domain. Plugins reach the editor only through the SDK (`myco/editor`).
4. Would passing a value or callback in remove the need for the import?

## Measuring

Run from the repository root (tests, stories, generated code and navigation are excluded):

- `npm run deps -- metrics` — per level (top, engine domains, plugins, editor folders): out/in folder counts and
  instability I = out/(in+out); SDP violations (a stable folder depending on a less stable one; edges into
  declared contracts don't count); mutual dependencies (cycles) with edge counts each way; core's outward edges;
  top fan-out files; biggest files.
- `npm run deps -- edges <fromPrefix> <toPrefix> [limit]` — the file edges behind an arrow, grouped by target.
- `npm run deps -- graph <out.json>` — the raw graph for the dependency map viewer.

Declared contracts (stable interfaces other domains are meant to import) are listed in `CONTRACTS` in
`tools/depmap/graph.mjs`. Add one when an ADR declares a contract or port module; edges that land only in a contract
are expected and drawn dashed on the map.

Report before/after numbers for the boundary you changed: edge counts between the folders, cycles removed, lines
and fan-out of files you split.

## Refactor rounds ("waves")

When the user asks for an architecture round:

1. **Pick targets from evidence.** Run `npm run deps -- metrics` and read the open questions left in recent ADRs
   (their Consequences and the implementation-status rows' "Open:" notes). Good targets: cycles, SDP violations,
   core's outward edges, guard rules with exceptions, the biggest and highest fan-out files, copied knowledge.
   Skip anything in frozen code (navigation, see CLAUDE.md).
2. **One ADR per target**, numbered in sequence, written by the agent that builds it, Status: Accepted.
3. **Parallel worktree agents** (`anthropic-skills:coordinate-subagents`), at most 4 at a time on this machine
   (4 CPUs, 15 GB). Targets must not touch the same files; run conflicting ones in a later batch, branched from the
   merged tip. Each brief names: the base commit, the target and evidence, the ADR number, the rules above, the
   test rules below, and the report format (branch and sha, what changed, bugs fixed with their tests, test
   counts, dropped parts and why, moved paths old → new, before/after metrics, and ready-to-paste rows for
   `docs/README.md`, `implementation-status.md` and `GLOSSARY.md`).
4. **Agents** run `npm run typecheck` and `npm run test:quick -- related <changed files> --run` only — never the full
   suite, never Playwright, one heavy command at a time, logs inside their worktree. `test:quick` leaves out the slow
   suites (audio goldens, loopbacks, soaks, whole-sample plays: `SLOW_TESTS` in `vitest.config.mts`); an agent runs
   one of them only when its change is to that suite's own subject and nothing else can show it. Agents don't edit the three shared
   docs; the coordinator pastes their rows (avoids conflicts) and fixes doc paths for moved files.
5. **Coordinator merges** each branch as it finishes, resolves conflicts, runs typecheck and `test:quick` related on
   the merged changes, then once at the end, before the merge to master: `vitest related` with the slow suites
   included only if the round touched what they cover (audio goldens and loopbacks: audio code), and the affected
   e2e specs (audio e2e: only `audio-mix-smoke` and
   `studio`), plus the story tests of stories that import moved or changed components
   (`npx vitest run --config vitest.stories.config.mts <story files>`; `vitest related` doesn't cover them, and
   they don't load from a worktree whose node_modules is a symlink; `cp -al` of the main checkout's node_modules gives a real one quickly). Slow e2e (`@slow`: exports, thumbnails, long
   play sessions) likewise run once, at that point, and only when the round can affect them. Frame-time tripwires (`ui-css` "frame time") are wall-clock checks: under parallel load they swing
   several-fold, so judge a failure by rerunning it alone (`--workers 1`), and judge a suspected regression by
   counting work per frame headless, not by e2e timings. For the Pirates HUD that count is a test:
   `src/engine/tests/piratesHudSteadyFrame.test.ts` (slow suite; restyles, style resolutions, selector matches and
   attribute writes a frame in a seeded match, ADR 0568), run when a round touches the UI core, host, cascade or the
   sample's HUD; the e2e HUD check is only a coarse 60 ms smoke now. Then a PR to master (`gh api -X POST repos/{owner}/{repo}/pulls` with the title and body in files, `-F body=@file`; merge with `gh api -X PUT .../pulls/{n}/merge -f sha=<head>`; if master moved meanwhile, merge it in, renumber any colliding ADRs, recheck), merge, sync the working branch, and **republish the dependency map** with the
   new graph (`npm run deps -- graph`), adding any new contracts to `CONTRACTS`.
6. Keep going between batches and waves without asking; report at the end with the metrics deltas.

Bugs found along the way are fixed in the same round, each with a test that fails without the fix.
