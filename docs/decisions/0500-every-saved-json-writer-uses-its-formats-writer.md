# 0500. Every saved JSON writer uses its format's writer

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0498, 0013, 0342, 0487

## Context

ADR 0498 made `engine/core/jsonText.ts` `formatJson` the one writer of saved JSON text and listed about 30 places that
still wrote `` `${JSON.stringify(x, null, 2)}\n` `` themselves in `src/editor`, `src/export`, `src/plugins` and
`src/studio`; a dozen more sat in `src/engine` (playlists, dialogue, generators, line and string tables, translations,
render textures, shader assets, the audio migration). Most copies wrote the same bytes as their format's own writer.
Four wrote a file kind differently from the writer the editor or Studio saves it with, so the file changed on the next
save depending on which tool wrote it last:

- **Playlist delete's Undo** (`studio/screens/playlists/playlistsScreen.ts`) wrote the in-memory `PlaylistAsset`, not
  `playlistToJson`, so the restored file held every default (`output: null`, a full `playback` block, …).
- **New projects' main scene** (`editor/newProject.ts`) and **tilemap import prefabs** (`plugins/tilemaps/editor/import/
  nativeWriter.ts`) wrote scenes as plain two-space JSON; the editor writes scenes with `formatSceneJSON` (short values
  inline, one node per entry).
- **The audio migration's sample sidecars** (`engine/audio/migrate/sampleLoops.ts`) spread number lists (`trim`,
  `cuts`, `closedGaps`) over lines; the import settings writer puts them on one line.

## Decision

We will write every saved JSON file with its format's writer, and a format without one with `formatJson`:

- Plain copies call `formatJson(value)` (same bytes as before). Build output from `src/export` (manifests, sidecar copies,
  the Tauri config) is included.
- `*.sample.json` gets one writer, `formatDerivedSample` (`engine/audio/sample/format.ts`), used by the asset kind, the
  Studio's derive and the migration.
- Playlist delete's Undo writes `formatPlaylist`. New-project scenes and import prefabs write `formatSceneJSON`; import
  tilesets write `tilesetFormat.format`. The plugin SDK (`editor/sdk`, `myco/editor`) exports `formatSceneJSON` so a
  plugin's editor half can write a scene or prefab file without reaching into the shell (ADR 0147's boundary).
- The migration writes a changed sidecar with `formatJson(raw, { inlineArrays: "numbers" })`: the import settings layout,
  keeping every other field as it was (audio sidecars have no `sprites`/`flipbooks` rows).
- `src/engine/core/savedJsonCopies.test.ts` fails on any `JSON.stringify(…, null, 2)` followed by a newline outside
  `jsonText.ts` (tests, stories and frozen navigation code not scanned).

## Alternatives considered

- **Swap every copy for `formatJson` and leave the drifted ones as they were** — keeps the churn the copies cause.
- **Migration sidecars through `formatImportSettings(parseImportSettings(raw))`** — drops fields the migration promises
  to keep (ADR 0342's "a changed sidecar keeps every other field").

## Consequences

**Positive**
- A file saved by any tool reads back and re-saves byte-identical. A new copy of the layout fails the guard test.

**Negative / costs**
- Behaviour changed on purpose: Undo of a playlist delete restores the file in file form; new projects' main scenes and
  imported prefabs use the scene layout; migrated sidecars put number lists on one line. Files already on disk are
  untouched until next saved.

## Deprecates

ADR 0498's list of remaining copies: resolved, except the frozen navigation ones (`nav-cli/main.ts`,
`plugins/navigation/editor/navBake.ts`, `engine/nav/formation.ts`), which wait for the navigation merge. Not routed, on
purpose: the input recording (`editor/ui/InputDebuggerPanel.tsx`, one-space indent, its only writer), the clipboard and
the Studio's read-only build view (not files).

## Open questions

None.

## References

- `src/engine/core/jsonText.ts`, `src/engine/core/savedJsonCopies.test.ts`
- Tests: `studio/screens/playlists/playlistDeletes.test.ts`, `editor/newProject.test.ts`,
  `plugins/tilemaps/editor/import/nativeWriter.test.ts`, `engine/audio/migrate/project.test.ts`
