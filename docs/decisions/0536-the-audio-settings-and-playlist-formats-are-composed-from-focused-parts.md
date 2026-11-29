# 0536. The audio settings and playlist formats are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0097, 0157, 0171, 0304, 0306, 0343, 0469, 0500, 0509

## Context

Three audio format files ran close to 1000 lines: `engine/audio/settings.ts` (988, the runtime's `audio` settings
section), `engine/audio/playlist/format.ts` (956, `myco.playlist@1`) and `engine/audio/migrate/audioEvent1.ts` (927,
the `myco.audioevent@1` → playlist migration).

- `settings.ts` did four jobs: the settings model (types, limits, defaults, the bus default accessors), the platform
  test behind the default backend, the lenient parse, and the ducking list's tree and cycle checks. It also carried
  its own copies of the engine's lenient reading (`isRecord`, an enum `pick` with `LenientReader.pick`'s exact rule and
  wording) and walked `audio.buses` three times with the same "first valid entry per name" rule.
- `playlist/format.ts` held the limits and field names, the defaults, a 600-line parse and a 200-line writer. Its
  parameter writer was a second copy of the parameter format (`parameters.ts`), and it had dropped a field.
- `audioEvent1.ts` is one tree walk (a `Migrator` class over the old node tree): cohesive. But it restated the
  playlist's defaults (`playback`, entry use, an empty body, an empty sequence) and its limits (max instances,
  cooldown, delay, avoid-repeat, weight, curve keys) as literals.

## Decision

We split each format along its jobs, behind the same exported names (the old module re-exports them; no importer
changes):

- `audio/settings.ts` stays the section's interface and registration (`registerSettingsSection`, ADR 0509). Its parts:
  - `settingsModel.ts`: the `AudioSettings` shapes, limits, defaults, `AUDIO_NUMBERS`, `defaultAudioSettings`,
    `busBed`, `busBedPriority`;
  - `backendDefault.ts`: `defaultBackend(env?)`, `BackendEnv`, `MACOS_DESKTOP_DEFAULT_BACKEND`;
  - `settingsParse.ts`: `parseAudioSettings(input, options)`, `AudioParseOptions`. The bus parse records each kept bus
    with its source entry once (`BusSource`), and the later per-bus keys (`maxVoices`, `bed`, `bedPriority`, `meter`,
    `sends`) read from that list instead of re-walking `audio.buses`. Enums read through `LenientReader.pick`;
  - `duckingParse.ts`: `parseDucking(list, buses, problems): DuckingRule[]` (the caps, the tree check and the
    level-rule cycle check).
  - The silent clamp the section's oldest keys use is declared once as `clampQuietly` in `audio/lenientRead.ts`.
- `audio/playlist/format.ts` stays the format's interface. Its parts: `limits.ts` (`PLAYLIST_LIMITS` and the field
  vocabularies), `defaults.ts` (every `default*`, `emptyPlaylistBody`, `ownBlock`), `parse.ts` (`parsePlaylist`,
  `parsePlaylistBody`) and `write.ts` (`playlistToJson`, `playlistBodyToJson`, `entryToJson`, `formatPlaylist`).
  `PLAYLIST_LIMITS` gains the playback and use maximums (`maxInstances` 32, `cooldown` 5, `delay` 2, `avoidRepeat` 5,
  `weight` 100) the parse had as literals.
- One parameter writer: `parameterToJson` in `audio/parameters.ts`, beside `parseParameters`; the playlist writer uses it.
- `audioEvent1.ts` keeps its structure (one cohesive walk) and takes the playlist's defaults and limits from
  `playlist/defaults.ts` and `playlist/limits.ts` instead of restating them.

## Consequences

**Positive**
- Each part needs fewer collaborators; the migration no longer pulls the whole playlist parse/write graph to get
  defaults. A change to a playlist default or limit is made once.

**Negative / costs**
- More files per format; readers start at `settings.ts` / `format.ts`, which say where each part is.

**Behaviour changed on purpose (bug fix)**
- The playlist writer dropped a local parameter's `type` (`"bool"` or `"text"`, ADR 0304). After a save a true / false
  parameter came back as a plain state, and a text parameter lost its empty-string label and its default changed with
  a problem. It is now written (`format.test.ts`, "local parameters through write and parse"). No other saved output
  changes.

## Deprecates

Nothing.

## Open questions

- The audio runtime (`plugins/audio/runtime/playlists/sequence.ts`) and the Studio (`studio/screens/playlists/`)
  still spell out a default entry use (`volume: 0, pitch: 0, weight: 1, atZeroWeight: "stop", curves: {}`) instead of
  `defaultEntryUse()`; they were out of this round's scope.

## As built

- Lines (fan-out = distinct imported modules): `settings.ts` 988 → 67 (11 → 4); `settingsModel.ts` 415 (8),
  `settingsParse.ts` 440 (12), `duckingParse.ts` 88 (3), `backendDefault.ts` 39 (1). `playlist/format.ts` 956 → 33
  (24 → 4); `parse.ts` 662 (20), `write.ts` 214 (15), `limits.ts` 59 (3), `defaults.ts` 44 (1). `audioEvent1.ts`
  927 → 918, structure unchanged; it now imports `playlist/limits` and `playlist/defaults` (both light) for what it
  restated. Folder-level metrics (cycles, SDP violations) are unchanged: every move stays inside `engine/audio`.
