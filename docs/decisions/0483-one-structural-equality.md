# 0483. One structural equality

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0476, 0484

## Context

The engine had a structural equality, `audio/deepEqual.ts`, that ignores key order and treats a key holding `undefined`
as absent. The live mix ops used it. Most writers that leave a value out when it equals its default didn't. They each
had a local `sameJson`/`same` helper, or an inline comparison, that compared `JSON.stringify` text:

- `audio/playlist/format.ts`, `audio/migrate/legacy/musicFormat.ts`, `audio/migrate/legacy/musicRules.ts`,
  `audio/projectOps.ts`, `audio/project/legacy.ts`, `animation/animGraph.ts`, `animation/poseDatabase.ts` (local helpers);
- `audio/mixer.ts` (three places), `audio/project/format.ts` (`settingsToJson`), `audio/project/runtimeView.ts` (the
  loudness targets), `render/shaderGraph/compile.ts` (a physical input "away from its default") (inline).

Comparing JSON text has two faults. Key order counts, so `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }` differ: a value equal to
its default with its keys in another order (built by code or another reader) is written out, or re-applied, as if it
were a change. And JSON writes NaN as `null`, so NaN equals `null`.

## Decision

We will compare JSON-like values with one function, `deepEqual` in `src/engine/core/deepEqual.ts` (moved from `audio/`;
internal, not public API):

```ts
deepEqual(a: unknown, b: unknown): boolean
```

- Object key order is ignored. An own key holding `undefined` counts as absent. Only own keys are read.
- Arrays compare by length and position. An array never equals an object.
- Numbers compare with `===`, except that NaN equals NaN and only NaN. `0` equals `-0`. NaN never equals `null`.
- `undefined` equals only `undefined`, so `[undefined]` does not equal `[null]`.

Every site listed above uses it. Their local helpers are deleted. The five importers of `audio/deepEqual` import
`core/deepEqual`.

## Alternatives considered

- **Keep JSON text and sort keys first.** Rejected: it still merges NaN with `null` and allocates two strings per check.
- **A library (`fast-deep-equal`, `dequal`).** Rejected: a new dependency for twenty lines. The `undefined`-as-absent
  rule matches how the writers drop keys, which those libraries don't do.

## Consequences

**Positive**
- Fixed: engine settings equal to the defaults with their keys in another order are no longer written to the audio
  project file, and loudness targets equal to the defaults in another key order no longer reach the runtime section as
  a custom list (`audio/project/format.test.ts`, "defaults compare by value, not key order"; both fail on the JSON
  compare).
- NaN is never mistaken for `null` when a writer checks a default (`core/deepEqual.test.ts`).

**Negative / costs**
- Behaviour change: an object compared to one with the same values in another key order is now equal at every listed
  site. A NaN no longer equals `null`, and `undefined` in a list no longer equals `null`.

## Deprecates

`src/engine/audio/deepEqual.ts` (removed; it moved) and the local `sameJson`/`same` helpers at the sites above (removed).

## Open questions

- About forty more `JSON.stringify(a) === JSON.stringify(b)` compares remain in `src/editor`, `src/plugins` and
  `src/studio` (no-op checks in edit paths, for example `graphEditLogic.ts`, `recordLogic.ts`, `audition.ts`,
  `overrideWriter.ts`). They were outside this record's scope. Each can move to `deepEqual` the same way.

## As built

- Kept on purpose: `audio/projectOps.ts` `sameProject` compares the output of `audioProjectToJson` for the two projects.
  It asks "would the saved files be the same?", so comparing the serialised text is the point.
- `render/shaderGraph/compile.ts` compares an inline value with the port default. Values there are numbers and number
  lists, so the change only matters for NaN.
- Tests: `src/engine/core/deepEqual.test.ts` (moved, plus NaN/`null`, `undefined`/`null` and own-key cases),
  `src/engine/audio/project/format.test.ts`.
