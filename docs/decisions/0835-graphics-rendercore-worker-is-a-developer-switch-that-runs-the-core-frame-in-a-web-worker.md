# 0835. `Graphics.renderCore.worker` is a developer switch that runs the core frame in a web worker

- **Status:** Proposed (2026-12-26; built by seam S0c of milestone CM2 the same day, while the owner was away: the
  switch is off by default and one line removes it)
- **Date:** 2026-12-26
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0834 (decision 7: the worker hosts the core frame as soon as the frame exists), 0829 (the developer
  switches on `Graphics.renderCore`: this adds one to its list), 0828, 0010

## Context

ADR 0834 builds the render core's frame whole behind `Graphics.renderCore.frame` and says (decision 7) that the worker
hosts that frame early. The worker's code existed since task W1 (`src/engine/render/core/worker/`) and nothing could
reach it: no switch, no build entry. Pacing, input, resize and device loss in the worker (CM2's tasks W4′, W9′, W5′)
can only be built and checked on a frame that runs there.

## Decision

- **One more developer switch, `Graphics.renderCore.worker`** (boolean, off by default, not saved, read once when a
  World's renderer is made, as ADR 0829's switches are). With `frame` on, the core frame runs in a dedicated web
  worker on the page's canvas, handed over as an `OffscreenCanvas`. With `frame` off it does nothing and says
  nothing.
- **Where the page cannot host it** (no `Worker`, no `OffscreenCanvas`, no `transferControlToOffscreen`), the World
  draws the core frame on the page and the console says why, once.
- **It goes when the worker's default is decided** (the cut-over, CM7, or stage (e) with the other switches): a
  shipped game does not choose a thread by a switch.

## Alternatives considered

- **No switch: the worker whenever `frame` is on.** The page's frame is the one the reference harness captures and
  the one Android keeps (ADR 0834, decision 9); both paths must stay reachable until the cut-over.
- **A value of `frame`** (`"page"` or `"worker"`). It would change an accepted switch's type for a temporary choice.

## Consequences

- Positive: the worker tasks are built on the real frame; the smoke spec runs a played World on the worker from CM2.
- Negative / costs: one more public name to remove later; a World on the worker cannot have its canvas's pixels read
  on the page (captures go through the core).

## Deprecates

Nothing.

## Open questions

- Which thread is the default at the cut-over, per platform (ADR 0834, decision 9, keeps Android on the page until
  the worker is checked on a device).

## References

- `src/engine/render/core/flags.ts`, `src/engine/render/createRenderSurface.ts`, `src/engine/render/core/worker/`
- `tests/e2e/render-core-frame.spec.ts` (the third case), `docs/plans/2026-12-core-frame-cm2.md` (seam S0c)
