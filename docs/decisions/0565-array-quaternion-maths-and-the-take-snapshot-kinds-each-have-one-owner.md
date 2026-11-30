# 0565. Array quaternion maths and the take's snapshot-start kinds each have one owner

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0163, 0347, 0370, 0371, 0373, 0560, 0563

## Context

- ADR 0560 left an open question: the core's rotation maths is object-based (`Quaternion`, `Quat`), so code that keeps
  rotations in tuples or Float64Array slices kept its own copies. `engine/audio/spatial/baseScene.ts` (`qmul`, `rotate`,
  its own rotation reading), `editor/shapeKit3d.ts` (`rotate`, `conj`), `animation/runtime/features/ik/frame.ts`
  (`rotate3`, two normalisations) and `engine/animation/import/space.ts` (`quatMul`) each wrote the Hamilton product,
  the vector turn or the normalisation out by hand; `ragdoll/editor/builder/gizmoGeometry.ts` built a rotation matrix
  from a quaternion that `Mat4.compose` already builds.
- The base-scene copy had drifted from the engine. It read a Transform rotation given as one number (a 2D angle in
  degrees, which `SceneLoader.rotationFromFile` turns about +z) as no turn, and it kept a zero quaternion as zero, so
  `qmul(parent, child)` lost every descendant's own turn, while the engine's world matrices treat a zero quaternion as no
  turn and keep the children's.
- ADR 0563's open question: the take format's `snapshotStart` value (1 for the shorthand `Audio.snapshot(name, s)`,
  2 for a handle's `start`) was spelled out as bare numbers in the writer (`plugins/audio/runtime/mix/scriptMix.ts`)
  and the reader (`studio/runtime/takeReplay.ts`).

## Decision

- `engine/core/quatArray.ts` (a leaf; re-exported by `math.ts`, internal like `Mat4`) owns quaternion maths on
  `(array, offset)` pairs:
  - `QuatArray.multiply(out, o, a, ao, b, bo)`: `out = a ⊗ b`; `out` may alias either input.
  - `QuatArray.rotate(out, o, q, qo, vx, vy, vz, inverse = false)`: the vector turned by `q` (or its inverse); no
    allocation, so the IK frame keeps its per-ray budget.
  - `QuatArray.normalize(out, o, q, qo)`: unit length; a zero or NaN quaternion becomes the identity.
  The base scene, the shape kit, the IK frame and import spaces call these; their copies are deleted. `shapeKit3d.rotate`
  stays a public `myco/editor` name, now a wrapper. The ragdoll gizmo's `bodyMatrix` uses `Mat4.compose` and
  `Mat4.multiplyAffine`.
- The base scene reads a Transform rotation through `rotationFromFile` (Euler degrees and the one-number 2D angle) and
  normalises quaternions with `QuatArray.normalize`, so it places nodes as the engine does.
- `engine/audio/take/types.ts` names the kinds: `SnapshotStartKind = { shorthand: 1, handle: 2 }`. The writer and the
  replay use the names; the recorded numbers are unchanged (the replay tests still write the literals).

## Alternatives considered

- **Array methods on `Quaternion`** — would put internal storage helpers on the public class.
- **Moving the core `Quaternion` class onto `QuatArray`** — its methods work on views with change hooks and their own
  summation order; changing that risks last-bit differences in every Transform for no gain here.

## Consequences

**Positive**
- One array formula for each operation; the copies' operand orders were kept, so the shape kit, the IK frame and
  import spaces give the same bits as before.

**Negative / costs**
- Behaviour change (bug fixes): a base scene's one-number rotation now turns about +z, and a zero quaternion no longer
  drops its descendants' turns (`baseScene.test.ts`, two tests that fail on the old code).
- The base scene's quaternion multiply now reads in a different order of the same terms (last-bit differences at most;
  its outputs are rounded to 1e-6).

## Deprecates

`baseScene.ts`'s `qmul`/`rotate` bodies, `shapeKit3d.ts`'s `conj`, `CharacterFrame`'s `rotate3`/`setRotation`, the hand
product in `space.ts`'s `quatMul`, the 3×3 loop in `bodyMatrix`, and the take's bare snapshot-start numbers.

## Open questions

- The core's object `Quat.rotate` and `Quaternion.multiply` still hold their own formulas (see alternatives).

## As built

`src/engine/core/quatArray.ts` (+ `quatArray.test.ts`), `src/engine/audio/take/types.ts`. `engine/core` keeps 0 outward
edges (`coreImports.test.ts` lists `quatArray.ts` as a leaf).
