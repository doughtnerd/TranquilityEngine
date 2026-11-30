# 0560. Core maths and the zone manager are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0012, 0019, 0073, 0162, 0163, 0164, 0170, 0503, 0509, 0555

## Context

Two files were near 900 lines (wave 16):

- `engine/core/math.ts` (888 lines), imported by about 170 files and the source of the public `myco` maths. It held six jobs: scalar helpers (`Mathf`, `DEG2RAD`), vectors (`Vector2`, `Vector3`, live views over engine storage), rays and planes, rotations (`Quaternion`, `Quat`), the `Color` value, and 4×4 matrix maths on `(array, offset)` pairs (`Mat4`, `invertAffine`). The basis-to-quaternion rule was written twice in it (`Mat4.decompose` and `Quaternion.lookRotation`).
- `plugins/audio/runtime/core/zones.ts` (874 lines), the zone manager. Shapes and weights were already `zoneWeights.ts`'s (ADR 0295 shares them with the zone gizmo). Two more jobs sat in the class: planning the active set (ranking, hysteresis, fading) and the kernel cache (one kernel per IR, the budget, LRU, timeouts, the IR service's answers).

Copied knowledge elsewhere: quaternion rotation of a vector in `render/camera.ts` and `audio/runtime/AudioListener.ts`; axis-angle and nlerp in `physics/runtime/Buoyancy.ts`; the affine inverse and point transform in `lines/editor/pointEdit.ts` and `ragdoll/editor/builder/gizmoGeometry.ts` (with a different singularity threshold each).

## Decision

**Core maths.** `math.ts` becomes the one entry point re-exporting focused core leaves, with the same names, so no importer and no `myco` export changes:

- `mathf.ts`: `DEG2RAD`, `RAD2DEG`, `Mathf`.
- `vector.ts`: `Vec2Like`, `Vec3Like`, `Vec2Input`, `Vec3Input`, `Vector2`, `Vector3`, `perpendicular`; internal `readVec2`/`readVec3` and the view storage types.
- `geometry.ts`: `Ray`, `Plane`.
- `quaternion.ts`: `RotationOrder`, `Quaternion`, `QuatLike`, `Quat`.
- `color.ts`: `Color`.
- `mat4.ts`: `Mat4`, `invertAffine`, and `basisToQuaternion(m11…m33, out, o)`, the one basis-to-rotation rule `Mat4.decompose` and `Quaternion.lookRotation` share. `Mat4.transformPoint` accepts any `ArrayLike<number>`.

All six are leaves in the core's import guard (`coreImports.test.ts`). The copies above call the core instead (`Quaternion.rotate`, `Quaternion.axisAngle`, `Quaternion.rotateY`, `Quaternion.nlerp`, `invertAffine`, `Mat4.transformPoint`); `pointEdit.ts` loses its matrix functions and `gizmoGeometry.transformPoint` is a one-line adapter.

**Zone manager.** `zones.ts` keeps the registry, the voice sends, the slot table and ZONE_CONFIG, and composes:

- `zonePlan.ts`: `planZones(zones, maxActive, dt): faded[]`, pure over a `PlannedZone` shape (priority, wet, kernel state, energy; marks `winner`, `challenge`, `rank`, `why`). The manager counts and warns of newly faded zones.
- `zoneKernels.ts`: `ZoneKernels` over `ZoneKernelsDeps` (the IR service, the budget, longest IR, rate, clock, URL resolver, counters, and three hooks into the manager: `held(id)`, `failing(k, message)`, `prepared(k)`). Methods: `listen`, `forZone(ir, preset, current)`, `get`, `touch`, `load(wanted, frameNo)`, `fail`, `checkTimeouts`, `reprepare`, and `rate`.

`ZONE_SWAP_RATIO` and `ZONE_SWAP_SECONDS` stay exported from `zones.ts` (re-exported). None of the new modules is a contract for other domains.

## Alternatives considered

- **Keep `math.ts` whole as one cohesive "maths" module** — its parts have different collaborators (`Color` needs `colorSpace`; matrices need no class) and different readers (most importers want only vectors); one file hid the duplicated basis rule.
- **Split the zone manager by frame stage (sends, slots, config) too** — the slot table, sends and ZONE_CONFIG share the slot array every stage writes; splitting them would pass the whole manager around.

## Consequences

**Positive**
- Each maths module has one job and at most two core neighbours; `math.ts` is 18 lines. `zones.ts` drops from 874 to 700 lines (its imports go from 14 to 16, the two new ones its own parts); `zonePlan.ts` (86 lines) imports nothing and `zoneKernels.ts` (215) two modules, and the manager no longer allocates kernel ids or talks to the IR service beyond constructing its kernels.
- One affine inverse, one quaternion rotation, one basis rule.

**Behaviour changed on purpose**
- `invertAffine` now calls a matrix singular relative to its scale (`|det| ≤ 1e-12 × |c0||c1||c2|`) instead of `|det| < 1e-12`. A node scaled by 1e-4 or less used to have no inverse, so the line point tool wrote world points as local ones and the ragdoll gizmo refused presses; the ragdoll's own copy used 1e-18. Test: `quatMat4.test.ts` "inverts a matrix with a tiny uniform scale".
- Buoyancy's tilt uses `Quaternion.axisAngle`, which normalizes any non-zero axis instead of returning the identity below 1e-12 (a difference far below float precision).

**Negative / costs**
- Six more files in `engine/core/`.

## Deprecates

`pointEdit.transformPoint`/`invertAffine` and `gizmoGeometry.invertAffine` (removed; callers use the core's). The private copies in `camera.ts`, `AudioListener.ts` and `Buoyancy.ts` (removed).

## Open questions

`engine/audio/spatial/baseScene.ts` still multiplies and rotates by array quaternions of its own (`qmul`, `rotate`); `editor/shapeKit3d.ts` and `animation/runtime/features/ik/frame.ts` keep tuple and Float64 rotations for their own storage. Moving them onto core helpers needs array-form quaternion functions in `quaternion.ts`.

## As built

`npm run deps -- metrics`: `engine/core/math.ts` (888 lines) and `plugins/audio/runtime/core/zones.ts` (874) leave the biggest-files list; `engine/core` keeps 0 outward edges; no cycles added. Tests: `quatMat4`, `coreImports`, `myco`, `rotation`, `pointEdit`, `gizmoGeometry` and the six zone suites pass.
