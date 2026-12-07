# 0692. The load phase run moves into the core, ending the scene → render edge

- **Status:** Accepted
- **Date:** 2026-12-07
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0503, 0511, 0616

## Context

`npm run deps -- metrics` (2026-12-07) showed one SDP violation and one cycle among engine domains, both from a
single edge: `engine/scene/SceneManager.ts` imports `engine/render/phaseRun.ts` (ADR 0616's run through a load's
phases with deadlines). `engine/scene` (I = 0.13) depended on `engine/render` (I = 0.58), and render depends on scene
176 times. `phaseRun.ts` has no renderer types: its only import is `core/loadProgress`, and its own header says the
scene loader and the renderer both use it.

## Decision

We will move `phaseRun.ts` and its test from `engine/render/` to `engine/core/`, beside `loadProgress.ts`, which it
already builds on. The scene loader and `render/babylon/pipelineReadiness.ts` import it from the core. Names and
behaviour are unchanged; the core guard (`coreImports.test.ts`) still passes, since the module imports only the core.

## Alternatives considered

- **A port in scene that render implements.** Inverts the edge, but the module isn't a renderer concern to inject; it
  is a shared, pure rule, which is what the core holds.
- **Move it into `engine/scene`.** Render would then import scene for it, which it already does, but readiness phases
  aren't a scene concept.

## Consequences

**Positive**
- `engine/scene` no longer depends on `engine/render`: the domain level has no SDP violations and no cycles.

**Negative / costs**
- None beyond the moved paths.

## Deprecates

`src/engine/render/phaseRun.ts` (moved to `src/engine/core/phaseRun.ts`).

## Open questions

None.

## References

`src/engine/core/phaseRun.ts`, `src/engine/scene/SceneManager.ts`, `src/engine/render/babylon/pipelineReadiness.ts`.
