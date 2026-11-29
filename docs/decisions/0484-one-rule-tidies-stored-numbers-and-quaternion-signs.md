# 0484. One rule tidies stored numbers and quaternion signs

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0163, 0164, 0467, 0476, 0483

## Context

Code that writes a number to a file or a field rounds away float noise first. Each place had its own copy of "round to
N decimals, then fix -0":

- `scene/sceneFileWalk.ts` `tidyNumber` (7 decimals, the scene-file migrations, ADR 0467);
- `render/gizmoMath.ts` `clean` (positions and scales, 5 decimals) and `cleanUnit` (quaternions, 7);
- `editor/fields/rotationCodec.ts` `quaternionJSON` (7);
- the UI: `ui/document/transformValues.ts` (9), `ui/document/cssMath.ts` (6), `ui/transform2d.ts` (6),
  `ui/animation/animatedValues.ts` (4), `ui/filters.ts` (3 and 4, no -0 fix).

A quaternion `q` and `-q` are the same rotation. Three writers chose the stored sign, each with its own `w < 0` flip:
`gizmoMath.ts`, `scene/rotationMigration.ts` and `rotationCodec.ts`. None of them handled w = 0. A half turn was stored
with whatever sign it came with: a 2D rotation of 180° migrated to `[0, 0, 1, 0]` and −180° to `[0, 0, -1, 0]`, and the
gizmo and the inspector did the same. The format 4 mirror (`handednessMigration.ts`) negates x and y and didn't fix the
sign afterwards, so a half turn about x was stored as `[-1, 0, 0, 0]`. The editor's rotation key (`rotationKey`) already
used the rule this record adopts.

## Decision

We will tidy with two functions in `src/engine/core/tidy.ts` (internal, not public API):

```ts
tidy(n: number, places: number): number   // round to `places` decimals (Math.round, halves up), no -0; not finite → unchanged
canonicalQuat(q: ArrayLike<number>): [x, y, z, w]
                                          // the one of q and -q with w ≥ 0; when w = 0, the first non-zero of x, y, z
                                          // is positive; no -0; all zeros unchanged
```

- Each caller keeps its own decimals. The rule is shared, not the precision.
- Writers tidy the components first and then call `canonicalQuat`, so the sign is chosen on the stored values. A w of
  float noise either side of 0 then picks the same sign.
- `sceneFileWalk.ts` names the scene-file precision `SCENE_FILE_DECIMALS = 7`. `tidyNumber` is `tidy(n, 7)`. The
  gizmo's and the inspector's quaternions use `tidyNumber`.
- The rotation migration, the format 4 mirror, the gizmo and the inspector's `quaternionJSON` use `canonicalQuat`.
- Snapping to a user's step stays `snapTo` (ADR 0476).

**The gizmo keeps 5 decimals for positions and scales.** The poses it writes come from the world's float32 matrices.
Float32 noise shows in the 6th and 7th decimals of everyday values: float32 123.4 is 123.4000015. At 7 places the gizmo
would write that noise into scene files. The migrations' 7 places work on doubles read from the file. The two precisions
differ on purpose, so this is not a drift bug.

## Alternatives considered

- **`tidy` as `snapTo(n, 10 ** -places)`.** Rejected: `snapTo` formats text (`toFixed`) on every call, and the UI
  animation decodes values every frame. Its division can also round a tie differently, which would change migrated
  files.
- **One precision everywhere.** Rejected: the UI's 3–9 places match what each field shows, and the gizmo's 5 places
  hide float32 noise (above).

## Consequences

**Positive**
- Fixed: a half turn is stored the same way whichever sign it came with. This holds for the rotation migration and the
  format 4 mirror (`tests/rotation.test.ts`), the gizmo (`editor/gizmo.test.ts`) and the inspector
  (`editor/fields/rotationCodec.test.ts`). All three tests fail with the old `w < 0` flips.

**Negative / costs**
- Behaviour change: a quaternion with w = 0 (exactly, or after rounding) whose first non-zero component is negative is
  now written negated. Files already on disk are unchanged until something rewrites the value.
- Writers now tidy before choosing the sign instead of after. The numbers differ only at an exact half-step tie, where
  `Math.round` isn't symmetric.

## Deprecates

The local rounding helpers at the sites above and the three `w < 0` flips (removed).

## Open questions

Nothing.

## As built

- `editor/fields/rotationCodec.ts` `rotationKey` (a Map key with 1e5 rounding) keeps its own lead-sign code. It is a
  hash key, not a stored value, and already follows the same rule.
- `plugins/physics-rapier` `rotationVector` and the animation importers' hemisphere flips choose a sign for
  interpolation or the short way round, not for storage. They stay separate.
- Tests: `src/engine/core/tidy.test.ts` plus the three bug tests above.
