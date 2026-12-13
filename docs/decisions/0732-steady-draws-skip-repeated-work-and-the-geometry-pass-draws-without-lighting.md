# 0732. Steady draws skip repeated work, and the geometry pass draws without lighting

- **Status:** Accepted
- **Date:** 2026-12-13
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0081, 0675, 0730, 0731

## Context

After ADRs 0730 and 0731 the tech demo's Cinematic frame is limited by the main thread: about 60 ms of JavaScript in a 62 ms frame. About 42 ms of that is the frame graph's passes. The most expensive was the geometry pass (depth, normals, velocity), at about 19 ms for 242 draws, against about 12.5 ms for the lit opaque pass. The sun's cascades took about 4.4 ms.

The profile showed work whose result was thrown away or was the same as last frame's:

- The geometry pass drew with the lit materials' full setup: lights, shadow maps, environment, probes, lightmaps, fog.
- Babylon asks every draw of every pass whether it is ready and works its shader defines out again, even when nothing marked them dirty.
- Babylon copies and uploads every instance's matrices in every pass, moved or not.
- The transparent pass readied and sorted over a thousand meshes to draw about fifty.

## Decision

- **Geometry-only passes** (`render/babylon/geometryOnly.ts`). While the geometry pass and the depth write-back pass draw, or check readiness, the scene has no lights and no environment. The engine's shading plugins ask `drawsGeometryOnly(scene)` and leave their code and bindings out.
- **Steady draws** (`render/babylon/steadyDraws.ts`). A PBR draw that was ready stays ready while its defines are clean and its material, effect and draw conditions (instancing, clip planes, colour write and so on) are the same. Plugins are still asked, since they may wait for a texture. An instanced mesh's matrices are uploaded only when an instance moved, came or went, and once more on the next frame so that previous matrices (velocity) catch up.
- **The transparent pass** gets only the meshes that blend (`scenePasses.ts`).
- Height fog and fog volume uniforms are bound only to effects compiled with them.

## Alternatives considered

- **Babylon's own freezing** (`material.freeze()`, `freezeWorldMatrix`, frozen active meshes). It needs someone to say what is static and to unfreeze it on each change. The engine can see what changed.
- **Snapshot rendering (WebGPU render bundles).** It saves far more per draw, but needs the set of draws to stay the same; culling, levels of detail and streaming change it most frames. It stays open, below.
- **A separate, simple material for the geometry pass.** It would repeat every material's displacement, alpha test, skinning and normal mapping.
- **Dropping small meshes by tier.** It saved about 1.7 ms at most in Cinematic, for a visible change.

## Consequences

**Positive**
- Measured by alternating the old and new builds in the harbour view: the geometry pass takes about 12 ms instead of 19, all passes about 35 instead of 43, and the frame 58–63 ms instead of 65–69.
- The geometry pass's shaders are smaller, and need fewer textures and uniform buffers.

**Negative / costs**
- The frame is still limited by JavaScript, at 16–17 frames a second on the test machine.
- It relies on private Babylon members (`_lightsEnabled`, `_environmentTexture`, `_updateInstancedBuffers`, `_instanceDataStorage`), so a Babylon upgrade has to check them. The unit tests draw through Babylon and fail if they change meaning.
- A new shading plugin has to ask `drawsGeometryOnly`, or its cost comes back in the geometry pass.

## Deprecates

Nothing.

## Open questions

- What is left is spread out: about 50 µs for each of some 650 draws, 10 ms syncing the world to the renderer and 6 ms of simulation. Reaching 30 frames a second needs fewer draws, or draws replayed from render bundles.

## References

- Build log, "Less JavaScript per frame" (2026-12-13).
