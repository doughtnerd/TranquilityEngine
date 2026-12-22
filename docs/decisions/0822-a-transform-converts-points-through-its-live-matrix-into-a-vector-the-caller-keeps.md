# 0822. A Transform converts points through its live matrix, into a vector the caller keeps

- **Status:** Accepted
- **Date:** 2026-12-22
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0019, 0163 (amended: point conversion is on `Transform` again, beside the snapshot), 0164, 0821 (gap 22)

## Context

A script that follows a point on a moving node (a rope's end on a crane's hook, a muzzle, a hand) converts a local
point to world space every frame. The only public way is the snapshot ADR 0163 added:

```ts
line.positions[0].copy(from.localToWorld.transformPoint(this.fromOffset));
```

`transform.localToWorld` makes a `LocalToWorld` and copies the node's 16-number matrix into a new array;
`transformPoint` then makes the input's components into an array, the result into an array, and a new `Vector3`.
Measured headless (Node, 20,000 calls after warm-up, a probe not kept in the repo):

| Call | Heap a call | Time a call |
|---|---|---|
| `transform.localToWorld.transformPoint(v)` | 600 bytes | about 370 ns |
| `transform.localToWorld` alone (the snapshot) | 232 bytes | about 255 ns |
| The same arithmetic on the World's matrix, written into a vector the caller keeps | 0 bytes | under 10 ns, the empty loop's time |
| `worldPosition`, `worldRotation`, `worldScale`, result read and dropped | 0 bytes | 13 to 67 ns |

The last row allocates nothing because the optimiser removes an object that doesn't outlive the expression. The
snapshot isn't removed: it holds a typed array.

Gap 22 of ADR 0821 took the per-frame typed arrays out of the lines and decal renderers. What is left in the tech
demo's `RopeLine` script is this call, twice a rope a frame: 1.2 kB, or 72 kB a second at 60 frames a second for
each rope. That is small beside what gap 22 removed, and it is the one item of that gap that can't be fixed without
a public API change, which is why it has a record of its own.

What exists to build on:

- `ActionReader.vector2(action, out?)` and `vector3(action, out?)` (`src/engine/input/actions.ts`): "`out` is
  filled and returned when given". The engine's one output parameter in the public API so far.
- Live vectors (ADR 0019): `transform.position` is a view that costs nothing to read, and `v.set` / `v.copy` write
  in place.
- `World.worldMatrix64(e)` brings a node's world matrix up to date on read and returns the World's storage; the
  world getters and the snapshot already read it. The animation plugin reads it directly for the same reason
  (`plugins/animation/runtime/features/playback/view.ts`: "so no snapshot or vectors"), which a script can't do.

## Decision

**`Transform` gets the four conversions, reading its live matrix.** Unity's classic `Transform` names, as
`LocalToWorld` already uses them:

```ts
transform.transformPoint(point: Vec3Input, out?: Vector3): Vector3
transform.transformDirection(direction: Vec3Input, out?: Vector3): Vector3
transform.inverseTransformPoint(point: Vec3Input, out?: Vector3): Vector3
transform.inverseTransformDirection(direction: Vec3Input, out?: Vector3): Vector3
```

- They read the node's matrix in the World's storage through `worldMatrix64`, so they see the node where it is
  now, and make no snapshot.
- Same results as `transform.localToWorld`'s methods of the same names. `transformDirection` applies rotation and
  scale and no translation, as it does there (Unity calls that one `TransformVector`).
- The inverse methods invert into a matrix the module keeps.

**`out` is filled and returned when given; a new `Vector3` is returned when not.** The rule `ActionReader` has.

- With `out`, the call allocates nothing for a `Vector3` or `{ x, y, z }` input.
- `out` may be the input: every component is read before one is written.
- `out` may be a live view (a line's point, another node's `transform.position`): it is written once, through
  `set`, so its owner sees one change.

**`LocalToWorld`'s four methods take the same `out`.** A script that converts many points through one node takes
the snapshot once and pays 232 bytes for the lot.

**`localToWorld` stays a snapshot** (ADR 0163): what it promises a script that holds one doesn't change.

**What moves to the new methods.** `samples/techdemo/scripts/behaviors/RopeLine.ts` (straight into its line's two
points), and `plugins/tilemaps/runtime/Tilemap.ts` `worldToCell` and `cellToWorld`, with the same results. The
guide (`docs/wiki/guide/transforms.md`) gains the methods and says when to use which: the methods for a point a
frame, the snapshot to hold a pose or to read `right`, `up`, `forward`.

**Tests**, through `Transform` and `LocalToWorld` (`src/engine/tests/rotation.test.ts`): each method against the
snapshot's result under a turned, scaled parent; `out` is the object returned; `out` as the input; `out` as a live
view moves its node once; the result follows the node after it moves, where a held snapshot doesn't. Heap use isn't
asserted: a test can't read it without a hook, and the measure above is noisy below a few bytes.

## Alternatives considered

- **`out` on `LocalToWorld`'s methods only.** No new methods, but every call still makes the snapshot: 232 bytes
  and most of the time.
- **One kept `LocalToWorld` per Transform, live.** No allocation and no new names. It breaks what 0163 says of a
  held snapshot, and its `value` would be a view of storage the World replaces when it grows and brings up to date
  only on read, so a held one could be stale or detached with no error.
- **Return a shared scratch vector** (valid until the next call, as Babylon's `TmpVectors`). Nothing to pass in,
  but two results in one expression are silently the same vector: the kind of trap ADR 0019 removed from
  `transform.position`.
- **A static helper** (`LocalToWorld.transformPoint(transform, point, out)`). Works, and is where nobody looks:
  Unity users reach for `transform.transformPoint`.
- **Leave it.** The cost is 600 bytes a call, in scripts only, and the engine's own renderers no longer add to it.
  Reasonable if the API's size matters more than a script author's control over garbage; then gap 22 keeps this
  open question and the rope script keeps its two calls.

## Consequences

**Positive**
- A script can follow a point on a node with no garbage. Measured on the built methods (the same probe):
  `transform.transformPoint(v, out)` 0 bytes and 17 ns a call, `transformDirection` 15 ns, the two inverses 0 bytes
  and about 42 ns, against the empty loop's 8 ns.
- `transform.localToWorld.transformPoint(v)` itself fell from 600 to 240 bytes a call (the snapshot is what is
  left), and a held snapshot's `transformPoint(v, out)` makes nothing.
- The inverse conversions stop making a 16-number matrix a call.
- Unity users find `transformPoint` where Unity has it.

**Negative / costs**
- Two ways to convert a point: `transform.transformPoint(p)` and `transform.localToWorld.transformPoint(p)`. The
  guide has to say which is for what.
- Eight public signatures grow (four new methods, four gain a parameter), to be kept in step with each other.
- An output parameter is a second convention beside live views and returned copies. Passing a node's own
  `transform.position` as `out` moves the node: defined (the result is worked out first), and surprising.
- Measured headless in Node only, not in a browser.

## Deprecates

Nothing. `transform.localToWorld` and its methods stay, with the same results.

## Open questions

- `worldPosition`, `worldRotation` and `worldScale` return a new object a read. It costs nothing where the result
  is used and dropped, and an object where a script keeps it (the samples read `worldPosition` 24 times in 19
  files). They are getters, so an `out` form needs new names. Not decided here.
- Should `transformDirection` drop scale, as Unity's does, with a `transformVector` that keeps it? It is what
  `LocalToWorld` does today, so the same on both or neither.
- `right`, `up` and `forward` on `Transform`, reading the live matrix: no script asked.

## References

- `src/engine/core/Transform.ts`, `src/engine/core/LocalToWorld.ts` (the four conversions over a matrix where it
  is, which both classes call), `src/engine/core/vector.ts`, `src/engine/core/mat4.ts` (`Mat4.transformPoint`
  returns an array), `src/engine/input/actions.ts` (`ActionReader`).
- Tests: `src/engine/tests/rotation.test.ts` ("Transform turns": the two ADR 0822 tests).
- `samples/techdemo/scripts/behaviors/RopeLine.ts`; ADR 0821, gap 22 and its open question.
- Unity `Transform.TransformPoint`, `InverseTransformPoint`, `TransformDirection`, `TransformVector`; Unity
  Entities `LocalToWorld`.
