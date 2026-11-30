# 0561. The Babylon UI controls and the audio script facade are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0074, 0097, 0162, 0344, 0348, 0430, 0432, 0505, 0527

## Context

Two high fan-out or long files did several jobs each.

- `render/babylon/uiControls.ts` (871 lines, split out by ADR 0505) held: the `Drawn` mixin (a full matrix, CSS filters
  with their offscreen fallback, backdrop filters with their redraw growth) and the appliers that set them; the text
  block (line wrapping, inline runs, inline boxes, selection, caret); the box and media controls (`PaintedRectangle` with
  its gradient and shadow, `MediaImage`); a pure SVG-markup rewrite; the per-control value cache; and WebGPU's partial
  texture uploads, which concern the texture, not any control.
- `plugins/audio/runtime/Audio.ts` (592 lines, fan-out 31) is the plugin's script facade, the `Audio` object. Most
  members already delegate, but it also held the whole of `playOneShot` (option checks, localisation, refusal, the play
  request, the take, the voice handle), `play` (refusal, the playlist runtime, the take, the take-aware playlist handle),
  and the mix requests (take-recording buses, snapshot handles, the shorthand, `clearSnapshot`, the master volume, written
  twice). An `_playPlaylist` export had no importer.
- Copied knowledge: the voice pitch range 1/16..16 was written in `core/voiceViews.ts` (`MIN/MAX_VOICE_PITCH`,
  `clampVoicePitch`) and again in `Audio.ts`, `sampleVoice.ts` and `playlists/voiceLevels.ts` (`clampPitch` and two bare
  `0.0625`s). A script's snapshot fade was checked three times, and `clearSnapshot` didn't check it at all.
- A bug: `Audio.clearSnapshot(NaN)` (or a negative fade) went to the mixer, its profile tap and the take unchecked, while
  `Audio.snapshot(name, NaN)` uses 0.5 s and a negative fade 0.

## Decision

We will keep every exported name and `Audio`'s interface, and compose both from focused modules:

- `render/babylon/uiDrawnControl.ts`: `Drawn(Base)`, `DrawnRectangle`, `DrawnImage`, `applyFilter(ctl, steps, scale)`,
  `applyBackdrop(ctl, steps, scale, corners)` (with the backdrop registry and `growForBackdrops`).
- `render/babylon/uiTextBlock.ts`: `LocalisedTextBlock`, `SELECTION_COLOR`, `NO_BOXES` (inline box painting private).
- `render/babylon/uiControls.ts` keeps the box and media controls and per-control helpers: `PaintedRectangle`,
  `babylonGradient`, `applyShadow`, `linearKey`, `MediaImage`, `Drawable`, `placeBox`, `quiet`, `put`, `lasts`, `Last`,
  `colorKey`.
- `render/babylon/uiTextureUpload.ts`: `readableCanvas(engine, create)`, `uploadRedrawnPart(adt)`.
- `render/svgRaster.ts` (pure, Babylon-free): `svgForRaster(markup, color, w, h)`.
- `plugins/audio/runtime/oneShot.ts`: `OneShotOptions`, `playOneShot(world, clip, options)`.
- `plugins/audio/runtime/playlists/scriptPlay.ts`: `playScriptPlaylist(world, pathOrSample, options)`.
- `plugins/audio/runtime/mix/scriptMix.ts`: `scriptBus(name)`, `AudioSnapshot`, `snapshotOf(name, fade?)`,
  `clearScriptSnapshots(fade?)`, `setMasterVolume(v)`, and one private `scriptFade` rule (finite and ≥ 0, else the
  fallback).
- `Audio.ts` stays the facade: it reads `World.active` and passes it in, re-exports `OneShotOptions` and `AudioSnapshot`,
  and composes `Audio.debug()`. Its remaining imports are one per owner it delegates to; that fan-out is its job.
- The pitch range has one owner, `core/voiceViews.ts`; `oneShot.ts`, `sampleVoice.ts` and `voiceLevels.ts` import it.

None of the new modules is a contract for other domains.

## Alternatives considered

- **Keep `uiControls.ts` as a re-export barrel** — three importers, all in this folder; importing the owners directly is
  clearer and leaves no second path to the same names.
- **One rounded-rectangle path for the backdrop clip and the inline boxes** — they use different rules (CSS's
  shrink-to-fit factor against clamping each corner to half the short side) that differ only for unequal radii on narrow
  sliced boxes; merging would change pixels the ui-css goldens check. Left as an open question.

## Consequences

**Positive**
- `uiControls.ts` 871 → 184 lines; `uiDrawnControl.ts` 332, `uiTextBlock.ts` 254, `uiTextureUpload.ts` 81,
  `svgRaster.ts` 28. Each has fewer imports than the old file (21 modules): 12, 11, 6, 3.
- `Audio.ts` 592 → 317 lines, fan-out 31 → 22; `oneShot.ts`, `scriptPlay.ts`, `scriptMix.ts` hold the logic.
- One pitch range, one script-fade rule, one master-volume setter.
- Bug fixed (`audioApi.test.ts`, "clearSnapshot checks its fade as the shorthand does"): `Audio.clearSnapshot(NaN)` fades
  over 0.5 s and a negative fade is 0, as the shorthand's; the take and the profile tap record that value.

**Negative / costs**
- Behaviour change on purpose: `clearSnapshot` with a non-finite fade used each snapshot's own fade-out (the snapshot
  player's fallback); it now uses 0.5 s, the documented default.
- The unused `_playPlaylist` export is gone.

## Deprecates

`Audio.ts`'s `_playPlaylist`; `voiceLevels.clampPitch` (now `clampVoicePitch`); the pitch constants in `sampleVoice.ts`
and `Audio.ts`.

## Open questions

- The two rounded-rectangle path rules (see Alternatives).
- Studio's take replay plays a recorded `snapshotStop` of one named snapshot (`Audio.snapshot(name).stop()`) as a
  `clearSnapshot` of all script snapshots (`studio/runtime/takeReplay.ts`, outside this record's scope).

## References

- As built: `src/engine/render/babylon/{uiControls,uiDrawnControl,uiTextBlock,uiTextureUpload}.ts`,
  `src/engine/render/svgRaster.ts`, `src/plugins/audio/runtime/{Audio,oneShot}.ts`,
  `src/plugins/audio/runtime/playlists/scriptPlay.ts`, `src/plugins/audio/runtime/mix/scriptMix.ts`.
- Tests: `engine/render/svgRaster.test.ts` (new), `plugins/audio/runtime/audioApi.test.ts`, `engine/tests/babylonUI.test.ts`,
  `uiInlineRuns`, `uiInlineText`, `uiFeature`, the audio runtime and capture tests.
