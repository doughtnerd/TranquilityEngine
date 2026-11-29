# 0521. Copied rules get one owner module

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0313, 0341, 0351, 0354, 0356, 0370, 0375, 0507

## Context

A clone search over `src/` (normalised 8-line windows hashed across non-test `.ts`/`.tsx`, then read by hand) found
rules written twice. Most pairs were the editor's and the Studio's sides of one feature, written by copying; one copy
had drifted:

- **Language edits.** `project.json`'s `languages` edits lived in the editor's `ui/settings/languagesSettingsModel.ts`
  and again in the Studio's `screens/dialogue/languagesModel.ts`. The Studio's copy lacked four of the editor's rules: it
  let the start language stop shipping, chose a non-shipping start language, removed the last shipped language, and
  changed the reference language while string tables are written in it (ADR 0356 §1).
- **Sharing a project folder** (ADR 0341): the lock, the watch, the focus and `pagehide` handling and the reread of
  changed files were copied between `editor/editorProjectWatch.ts` and `studio/boot/studioProjectWatch.ts`, with the
  shell's `process_id` lookup.
- **The project trash** (`.myco/trash/<n>/`, numbering, the kept count, restore): copied between the Samples screen's
  `sampleTrash.ts` and the profiler's `runFileTrash.ts`.
- **The project's audio cache store**: copied between `editor/exportBuild.ts` and `studio/encoding/studioEncoding.ts`.
- **The ragdoll description wire records** (ADR 0375): the decoder copied between `features/physical.ts` and
  `authoring.ts` of the animation plugin.
- **Byte cursors**: the growable writer, the bounds-checked reader and the UTF-8 code-point cut copied in the animation
  plugin's `debug/frameRecord.ts` and `debug/takeRecords.ts`, the cut once more in `engine/audio/take/records.ts`.

## Decision

Each rule has one owner module; the copies are deleted and callers import the owner.

| Owner | Interface | Callers |
|---|---|---|
| `editor/ui/settings/languageEdits.ts` | refused-or-next edits on a `LanguageSettings`: `addLanguage`, `removeLanguage`, `moveLanguage`, `renameLanguage`, `setLanguageCode`, `setShip`, `setDirection`, `setLanguageVoice`, `addFont`, `removeFont`, `fontFiles`, `codesOf`, `setLanguageFallback`, `setProjectFallback`, `setReference(s, code, tableCount)`, `setDefault`, `setUseSystemLanguage`, `setRemember`, `setVoiceMode`, `nativeName` | the editor's settings model (lifts each into the draft, names unchanged), the Studio's Languages tab (calls them directly) |
| `editor/projectShare.ts` | `projectShare(app)` → `{ start(project, { apply, onStart?, pid? }), stop(), sync() }`; `readChangedFiles(project, files)`; `processId()` | `editorProjectWatch.ts` (adds pending moves and the UI code reload), `studioProjectWatch.ts` (adds audio effect reloads) |
| `studio/projectTrash.ts` | `TRASH_FOLDER`, `TRASH_KEPT`, `TrashedFiles`, `whyNotTrashable(project, paths)`, `trashFiles(project, paths, beforeReread?)`, `restoreFiles` | `sampleTrash.ts` (flushes the sample, adds its sidecar, forgets its audio and session), the profiler's run files |
| `editor/projectAudioCache.ts` | `projectAudioCache(project)` | the editor's export, the Studio's conversions |
| `plugins/animation/runtime/features/physical/description.ts` | `encodeRagdollDescription`, `decodeRagdollDescription` | physical animation, the ragdoll builder's authoring support |
| `engine/core/byteCursor.ts` | `ByteOut`, `ByteIn`, `ByteReadError`, `utf8Prefix` | the animation debug frame and take records, the audio take records |

## Alternatives considered

- **Leave the copies, fix the drifted Studio rules in place** — the next rule added to one app would drift again.
- **Merge `engine/animation/binaryWriter.ts`'s `ByteWriter` into `byteCursor.ts`** — it is the compiled formats'
  chainable writer (f32, padding, container layout), a different job; left as it is.
- **Share the Rapier 2D and 3D body adapters** — the largest clone by lines, but the two packages' types differ and the
  copies are adapter boilerplate, not a rule; left as they are.

## Consequences

**Positive**
- The Studio's Languages tab now refuses what the editor refuses (the four rules above); the Studio passes the
  project's string table count to `setReference`. Tested in `studio/screens/dialogue/dialogueModels.test.ts`.
- One place to change the share lifecycle, the trash layout, the cache layout and the ragdoll records.

**Negative / costs**
- `editor/ui/settings/languageEdits.ts` and `editor/projectShare.ts` are imported by the Studio, one more reason to keep them free of
  editor views.

## Deprecates

`studio/screens/profiler/runFileTrash.ts` (removed: its importers use `studio/projectTrash.ts`); the Studio's copies of
the language edits (`languagesModel.ts` keeps the lock rule, `audio.json`'s localisation edits and the preview language);
`cutTakeText` in `engine/audio/take/records.ts` (now `utf8Prefix`).

## Open questions

None.

## References

- As built: wave 10, agent G. `languageEdits.ts` sits in `editor/ui/settings/` beside the settings model, not in `src/editor/`, because its results are the SDK's `EditResult` and only the UI and plugin folders may import the SDK (ADR 0510, `sdk/sdkImports.test.ts`).
