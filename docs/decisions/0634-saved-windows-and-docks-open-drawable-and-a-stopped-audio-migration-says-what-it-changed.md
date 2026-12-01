# 0634. Saved windows and docks open where they can be seen, and a stopped audio migration says what it changed and finishes on a second run

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0174, 0343, 0614

## Context

Wave 30's second look at the shells and windows (the editor's docks, saved layouts and detached windows, the Studio
shell, the launcher, `audio:migrate` and `rewrite`) found four faults:

- A detached window reopens at the bounds its layout saved (`openChildWindow` → `window.open` features). Tauri's
  `on_new_window` places a window exactly where it's told. So a layout saved with a window on a monitor that has
  since been unplugged, or on a bigger screen, opened that window out of reach.
- `parseLayout` checked that a dock's `fractions` was an array of the right length, but not what was in it. A share
  of 0, a negative share, `null` or a string (from a hand-edited or merged project layout in `.layouts/`) drew a group
  with no room, a negative height, or `NaN` geometry. A side dock saved 0 or less thick drew as nothing.
- `migrateProjectAudio` threw away its report when a file couldn't be written or moved part way through. The CLI
  printed only "Can't migrate", and the editor and Studio said only why. Neither said which files had already been
  changed.
- A second run did not finish a stopped run, although the driver's header said it would. The first run wrote the
  playlists, so on the second run each event's playlist path was "taken", and the event was skipped with a note. The
  old files then stayed, and the editor asked to migrate them again every time the project opened.

## Decision

- **Windows open on screen.** Before `window.open`, `openChildWindow` fits saved bounds onto the editor window's screen
  (`screen.avail*`): it shrinks them to the screen's size and moves them inside it. It does this only when the OS
  does not report several screens (`screen.isExtended !== true`, so a window on another monitor stays there), and
  only when the screen and all four bounds are known.
- **Saved docks are drawable.** `parseLayout` turns each saved dock's shares into positive numbers (`savedShares`).
  A share that isn't a finite positive number counts as 0, every share is raised to at least
  `min(MIN_FRACTION, 1/n)`, and the shares are then scaled to sum to 1. When no share is usable, all are equal.
  Every dock except each window's filling one is at least `MIN_DOCK` thick, the same limit `resizeDock` keeps
  (`withDrawableSizes`). Shares and sizes that the editor wrote load unchanged.
- **A stopped migration reports what it did.** `migrateProjectAudio` throws `AudioMigrationError` (in
  `engine/audio/migrate/project.ts`). The error carries `report`, which records what the run had done, and the
  message of the cause. `changedAnything(report)` tells whether the run changed any file. `npm run audio:migrate`
  prints the lines for the files it changed, then "Stopped part way …", and exits 1. On a dry run, or when nothing
  had changed, it still prints "Can't migrate …". `runAudioEventMigration` logs each changed file, and its error says
  how many files were changed.
- **A second run finishes.** `migrateProjectAudioEvents` treats a playlist already at an event's path as the output of
  an earlier stopped run when its text is exactly what the event migrates to. A trial migration with a separate loop
  planner works that text out. The run then migrates the event as usual. Any other playlist at that path is still
  left alone, with the same note as before.

## Alternatives considered

- **Clamp in Rust, against `available_monitors()`.** This would be exact on every platform. But it changes
  `src-tauri`, which can't be built or tested here, and a browser already keeps pop-ups on a screen.
- **Reject a layout with bad shares.** Loading the default layout instead would lose the whole arrangement over one
  number.
- **Make migration writes transactional.** A file system has no transactions. Reporting what changed, together with a
  run that can be repeated, gives the same safety.

## Consequences

**Positive**
- Detached windows and docks from any saved layout can be seen and reached.
- A failed `audio:migrate` names the files it touched, and running it again completes it. The editor stops asking
  about a migration that can never finish.

**Negative / costs**
- On a multi-monitor setup whose engine doesn't report `isExtended` (WebKitGTK, WKWebView), a window saved on another
  monitor is pulled onto the editor's screen.
- When an event's playlist path is taken, the migration now runs a trial migration of that event.

## Deprecates

Nothing.

## Open questions

- In the Studio, the router keeps the route's `asset` and `select` when another project opens (`resolveRoute` keeps
  them on the same screen). Most screens check that the asset is in the project. The generator screen
  (`followGeneratorRoute`) does not. This record does not change it.

## References

- `src/editor/windows/childWindow.ts` (`onScreen`), `src/editor/layout/model.ts` (`savedShares`, `withDrawableSizes`)
- `src/engine/audio/migrate/project.ts` (`AudioMigrationError`), `src/engine/audio/migrate/index.ts`,
  `src/migrate-cli/main.ts`, `src/editor/audioEventMigration.ts`

## As built

Tests: `childWindow.test.ts` covers windows opening on the editor's screen. `model.test.ts` has the "saved layouts with
sizes that draw nothing" tests. `project.test.ts` covers a run that stops part way and the second run that finishes it.
`migrate.test.ts` covers a run that stops part way. `audioEventMigration.test.ts` checks the failure wording. Each
test failed before its fix.
