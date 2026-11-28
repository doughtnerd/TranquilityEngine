# 0477. One tile animation frame rule

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0437

## Context

Two modules worked out which frame a tile animation (ADR 0437) shows at a given time:

- The renderer (`tilemapRenderer.ts` `frameAt`) built cumulative frame ends and then wrapped the time with
  `((t % total) + total) % total`.
- The tileset editor's preview (`tileAnimationLogic.ts` `frameAt`) instead subtracted each duration in turn from the
  wrapped time.

They agreed on empty lists, zero totals, negative times and non-finite times. They disagreed on boundaries:

- Subtracting builds up float error. With frames of 0.2, 0.05 and 0.1 s, the time 0.25 is the end of frame 1, but
  `0.25 - 0.2` is `0.04999999999999999`, so the preview stayed on frame 1. The renderer showed frame 2.
- The renderer's wrap had float error of its own: it added a whole loop before taking `%`. With frames of 0.1 and 0.3 s,
  `(0.1 % 0.4 + 0.4) % 0.4` is `0.09999999999999998`, so the renderer stayed on frame 0 at the end of frame 0. It also
  scheduled its next change 2e-17 s later.

## Decision

We will use one rule, in `src/plugins/tilemaps/runtime/tileAnimation.ts`. The editor imports it:

```ts
tileAnimationTiming(animation): { ends, total } | null  // running-sum ends; null: no frames, or no total time
tileLoopTime(timing, t): number                         // t within one loop, [0, total)
tileFrameAt(timing, t): number                          // the frame showing at t (loops; not finite → last frame)
tileFrameRemaining(timing, t): number                   // seconds until the frame changes
```

- A frame lasts from the previous frame's end up to, but not including, its own end. The ends are running sums, as the
  renderer had them.
- The loop wrap is `t % total`, which is exact. Only a negative remainder adds `total`, and if that rounds up to
  `total` the result is 0. This replaces the renderer's add-then-`%` wrap.
- A duration that is not a positive number counts as 0. The tileset parser already drops such frames and the editor
  refuses them, so this only matters for hand-built data. Such a frame keeps its index but never shows.
- The renderer keeps `timing` on its `TileAnim`. The editor preview shows frame 0 when there is no timing.

## Alternatives considered

- **Keep the renderer's function as it was and export it.** Rejected: its wrap is wrong on positive boundaries, and the
  renderer is where it shows most.

## Consequences

**Positive**
- The editor preview and the game show the same frame at the same time. A time on a frame's end shows the next frame
  in both (`tileAnimation.test.ts`).

**Negative / costs**
- Behaviour changes: the preview's boundary frames (above), and the renderer's frame at exact positive boundaries
  whose wrap used to round down.

## Deprecates

Removed: `frameAt` and `loopDuration` in `tileAnimationLogic.ts` (`loopDuration` had no caller other than its test), and
the renderer's private `frameAt` and the wrap inside `nextChange`.

## As built

- `src/plugins/tilemaps/runtime/tileAnimation.ts` (+ `tileAnimation.test.ts`).
- Callers: `tilemapRenderer.ts` (look building, chunk build, `animate`, `nextChange`) and `TileAnimationEditor.tsx`
  (`AnimationPreview`).
