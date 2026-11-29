# 0539. A directional Light flagged `sun` places the procedural sky's sun, unless a `Sky` component runs the clock

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0114's and 0393's "the sky drives the light" for a flagged Light)
- **Related:** 0112, 0114, 0164, 0393

## Context

With a procedural sky (0112), the sky drives the World's sun Light (0114): direction, colour and intensity come from the
sky's time of day. Flagging a Light `sun` (0393) says which Light that is, but rotating it then changes nothing: the sky
overwrites its direction every frame. The owner reported this as a defect: an author who marks a light as the sun and
turns it expects the sun to move, as in Unity, where the procedural skybox follows the Sun Source's rotation, and Unreal,
where the sky atmosphere follows the Atmosphere Sun Light's.

## Decision

We will let the **flagged** sun's rotation place the sky's sun.

- While an enabled directional Light is flagged `sun`, the sky's sun is where that Light shines from: the sky reads it as
  `manual` placement, so the disc, the atmosphere, the bake and the light's colour and intensity all follow
  (`skyPlacedBySun`, `engine/render/sunLight.ts`, read by the renderer's sky and by `Sky.sunDirection`,
  `moonDirection` and `light`). The Environment's `rotation` and the sky's north offset don't move it.
- A `Sky` component that sets a time of day (`timeOfDay` ≥ 0) or runs a day cycle (`daySpeed` ≠ 0) keeps placing the sun
  by its clock and driving the Light, flagged or not.
- With **no Light flagged**, nothing changes: the sky places its sun and drives the brightest directional Light.
- The Sky panel says when the open scene's flagged sun overrides its Sun position settings. The scene view's arrow on a
  directional Light points the way it shines as lit, so a driven Light's shows the sky's direction.

## Alternatives considered

- **A third sky placement, "sun light"** — explicit, but rotating the flagged light still does nothing until a setting in
  another asset is found: the reported defect.
- **The light always wins, flagged or not (Unity)** — every scene with a sky and a plain directional light would lose its
  time of day.
- **The sky writes the light's rotation back** — 0114 rejected it: the document and the World would disagree.

## Consequences

**Positive**
- Rotating the sun in the scene view moves the sun.

**Negative / costs**
- A scene with a flagged sun and a sky looks different: its sun follows the light's rotation instead of the sky's time.
  No sample flags one.
- A script changing `sky.settings.sun` has no effect on the sun's place while a Light is flagged; `timeOfDay` does.
- Turned below the horizon, the light hands over to the moon, as at any other sunset (0114), so it then shines from
  the moon's direction.

## Deprecates

Nothing.

## Open questions

- None.

## References

- `src/engine/render/sunLight.ts`, `src/engine/render/babylon/sky/BabylonSky.ts`, `src/plugins/sky/runtime/Sky.ts`;
  tests in `src/engine/tests/sky.test.ts`.
