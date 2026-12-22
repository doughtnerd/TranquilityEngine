# 0819. A load goes on past its deadline while its phase gets work done

- **Status:** Accepted (2026-12-22: the owner chose it in chat, from the three options 0818 left open); amended by 0820 (time the page's thread was held isn't a phase standing still)
- **Date:** 2026-12-22
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0616 §1: the load's deadline)
- **Related:** 0080, 0120, 0616, 0698, 0817, 0818

## Context

ADR 0616 §1 gave a load two guards: a phase without progress for 5 s counts as done, and the whole load counts as ready
15 s after its assets are in, whatever its phases do. The second was written against a load that hangs. On a slow GPU
it ends loads that are working. The owner's run of the tech demo on its Low tier (an integrated GPU, 2026-12-22) reached
the deadline with the shaders phase mid-flight: in 16.6 s it had made 285 shaders (8.5 s of preprocessing on the page's
thread) and 230 pipelines, with 126 pipelines compiling and 268 warm-up draws still to come. The scene was then shown,
and the rest compiled during play: the frame rate dropped each time a batch of compiles began, and draws appeared late.

Unreal's and Unity's loading screens wait for shader precompilation to finish; a game that shows the level early does
it by choice.

## Decision

**A load ends at its deadline only when its phase is not getting work done.** A phase is getting work done while one of
its units (a warm-up draw, a pipeline, a probe capture) was done in the last 5 s (`PHASE_STALL_MS`), or the phase
before it has just completed. While that holds past the deadline the load goes on, and it counts as ready at the latest
120 s after its assets are in (`LOAD_LIMIT_MS`), whatever its phases do. The limit is a guard against work that never
ends, not a budget.

- The total changing is not work: a phase whose list only grows still ends at the deadline.
- The 5 s stall rule is unchanged and still applies before and after the deadline.
- The log says so: once when a load passes its deadline, with what it waits on (for the shaders phase, 0817's measures),
  and once when it is ready, with how far past the deadline. Ending at the limit, or when work stops after the
  deadline, warns as the deadline did.
- The rule is `PhaseRun`'s, so an activation's readiness follows it too.

## Alternatives considered

- **Keep 15 s.** The measured machine then always starts the scene mid-compile.
- **A longer fixed deadline.** Either still too short for some machine, or long for a load that hangs.
- **No limit**, as Unreal. A fault that keeps a phase producing units would hold a game on its loading screen for good.
- **A project setting.** Possible later; a rule that needs no tuning comes first.

## Consequences

**Positive**
- A scene is shown once its shaders are made, on machines where that takes longer than 15 s.
- The log gives the load's real time and where it went.

**Negative / costs**
- **Not run on a GPU.** How long the tech demo's load now takes on the measured machine is unknown; by the measures
  above, roughly twice as long as before on a first run.
- A load that is slow but working keeps its loading screen up for up to two minutes.
- The editor's play mode waits the same way.

## Open questions

- The load's cost itself (0818's open question): preprocessed shader source kept between runs and shipped with an
  export, and fewer variants.
- Whether the limit, or the choice to wait at all, should be a project setting.

## References

- Code: `src/engine/core/phaseRun.ts` (`PhaseRun.tick`, `LOAD_LIMIT_MS`).
- Tests: `src/engine/core/phaseRun.test.ts`.
