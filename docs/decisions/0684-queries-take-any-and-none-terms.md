# 0684. Queries take `any(…)` and `none(…)` terms

- **Status:** Accepted
- **Date:** 2026-12-04
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0017, 0064, 0679, 0682, 0683

## Context

A query (0679, 0682) matches nodes that have every one of its terms. Code that treats several kinds of node alike
needs one query per kind, and walks the shared components once per query: Pirates' minimap placed its spots with five
loops over `[Transform, ChartSpot, X]`, one per `X` (ships, rocks, clouds, power-ups, the flag), matching `ChartSpot`
five times a frame. And code that wants "nodes without X" matches them all and skips in the loop: Pirates' ship claim
looked at every ship each frame to find the one without `ControlledBy`. Unity's entity queries answer both with
`WithAny<T…>` and `WithNone<T…>`.

## Decision

**1. Two term kinds.** `any(A, B, …)` matches nodes with at least one of its data components; `none(A, …)` matches
nodes with none of them. They sit among the other terms, any number of each:

```ts
for (const { transform, chartSpot, ship, obstacle } of state.query(Transform, ChartSpot, any(Ship, Obstacle))) {
  if (ship) …          // ShipView | null: null when the node has no Ship
  else if (obstacle) …
}
for (const { node } of state.query(Ship, none(ControlledBy))) … // ships nobody has claimed
```

**2. Rows.** An `any(…)` component's view is under its key, typed `View | null` (null when the node lacks it), so
`if (r.ship)` narrows it. A node with several of them has each view. `none(…)` components aren't in the row (reading
one doesn't compile).

**3. One pass.** The query matches once per run (0682) with every term: the smallest required store's nodes (or every
node, for a query whose only data terms are `any(…)`), checked against the `any` groups and the `none` stores. Rows
are checked again as they're read, so data added or removed earlier in the run is seen. Nothing is allocated per row.

**4. Columns.** `query.column(def)` takes an `any(…)` component too; every column set gets `has(index)`, whether row
`index` has the component (always true for required terms). `has` joins `markChanged` and `changeVersion` as a field
name a data component can't use.

**5. Caching.** Terms are compared by what they name (`any(Boat, Rock)` made again each frame is the same term), so
`state.query(...)` in `onUpdate` keeps finding its query. Order counts, as for other terms.

**6. Only data components.** `any(…)` and `none(…)` name data components; Transform and behaviours can't be named
(Transform presence is the `Transform` term; behaviours aren't query terms). An empty list or a component named twice
throws.

`instanceof` checks on views (`r.ship instanceof Ship`) were considered and left out for now: with nullable keys
`if (r.ship)` already narrows, and `instanceof` would only help for views of unknown type.

## Alternatives considered

- **Optional terms (`optional(A)`)**, rows with A or null, not requiring any of them. `any(…)` covers the case asked for
  (every node is one of the kinds) and also filters; an optional term may follow if a need shows.
- **Moving per-kind data onto the shared component** (minimap size and colour on `ChartSpot`). Good design for that
  loop, but the general need, one pass over a shared component across kinds, remains.
- **Filtering in the loop** (`node.getData(X)`): what the code did; one query per kind, or a lookup per row.

## Consequences

**Positive**
- One pass over the shared components where there were several; "without" no longer matches what it then skips.
- Rows stay typed: the compiler makes code check an `any` view before reading it.

**Negative / costs**
- A query of `any(…)` alone walks every node to match (no required store to start from).
- `has` is a new reserved field name (no component used it).

## Deprecates

Nothing.

## Open questions

- `optional(…)` terms (see Alternatives), and `instanceof` on views.

## As built

- `core/queryTerms.ts`: `any`, `none` (frozen `{ kind, defs }`, validated), `isAnyTerm`, `isNoneTerm`, `sameTerm`.
- `core/systemTypes.ts`: `AnyTerm`, `NoneTerm`, `QueryTerm` includes them; `Row` adds the `any` views as `View | null`;
  `Query.column` takes `any` components.
- `core/query.ts`: `WorldQuery` splits required, `any` and `none` terms, matches them in `World._matchRows`, rechecks
  in `next()`, and sets `any` keys to the view or null. `core/dataStore.ts`: columns' `has`. `core/layout/layout.ts`:
  `has` reserved. `World._query` (internal) keeps plain terms.
- Pirates: `pirates.ChartSpots` is one query, `[Transform, ChartSpot, any(Ship, Obstacle, Cloud, Pickup, FlagState)]`;
  `pirates.ClaimShip` claims from `[Ship, none(ControlledBy)]`.
- **Tests:** `engine/tests/queryAnyNone.test.ts`.

## References

- Unity Entities: `EntityQueryBuilder.WithAny`, `WithNone`.
