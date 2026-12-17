# No-GPU program (2026-12-17)

The owner asked (2026-12-17): "build everything that can be built without a GPU. Don't stop until complete." This plan
lists that work, from an inventory of ADRs 0779–0786's build plans against the render program log, the status rows
and `git log`. Ground rules for workers: [2026-12-render-program-ground-rules.md](2026-12-render-program-ground-rules.md).
At most two workers run at once (4 cores, 15 GB; typecheck needs about 6 GB).

**Not in this program (GPU-only):** wave-0 spikes that measure, A/B timing runs and bench gates, visual captures and
their review, TAA's retirement (0780 W3-B, gated on capture parity), tuning from G0 numbers. The owner runs these on
the laptop; each wave's report gives the command.

## Waves

| Wave | Work | State |
|---|---|---|
| 1 | W1-A lighting/shadow per-frame allocations (CPU pass 4's open list). W1-B the three Vitest failures on master, `subsurfaceSampleCount` test-only export, `viewValues` cookie names, asset kinds | merged |
| 2 | W2-A mesh feature and material-library allocations (CPU pass 3's open list), `DrawKey.receiveDecals`. W2-B `.mycoclusters` by range, page fetches without a promise each, ADR 0788 (`Graphics.clusters`, `FrameStats` counters), 0784 wave-2 leftovers (`setTerrain`, ray counters, `texture3d` in `visibility.ts`), the export's redundant `.sdf` | |
| 3 | 0782 wave 3: T10 mover rule, T16 SMRT, T17 fog through coarse pages, T18 debug views, T19 menu/Profiler, T20 sun bands and pool-pressure bias, T21 bench flags (and the night city's `virtualShadows`). 0783: T19 extra-lobe ratio, T23 area lights, T24 debug views, T25 menu/Profiler, T26 bench flags (and `manyLights`) | |
| 4 | 0782 wave 4: T22 spot and point maps, T23 per-camera slots and local SMRT, T24 local lights' requests. 0784 wave 3: T22–T32 | |
| 5 | 0782 wave 5: T25 cluster pairs, T26 Babylon-path casters. 0783 wave 3: T20–T22. 0784 wave 4: T33–T42 | |
| 6 | 0783 wave 4: T27–T30, then T31. 0784 wave 5: T43–T48. 0781 wave 5 (local-light cluster shadows, probe captures, render-texture cameras, picking through `readId`) | |
| 7 | 0785 wave-2 leftovers (render-texture, area-light and cube cookies; transmittance-only fog for additive decals; graph `decal` target; planar Gaussian blur and visibility view; replayed-draw guard; thick transmission) and wave 3 (T20–T25) | |
| 8 | 0786 contracts and wave 1 (T1–T11) | |
| 9 | 0786 wave 2 (T12–T19) | |
| 10 | 0786 waves 3–4 (T20–T33, T35; T34 waits on the owner's review) | |
| 2c | Visibility allocations (`visibility/views.ts`, the service, `pass.ts`, levels, pixel rects), `BabylonProbes.captures()`, `applySlotOverrides`, water events; override-copy late textures and `emissiveTexture` following. Records: skinned renderers in the warm set (0080 extension), first-draw define preparation for skinned bodies | |
| end | implementation status, master, laptop commands (owner, 2026-12-17: nothing that renders runs in the cloud session, so the affected e2e specs, captures and bakes are handed over as laptop commands) | |

## Owner calls flagged, not blocking

- D46 (0782 wave 1's deviations from the ADR) still awaits the owner.
- 0786 D12, the f64 core (T8): accepted as designed; built in wave 8 unless the owner says no.
- 0786 T34 (relevancy by cell) waits on the owner's review: not built.
- ADR 0788 (`Graphics.clusters` public) is Proposed; built as "Proposed (built, awaiting acceptance)".
