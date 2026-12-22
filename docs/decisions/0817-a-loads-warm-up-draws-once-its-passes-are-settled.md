# 0817. A load's warm-up draws once its passes are settled

- **Status:** Accepted (2026-12-22: under the owner's instruction in chat to follow Unreal's design here and build it,
  and then to look into what 0816 left open); amended by 0818 (the World's first frame waits too, and the variant report is quiet during a load)
- **Date:** 2026-12-22
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0080 and 0816 §6: when a load's warm-up starts to draw, and in what order)
- **Related:** 0080, 0154, 0616, 0698, 0699, 0785, 0815, 0816

## Context

ADR 0816 §6 draws the warm-up again when the passes that draw meshes change. That makes the result right, and it showed
what the warm-up had been doing: a load's warm-up started to draw its meshes at once, while the lazy features its
content needs (ADR 0154) were still loading. The decals feature brings the decal buffer, and with it the geometry
pass's normal target (ADR 0785 §6, 0815); on the tech demo's Low tier nothing else asks for that target. So the first
batch, up to 256 meshes behind a loading screen (ADR 0698 §1), was drawn and compiled for a geometry pass the scene
never has. Before 0816 the variants the scene does have then compiled in play; after it, the whole batch is drawn a
second time. Either way the first compile is waste: each new shader is preprocessed on the page's thread, and its
pipeline compiles in the GPU process, which a compile that is no longer wanted cannot be taken out of.

On the measured machine (an integrated GPU, Low tier) the load reached its 15 s deadline with 259 warm-up draws and 98
pipeline compiles pending. How much of that time this waste was is **not measured**: the warning did not say what the
phase had done.

Unreal decides a pass's layout from project settings, so its precaching never compiles for a layout the project does
not use. Ours follows the scene's content (0699, 0815), which is known when the load's content and features are.

## Decision

**1. A warm-up's draws are queued once every lazy feature its content needs has loaded.** `PipelineReadiness.warm` holds
its items until the features' promises settle, then queues everything at once. Held, the warm-up counts as busy, so a
load's shaders phase does not end before its draws were queued (it could, when the first items drained before a
feature loaded). A feature that fails to load gives nothing and holds nothing.

**2. Features' own items are built before meshes.** A feature's item can bring a pass too (a warm decal batch asks for
the decal buffer when it is built). First in the queue, they are in the first batch, so the frame that places it
settles the passes before anything is drawn.

**3. A batch that has not drawn is not drawn twice.** When the passes change, the warmer leaves out the items of a
batch placed and not yet drawn (the frame that changes the passes rebuilds the graph instead of running it): they draw
once, under the new passes.

**4. The deadline's warning says what the shaders phase got done:** the seconds it had, the frames drawn, the shaders
made and the milliseconds of preprocessing they took, and the pipelines compiled. The next run on a slow GPU shows
which of the three costs took the time.

## Alternatives considered

- **Ask for the decal buffer while the warm content has decals** (as `warmsPlanar` does for planar receivers). The
  buffer's provider is the decals feature itself, which is not there until it loads; and each feature that brings a
  pass would need its own flag in the renderer.
- **One batch for the whole load.** Every material and decal batch would exist on the first frame, but only after
  the features loaded, which is rule 1 again, and the progress bar would move once.
- **Lengthen the deadline, or let it run while the phase makes progress** (Unreal's loading screens wait for
  precaching). It may be the right call for slow GPUs, but it is the owner's: it trades a longer load for a steadier
  start. Rule 4 gives the numbers to decide with.

## Consequences

**Positive**
- A load no longer compiles a geometry-pass variant per material for a layout the scene never has.
- The shaders phase cannot end while a feature's items are still to come.

**Negative / costs**
- **Not run on a GPU**: the saving is reasoned from the code, not measured.
- The first warm draw waits for the features' chunks: a frame or so from a build, longer from a dev server.
- Rule 2 orders by kind, not by what brings a pass: a mesh whose material brings one (skin, with subsurface
  scattering; hair) can still be in a later batch than meshes drawn before it. In a World's first scene the live
  scene's materials already exist when the warm-up draws, so the passes are settled; see the open question.

## Open questions

- **A scene swap** warms the incoming scene under the outgoing scene's cameras and content. When their passes differ,
  0816 §6 draws everything again after the swap, behind the loading screen. Warming under the incoming scene's own
  cameras needs views made from saved data.
- **The deadline's policy** (the third alternative), once rule 4's numbers are in.

## References

- Code: `src/engine/render/babylon/pipelineReadiness.ts` (`queueSettled`, `shadersDone`),
  `src/engine/render/babylon/warmUp.ts` (`PipelineWarmer.rewarm`, `Batch.sources`).
- Tests: `src/engine/tests/pipelineReadiness.test.ts`.
