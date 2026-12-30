# crowds3d: the reference harness's crowd fixture

A project for the reference harness (`tools/render-core-frame/`) that shows one object kind, **crowds** (ADR 0786 §4:
many animated agents drawn in groups, impostors at distance), for core-frame task **D8c′**: one crowd of 42 agents on
four lanes, a lane a drawn tier, held still: from the camera out, skinned meshes that cast shadows, the skinned far
tier, the vertex animation and animated impostors, under one cascaded sun casting PCF shadows, on a plain ground that
receives. Nothing else the core frame
cannot draw: lit opaque materials, no transparency, post effects, particles, sky, water, UI or navigation. Every file
here but this README is made by `node tools/render-core-frame/fixtures/crowds3d.mjs`; change the script and run it
again, never the files.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/crowds3d --out test-results/crowds3d-export
node tools/render-core-frame/run.mjs --project crowds3d   # the rest from its entry in fixtures/index.mjs
```

Crowds draw only on WebGPU with compute and `indirect-first-instance` (`clusterDraws.ts` 425-431). The plugins it
needs (`myco.crowds`, `myco.animation`) are first-party and on by default (`project.json` disables none).

## Holding the crowd still

The harness starts the World paused (`project.mjs`: `timeScale` 0), so every step of the crowd has dt 0: agents spawn
on its first step (`populate` does not depend on dt) and neither steering nor animation moves them after
(`sim.ts` `step`; the test steps ten more times and finds every agent where it was). Where each agent stands, its
heading, colour variant and walk phase come from the crowd's seed (a mulberry32 stream, `sim.ts` `trySpawn`), so every
load draws the same crowd, each agent frozen at its own moment of the walk. Two conditions of the engine hold this:

- **The crowd must start on the World's first step.** A spawn is refused where the renderer says it is in view
  (`sim.ts` 266), and the renderer first says what is in view when it draws (`crowdDraws.ts` 260): on the first step
  nothing is, so all 42 spawn there (the target, 42 m of lanes at one a metre, is under the 64 spawns a step allows).
  The set and lanes are JSON, read with the project, so the crowd starts on that step; if a load ever started it later,
  agents in view would be refused and the crowd would come up short. Not verified without a browser.
- **The tier record must not change after the start** (a changed tier restarts the crowd, `crowdService.ts` 164): the
  harness's tiers share the crowd fields (High's: density 1, tier distances 1, shadows `near`), so switching between
  the harness tier and its shadow tier does not restart it. Not verified without a browser either.

## What is baked, and how

`models/walker.glb` is a skinned figure of six boxes (legs, body, head, arms; 1.68 m), seven bones, each box skinned
wholly to one, and one clip, `Walk` (1 s, legs swinging 28° and arms 22°, in place), written as glTF binary by the
script. **The crowd bakes are made by the engine's own crowd bake, run in Node** (`bakeCrowdFiles`): the walker loaded
by the scene's model loader as the editor's Bake crowd reads it (`plugins/crowds/editor/bakePorts.ts` `readBakeModel`),
then Bake crowd's steps (`plugins/crowds/editor/bakeCrowd.ts` `bakeModel`: palettes, the reduced far skeleton, the
vertex animation, the impostor; `src/engine/models/crowd/`), written beside the model as `walker.glb.crowdclips`,
`walker.glb.crowdvat` and `walker.glb.crowdimpostor`. One difference from the editor's bake: the impostor atlas is baked
at **4 frames a clip, 32 × 64 texel tiles** (8 directions as §4.2; the editor bakes 16 frames of 64 × 128), so the
fixture stays under a megabyte (the editor's layout would make an 8.4 MB atlas for one clip). The file records its
layout and the renderer reads it from there (`crowdDraws.ts` 476). Run in Node the bake says once that the Animation
plugin is not active to guess the bones' roles: with seven bones every one is kept in the far skeleton either way
(`reduceSkeleton` keeps 24).

## The scene

The camera stands as basic3d's: 2.5 m up at z −8, looking along +Z, 12° down; +X is the screen's right (left-handed:
instances3d.mjs `viewAt`). The sun is
basic3d's, casting; an ambient light of 0.3; no image-based light (an `Environment` with no map and intensity 0, as
basic3d). The floor is 40 × 60 m.

The crowd (`crowd`: `engine.Crowd`, seed 39, room for 48, density 1, range 64 m around the camera) runs on four lanes
(`crowd/lanes.crowdlanes.json`), 2 m wide, both ways, one agent a metre, each across the view. The set
(`crowd/walkers.crowdset.json`) has one archetype, the walker in four colours, with tier distances 1, 11, 17 and 23 m
(`sim.ts` `tierFor`), and each lane keeps clear of them:

| Lane | x | From the camera | Tier | Agents |
| --- | --- | --- | --- | --- |
| z −1 | 3.5 to −2.5 | 6 to 9 m | 1, skinned | 8 |
| z 6 | 5 to −3 | 13 to 16 m | 2, the skinned far tier | 8 |
| z 12 | 7 to −5 | 19 to 22 m | 3, the vertex animation | 10 |
| z 18 | 10 to −6 | 25 to 29 m | 4, impostor cards | 16 |

**Shadows.** An agent casts when the crowds plugin says so, by the quality tier's `crowdShadows`: `near` (High, which
the harness's tiers share) casts tier 1, `all` (Ultra) tiers 1 and 2. So on the harness's tiers the nearest lane alone
casts, on either renderer. The core draws the shadow of any tier that is marked (`render-core/tests/crowds_shadows.rs`);
Babylon draws none for tiers 3 and 4 (`crowdDraws.ts` 538).

## What its test checks

`crowds3d.test.mjs`: the files are the script's (the bakes made again by the engine's bake) and the folder is under a
megabyte; the project loads as `npm run export` reads it (`readProject`, `resolveScene`) with one `engine.Crowd` and
nothing the core frame cannot draw; the bakes decode, hold the walker's clip, its 144 vertices and the impostor's
layout, the card is the walker's height, the atlas has its figures, and the set's clip is what the bake measured
(`withBakedClips` changes nothing); the crowd's own simulation (`sim.ts` `CrowdSim`), started as the crowd service
starts it on the harness's tiers with the camera as its source, spawns 42 agents whose cards are all in the frame at
`scene` and `yaw15`, 8, 8, 10 and 16 on tiers 1 to 4 by the tier rule, each with its own phase, and ten more paused
steps change nothing; the check refuses an agent out of the frame, an agent on another tier than its lane's and a lane
with no agents.

## Not verified without a GPU

That the crowd starts on the World's first step in the player (above); the impostor's shading of the smaller tiles;
the skinned agents' caster twins.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
