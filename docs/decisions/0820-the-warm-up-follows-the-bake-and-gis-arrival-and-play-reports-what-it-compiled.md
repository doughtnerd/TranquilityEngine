# 0820. The warm-up follows the bake and GI's arrival, and play reports what it compiled

- **Status:** Accepted (2026-12-22: under the owner's instruction in chat to follow Unreal's design here and build it;
  found from the owner's Cinematic-tier log of the build with 0819); amended by 0821 (its context is corrected: GI starts on the first frame, and what came late was each pass's first output)
- **Date:** 2026-12-22
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0690 §7: which renderers warm lightmapped; 0816 §6: what the mesh passes' key holds;
  0818 rule 2: when the variant report is quiet; 0819: what counts as a phase standing still)
- **Related:** 0080, 0616, 0690, 0698, 0699, 0784, 0816, 0818, 0819

## Context

The owner ran the tech demo on its Cinematic tier (an integrated GPU, editor play mode, the build with 0819). The log
had three things in it.

- The load still ended at 15 s: "1 frame(s) drawn, 163 shader(s) made in 6683 ms, 0 pipeline(s) compiled" in 17.5 s.
  The first frame alone outlasted the deadline, so the run was first looked at after it, had seen no unit done, and
  0819 counted that as a load that had stopped.
- Five and a half minutes in, at the harbour master's office (where the owner saw the tour's biggest recompile), the
  fish stall's materials were reported: their lit variant with `MYCO_GI`, `MYCO_MANY_LIGHTS` and the subsurface targets,
  and their geometry pass variant. The stall is lightmapped. Dynamic GI (ADR 0784) turns a scene's lightmaps off when
  it starts (`setLightmapsInactive`), which is when its distance field arrives, some time into play. Every lightmapped
  renderer then draws another variant, and every lit material compiles GI in. The camera's geometry targets were the
  same before and after (SSGI and SSR had asked for them), so 0816 §6's key did not change and nothing was warmed
  again: each material compiled when the tour first showed it.
- On Low the owner saw 13 shaders compile mid-tour with nothing in the log. The report is quiet while the warm-up has
  background variants pending or draws queued (0698 §4, 0818), in play as well as behind a loading screen.

Reading the warm set against the tech demo's bake showed a fourth: a scene with a bake warmed every `contributeGI`
renderer lightmapped only. Of the scene's 1178 such renderers the bake holds 1096. The other 82 (the cliffs, the
rocks, the trees) draw the plain variant, which the load never warmed: 9 mesh and material combinations.

## Decision

**1. A scene's warm set follows its bake's renderers.** A `contributeGI` renderer warms lightmapped, at the scale of
each atlas the bake placed it in, only if the bake holds it, under the key the World reads (`lightmapNodeKey`: the
node's ids from the scene's top down). One the bake leaves out, or a model with a mesh the bake left out, warms plain.

**2. GI and the many-lights pass are part of the mesh passes' key** (0816 §6). When either starts, every warm item is
drawn again under it, in the background, instead of each material compiling when a camera first shows it.

**3. Time the page's thread was held counts against no phase** (0616's stall, 0819's deadline). A run's own timer
coming over a second late shows it: no timer runs during a frame that makes shaders for seconds.

**4. In play the variant report counts instead of going silent.** While the warm-up still draws and the scene is on
screen, what the scene draws with a new variant is counted, and one line says how many and names the first once the
warm-up is done. Behind a loading screen or a held frame it stays silent (0818).

**5. A change of the mesh passes during play is said**, once per change, with the passes before and after. By ADR 0699
passes follow the scene and the tier, so such a change is either a feature arriving late or a fault, and the line
names it.

## Alternatives considered

- **Turn lightmaps off and compile GI in from the first frame, by the tier's rules, before the field arrives** (what
  0699 asks, and Unreal's way: Lumen is a project setting, and a surface's shader doesn't depend on whether its data
  is ready). It removes the second compile and the wasted lightmapped warm draws. It needs GI's passes and material
  code to run without a field, and the scene is lit without indirect light until the field arrives. Not done blind:
  see the open questions.
- **Warm both variants of every baked renderer.** Twice the load's shaders for a case one rule covers.
- **Keep the report silent in play.** The owner had compiles on screen and nothing to send.

## Consequences

**Positive**
- The cliffs, rocks and trees are warmed in the variant they draw.
- On a tier with dynamic GI, materials out of view when GI starts are compiled in the background, not at the tour's
  camera changes.
- A first frame longer than the deadline no longer ends the load.
- A log from play says how many variants compiled late, and whether the passes changed and how.

**Negative / costs**
- **Not run on a GPU.**
- On a tier with dynamic GI the load still warms lightmapped variants that GI's arrival replaces, and everything is
  compiled a second time then, in the background, with the frame-rate cost the owner measured while compiles run.
- A scene whose bake is out of date warms the plain variant of what the bake lost, as the World draws it.

## Open questions

- **GI from the first frame** (the first alternative): the variant and the passes by the tier's rules, GI's textures
  empty until the field arrives, or the load waiting for the field. It needs a GPU, and the choice of what the scene
  shows meanwhile is the owner's.
- When GI's field arrives on the measured machine, and whether it is ever rebuilt in play: rule 5's line will say.
- 0818's: the cost of the shaders themselves.

## References

- Code: `src/engine/scene/warmUp.ts` (`lightmapBake`, `bakedVariants`), `src/engine/render/passPlan.ts`
  (`meshPassesKey`), `src/engine/core/phaseRun.ts` (`HELD_MS`), `src/engine/render/babylon/warmUp.ts`
  (`VariantReport.quiet`), `src/engine/render/babylon/pipelineReadiness.ts` (`meshPasses`, `afterFrame`).
- Tests: `src/engine/tests/warmUp.test.ts`, `passPlan.test.ts`, `pipelineReadiness.test.ts`,
  `src/engine/core/phaseRun.test.ts`.
