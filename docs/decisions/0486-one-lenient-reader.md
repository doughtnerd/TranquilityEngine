# 0486. One lenient reader

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0306, 0354, 0371, 0469

## Context

There were two lenient JSON readers. Audio's `LenientReader` (`audio/lenientRead.ts`) was the one ADR 0469 extended,
and animation used it as well. Localisation can't import audio, so it kept its own `Reader` in `localisation/lenient.ts`.
The two had drifted apart:

- **Bounds.** Localisation printed bounds and clamped values unrounded, so a computed bound could read
  `0.30000000000000004`. Audio rounds them to 6 significant digits.
- **Whole numbers.** Localisation's `int` said "must be a number" for a non-number. Audio says "must be a whole number".
- **Missing in localisation.** It had no ranged or unit wording, and no `optNum` or `pair`.
- **Missing in audio.** It had no `strings` list.

## Decision

The reader moves to `src/engine/core/lenientRead.ts`, where every lenient format imports it: audio, animation (through
`animation/shared.ts`) and localisation. It holds:

```ts
JsonRecord, isRecord, isFiniteNumber, NumberOptions, PairOptions
class LenientReader {
  problem, num, int, optNum, bool, str, strOrNull, optStr, pick, pair, list, record,
  strings(raw, where, limit?)                    // from localisation
  curve(raw, where, { minKeys?, maxKeys? })      // maxKeys defaults to no cap
}
class IdScope
```

- What only audio needs stays in `audio/lenientRead.ts`. That's `CURVE_KEY_LIMIT`, `curveToJson`, and
  `audioCurve(r, raw, where, opts)`, which is `r.curve` capped at `CURVE_KEY_LIMIT`. Every audio curve read goes through
  `audioCurve`, so the audio core's limit isn't built into the engine's reader.
- `localisation/lenient.ts` is deleted. Its importers (languages, string format, translations, subtitle settings, the
  build's strings file, exchange gather, and the editor's and export's `isRecord` users) now import from core.
- Audio importers import from core directly. There is no re-export.

## Alternatives considered

- **Audio subclass that overrides `curve`.** Rejected: there would be two reader types with almost the same behaviour,
  and a caller would have to know which one to build.
- **Keep the cap in core.** Rejected: the 64-key limit is the audio core's curve table (ADR 0346), not an engine rule.

## Consequences

**Positive**
- There is one number rule (ADR 0469) for every lenient format. Localisation's problems now use the same wording as
  audio's.

**Behaviour changed on purpose**
- Localisation problems show fractional bounds and clamped values to 6 significant digits.
- A non-number in a localisation whole-number field says "must be a whole number". No localisation format reads one
  today.
- No localisation format reads a fractional bound today either, so the problem text of current files doesn't change.

## As built

- `src/engine/core/lenientRead.ts` (+ `lenientRead.test.ts`: 6-digit bounds, whole-number, ranged and unit wording,
  `strings`, the opt-in curve cap).
- `src/engine/audio/lenientRead.ts` now holds only `CURVE_KEY_LIMIT`, `audioCurve` and `curveToJson`. The curve call
  sites in `playlist/format.ts`, `settings.ts`, `sample/format.ts`, `attenuation/format.ts`, `occlusionCurves.ts`,
  `project/format.ts` (its helper was renamed `automationCurve`) and `migrate/legacy/{eventFormat,musicFormat}.ts` use
  `audioCurve`.
