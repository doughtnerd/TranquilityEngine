# 0639. Asset moves compare names in any case, and imports keep what files hold

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0040, 0085, 0341, 0465, 0577, 0584

## Context

Wave 31 took a second look at the editor's asset import, moves, deletes, thumbnails, LOD disk cache, Project Settings
model and Inspector field kinds. Most of it held. Four bugs did not:

- **Moves compared target names case-sensitively.** ADR 0465 made free-name picking ignore case but left
  `freePath.taken`, which guards moves, alone ("a separate decision"). So `music/Background.png` could be moved beside
  `images/background.png`, and two moves bound for `prefabs/x.png` and `prefabs/X.png` passed the clash check. On
  Linux the project then held two names that differ only in case (it breaks on Windows and macOS). On Windows and
  macOS the file system's rename refused, but only partway through a batch, after earlier moves had been made. The
  editor (`moveAssets`) and the Studio (`moveLeavingEditor`) each held a copy of the clash, into-itself and taken
  checks.
- **A move that stopped partway left the code stale.** When a later move failed, `moveAssets` rewrote references for
  the moves made, but didn't bump `scriptsVersion` or reload the project's code, so a script that had moved was still
  loaded from its old path.
- **An import that failed partway could leave a sidecar without its file.** Files were written in drop order; a
  dropped `x.png.meta.json` was written even when `x.png` failed to read or write, and the next file to take
  `x.png` adopted settings that weren't its own.
- **Imported text that wasn't UTF-8 was changed.** Text assets and scripts were decoded leniently, so a Latin-1 `.txt`
  or `.csv` was written with U+FFFD in place of its accented characters.

## Decision

- **One rule for where moves may go**, `whyNotMoveTo(project, moves)` in `assetOps.ts`, used by `moveAssets` and the
  Studio's `moveLeavingEditor` (it replaces `whyMovesClash` and both copies of the per-move checks). It refuses two
  moves bound for one path, a folder moved inside itself, and a target a file, script or folder has already, all
  compared in any letter case (ADR 0465's rule), except an item changing the case of its own name. Reasons read
  `two items would be X`, `X can't go into itself`, `X already exists`; callers say `Can't move: <reason>.`
- **A move that stops partway follows what moved**: it bumps `scriptsVersion` and reloads the project's code when a
  move that was made was code (asked of each move before it runs).
- **An imported sidecar never stays without its file.** Files are still written in the drop's order (the Studio's
  sample import puts a sidecar first so it is on disk before the audio's write is announced). A sidecar follows a file
  of the import when its asset's planned path is in the plan; it isn't written after its file failed, and one written
  ahead of its file is deleted again when the file fails. Either way it is reported in `failed` with "its file, X,
  couldn't be imported".
- **Imports never change what a file holds.** Text is decoded as strict UTF-8 (a leading BOM is dropped, as before).
  A text asset that isn't UTF-8 is written as its bytes (like JSON that doesn't parse); a script that isn't UTF-8 fails
  to import with "isn't UTF-8 text" rather than be mangled.

## Alternatives considered

- **Make `freePath.taken` case-insensitive** — it is also used where exact-case answers are wanted (and a case-only
  rename must pass); the move rule is the one place that needs the exception, so the rule lives there.
- **Write sidecars after their files** — tried first; it broke the Studio's sample import, which relies on the drop's
  order to keep its own cues from reading as changed on disk.
- **Fail every non-UTF-8 text file** — the bytes are a fine file; refusing would block importing legacy text.

## Consequences

**Positive**
- A move batch is refused up front instead of failing partway on Windows and macOS, and a Linux project can't come to
  hold two names that differ only in case through a move.
- The Studio and the editor can't drift on where moves may go.

**Negative / costs**
- Status wording for refused moves changes slightly (`Can't move: images can't go into itself.`).
- A non-UTF-8 text asset is held as bytes (a blob URL) for the rest of the session, as unparsable JSON already was.

## Deprecates

`whyMovesClash` (removed; `whyNotMoveTo` replaces it).

## Open questions

None.

## References

As built: `src/editor/assetOps.ts` (`whyNotMoveTo`, `moveAssets`), `src/studio/boot/studioAssetOps.ts`,
`src/editor/assetImportFiles.ts` (`importFiles`, `writeImported`). Tests: `assetOps.test.ts` ("compares names in any
letter case…", "reloads the project's code when a move that moved a script stops partway"), `assetImportFiles.test.ts`
("doesn't leave a dropped sidecar behind…", "copies a text file that isn't UTF-8 byte for byte", "refuses a script
that isn't UTF-8…"); each fails on the code before this record.
