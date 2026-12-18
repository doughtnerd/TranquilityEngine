# 0798. Lights report their changes; the rig re-mirrors only those

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (extends 0793's dirty-mark pattern to `Light`)
- **Related:** 0043, 0793, 0796

## Context

The Night City bench has 569 lights. The Babylon light rig (`render/babylon/lighting.ts`) re-read every field of
every Light each frame and set each Babylon light from them: about 1 ms of the 1.65 ms `syncLights` took, on frames
where no light changed. Unreal marks a light component's render state dirty when a property is set
(`MarkRenderStateDirty`) and the render thread updates only the marked ones; Godot's `RenderingServer.light_set_*`
calls push each change. `MeshRenderer` already reports its changes the same way (ADR 0793).

## Decision

1. **`Light`'s fields are reporting accessors** (`@field … accessor`), as `MeshRenderer`'s are: a write of another
   value calls `_fieldChanged`, which bumps the Light's `_version`. Reading and writing them is unchanged for scripts,
   scenes and the editor.
2. **The rig keeps, per mirrored Light, what it was mirrored from**: its version, its node's `tVersion`, its colour
   (compared by value, since `color.r = …` changes it in place without a write), whether it was active and slotted,
   and the rig's epoch. A point, spot, area or ambient Light that matches is left as it is.
3. **The rig's epoch** grows when what every light depends on changes: the quality tier (or its version), whether the
   many-lights pass traces, whether baked lights are out (lightmaps), the clustered container, and the render origin.
4. **Directional lights and lights with an IES profile are mirrored every frame**: the sky and the shadow fit move
   directional lights, and a profile's peak candela arrives when it loads.

## Consequences

- A/B at Ultra (four alternating rounds, fresh pages): CPU 21.4 -> 20.8 ms, frame 28.7 -> 28.0 ms.
- Anything new that changes how a Light is mirrored without a field write, a move or one of the epoch's inputs must
  join the epoch (or the Light's version).
- Spreading a Light (`{ ...light }`) no longer lists its fields: accessors live on the prototype. Nothing in the engine
  did; one test did and now reads the Light itself.

## Alternatives considered

- **Compare every field each frame and skip the setters.** Already done for the boxed setters; the reads themselves
  were the cost.
- **A global change log of Lights** (as `MeshRenderer._changes`). The rig walks every Light anyway (cookies, shadows,
  the many-lights feed), so a per-Light version is as cheap and has no capacity to overflow.
