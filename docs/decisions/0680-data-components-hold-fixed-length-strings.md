# 0680. Data components hold fixed-length strings, read and written as plain strings

- **Status:** Proposed
- **Date:** 2026-12-03
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0013, 0017 (amends), 0033, 0064, 0100

## Context

Data component fields are `f32`, `i32` or `u8` (`core/data.ts`): one typed-array column per field. 0017 left
"field types beyond numbers (strings, node refs, enums)" open (open question O5). Game state that views and other
systems need includes short text: captain names, team names, a selected map, a status line. Today it lives on
behaviours or in module state, out of reach of queries, replication by schema and the editor's data view.

RPCs already carry variable-length strings (`str` in `net/messages.ts`); inputs refuse them. Unity's answer for ECS
data is `FixedString32Bytes`/`64`/`128`/`512`/`4096`: a fixed-size, UTF-8, length-prefixed value type.

## Decision

**Field types `str16`, `str32`, `str64`, `str128`, `str256`:** a fixed number of bytes per row, holding a UTF-8 string
with a one-byte length prefix (so `str32` holds up to 31 bytes; ASCII is one byte per character).

```ts
export const Captain = defineComponent("pirates.Captain", { name: str32, team: u8 });
const c = node.addData(Captain, { name: "Anne Bonny" });
c.name = "Calico Jack";        // encoded into the row's bytes
log(c.name);                   // decoded: "Calico Jack"
```

- **Public API is plain strings.** A row view's getter decodes, its setter encodes. Users never see bytes.
- **Storage:** one `Uint8Array` column per string field with a stride of the field's size. `rows.column(def)` gives
  `{ bytes, stride }` for that field, for hot loops that compare or copy without decoding.
- **Too long:** the setter cuts the string at the last whole UTF-8 character that fits (never mid-character) and
  warns once per component and field (`onceWarner`). The editor's Inspector shows bytes used / capacity and flags an
  authored value that doesn't fit, and the project lint (the same pass that checks other authored data) reports it.
- **Scene and prefab files (0013)** store the plain string. Loading cuts and warns as the setter does.
- **Replication (0033):** a string field replicates by schema like a number field. On the wire it sends its length
  and only the bytes in use, delta-compressed against the last acknowledged value; a short name in a `str128` field
  costs what the name costs. A lint warning flags string fields wider than `str64` on replicated components, since
  their worst case is what bandwidth budgets must allow.
- **Not in inputs:** `defineInput` keeps refusing string fields (inputs are per-tick numbers; send text with an RPC).
- **Equality and defaults:** the default is the empty string. Comparing two rows' strings compares bytes.

## Alternatives considered

- **A string table (interned ids in an `i32` field).** Compact, and 0100 already interns spawn strings per connection,
  but every read needs the table, values aren't self-contained in the row, and authored data needs ids. Can still be
  used where a game wants it.
- **Variable-length strings as references (0017's O5 lean).** Easy to use, but not columnar, not snapshot-friendly, and
  replication must track object identity. Fixed widths keep components plain data.
- **Only `u8` arrays, encoding left to games.** No engine work, but every game reinvents UTF-8 cutting, editor display
  and replication.

## Consequences

**Positive**
- Text joins queries, replication by schema, scene data and the editor like any other field.
- Memory per row is known from the schema; short strings stay cheap on the wire.

**Negative / costs**
- Reading a string field allocates a JS string (decode). Hot loops that compare should use the byte column.
- Fixed capacity: a name longer than its field is cut. The lint and Inspector make this visible, not impossible.
- Columns stop being one element per row for string fields; code that walks columns generically (snapshots, replication
  layout, prediction's restore) must honour the stride.

## Deprecates

Nothing. Answers 0017's open question O5 for strings (node references and enums stay open).

## Open questions

- Whether to add larger sizes (`str512`+) when a use appears.
- Node references and enums as field types (the rest of O5).

## References

- `src/engine/core/data.ts` (`ScalarType`, `Schema`, `DataStore`), `src/engine/net/messages.ts` (`str` for RPCs),
  `src/engine/net/input.ts` (inputs refuse strings), `docs/architecture/open-questions.md` (O5).
- Unity Collections: `FixedString32Bytes` and siblings.
