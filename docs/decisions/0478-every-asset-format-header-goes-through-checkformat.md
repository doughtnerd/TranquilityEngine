# 0478. Every asset format header goes through checkFormat

- **Status:** Accepted, amended by 0587 (a newer version of an expected format is refused under every policy)
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0037, 0113, 0342, 0386, 0474

## Context

ADR 0474 moved the scene-side asset readers onto `checkFormat` and left audio, localisation, animation and a few others
for later. Those still compared `raw.format` by hand, in three wordings: `expected "X", found undefined; read as X.`
(dialogue, audio project, line tables, the line index, string tables, translations, build string files),
`format: expected "X"; reading it anyway.` (playlists, generators, derived samples, attenuation, audio test scenes,
legacy audio events, every animation format through `readRoot`) and take notes' `must be "X"; read as it.` A missing
header printed `found undefined`. None accepted the `tranquility.` spelling ADR 0037 still promises to read. The input
recording threw its own message, the audio package's table of contents had its own regex for "a newer version", and
two readers never looked at the header at all: `parseCubemap` read any object with `px`…`nz` keys (a material holding
those keys loaded as a cubemap) and `parseSourceVersions` read any object with a `versions` list.

## Decision

We will read every JSON asset header with `checkFormat` (`src/engine/scene/formatHeader.ts`), which gains:

```ts
type MissingHeader = "accept" | "warn" | "reject";   // "warn" is new: report it, read anyway
type FormatCheck =
  | { ok: true; format: string | null; warning?: string; fields: Record<string, unknown> }
  | { ok: false; message: string; newer?: string };  // newer: the header names a later version of an expected id
formatProblem(raw, expected, where): string | null    // for lenient readers: the warning or refusal to report
```

- A `"warn"` format with no header is read as its first id, with
  `<where>: missing "format"; expected "<id>". Reading it as "<id>".`
- A refused header that names a later version of an expected id (`myco.audiopack@2` where `@1` is read; the former
  prefix counts) carries `newer` and reads `<where>: format "<found>" is newer than this build reads ("<id>"); update
  Myco to open it.` The audio package keeps its ADR 0386 wording (`incompatible version: …`) from `newer`.
- Policy rows, current tolerance kept: audio project, playlist, generator, derived sample, attenuation, audio test
  scene, legacy audio event, dialogue, line table, line index, take notes, string table, build string file,
  translation and the six animation formats are `missing: warn, wrong: read`. Cubemaps and sample source versions
  are `missing: accept, wrong: reject` (cubemaps are hand-written and may lack a header; source versions were always
  written with one, but losing the list would hide a sample's old audio, so a header-less file is still read). Input
  recordings, audio packages and tilesets are strict (not in the table).
- `where` is the file path where the reader has one; readers whose problems are field-relative (playlist, generator,
  legacy audio event, animation `readRoot`) pass `"format"`; the audio project passes `"audio.json"`.
- Localisation imports `scene/formatHeader` directly: it already imports `scene/Assets`, and the module has no imports,
  so no move to `core/` is needed. Localisation still imports nothing from audio.

## Alternatives considered

- **Per-call policy argument.** Each reader would state its own tolerance again; 0474 chose one table.
- **Make cubemaps require a header.** Hand-written six-face files without one would stop loading.

## Consequences

**Positive**
- `tranquility.`-prefixed audio, localisation, animation, cubemap, tileset and source-versions files now read cleanly.
- A missing header says `missing "format"`, not `found undefined`.
- A material (or any other format) with face keys no longer loads as a cubemap; a non-source-versions file in a
  versions folder is the empty list.

**Negative / costs**
- Messages changed: lenient readers say `unknown format "x"; expected "X". Reading it as "X".`; the input recording
  says `input recording: unknown format …` (was `Not an input recording: …`); a package's wrong table of contents says
  `table of contents: unknown format …` (was `the table of contents isn't myco.audiopack@1`); a cubemap that isn't an
  object gets the one wording.
- Field-relative readers repeat the word: `format: missing "format"; …`.

## Deprecates

Each reader's hand-written header comparison and wording, and the package's own version regex: removed.

## Open questions

- Editor-side cache files (`myco.history-slot@1`, `myco.peaks@1`, layout and worlds-graph files) still compare by hand;
  they are machine caches, not assets.

## References

- `src/engine/scene/formatHeader.ts`, `src/engine/tests/formatHeader.test.ts`.

## As built

As above. Readers moved: `audio/{project,playlist,generators,sample,attenuation,dialogue,take/notes,spatial/testScene,
migrate/legacy/eventFormat,packaging,localisation/lines/{format,lineIndex},sample/sourceVersions}`,
`localisation/{strings/format,strings/translation,runtime/buildFile}`, `animation/shared.ts` (`readRoot`),
`input/recording.ts`, `sky/cubemapFormat.ts`, `plugins/tilemaps/runtime/tileset.ts`.
