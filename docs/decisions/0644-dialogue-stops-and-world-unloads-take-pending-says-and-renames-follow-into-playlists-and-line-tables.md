# 0644. Dialogue stops and World unloads take pending says; renames follow into playlists and line tables

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0343, 0344, 0354, 0355, 0598, 0615

## Context

A wave 32 second look at the Studio Mixer, Dialogue and Playlists screens and the playlist, dialogue and generator
runtimes found four bugs:

- **A stop didn't cancel a pending `onInterrupted`.** An interrupted line's `onInterrupted` waits for the cut line's
  fade (`DialogueSystem.later`). `Audio.dialogue.stop()` (and the host's `stopAll`) cleared lines and queues but not
  that list, so a say stopped during the fade still spoke afterwards.
- **A World's unload left its dialogue behind.** ADR 0615 fades a World's playlist instances out on unload
  (`PlaylistSystem.stopWorld`), but the dialogue system is one per page and knew no World: a say queued in the
  unloading World, or its pending `onInterrupted`, started in whichever World played next, and a subtitle-only line
  (no instance to stop) kept running.
- **Renames stopped at the dialogue files.** ADR 0354 §1 says a line key rename rewrites playlists' `line` entries,
  and ADR 0355 renames events by identity; the Dialogue screen rewrote only dialogue files, so a playlist's
  `{ "line": "intro_01" }` or `{ "line": { "event": "spotted" } }` kept the old name and played nothing. Likewise the
  Mixer's bus rename rewrote playlists, events and scenes but not a line table's `output` (0354 §5), so its lines'
  implicit Clips played on a bus that no longer existed.
- **A Switch transition could make a link cycle.** The Add dialog, tree drops and Sequence clips refuse a link that
  would make a playlist contain itself (`wouldContain`); the Switch rule and default-change transition pickers listed
  every other playlist, so a transition could link one that already contained the open file. The runtime refuses the
  cycle (`linkedPlaylist`), so that transition played nothing.

## Decision

- **Dialogue knows a say's World.** `SayRecord` keeps the World key it was said in; a pending `onInterrupted` keeps
  its channel and World. `stop(channel?)` drops the pending says of the channels it stops (all when omitted).
- **The host forwards an unload.** `HostedRuntime` gains an optional `stopWorld?(key, fadeSeconds)`;
  `PlaylistHost.stopWorld` calls it on every hosted runtime, and `fadeOutWorldAudio` calls the host instead of the
  playlist system alone. `PlaylistSystem.stopWorld` keeps its behaviour; `DialogueSystem.stopWorld` stops that
  World's speaking lines with the unload fade and drops its queued and pending says (without pumping, so nothing
  starts in the unloading World).
- **Renames are project-wide edits.** `src/studio/screens/dialogue/playlistLineRefs.ts` declares `lineRenameEdit`
  and `eventRenameEdit` (`ProjectFileEdit`s over `*.playlist.json`, raw or parsed, open documents and their history
  included through `editProjectFiles`); `renameEverywhere` (lines) and `renameEventEverywhere` call them after the
  dialogue files and resolve once the playlists are written. `busRenameEdit` also rewrites a `*.lines.json` table's
  `output`, so the delete confirm (`projectFileUsers`) lists line tables too.
- **One link rule.** `addDialogModel.ts`'s `whyNotLink(target, path, load)` is the Add dialog's rule;
  `linkablePlaylists(files, target, load)` filters by it for the Switch transition pickers (`EditorPanel`).

- **The preview reads the one duration model.** `previewRender.ts`'s `generatorSoundSeconds` (a generator clip's
  default length) now calls `generatorSeconds` (ADR 0598) with a −60 dB release tail instead of its own copy of the
  sfxr maths; a blip gains the kernel's tick per stage (about 68 µs) and stored values are clamped as a trigger
  clamps them. The overlay still counts sfxr ticks to draw the envelope's corners.

## Alternatives considered

- **A dialogue system per World** (as ADR 0355 §4 words it) — the right end state, but channels, `maxVoices` and the
  take recording are page-wide today; scoping by key fixes the leak without moving them.
- **Drop a World's says in `forgetWorld`** — runs only once the host stops listing the World, after the speaking
  line's instance has already stopped and pumped the queue into the next World.

## Consequences

**Positive**
- `Audio.dialogue.stop` means silence on that channel; nothing said in an unloaded World speaks afterwards.
- Renaming a line, an event or a bus no longer silently breaks playlists or line tables.
- Every place that adds a playlist link refuses a cycle.

**Negative / costs**
- `renameEverywhere` and `renameEventEverywhere` are now async (callers ignore the promise).
- A World whose scene has no audio component has no audio key yet (`audioWorldKey` 0); says from its scripts play
  under key 0 and its unload doesn't reach them (unchanged; noted below).

## Deprecates

`busUsers` in `renameReferences.ts` (used only by its test; the Mixer reads `projectFileUsers` over `busRenameEdit`).

## Open questions

- Says from a World without an audio key (no audio component yet) aren't World-scoped; `Audio.line` subtitle-only
  lines aren't either (the lines runtime has no World per handle).
- A queued say starts in whichever World is active when its channel frees, not the World it was said in.

## As built

- `src/plugins/audio/runtime/dialogue/dialogueSystem.ts` (`Later`, `stopWorld`, `stopIn`, `dropLater`),
  `playlists/host.ts` (`HostedRuntime.stopWorld?`, `PlaylistHost.stopWorld`), `worldLifecycleAudio.ts`.
- `src/studio/screens/dialogue/playlistLineRefs.ts` (new), `lineActions.ts`, `eventActions.ts`;
  `src/studio/screens/mixer/renameReferences.ts`; `src/studio/screens/playlists/addDialogModel.ts`, `EditorPanel.tsx`.
- Tests: `dialogue.test.ts` (stop during the fade; Menu World unload with a script's says),
  `eventActions.test.ts` (playlists follow event and line renames), `mixerEdits.test.ts` (line table output),
  `playlistStructure.test.ts` (`linkablePlaylists`).

## References

ADR 0354 §1, §5; ADR 0355 §4; ADR 0615 "Audio follows the lifecycle"; ADR 0598.
