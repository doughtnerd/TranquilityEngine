# Render core: the core frame's build log

The log of [the core frame's plan](2026-12-core-frame.md). The log of stages (a) and (b) is
[the stages log](2026-12-render-core-stages-log.md); its "Lessons" and "Owner decisions" still bind.

## Owner decisions

- **2026-12-25, option C** ("I see, yes. Switch to c"): no further hand-over stage with Babylon; the core's frame built
  whole and cut over once (ADR 0834).
- **2026-12-25, the cuts** ("Yes, apply those cuts and size the larger lever"): two timed rows a milestone; defaults
  stay off; merge checks once a batch; both browser projects baselined at a milestone's start.
- **2026-12-25, progress reports** say where the current stage sits and list every stage still to come.
- **Standing:** each milestone is merged to local `master` when its checks pass; nothing is pushed; no pull request;
  browser specs at a milestone's end (the smoke spec at a wave's merge); Opus for agents, the strongest model for
  coordination; SIMD unless a significant measured slowdown; no quality traded for speed.

## The baseline for CM1 (2026-12-25, `7d0d73931`, sources unchanged since)

`npm run typecheck` exit 0; `npm test` 2,006 files, 19,971 tests pass, 8 skipped, 1 todo; `cargo test --workspace
--locked` in `native/render` 507 pass, 1 ignored; `npm run build` exit 0; the browser suite 310 pass, 3 on their retry
(`graphics.spec.ts:41`, `shadergraph.spec.ts:208`, `three-d.spec.ts:252`), 2 skipped; the slow project 52 pass, 5 fail
(`lighting.spec.ts:59`, `navsample.spec.ts:60`, `render-bench.spec.ts` forest-thin, `techdemo-sample.spec.ts:146`,
`ui-css.spec.ts:717`; all five fail before the render core's first commit), 1 on its retry, 5 not run.

## The re-plan (2026-12-25)

- **The design revision** (`core-frame.md`, one Opus author): steps f1 to f7, the switch, the reference harness, the
  task table. The coordinator checked its sums and ruled on its open points (R70 to R77).
- **An audit of the code against the table** (one Opus agent, read-only) found twelve things the engine draws with no
  task, in ADR 0832's table as in this one: tasks F16 to F27 and scope named into seven tasks, 59 raw days.
  Spot-checked against the code (the seven files it cites exist; `BabylonRenderer.ts:962`; `postChain.ts:20`).
- **The plan's independent review** (one Opus agent, read-only): twelve findings, all taken (the plan's section 13);
  spot-checked (`backend.rs:1389`, `host.rs:1`, `render-device/src/lib.rs:177`, `passes/mod.rs`). It added task F28.
- **Totals:** 583.4 raw days, 163.9 calibrated person-weeks, 182.7 with the class changes undone. Estimates.
- **Human-days (est.):** the re-plan about 3 (the design 1.5, the audit 0.5, the plan and its review 1).

## Lessons

- **A task table made from a design's pass list inherits the list's holes.** The old group of screen-space passes had
  no task in two successive tables; only an audit from the code found it. Audit from the code before cutting waves.
- **A plan's "files" column is a claim until someone reads the wiring.** The review found four files every pass must
  touch (`passes/mod.rs`, the pipeline source, the surface, `Results.ts`) that no task owned.
