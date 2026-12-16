# Render program: build log

## Owner decisions

- 2026-12-16: "Build it all … rivals unreal … I trust you to make decisions." Success means a game like Cyberpunk 2077
  running at High.
- 2026-12-16: Fable may be used for highly complicated tasks or high thinking, "sparingly". Planned use: the M3 (GPU-driven geometry), M5 (many lights) and M6 (dynamic GI) designs only.
- 2026-12-16: Milestones stay on `claude/serene-archimedes-d4piom`; no merges to master. The owner measures on their laptop on 2026-12-17, so the benchmark and its run script should be ready by then.

## M1: render queues (ADR 0779)

- 2026-12-16:
  - ADR 0779 and the audit were committed.
  - Contracts committed: `render/renderQueue.ts`, with a test, and `render/babylon/queues.ts`.
  - Wave 1 launched with T1 (queue decisions and sorting) and T2 (the surface description).
  - The M2 design (ADR 0780: temporal upscaling, dynamic resolution, the night-city benchmark) runs alongside it.

## Lessons

(none yet)
