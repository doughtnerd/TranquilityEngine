# 0474. One check reads an asset file's format header

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0013, 0037, 0279

## Context

Every JSON asset file starts with a `"format"` id (`myco.material@1`, `myco.sky@1`…), and each reader checked it its own
way. Materials, shader assets, shader graphs and import settings threw when it was missing; particle effects, particle
graphs and skies accepted a missing one (skies also read a wrong one with a warning); particle sub-graphs and blocks
returned null. There were three wordings for a wrong id (`unknown format "x"; expected …`, `has format "x"; expected …`,
`unknown format "x"; reading it as …`) and four for a file that isn't an object. Only scenes accepted the
`tranquility.` spelling, although ADR 0037 deprecates "the `tranquility.*` file formats: still read, no longer
written" as a whole, not scenes alone.

## Decision

We will read every JSON asset format's header with one check, in `src/engine/scene/formatHeader.ts`:

```ts
type FormatCheck =
  | { ok: true; format: string | null; warning?: string; fields: Record<string, unknown> }
  | { ok: false; message: string };
checkFormat(raw: unknown, expected: string | readonly string[], where: string): FormatCheck
```

- The exact id is accepted, and so is the same id under the former name (`tranquility.material@1` reads as
  `myco.material@1`); `format` is the id as written today. Only the prefix is renamed.
- What a missing header or another format's header means is declared per format in one table in the module
  (`missing: accept | reject`, `wrong: reject | read`); a format not in the table rejects both. Current tolerance is
  kept: particle effects (`@1` and `@2`) and skies accept a missing header, skies read a wrong one with a warning,
  everything else refuses. With several ids (shader graph or sub-graph, particle graph `@2` or `@1`), the first id's
  policy decides.
- One wording: `<where>: expected a JSON object with "format": "<id>".`, `<where>: missing "format"; expected "<id>".`,
  `<where>: unknown format "<found>"; expected "<id>".` (several ids are joined with `or`), and for a wrong header read
  anyway the same message followed by `Reading it as "<id>".`
- Each reader keeps its way of failing (materials, shaders, import settings and particle effects throw; particle graphs
  and skies add an error problem; sub-graph and block assets return null); the text comes from the check.
- Scene files keep their versioned check with migrations (`migrateSceneFile`, ADR 0279), which already accepts both
  prefixes. Files written by the engine are unchanged.

## Alternatives considered

- **A helper per message only.** Same words, but each reader would still decide tolerance and the legacy prefix itself.
- **Make every format strict.** Header-less particle effects and skies from early editors would stop loading.

## Consequences

**Positive**
- Old `tranquility.`-prefixed materials, shaders, particle effects, skies and import settings now load (a fix; before,
  only scenes did).
- One place says how forgiving each format is.

**Negative / costs**
- Messages changed: a missing header now says `missing "format"` instead of `unknown format undefined`, particle
  effects and graphs say `unknown format` instead of `has format`, a sky's warning reads `…; expected "myco.sky@1".
  Reading it as "myco.sky@1".`, and non-objects get the one wording.
- The policy table names format ids as literals beside each format's own constant; a new format must add a row to be
  lenient (forgetting it is safe: strict).

## Deprecates

Each reader's own header check, removed.

## Open questions

- Audio, localisation and animation data files report a wrong header as a problem and read on (`expected "…", found …;
  reading it anyway`); they could move to this check with `wrong: "read"` rows. The cubemap reader ignores its header.

## References

- `src/engine/scene/formatHeader.ts`, `src/engine/tests/formatHeader.test.ts`.

## As built

As above. Readers moved: `material.ts`, `shaderAsset.ts`, `shaderGraph.ts`, `importSettings.ts`, `particles.ts`,
`particleGraphFormat.ts`, `particleSubgraphs.ts`, `sky/skyFormat.ts`.
