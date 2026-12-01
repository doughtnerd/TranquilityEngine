# 0641. Failed frame-graph builds retry with a doubling wait; water clocks wrap seamlessly; a missing generator says so

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0075, 0250, 0274, 0360, 0459, 0555, 0636

## Context

Wave 31 follow-ups found three faults in places with no rule for them:

- **Frame graph.** `BabylonFrame.render` rebuilt its frame graph only when the layout key changed. When a build
  failed (Babylon's `buildAsync` rejecting, or a task throwing while the graph was being made) the key was already
  stored, so nothing rebuilt it until a camera, effect or size changed: the screen stayed undrawn. A throw while making
  tasks also escaped `render`. Each failure logged the whole error, and the failed graph was never disposed.
- **Water clocks.** The water passed its clock to the shader wrapped at 10,000 s. The detail ripples (`normalDetail`)
  hash their value noise from the raw cell index; in f32 that noise only roughly repeats, so the ripples jumped at the
  wrap. The wake shader read the same wrapped clock: its Kelvin waves (phases advancing 3 and 2 rad/s) jumped by a
  phase of 20,000 rad there, and its grain like the ripples.
- **Studio generator screen.** ADR 0636 left open that a typed URL or a stale hand-off can name a generator the open
  project lacks; the generator editor then drew nothing.

## Decision

**Retry a failed frame-graph build with a doubling wait.** `src/engine/core/frameBackoff.ts` holds the rule as a small
library class:

```ts
class FrameBackoff {
  constructor(first = 30, max = 1920);
  readonly pending: boolean; // the last try failed
  failed(): void;            // next wait: `first`, else twice the last (≤ max)
  reset(): void;             // success, or new inputs: start again from `first`
  due(): boolean;            // once per frame: true when the wait is over
}
```

`BabylonFrame` resets it when the layout key changes (a new layout builds at once, as before) and on a successful
build; a failed build (task construction or `buildAsync`) calls `failed()` and disposes the failed graph; on a frame
with the same layout, `due()` starts the retry. So the same layout retries 30 frames after the failure, then 60, 120,
… up to 1,920 frames (about 32 s at 60 fps) between tries. Each distinct error text is logged once per frame graph
(`onceWarner` with `console.error`, ADR 0555), not on every retry.

**Wrap water clocks only at a period where the pattern is back where it started.** The CPU wraps in doubles; the
shader never sees a large time (as `gerstner.ts` does for wave phases):

- `src/engine/render/water/ripples.ts` holds the ripple shader (`RIPPLE_SHADER`: `mycoRippleNoise`,
  `mycoRippleSlope`). Its hash reads the cell index modulo `RIPPLE_CELLS` (100), exact in f32, so the noise repeats
  exactly; `rippleTime(t)` wraps at `RIPPLE_PERIOD` (10,000 s), where each layer's drift (0.11, 0.07, 0.05, 0.13
  cells/s) is a whole number of `RIPPLE_CELLS`.
- `wakeShader.ts` hashes the same way (100 cells) and `wakeTimes(t)` returns two clocks: the grain's, wrapped at
  10,000 s (drifts 0.31, 0.17, 0.23, 0.41 cells/s), in `mycoWake.z`, and the Kelvin waves', wrapped at 2,000π s (whole
  turns of both phases), in `mycoWake.w` (unused before).

**Say "not found" for a generator the project doesn't hold.** `missingGenerator` (generatorScreen.ts) is the generator
file the editor targets that the project's files lack. `GeneratorPanel` shows an `EmptyState` "Generator not found"
for it, with Close (`closeGeneratorFile`: drops it and clears the route's asset) when the route opened it alone; a
Clip that plays a missing file says which playlist plays it, with no action.

## Alternatives considered

- **Retry every frame** — a build that fails for a lasting reason (a device limit) would rebuild 60 times a second.
- **Retry once, then give up** — a transient failure (a lost device that comes back, a texture not ready) would still
  leave the screen undrawn.
- **Water: pass the unwrapped clock** — f32 holds about 3 decimal digits of seconds at a few hours; ripple motion
  would stutter after a long session.
- **Water: wrap at a common period of everything** — the Kelvin phases' periods are irrational multiples of the noise
  drifts; no common period exists, so the wake gets two clocks.

## Consequences

**Positive**
- A frame graph that fails to build keeps trying and draws once it can; the console gets one line per distinct error.
- No visible jump in the water's ripples or wakes at any time.
- A typed URL to a generator the project lacks explains itself instead of a blank panel.

**Negative / costs**
- Ripple and wake noise repeat every 100 cells (about 286 m and 111 m for the two ripple layers; their sum every
  2 km). Before, it repeated every 50 cells in x and 100 in z in exact arithmetic (not in f32); the look is otherwise
  unchanged.
- A retry rebuilds the whole graph (the clear colour shows meanwhile, as on any rebuild).

## Deprecates

The raw `console.error` per failed build in `frameGraph.ts`, and `time % 10000` in `render/babylon/water.ts` (removed).

## Open questions

None.

## As built

- `src/engine/core/frameBackoff.ts` (test `frameBackoff.test.ts`); `src/engine/render/babylon/frameGraph.ts`
  (`BabylonFrame.rebuild` / `addTasks` / `buildFailed`); test `src/engine/tests/babylonFrame.test.ts` "a frame graph
  build that fails".
- `src/engine/render/water/ripples.ts` (test `ripples.test.ts`, which also covers `wakeTimes`);
  `src/engine/render/water/wakeShader.ts`; `src/engine/render/babylon/water.ts`.
- `src/studio/screens/playlists/generator/generatorScreen.ts` (`missingGenerator`, `closeGeneratorFile`),
  `GeneratorPanel.tsx`; test `generatorScreen.test.ts`.
- Same wave, no record needed: `src/engine/tests/uiAnimationPerf.test.ts` times frames in process CPU time with a
  hang-only timeout; the animation network state's per-play `started`/`stopped` key sets became one `handled` record
  per slot (`features/network/state.ts`, `client.ts`).
