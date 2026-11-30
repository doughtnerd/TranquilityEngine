# 0593. Stored preferences are kind-checked, and a Stop while Play starts cancels it

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0025, 0059, 0116, 0237, 0376

## Context

A wave 21 review of the editor's panels and windows (code editor, debug link, Projects window, play mode, scene tabs,
status bar, preferences and appearance) found these lifecycle and stored-value bugs:

- `persisted()` (`src/editor/preferences.ts`) returned whatever JSON was stored. A hand-edited or old value of another
  kind (`null` for the multiplayer play setup, `"14"` for a size, an array for an object) reached code that trusts the
  type, and `netPlaySetup.value.enabled` threw on `null`.
- Imported themes (`customThemes`) were used as stored. An entry without `base`, or a `null` entry, stopped the theme
  from resolving and the Settings dialog from drawing.
- The play session (`playSession.ts`) ignored `stop()` while Play was `starting`. A scene switch or a project close
  during the start left the game playing on a scene or project already left, over an Editor World that might be
  disposed.
- `EditorDebugLink.apply()` set its poll interval without checking for one that a connect or room offer had started
  while the listen was pending. The extra timer was never cleared.

## Decision

- **Preferences.** `persisted(key, fallback, accept?)` reads a stored value as `fallback` when it isn't the same kind
  of JSON value (string, finite number, boolean, array, non-array object; a `null` fallback accepts anything) or when
  the optional `accept` refuses it. Two helpers are exported: `oneOf(...values)` for choice preferences and
  `textOrNull` for nullable strings. Choice preferences pass `oneOf` (history location, rotation angles, asset view,
  gizmo space and pivot). Nullable strings pass `textOrNull` (active layout, preview language). Missing object keys
  are *not* filled from the default, because some readers tell an old value by a key it lacks (the snap settings' `v`).
- **Imported themes.** `importedThemes` (a computed in `theme.ts`) is the only way to read `customThemes`. Each entry
  is repaired: missing or bad colours come from the built-in theme of the same kind, an unknown kind is dark, a
  missing name is the id. Entries without an id are dropped. `allPresets`, the preset lookup and the Settings dialog
  read it, and the dialog's writes store the repaired list.
- **Stop while Play starts.** A `stop()` while `starting` is recorded (a `discardQueued` one wins). When `startPlay`
  settles, a recorded Stop ends the game at once (or when the Editor World or project changed meanwhile), returns to
  edit, and either drops the queued work or runs it. The same happens when the start failed: a cancelled start reports
  no error. `PlaySession.stop({ resumeEditor: false })` disposes the game without resuming an Editor World that was
  disposed or replaced.
- **Debug link timer.** `apply()` starts polling through `startTimer()`, so there is only ever one interval.

## Alternatives considered

- **Per-preference validators only.** This needs a validator at each of about 60 call sites, and new preferences
  would forget them. The kind check catches the type confusions in one place, and `accept` is there for choices.
- **Merging stored objects over the default.** This would break readers that detect old formats by a missing key.
  The decision is left to each reader (`cleanSnap`, `cleanPreferences` already do it).
- **Awaiting the start inside `stop()`.** Callers use `void play.stop()`, and the project close must not wait for an
  Engine to boot. Recording the Stop and applying it when the start settles keeps `stop()` prompt.

## Consequences

**Positive**
- Corrupt storage can no longer crash the editor through a preference or an imported theme.
- Play never lands on a scene or project that was left during its start.

**Negative / costs**
- A stored value of a wrong kind is replaced by the default on the next write (behaviour change: it used to be kept).
- A Play cancelled during its start still boots the game Engine before disposing it.

## Deprecates

Reading `customThemes.value` directly; use `importedThemes`.

## Open questions

The Projects tab's recent-entry check (`checkAll` in `ProjectsTab.tsx`) can let an older, slower check overwrite a
newer one's states. The effect is cosmetic (a stale "Missing" note), and it was not changed here.

## References

- As built: `src/editor/preferences.ts`, `src/editor/theme.ts`, `src/editor/ui/SettingsDialog.tsx`,
  `src/editor/playSession.ts`, `src/editor/playMode.ts`, `src/editor/debugLink/editorLink.ts`.
- Tests: `preferences.test.ts`, `theme.test.ts`, `playSession.test.ts`, `debugLink/editorLink.test.ts`,
  `messages.test.ts`.
