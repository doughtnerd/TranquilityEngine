# 0498. One JSON text writer for saved files

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0490

## Context

Saved JSON files are `JSON.stringify(value, null, 2)` plus a final newline, and some formats put short arrays on one
line so files stay short and diff well. That rule was written out in many places:

- version A, arrays of numbers only (`/\[\s+([-\d.e+,\s]+?)\s+\]/`): `formatMaterial` (`engine/scene/material.ts`) and
  `formatImportSettings` (`engine/scene/importSettings.ts`);
- version B, arrays of numbers, strings, booleans and nulls: `formatParticleGraph` (`engine/scene/particleGraphFormat.ts`)
  and `formatAsset` (`plugins/particles/editor/particleGraph/assetDocs.ts`);
- the plain layout: `jsonText` in `engine/animation/shared.ts` (six animation formats) and about 40
  `` `${JSON.stringify(x, null, 2)}\n` `` copies.

## Decision

We will write saved JSON text with one function, `engine/core/jsonText.ts`:

```ts
export type InlineArrays = "numbers" | "scalars";
export function formatJson(value: unknown, options?: { inlineArrays?: InlineArrays }): string;
```

`JSON.stringify(value, null, 2)`, then version A ("numbers") or B ("scalars") moved verbatim, then `"\n"`.

- Materials and import settings keep "numbers"; particle graphs and particle assets keep "scalars". Every format's output
  is byte-identical to before, so saved files don't churn. Moving materials to "scalars" would inline their string
  lists (keyword lists, texture paths) and rewrite files on the next save, with no gain worth that diff; not done.
- `formatImportSettings` takes the text without its newline (`.slice(0, -1)`) and appends its one-line sprite and
  flipbook rows as before.
- Routed as one-line swaps in engine save paths: the six animation formats (`jsonText` is deleted from
  `animation/shared.ts`), `formatSky`, `formatCubemap` and `formatTakeNotes`.

## Consequences

**Positive**
- One owner for the layout; a new format picks a mode instead of copying a regex.

**Negative / costs**
- None in output. The "scalars" pattern still treats a string holding an escaped quote conservatively (that array
  stays spread out), as before.

## Deprecates

The four regex copies and `animation/shared.ts` `jsonText`: removed. Still writing their own
`` `${JSON.stringify(x, null, 2)}\n` `` (plain layout, may move to `formatJson` when touched): `editor/inputContextModel.ts`,
`editor/themeFile.ts`, `editor/projectFileEdits.ts`, `editor/ui/localisation/LocalisationPanel.tsx`,
`editor/defaultInputContext.ts`, `editor/assetDocuments.ts`, `editor/code/codeBuffers.ts`, `editor/projectLocks.ts`,
`editor/layout/saved.ts`, `editor/scriptingSetup.ts` (2), `editor/actionSetModel.ts`, `editor/newProject.ts`,
`export/strings.ts`, `export/animationClips.ts`, `export/audioEffects.ts`, `export/audio.ts`, `export/webBuild.ts` (2),
`export/buildWriter.ts`, `export/images.ts`, `export/sampleRenders.ts` (2), `export/desktop.ts`,
`plugins/tilemaps/editor/tilesetFormat.ts`, `plugins/tilemaps/editor/import/nativeWriter.ts` (2),
`plugins/animation/editor/compile/cache.ts`, `studio/screens/dialogue/dialogueProject.ts`; and, frozen with navigation,
`nav-cli/main.ts` (2) and `plugins/navigation/editor/navBake.ts` (2).

## Open questions

None.

## References

- `src/engine/core/jsonText.ts`, `src/engine/core/jsonText.test.ts`
