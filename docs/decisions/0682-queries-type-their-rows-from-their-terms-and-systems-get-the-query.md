# 0682. Queries type their rows from their terms, and a `defineSystem` gets its query, not its rows

- **Status:** Accepted
- **Date:** 2026-12-04
- **Deciders:** Chris Carlson
- **Supersedes:** 0679 in part (`Query.rows()` and `defineSystem`'s `onUpdate(rows, state)`), 0017 and 0064 in part (the `Rows` type)
- **Related:** 0017, 0064, 0679, 0680, 0681

## Context

A system's rows were untyped: `Row` was `{ node; transform; [key: string]: unknown }`, so every system cast what it read,
`const p = r.hudPlayer as DataView<typeof HudPlayer.schema>` (42 casts in the samples and tests, more in games). The
query already lists its terms, and each term's schema is a type, so TypeScript can know each row's shape. Two things
stopped it: `defineComponent` returned `DataComponentDef<S>`, which forgets the id and key as literal types, so nothing
tied `HudPlayer` to `row.hudPlayer`; and `state.query(...)` and `defineSystem({ query })` took `QueryTerm[]`, not a
tuple the result could be typed from.

Separately, 0679 added `Query` (a reusable query) but kept `Rows` (0017, 0064) as what iteration and columns go
through: `defineSystem` passed `onUpdate` a `Rows`, a class system called `query.rows()`. Two types for one thing, with
no reason left for the split.

## Decision

1. **Keys are literal types.** `defineComponent<const Id, S, const K = KeyOfId<Id>>(id, schema, { key? })` returns
   `DataComponentDef<S, K>`. `KeyOfId` derives the key as the runtime does: the id's last dot-separated segment, first
   letter lower-cased (`"pirates.HudPlayer"` → `"hudPlayer"`); an explicit `key` wins. `KeyOfId` is exported.
2. **Queries are typed by their terms.** `Query<T extends readonly QueryTerm[]>`; `state.query<const T>(...terms: T)`
   and `defineSystem<const T>({ query: T, onUpdate(query: Query<T>, state) })` infer the tuple. `Row<T>` is
   `{ node }`, `transform` when `T` has `Transform`, and each data component's `DataView` under its key. Reading a
   component that isn't in the query, or `transform` without `Transform`, is a compile error; so is `query.column(def)`
   for a `def` outside the query.
3. **Terms whose key isn't a literal** (action sets, whose key stays `string`; a `Query` written without terms) add an
   index signature of `unknown`, the old behaviour for those keys only; the other terms stay typed. `Query` with no
   type argument is the untyped query every typed one is assignable to.
4. **`QueryOf<T1, …, T8>`** is the type of a query over those terms in order, the tuple `state.query` returns, for a
   class system's field: `private ships!: QueryOf<typeof Transform, typeof Ship>`.
5. **The query is what systems use.** `Query` has `count`, `indices`, `column(def)`, `node(i)`, `transform(i)` and is
   iterable; `rows()` and the public `Rows` type are removed. `defineSystem`'s `onUpdate` gets the query (an empty one
   without `query`). A query matches its nodes once per run of the system, the first time it's read: the scheduler
   moves a run serial on before each system or group runs, and a query whose last match was at another serial matches
   again (with that run's row filter, 0679). Two loops in one `onUpdate` share a match; a node made mid-run shows up
   in the next run. Steady state allocates nothing, as before.
6. **`state.single(def)`** returns `DataView<S> | null`, typed from `def`, in place of `single<V>(def)`.

## Alternatives considered

- **Keep casting, add a typed helper (`row.get(Ship)`).** Works without literal keys, but adds a call per component
  per row and leaves `row.ship` untyped beside it.
- **Keep `Rows` and type it.** Two types for one thing; `query.rows()` and `rows.indices` meant the same as the query
  itself. The members carry over to `Query`, so a script reading `rows.indices` keeps working under a new name.
- **Match on every iteration (as `rows()` did on every call).** A second loop in one run would match again, doing the
  work twice for a result that rarely differs; once per run is what `Rows` already did for `defineSystem`.
- **Type action sets' views too.** Their views carry the reader methods (`vector2("move")`), not just fields; typing
  them needs `ActionSetDef` to carry its key and view type. Left for when it's wanted.

## Consequences

**Positive**
- Systems read `row.ship.hp` with no cast; mistakes in a query or a key are compile errors.
- One type for queries, in `defineSystem` and class systems alike.

**Negative / costs**
- Breaking for scripts: `onUpdate(rows: Rows, …)` annotations, `query.rows()` and `state.single<V>()` change.
  Unannotated `onUpdate(rows, state)` keeps compiling (the members are the same).
- `defineComponent`'s signature is more generic (three type parameters), visible in hovers.
- A query typed through `QueryOf` takes at most eight terms; more need `Query<readonly [...]>`.

## Deprecates

`Rows` (public type) and `NO_ROWS`, removed; `Query.rows()`, removed; `SystemState.single<V>`, replaced. The internal
`QueryRows` stays for `World._query`, the engine's one-off queries.

## Open questions

- Typed action set views in rows (see Alternatives).

## References

- `src/engine/core/systemTypes.ts` (`Row`, `Query`, `QueryOf`), `src/engine/core/query.ts` (`WorldQuery`, the run
  serial), `src/engine/core/data.ts` (`KeyOfId`, `defineComponent`), `src/engine/core/systemDecorators.ts`
  (`defineSystem`), `samples/pirates/scripts/hudSystems.ts`.
- Tests: `src/engine/tests/systemGroups.test.ts` ("typed queries"), `src/engine/tests/rows.test.ts`.
