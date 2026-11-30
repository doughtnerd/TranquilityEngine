# 0571. Contact pairs are kept per collider Component, so Enter and Exit pair up

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0017, 0093, 0137, 0464

## Context

The physics sync core (ADR 0137) tracked touching pairs for `Stay` hooks by backend collider id (ADR 0093), and dropped
a released collider's pairs. A Component's backend collider is released and made again whenever its signature changes:
its size, the node's scale, its layer, trigger flag or material, or the body it is on. Each rebuild got a new id, so:

- a collider resized, scaled or animated while touching another sent `onTriggerEnter`/`onCollisionEnter` again on every
  rebuild (an animated scale: every step), and no Exit when the rebuilt shape no longer overlapped;
- disabling a collider on a body (released) dropped its pairs without Exit, while disabling a static one (kept,
  `setEnabled(false)`) got Rapier's stop event and sent Exit.

Scripts that count occupants from Enter and Exit went wrong. Separately, a layer-filtered query (`Physics2D.raycast(...,
["Ghost"])`) never hit colliders on a layer the collision matrix leaves colliding with nothing: queries meet a collider
through Rapier's two-way groups test, and that layer's filter was 0.

## Decision

1. **`ContactPairs` (`plugins/physics/runtime/core/contacts.ts`) owns which colliders touch**, keyed by the pair of
   collider Components, each pair holding the backend contacts that make it up. The core registers and unregisters
   backend colliders through `registerCollider(id, c)` / `unregisterCollider(id)` (ShapeCollider2D's colliders too).
   Its interface:
   - `begin(id1, id2, a, b, trigger)` → `"enter"` (report Enter), `"continue"` (already touching: a rebuilt collider,
     or another backend collider of the same Component) or `"switch"` (touching as the other kind: Exit as the old,
     Enter as the new);
   - `end(id1, id2)` → the pair when that was its last contact (report Exit);
   - `release(id)` — a backend collider gone: its contacts go; a pair left with none waits for `settle`;
   - `settle()` — after the step's events: pairs a release left that no new contact took up (report Exit);
   - `stays()` / `forget(pair)` — the pairs touching since an earlier step.
2. **Rule.** Enter and Exit pair up: a rebuilt collider still touching sends nothing; one no longer touching sends Exit;
   disabling a collider or its node (on a body or not) sends Exit; a pair with a destroyed collider ends without hooks or
   buffer entries, since no hook may receive a dead collider (as before).
3. **Every layer's filter holds a spare bit** (`engine/physics/layers.ts`): a bit no collider is a member of (an index
   past the layers, or a repeated name's). It adds no collision, and queries (membership 0xffff) always meet it, so a
   query naming a layer finds its colliders whatever the matrix says.

## Alternatives considered

- **Unity's rule: no Exit on disable.** Rejected: the static path already sent Exit (Rapier's own behaviour), and
  balanced pairs are what occupant counting needs.
- **Exit for destroyed colliders too.** Rejected for now: the hook would hand scripts a destroyed Component whose node is
  gone. Kept as an open question.
- **Query layers through a predicate in the backends.** Rejected: it changes the public backend contract (ADR 0137);
  the spare bit keeps the groups the backends take as they are.

## Consequences

**Positive**
- Resizing, scaling or re-layering a touching collider no longer repeats Enter; shrinking out of a trigger sends Exit.
- Disable sends Exit in both paths; a ShapeCollider2D touching through several chunk colliders sends one Enter and one
  Exit.
- Layer-filtered raycasts, casts and overlaps (and audio occlusion's ray, which uses the same groups) reach isolated
  layers.

**Negative / costs**
- Behaviour change: disabling a collider on a body now sends Exit (it didn't); a ShapeCollider2D pair across several
  chunks sends Enter once (it sent one per chunk contact).
- A project with 16 distinct layers has no spare bit, so an isolated layer there stays out of layer-filtered queries.

## Deprecates

`PhysicsCore.forgetContacts` and the id-keyed `touching` map (removed).

## Open questions

- Should a destroyed collider's pairs send Exit to the surviving side (with what as `other`)?

## As built

- `contacts.ts` (pure bookkeeping, tested in `contacts.test.ts`); `PhysicsCore.dispatchEvents` drains, then settles,
  then sends Stay. Regression tests: `src/engine/tests/physics.test.ts` ("pairs trigger Enter and Exit…", "a raycast
  naming a layer that collides with nothing…") and `physicsLayers.test.ts`.
- Same round: the Rapier backends' shared joint-motor and character-controller configuration moved to
  `plugins/physics-rapier/runtime/rapierShared.ts`; the Ragdoll uses the physics plugin's `fromXTo` (`jointFrame.ts`,
  exported from its runtime index) instead of a copy.
