# 0715. Draw caching dropped: the frame's cost is per-object work, not draws

- **Status:** Accepted
- **Date:** 2026-12-10
- **Deciders:** Chris Carlson
- **Supersedes:** 0714
- **Related:** 0542, 0710, 0711, 0713

## Context

ADR 0714 set out to cache static draws as WebGPU render bundles, starting with shadow passes. Its estimate (15–20 ms
of a 93 ms frame) came from a profile taken while the shader warm-up was still compiling the High tier's variants, and
under the CPU profiler, which inflates small per-call work.

Phase 1 was built as a spike: a shadow map's static casters (hardware-instanced masters included) replayed Babylon's
per-draw bundles while their mesh, material, effect, instances, uniform buffers and the light's values were unchanged.
It worked: about 140 of 170 sun-shadow draws a frame replayed, and the cascades read back texel-identical to uncached
ones at three tour stations. Measured on the built editor (headless Edge, High, tour paused in the tavern, warm-up done):

| | Cache off | Cache on |
|---|---|---|
| Sun cascades (`shadow0`) | 2.07 ms | 1.63 ms |
| Whole frame (median) | 45.1–45.6 ms | 45.4–46.0 ms |

Every frame-graph pass together (`geometry0` 4.4 ms, `render0` 3.4 ms, `shadow0` 2 ms and the small ones) is about
12 ms of the 45 ms frame. The main thread is never idle, so the frame is CPU-bound, but most of the CPU goes to loops
over every scene object each frame, not to draws. The scene has 1,866 Babylon meshes, 1,409 of them `InstancedMesh`
props. Hiding the 1,426 static opaque ones took the frame from 44 to 26 ms. That saving comes mostly from the
per-object work the hidden meshes skip, not from their draws. In the steady-state profile the largest items are each
1–4 %:

- per-cascade caster tests over every batch instance (`meshBatches` expander, ADR 0542), 3–4 %;
- the renderer's per-frame pass over `scene.meshes` (default layer and probe list, `afterPhase`), 2 %;
- per-view mesh preparation (`meshesFeature.prepareViews`), 1.5 %, and per-mesh sync (`syncMesh`, `meshMaterials`);
- Babylon's per-pass active-mesh evaluation and the shadow casters' bounds;
- light-to-mesh resyncs every frame (`_resyncLightSource`).

## Decision

- We won't cache draws. The phase-1 spike isn't merged: it saves under 1 % of the frame for a cache whose keys must
  track Babylon's uniform buffers, instance buffers and light values (any missed key draws a stale shadow).
- Frame-rate work targets per-object, per-frame work instead, as Unity's GPU Resident Drawer and Unreal's static
  scene proxies do: static props stop being one scene object each, and per-frame loops visit only what changed.
  Each change is measured on the built editor with the warm-up finished, and recorded in the tech demo build log.

## Alternatives considered

- **Keep phase 1 anyway.** Under 1 % for a correctness risk.
- **Phase 2 (per-view uniforms in shared buffers, cached colour and depth passes).** Those passes are about 8 ms in
  all, and binding is only part of it; a large refactor for a few milliseconds.

## Consequences

**Positive**
- No new cache to keep correct.
- The next work aims at what the frame spends: object count and per-frame loops.

**Negative / costs**
- 0714's analysis and spike are discarded work (the spike's source is kept out of the repository).

## Deprecates

ADR 0714.

## Open questions

- How far static `InstancedMesh` props can become thin-instance batches (0542 already batches some), culled per batch.

## References

- [0714](0714-static-draws-are-cached-as-webgpu-render-bundles-per-pass.md) and its findings.
- Tech demo build log, 2026-12-10.
