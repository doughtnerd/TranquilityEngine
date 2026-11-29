# 0479. One list of audio file extensions

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0157, 0342, 0351, 0410, 0480

## Context

Ten modules each had their own list of which files are sound files, and no two agreed:

- the export's `AUDIO_FILE` (`export/audio.ts`; wav wave flac aif aiff aifc mp3 ogg oga opus m4a aac), which three
  Studio modules imported;
- the debug-link build's `SOUND_EXTENSIONS` (`buildAudio.ts`; no wave or AIFF, but webm and caf);
- the timeline's drop rule (7 extensions), the editor's audio asset kind and the Studio file list (5), the Samples
  import (5), the Playlists library (5), the sound picker's name trimming (with webm), the sequence's track naming (5);
- the `auto` encoding's lossless set (`encoding/defaults.ts`).

Bugs followed. A debug-link build skipped an `.aiff` the export ships, so a replay lacked it. The editor gave `.opus`,
`.aif` and `.wave` no audio kind. The Playlists Library and Add dialog listed flattened renders (`door.flat1.wav`)
as samples, which the Samples panel already hid.

What the engine can read: the decoder (`native/audio/crates/audio-decode`, symphonia with wav, pcm, adpcm, flac, mp3,
ogg, vorbis, libopus, and isomp4/aac behind `audio.codecs.aac`) reads WAV, FLAC, MP3, Ogg Vorbis, Ogg Opus and AAC in
MP4 or ADTS. Nothing reads WebM or CAF: no decoder feature, no encoder input. AIFF isn't decoded either, but ADR 0351
names it as a lossless source and the docs give it a defined path: the core warns once that it can't read it.

## Decision

We will keep the list in `src/engine/audio/audioFiles.ts` (not public `myco` API):

```ts
AUDIO_EXTENSIONS                 // .wav .wave .flac .aif .aiff .aifc .mp3 .ogg .oga .opus .m4a .aac
isAudioPath(path): boolean       // by extension, any case
isLosslessAudio(path): boolean   // WAV, FLAC, AIFF: `auto` encodes these as Vorbis
withoutAudioExtension(path)      // "hit.opus" → "hit"
isFlatRender(path): boolean      // <stem>.flat<n>.wav (ADR 0342 Flatten)
isSamplePath(path): boolean      // a sound file or *.sample.json, not a flattened render
```

The list is the export's: the decoder's containers plus AIFF. WebM and CAF are out, because nothing decodes them.
`.mp4` is out too. The AAC decoder opens it, but it is also a video container, and no list had it as a sound file.

Every copy above now uses this module. The export, editor asset kind, Studio file list, Samples import (and its file
picker's `accept`), timeline drop, debug-link build, sound picker, track naming and Playlists library all read the
same list. The Samples panel and the Playlists screens share `isSamplePath`. An import sidecar (`*.meta.json`) can't
match by its last suffix, so the rule needs no sidecar check.

Two lists stay separate on purpose, because they say something else:

- `TIMED_AUDIO_EXTENSIONS` (`migrate/audioDuration.ts`): the files `audioFileSeconds` can measure from their headers.
- `LINE_EXTENSIONS` (`localisation/lines/resolve.ts`): the order in which a dialogue line's file is looked up, a
  priority list for one feature.

The decoder's own hints (`hintFromName`) and the AAC opt-in set (`codecs.ts`) also stay where they are. They describe
decoder input, not project files.

## Alternatives considered

- **Only what the decoder reads (drop AIFF).** Rejected for now. The export would stop converting AIFF and copy it as a
  plain file, which changes ADR 0351's encoding rule. The docs already promise a warning for AIFF.
- **Keep webm/caf for browsers that decode them (the Babylon fallback).** Rejected: the export can't convert them and
  the core can't play them. A "browser-only" set has no caller.

## Consequences

**Positive**
- A debug-link build serves `.aiff`, `.aif`, `.aifc` and `.wave` sounds. The editor gives `.opus`, `.oga`, `.aac`,
  `.wave` and AIFF files the audio kind. The Samples screen imports and lists them, and the timeline accepts them.
- The Playlists Library, Add dialog, Spatial sample list and empty-state checks no longer list flattened renders.
- A new format is one line here. ADR 0480's MIME table must give it a type, or the build doesn't compile.

**Negative / costs**
- A debug-link build no longer indexes `.webm` or `.caf` files as sounds, and the sound picker no longer trims `.webm`
  from a name. Neither ever played on the core.
- AIFF now shows up as audio in the editor and Studio, but it still doesn't play on the core. That is the documented
  "unsupported format" warning, now reached from more places.

## Deprecates

`AUDIO_FILE` (export), `SOUND_EXTENSIONS` (debug link), `AUDIO_EXTENSIONS`/`isAudioPath` in `importPlan.ts` and
`libraryModel.ts`, `isSamplePath` in `libraryModel.ts` and `sampleLibrary.ts`, the `LOSSLESS` set, and the inline
lists. All removed.

## Open questions

Whether AIFF gets a decoder (symphonia's `aiff` feature) or leaves the list.

## References

`src/engine/audio/audioFiles.ts`, `audioFiles.test.ts`; `native/audio/crates/audio-decode/Cargo.toml`.

## As built

Tests: `audioFiles.test.ts`; `buildAudio.test.ts` (a loose `.aiff` is indexed); `assetKindRegistry.test.ts` (every
extension gets the audio kind); `playlistStructure.test.ts` (the Library hides `door.flat1.wav` and a sidecar, and
lists `.opus` and `.aiff`).
