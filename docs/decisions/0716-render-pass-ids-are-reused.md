# 0716. Render pass ids are reused, so frame graph rebuilds stay the same cost

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Related:** 0075, 0641, 0715

## Context

A profile recorded on the owner's machine (Zen, a Firefox build, tech demo tour) showed frame graph rebuilds taking
0.1–1.5 s each, longer the longer the session ran, about 35 of them in four minutes. The frame graph rebuilds whenever
its layout key changes, and the tour changes it at every camera cut (the key holds the camera), when the arcade
cabinet's screen camera wakes or sleeps, and when the quality tier changes.

Babylon gives every render pass (each shadow map, cascade, object renderer, camera) an id from a counter that only
grows, and each sub-mesh keeps its per-pass state in an array indexed by that id. A rebuild makes about 70 new passes
and releases the old ones, but the arrays keep their length. Every light change walks those arrays for every mesh
(`Light._markMeshesAsLightDirty`), and a rebuild recreates the shadow generators, which changes each light about 8
times. In headless Edge the tech demo had about 2,000 ids after a few minutes and 3.8 million array slots; a forced
rebuild took 92 ms at the first cut and 750 ms a few minutes later, 720 ms of it in that one loop.

## Decision

Babylon (through the project's patch) puts a released render pass id on a free list, and `createRenderPassId` takes one
from it before making a new one. Ids are global across engines, like the counter, so the list is too. A released id is
already cleaned out of every mesh, sub-mesh, particle system and sprite renderer (Babylon's release does that), so a
new pass that gets it starts clean. A double release (Babylon's object renderer can call it with an emptied list) is
ignored.

## Consequences

- The id count stays at what's alive at once (131 after the same tour, against 2,028), and a rebuild costs the same
  every time: about 100 ms in headless Edge (Low, tour), 92–181 ms over 19 rebuilds, against 92 ms rising to 750 ms.
- A pass that kept using its id after releasing it would now share it with a new pass. Babylon releases ids only
  when the owner is disposed or remakes its ids.
- A rebuild still costs about 100 ms, most of it in shadow generators marking lights dirty, and the tour still
  rebuilds at every camera cut. Keeping the graph across a camera change (as Unity and Unreal do) is follow-up work.

## Alternatives considered

- **Not rebuilding at camera cuts:** removes most rebuilds but not the growth (quality changes and the cabinet's camera
  still rebuild), and every pass module would have to take a new camera. Follow-up, not a replacement.
- **Deduplicating `_markMeshesAsLightDirty` within a frame:** an `isReady` check between two light changes would read
  stale defines and could bind a disposed shadow map.
