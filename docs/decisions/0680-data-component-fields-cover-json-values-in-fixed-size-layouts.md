# 0680. Data component fields cover JSON values (numbers, booleans, strings, nested objects, arrays) in fixed-size layouts

- **Status:** Accepted
- **Date:** 2026-12-03
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0013, 0017 (amends), 0033, 0064, 0100

## Context

Data component fields are `f32`, `i32` or `u8` (`core/data.ts`): one typed-array column per field. 0017 left
"field types beyond numbers (strings, node refs, enums)" open (open question O5). Game state that views and other
systems need includes text (captain names, a status line), flags, small records (a colour, a range) and short lists
(a loadout, the last few hits). Today such state lives on behaviours or in module state, out of reach of queries,
replication by schema and the editor's data view.

RPCs already carry variable-length strings (`str` in `net/messages.ts`); inputs refuse them. Unity's ECS answer is
fixed-size value types: `FixedString32Bytes`/`64`/`128`/`512`/`4096`, `FixedList32Bytes<T>` and up, and nested
structs.

The rule the owner set: **anything JSON can hold is available as a field type, as long as it has a layout that is fast
to store and send.** JSON values are numbers, booleans, strings, objects, arrays and null; each gets a fixed-size
layout below.

## Decision

**Field types, by JSON value:**

| JSON value | Field types | Layout |
|---|---|---|
| number | `f32`, `f64`, `i8`, `i16`, `i32`, `u8`, `u16`, `u32` | one typed-array column (adds `f64`, `i8`, `i16`, `u16`, `u32` to today's three) |
| boolean | `bool` | a `u8` column; one bit on the wire |
| string | `str16`, `str32`, `str64`, `str128`, `str256`, `str512` | UTF-8, length-prefixed, fixed bytes per row (below) |
| object | a nested schema: `{ x: f32, y: f32 }` | flattened into one column per leaf (`pos.x`, `pos.y`), struct of arrays |
| array | `list(type, capacity)` | a length plus `capacity` elements of `type`, each element laid out as its own columns |
| null | none | not a value type; a field is never null (use a `bool` beside it, or an empty string/list) |

```ts
export const Ship = defineComponent("pirates.Ship", {
  captain: str32,
  sinking: bool,
  hull: { hp: f32, max: f32 },
  crew: list({ name: str16, role: u8 }, 8),
});

const s = node.addData(Ship, { captain: "Anne Bonny", hull: { hp: 100, max: 100 } });
s.hull.hp -= 10;             // nested objects read and write as objects
s.crew.push({ name: "Mary", role: 2 });
s.captain = "Calico Jack";   // strings are plain strings
```

**Public API is plain JSON values.** A row view exposes nested objects as objects, lists as array-like views
(`length`, index, iteration, `push`, `clear`, `set`), strings as strings, booleans as booleans. Users never see bytes,
offsets or strides. Typed views keep their TypeScript types from the schema.

**Zero allocation in steady state.** The engine's goal is that core systems allocate nothing per frame; field access
must not undo that:

- **Views are reused.** A row view's nested object (`s.hull`) and list (`s.crew`) views are created once per row view
  and re-pointed when the row view moves to another row, as row views already are (`Row`'s properties are reused
  between rows). Reading `s.hull.hp` or iterating `s.crew` allocates nothing. List iteration uses a reused iterator.
- **Columns are the hot path.** `rows.column(def)` exposes the flat typed arrays, including nested leaves
  (`columns["hull.hp"]`) and list slots, for loops that want no views at all.
- **Strings allocate only when a value changes and is read** (below).

**Strings:** a fixed number of bytes per row holding UTF-8 with a one-byte length prefix (`str32` holds up to 31
bytes; ASCII is one byte a character). The setter cuts at the last whole UTF-8 character that fits (never
mid-character) and warns once per component and field. `rows.column(def)` gives a string field as `{ bytes, stride }`
for hot loops that compare or copy without decoding.

How strings stay (nearly) allocation-free, at runtime, the same in the editor and in builds:

- **Writes never allocate.** The setter encodes straight into the row's bytes with the engine's own UTF-8 loop (no
  `TextEncoder`, no temporary arrays). Copying a string field to another row or component is a byte copy.
- **Reads decode once per change.** Each string column keeps the last string it decoded per row, checked against the
  row's change version (below); reading an unchanged field returns that same JS string. This per-row cache is the main
  mechanism. Decoding a changed value goes through a **bounded** intern table (a fixed number of slots keyed by a hash
  of the bytes, oldest evicted), so equal values (a team name on 40 ships) share one string and a value seen recently
  is found without making a new one. Unique strings (chat lines, generated names) can't grow it without limit; a burst
  of them costs only the decodes it would anyway. A steady-state game reading the same names every frame allocates
  nothing.
- **Comparisons without decoding.** `Ship.fields.captain.equals(row, "Anne")` and `rows.column` byte compares check
  bytes against a literal's encoding, cached per literal on first use.
- **Authored strings** (scenes, prefabs) are encoded once at load, straight into their columns.

No build-time step is needed for any of this. A build pass that hoists string literals in scripts into pre-encoded
byte constants would only save the per-literal cache lookup, and would make builds behave differently from editor
play; it stays an option if profiling ever shows that lookup matters.

**Change versions, in core, for every component.** Each data store keeps a write version per row, bumped whenever a
field of that row is written through a view or the layout API. String decode caches (above) and UI view binding
(0681) read it, and so can any system that wants to skip unchanged rows (Unity's change filters). Writing a raw
typed-array column in a hot loop doesn't bump it; such code calls `markChanged(row)` (or `column.markChanged(index)`)
when the change should be seen.

**Lists:** `list(type, capacity)` holds up to `capacity` elements (a `u16` length column plus `capacity` slots of the
element's columns). Pushing past capacity drops the element and warns once. Elements may be any field type, including
nested objects and strings; lists of lists are allowed, but count toward size like anything else.

**Size is the user's choice, with warnings.** Every component's per-row byte size is known from its schema. Nothing is
refused for being large; the user is told:

- the editor's Inspector shows a component's row size, and bytes used / capacity for each string and list field;
- the project lint warns for a component row over 256 bytes, for `str512` and lists over 256 bytes on any component,
  and for replicated components whose row is over 64 bytes, with the worst-case bandwidth per entity per tick;
- authored values that don't fit (a long name in a scene) are flagged by the lint and cut with a warning on load.

**Scene and prefab files (0013)** store fields as plain JSON: numbers, booleans, strings, objects, arrays.

**Replication (0033)** sends by schema, column by column as today, delta-compressed against the last acknowledged
value. Strings and lists send their length and only the elements in use, so a short name in a `str128` field or two
items in a 16-slot list cost what they hold; `bool`s pack to bits. `quantize` applies to numeric leaves at any depth.

**Inputs (`defineInput`)** accept numeric types and `bool`s only, as now (send text and records with an RPC).

**One layout module owns the format.** About ten files read schemas today (`net/replication/layout.ts`,
`net/messages.ts`, `input/inputNet.ts`, `editor/fields/kinds.ts`, scene nodes, net tools…) and about twenty walk
stores and columns (`core/worldData.ts`, `core/rows.ts`, particles, animation bindings…). None of them learns nested
leaves, strides or list lengths separately. `core/layout/` compiles a schema once into a flat list of **leaves**
(path, kind, byte width, stride, count, and the length column for lists) with generic read, write, copy, compare,
encode and decode over them; data stores, row views, snapshots and prediction's restore, replication's layout and
wire, input streams, `quantize`, scene serialization and the editor's field kinds iterate leaves. Strings and lists
are just leaves with a stride and a count. Every new number type therefore reaches inputs, quantize and replication
through this one module. It is most of the build and carries the deep tests.

**Text lives in a library module.** The UTF-8 encoder/decoder, the byte hash and the bounded intern table are pure and
generic: they go in `core/text/`, which the layout module and views import, and are tested there.

**Defaults:** `0`, `false`, empty string, empty list; nested objects default leaf by leaf.

## As built (2026-12-03)

Differences from the decision above, recorded rather than rewriting it:

- **`str512` has a two-byte length** (little-endian), so it holds 510 bytes, not 511; the other sizes have the one-byte
  prefix as decided.
- **String comparisons are `def.equals(view, field, literal)`**, not `Ship.fields.captain.equals(row, …)`: `def.fields`
  stays the array of top-level names that callers already use. `view` is a row's view or a nested object's or list
  element's. `rows.column` string columns compare with `columns.captain.equals(index, literal, element?)`.
- **List lengths are their own leaves** at `"<list>.$length"` (`u16`); a list of numbers' elements are at the list's own
  path (`columns["crew"]`, `capacity` per row), a list of objects' at `"crew.name"`. Field names may use letters,
  digits, `_` and `$` but not `$length`; `markChanged` and `changeVersion` are reserved at the top level (they're
  `Columns` methods).
- **Change versions** come from one clock per store (unique across its rows); `columns.changeVersion(index)` reads one.
- **A write bumps the version only when a stored value changes** (amended 2026-12-03). The decision above bumps on
  every write; writers then had to compare before writing so an unchanged fact didn't wake views (Pirates had a `put`
  helper for it). Now view setters, `push`/`set`/`clear`, whole object and list writes, and the store's `write` and
  `writeField` compare as stored: after `f32` rounding or integer wrapping (writing `0.1` to an `f32` again, or `257` to a
  `u8` holding `1`, is no change), strings as their bytes after any cut, a list's length counting. A `push` always
  changes the length; `add` and `remove` always bump. Writing every field every frame is free when nothing changed.
- **Replication sends strings and lists as fixed slots**: a string's bytes (length first) and a list's length plus every
  element slot, one codec field each. Unused bytes and slots are always zero, so a delta costs one bit for each, but a
  send without a baseline sends them all. Sending only the used elements (length-dependent records) is left for later.
  Field shapes in spawns take 4 bits of kind (`NET_PROTOCOL_VERSION` 8).
- **There is no project lint in the repo**, so the size warnings are console warnings, once each: at `defineComponent`
  (row over 256 bytes, any `str512`, a list over 256 bytes) and at `replicate()` (a replicated row over 64 bytes, with
  the worst-case bytes per node per tick). The Inspector shows a data component's row size on its badge, with per-field
  bytes and string/list usage in its tooltip and "n of capacity items" on lists. Authored values that don't fit are cut
  with a warning on load.
- **Inputs** read booleans as 0 or 1 (`InputValues<S>`), as the codec carries them; writes take `true`/`false` too.

## Alternatives considered

- **Strings only (this record's first draft).** Covers names, but records and short lists would still live outside
  components.
- **Arbitrary JSON in a field (`json` type, stored as a JS object).** Most flexible, but not columnar, no fixed size,
  no cheap delta or snapshot, and every system pays for object identity. The fixed layouts cover the same values.
- **A string table (interned ids in an `i32` field).** Compact, and 0100 interns spawn strings per connection, but
  values stop being self-contained in the row. Games can still do this themselves.
- **Variable-length lists (Unity's `DynamicBuffer`).** Unbounded, but per-entity heap storage and variable snapshots;
  left open (also 0681's open question).

## Consequences

**Positive**
- Game state of every everyday shape lives in components: queryable, replicated by schema, saved in scenes, shown in
  the editor and bindable by views (0681).
- Memory per row is known from the schema; what's in use is all that goes on the wire.

**Negative / costs**
- Strings allocate when a changed value is read (one decode, interned); everything else is allocation-free in steady
  state. The per-row string version, decode cache and intern table cost memory and some code.
- Fixed capacities: a long name or a long list is cut, visibly (lint, Inspector, warnings).
- Every generic column walk moves onto the layout module's leaves (snapshots, replication layout, prediction's restore,
  the editor's data view, scene serialization). This is most of the build.
- Hot loops writing raw columns must call `markChanged` for the change to be seen by caches and views.

## Deprecates

Nothing. Answers 0017's open question O5 for strings and structured values (node references and enums stay open).

## Open questions

- `str4096` (Unity's largest fixed string): add when a use appears.
- Node references and enums as field types (the rest of O5).
- Variable-length per-entity buffers (see Alternatives).

## References

- Architecture review (2026-12-03): one layout module, text library module, bounded intern table, change versions in
  core.

- `src/engine/core/data.ts` (`ScalarType`, `Schema`, `DataStore`), `src/engine/net/messages.ts` (`str` for RPCs),
  `src/engine/net/input.ts` (inputs refuse strings), `docs/architecture/open-questions.md` (O5).
- Unity Collections: `FixedString32Bytes` to `FixedString4096Bytes`, `FixedList32Bytes<T>` and siblings.
