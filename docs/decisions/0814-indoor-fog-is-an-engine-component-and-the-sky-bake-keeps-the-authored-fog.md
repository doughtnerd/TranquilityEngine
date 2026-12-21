# 0814. Indoor fog is an engine component, and the sky's bake keeps the authored fog

- **Status:** Proposed
- **Date:** 2026-12-21
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0071, 0110, 0675, 0701, 0712, 0729, 0809, 0811, 0812, 0813

## Context

Analytic fog (distance fog, height fog, and all fog on a tier without volumetric fog) isn't shadowed. A `lit` Fog
carries the sun's and the sky's light, so a room fogged like the land around it fills with bright murk. 0812 fixed this
where fog is volumetric: the walls shadow it. Where it is analytic, the tech demo's tavern used a sample script,
`techdemo.IndoorFog`, which rewrote the scene Fog's `density` and `heightFogDensity` while the main camera was in a box.

Three things were wrong with that:

- **Every game with an interior needs it**, and it lived in one sample.
- **It changed the Fog.** The sky's lighting is baked from the Fog (0809), so each door crossing baked it again on Low
  (0811 and 0812 list this as open). A script reading `fog.density` got the thinned value.
- **Its box ignored the node's rotation and scale**, and it did nothing for linear fog.

What other engines do: Unreal's Exponential Height Fog is global, and its Local Fog Volumes only add fog. Epic's forum
answers are a trigger volume or Blueprint that changes the global fog indoors, which is what the sample did. Unity HDRP
has it built in: a local Volume with a Fog override, blended by where the camera is.

## Decision

1. **`IndoorFog` is an engine component** (`engine.IndoorFog`, `render/components.ts`, exported from `myco`; Create >
   Effects > Indoor Fog). A box around its node:
   - `size`: metres (x, y, z), centred on the node, before the node's scale. The node's rotation turns it.
   - `factor`: how much of the World's fog is left inside, 0 to 1 (default 0.05).
   - `blendDistance`: how far inside the box, in metres, the fog has thinned all the way (default 0: at the faces).
     Measured inward, so `size` is the room and nothing thins outside it.
2. **It changes how the Fog is drawn for the camera, not the Fog.** A camera inside sees the World's analytic fog as if
   everything were `factor` times as far: that share of an exponential fog's density and of height fog's density, and a
   linear fog's `near` and `far` that much longer. Several zones: the one that leaves the least wins. The rule is
   `render/indoorFog.ts` (`indoorFogWeight`, `indoorFogShare`, `indoorFogScale`), plain maths over the zones' matrices.
3. **Only where fog is analytic.** While volumetric fog runs (the Fog's `volumetric`, a grid on the tier, a frame
   graph), the share is 1: its shadows keep it out of a room (0812). This is the sample's rule, now decided by the same
   test the fog feature uses (`volumetricFogRuns`, `babylon/indoorFogShare.ts`). Fog volumes aren't thinned.
4. **The sky's bake keeps the authored fog.** The fog feature (`babylon/fog.ts`) thins the scene's fog, and the drawn
   sky thins its height fog by the same share (`skyFog`'s fourth argument), so the horizon still meets the geometry.
   The bake's fog is not thinned: the fog outside is still there. Crossing a door no longer bakes the sky's lighting.
5. **The camera is the main view's** (the feature's `viewCamera`, else the scene's active camera), as for the choice of
   fog volumes. Fog is one set of values a scene per frame, so a second view drawn that frame shares it.
6. **The tech demo's tavern uses the engine component** on its Room Haze node (`size` 2 × 2 × 2 under the node's scale
   6.6 × 1.8 × 5.6: the same 13.2 × 3.6 × 11.2 m box). `samples/techdemo/scripts/behaviors/IndoorFog.ts` is removed.
7. **In the editor** a zone has an icon and its box as a wireframe (`babylon/editorIcons.ts`).

## Alternatives considered

- **Leave it a sample script** — what Unreal projects do. Not chosen: it recurs in every game with an interior, and a
  script can only reach the fog by changing the Fog, which bakes the sky again.
- **A general volume-override system (HDRP's Volumes)** — any setting overridden by region. Far larger than the need;
  fog indoors is the one case that has come up.
- **A subtractive FogVolume** — fog removed along each pixel's ray through the box, right for a view from outside too.
  Costs every fogged pixel a box intersection, and seen from outside the walls hide the room anyway.
- **Blend outward from the box, as HDRP does** — then `size` has to be smaller than the room, or fog thins for a camera
  walking past the building.
- **Fade over time** (the sample's `fadeSeconds`) — depends on frame time and pops at a camera cut. The tavern used 0.

## Consequences

**Positive**
- Any game gets indoor fog by adding a component; no script.
- No sky rebake at a door on any tier. The Fog's fields stay as authored for scripts and bakes.
- A rotated or scaled building's zone follows it. Linear fog thins too.
- No per-frame allocation: the zones are walked by index and the share is one number.

**Negative / costs**
- **Low's indoor ambient light changes.** The sky's lighting indoors used to be baked again with the thinned height
  fog; it now stays the outdoor bake. Outdoors and on the volumetric tiers nothing changes.
- One share a frame, from the main view's camera: a planar reflection or second camera outside the room is drawn with
  the main camera's fog, as before.
- A node with an `IndoorFog` isn't a static partition entry (`STATIC_COMPONENTS`), so it streams as an actor.
- Not checked on a GPU; no e2e spec has run on it.

## Deprecates

`techdemo.IndoorFog` (the sample script): removed. Its `fadeSeconds` has no successor; use `blendDistance`.

## Open questions

- Per-view fog, so a reflection or a second camera gets its own share.
- Whether `IndoorFog` should join the static partition entries.

## References

- `src/engine/render/indoorFog.ts`, `indoorFog.test.ts`; `src/engine/render/babylon/indoorFogShare.ts`, `fog.ts`
- `src/engine/render/sky/skyFog.ts`, `src/engine/render/babylon/sky/BabylonSky.ts`
- `src/engine/tests/renderFeatureAdapters.test.ts`, `techdemoStations.test.ts`, `babylonEditorDrawing.test.ts`
- Epic forums, "Remove fog from a local area"; Epic docs, Local Fog Volumes and Sky Lights (Real Time Capture);
  Unity HDRP, Volumes with a Fog override.
