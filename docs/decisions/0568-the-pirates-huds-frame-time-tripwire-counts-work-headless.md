# 0568. The Pirates HUD's frame-time tripwire counts work headless; the e2e check becomes a coarse smoke

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0422, 0434, 0522, 0559

## Context

The e2e frame-time check "the Pirates HUD in a running match stays within its frame-time tripwire" (`tests/e2e/ui-css.spec.ts`, `@slow`, limit 14 ms of UI cost a frame) reads wall-clock time: the Stats overlay's Update + Render of the match World with its views on, minus off. On the shared 4-CPU machine the reading swings several-fold with load (3–26 ms at the same commit), so it failed in almost every architecture round without a regression. Each failure was investigated headless and none was real (ADR 0522; wave 17 measured UI sync at 1.41 against 1.44 ms a frame, with equal call counts). ADR 0522's open question proposed a work-count check as the steadier tripwire.

## Decision

1. **A headless work-count test pins the HUD's steady frame.** `src/engine/tests/piratesHudSteadyFrame.test.ts` plays the Pirates sample from its own bootstrap (menu, Practice, the match client World) with a seeded `Math.random`, warms up 300 frames, then over 600 frames as the player runs them (`engine.step`, then a UI core's `sync`) counts, with spies on the functions the engine itself calls:
   - UI syncs (`UICore.prototype.sync`): exactly 1 a frame;
   - element restyles (`UIHostStyler.prototype.resolve`): below 14 (measured 6.8–7.0);
   - style resolutions (the cascade's `resolveStyle`): below 14 (6.8–7.0);
   - attribute writes into the host (`UIHostTree.prototype.setAttributes`): below 15 (7.5–7.6);
   - selector matches (`matchSelector`): below 2200 (1076–1105).

   The bounds are about twice today's counts. Without ADR 0522's skipped unchanged attribute writes the test reads 19.9 restyles, 22.3 resolutions and 3546 selector matches a frame, and fails. It takes about 20 s, so it is in `SLOW_TESTS` (`vitest.config.mts`).
2. **The e2e check stays as a coarse browser smoke at 60 ms** (`TRIPWIRE_MS.piratesHud`), over twice the worst loaded reading. It is kept, not retired: the same test checks the HUD's bars are laid out on screen (ADR 0434), and the browser figure covers what the headless test can't see (Babylon GUI's Canvas2D draw in Render). At 60 ms it catches only a gross cost, such as a view redrawn whole every frame, which load can't produce. A failure there is still judged by rerunning it alone; a suspected regression by the headless test.
3. **Sprites look up import settings once a sync.** `authoredTextureSize(path, texture, settings?)` takes settings the caller has already looked up (the default looks them up); `render/babylon/sprites.ts` passes the ones it reads for slices instead of a second `Assets.importSettings` call.

## Alternatives considered

- **More Stats readings in the e2e check.** Rejected: load moves the median itself, not just its spread.
- **Retire the e2e frame measurement.** Rejected: its browser-only coverage is worth a loose bound, and the layout checks stay either way.
- **Count allocations.** Not done: V8 heap figures in Node move with GC timing and the warm-up's garbage, so a bound on them would be as noisy as the timing it replaces.
- **Exact counts.** Rejected: the match's timers (the lobby's transport settles between frames) move the counts by a few per cent between runs.

## Consequences

**Positive**
- A UI regression in the HUD (a lost cache, a subtree restyled every frame, selectors matched again) fails a deterministic test, with the counts in its message, instead of a load-dependent timing.
- The e2e round no longer fails on machine load.

**Negative / costs**
- The headless test doesn't see draw cost; only the coarse e2e bound does.
- A feature that adds HUD work on purpose has to raise a bound, with a reason here.

## Deprecates

The 14 ms Pirates HUD tripwire (now 60 ms, a smoke). The control mapper's 8 ms tripwire is unchanged.

## As built

`src/engine/tests/piratesHudSteadyFrame.test.ts`, `vitest.config.mts` (`SLOW_TESTS`), `tests/e2e/ui-css.spec.ts` (`TRIPWIRE_MS`), `src/engine/render/babylon/authoredTextureSize.ts` and its test, `src/engine/render/babylon/sprites.ts`, the architecture skill's frame-time paragraph.

## References

ADR 0522 (its harness and open question), `tests/e2e/ui-css.spec.ts` ("frame time"), `docs/plans/2026-11-ui-svelte-program.md`.
