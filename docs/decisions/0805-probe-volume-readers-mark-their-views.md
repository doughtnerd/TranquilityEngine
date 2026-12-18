# 0805. The probe volumes' readers mark their views

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0804 §3)
- **Related:** 0784 §5, 0804

## Context

0804 keeps current only the world probes something read. The probe volumes' readers (the main view's fog and blended
draws, planar views, probe captures) sample the published volume textures from their own shaders and stamp nothing, so
0804 counted the two nearest probe clipmaps as always in use, wherever the cameras looked. Lumen has its translucency
volume mark the radiance cache probes it reads.

## Decision

Each frame the world task tells GI the scene's cameras' four side planes (Babylon's frustum planes, pointing in; no
near or far plane, which reversed and infinite depth make unreliable), up to 8 cameras (`GI_READER_VIEWS`; more, or none
told, and every probe counts as seen). A probe is in use when it was read in the last 64 frames or lies within a cell's
diagonal of some camera's view (`giSeenByReader`): every point a camera can draw, fog included, reads only probes so
near. A probe seen this way is in use like a read one, so its rays stamp the voxels they hit. The two near clipmaps no
longer count as in use by themselves.

## Consequences

- Night City (Ultra): world-probe trace 1.22 -> 1.01 ms, the frame 24.9 -> 24.7 ms; screenshots match.
- A camera's view is a cone without a far plane: probes far out in it count as seen though only far geometry would read
  them. A camera rendered later in the frame (a planar view) gives last frame's planes; the cell margin covers its move.
