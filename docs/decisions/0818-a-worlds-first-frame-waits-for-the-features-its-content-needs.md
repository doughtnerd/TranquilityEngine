# 0818. A World's first frame waits for the features its content needs

- **Status:** Accepted (2026-12-22: under the owner's instruction in chat to follow Unreal's design here and build it;
  found from the owner's Low-tier log of the build with 0817); amended by 0820 (rule 2: in play the report counts instead of going silent)
- **Date:** 2026-12-22
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0120: what a World's first frames do while a lazy feature loads; 0080: when the variant
  report speaks; completes 0817 rule 1)
- **Related:** 0080, 0083, 0120, 0154, 0616, 0698, 0815, 0816, 0817

## Context

ADR 0817 held a load's *warm-up* draws until the lazy features its content needs had loaded. The owner's next run (the
tech demo, Low tier, an integrated GPU, editor play mode) showed that was half of it. In a World's first scene the
content is live when the first frame runs, and that frame runs the whole frame graph: a "held" first frame (ADR 0120)
is drawn and then covered with the clear colour. So the scene's own meshes were drawn, and compiled, before the decals
feature had loaded: every material once for a geometry pass without the normal target (9:47:22 in the log), and again
three seconds later with it (`+PREPASS_NORMAL +SCENE_MRT_COUNT 2`, 9:47:25, about 45 materials).

The same log gave the first measure of the shaders phase (0817 rule 4): in 16.6 s, **5 frames, 285 shaders made in
8534 ms** of preprocessing on the page's thread (30 ms each), **230 pipelines compiled, 126 compiling and 268 warm-up
draws still to come**. The load cannot reach 15 s on that machine by ordering alone; see the open questions.

It also showed a fault of 0817's: the variant report (ADR 0080) kept quiet during a load only because the warm-up had
meshes waiting for their background variants from the first frame. With the warm-up held it spoke, and logged a
hundred draws behind the loading screen as misses.

## Decision

**1. Before a World's first drawn frame, the frame graph does not run while a lazy feature its content needs is
loading.** The frame is covered with the clear colour, as a held frame is, and nothing is drawn or compiled. It waits
3 s at most (`FEATURE_WAIT_MS`), then draws without the feature. Every lazy feature counts, not only those that hold
first frames (`holdsFirstFrame`): the skinning feature brings skin materials, and with them the subsurface targets.
Once a frame has drawn there is a picture on screen to keep, and nothing waits: a feature first needed in play changes
the passes when it arrives, and 0816 §6 draws the warm-up again.

**2. The variant report is quiet while a load is getting ready, while a warm-up waits for its features and while it
has draws queued**, as well as while background variants are pending. What draws then is not a miss: nobody sees it,
or its warm item is still in the queue.

## Alternatives considered

- **Mark the decals feature as deciding passes, and wait only for such features.** Another flag each feature author
  must know to set; waiting for every feature costs a chunk load behind a covered frame.
- **Plan the geometry pass's normal target from the World's components before the decals feature loads.** It removes
  the wait for this one pass, by teaching the plan about one plugin's component.
- **Let the first frame run and cancel the compiles.** A pipeline compile in the GPU process cannot be cancelled, and
  the shader's preprocessing has been paid by then.

## Consequences

**Positive**
- A World's first frame compiles each material once, for the passes the scene has.
- The load's log shows only the deadline's warning with its measures, not a list of draws nobody saw.

**Negative / costs**
- **Not run on a GPU.**
- The first frame comes a chunk load later; a feature that hangs delays it by 3 s.
- A swap to a scene that needs a feature the World has not loaded still draws the incoming content once before it
  arrives (0817's open question on swaps).

## Open questions

- **The load's cost on a slow machine is the shaders themselves**, by the measure above: about 30 ms of preprocessing
  per shader on the page's thread and about 70 ms per pipeline in the GPU process, for several hundred of each.
  Unreal and Unity pay the first at build time (cooked shader code) and cache the second on disk. Candidates, each
  needing a decision and a GPU to measure on: keep preprocessed shader source between runs and ship it with an export;
  cut variants that differ only by data (a shadow map's light type is three shaders per caster layout); let the load
  wait while the phase makes progress instead of ending at 15 s.

## References

- Code: `src/engine/render/babylon/pipelineReadiness.ts` (`drawFrame`, `afterFrame`),
  `src/engine/render/babylon/featureSet.ts` (`loading`), `src/engine/render/babylon/BabylonRenderer.ts`.
- Tests: `src/engine/tests/pipelineReadiness.test.ts`.
