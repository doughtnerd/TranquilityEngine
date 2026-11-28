# 0469. Audio data files read numbers and curves through the one lenient reader

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0306, 0343, 0346, 0351, 0362

## Context

ADR 0306 makes every audio parse lenient: a bad value falls back with a problem, an out-of-range one is clamped with a
problem, nothing throws. `audio/lenientRead.ts` `LenientReader` implements that for the Audio Studio formats (effects,
attenuation, playlists, samples), but the older audio data files kept their own copies of the number rule:
`settings.ts` (`wholeNumber`, `lookaheadMs`, `rangedNumber`, the ducking threshold), `occlusionMaterials.ts`
(`materialNumber`), `encoding/format.ts` (`clamped`), `project/format.ts` (`ranged`), and the legacy migrators
(`migrate/legacy/eventFormat.ts` a whole `Reader` class, `musicFormat.ts` `num`/`int`/`pair`, `musicRules.ts`
`clamped`). Curves had two key caps, `lenientRead.ts` `CURVE_KEY_LIMIT` and `audioCurveLimit.ts` `MAX_CURVE_KEYS`, plus
the core writer's `CORE_CURVE_KEYS`, all 64. The copies disagreed:

- A fraction in a whole-number field (2.5): `LenientReader.int` gave 3 and recorded a problem; the copies gave 3
  silently.
- A fraction past the top (10.6, max 10): `settings.ts` rounded first and said "11 is outside 0..10", `encoding` said
  "10.6 is outside", `LenientReader` clamped first.
- −0: `LenientReader` read 0, the copies kept −0.
- The legacy pair reported "clamped to min..max" for the pair; `LenientReader.pair` reports each end.
- `occlusionCurves.ts` had no cap: a 100-key `audio.occlusion.curves.volume` passed the parse whole, while every other
  audio curve keeps at most the core's 64 keys.

## Decision

We will read every number, number pair and curve of the audio data files through `LenientReader`
(`src/engine/audio/lenientRead.ts`), the one implementation of the rule; the files keep only their wording and their
limits.

```ts
interface NumberOptions {
  whole?: boolean | "quietly"; // clamp first, then round a fraction with a problem ("quietly": without one)
  ranged?: boolean; // word a non-number's problem "must be a number from <min> to <max>"
  unit?: string;    // "must be a number of milliseconds from 0 to 5"
}
class LenientReader {
  num(raw, where, fallback, min?, max?, opts?: NumberOptions): number;  // absent: fallback; bad: fallback + "; using <fallback>."
  int(raw, where, fallback, min?, max?, opts?): number;                 // num with whole
  optNum(raw, where, min?, max?, opts?: NumberOptions & { ifBad?: "dropped" | "ignored" | null }): number | undefined;
  pair(raw, where, fallback: [number, number] | undefined, min?, max?, opts?: { clamps?: "ends" | "pair" });
                                                                        // undefined fallback: a bad pair is dropped
  curve(raw, where, opts?: { minKeys?: number }): Curve | null;         // ≤ CURVE_KEY_LIMIT keys; null under minKeys, silently
}
const CURVE_KEY_LIMIT = 64; // the core's curve table (automation.rs CURVE_KEYS); the core writer's CORE_CURVE_KEYS is it
```

The rule, in order: a non-finite value is a problem (`must be <wording>[; <what happens>].`); out of `min..max` is
clamped (`<raw> is outside <min>..<max>; using <c>.`); for a whole number a fraction is then rounded
(`must be a whole number; using <r>.`); −0 reads as 0. Bounds and clamped values show whole numbers as they are and
others to six significant digits.

The legacy migrators (`migrate/legacy/`) read formats that are frozen (ADR 0158, 0166) and whose tests pin their
wording, so they pass `whole: "quietly"` (a fraction rounds silently, as those formats always did) and
`clamps: "pair"` (one `clamped to <min>..<max>.` per pair). Nothing else uses those two options.

## Alternatives considered

- **Quiet fractions everywhere** (what most copies did) — a 9.4-voice setting is a mistake worth a problem line, and
  ADR 0306 reports every value it changes; only the frozen legacy formats keep silence.
- **Report fractions in the legacy migrators too** — changes the messages of frozen formats that their tests pin, for
  files that are only ever migrated once.
- **Re-export `audioCurveLimit.ts`** — kept a second name for one limit; deleted instead.

## Consequences

**Positive**
- One rule and one curve cap for every audio file; `parseOcclusionCurves` now caps at 64 keys like every other audio
  curve (`occlusionCurves.test.ts`).

**Negative / costs (behaviour changes on purpose)**
- A fraction in a whole-number field is reported: `audio.voices.*`, `clipMemoryMB`, `bed.maxBeds`,
  `ambisonic.maxClips`, `zones.maxActive`/`standby`, `music.rings`, `seed`, a bus's `maxVoices`/`bedPriority`;
  `encoding` `prefetchMs`; `audio.json` `submixes`, `voiceLimit`, `bed.priority`, snapshot `priority`. Six settings
  tests that pinned the silence now pin the problem.
- A fraction past a bound is clamped first and quoted as written: `audio.music.rings` 16.6 says "16.6 is outside
  0..16; using 16." (was "17 is outside"); the legacy migrators clamp before rounding too.
- −0 reads as 0 in every audio file.
- A bad legacy pair says `must be [low, high] numbers; using [0, 0].` (or `; dropped.` with no default) where the
  0158 event format said `must be [low, high] numbers.`; no test pinned it.
- `audio.json` bounds that aren't whole show six significant digits (`MAX_DB` reads 6.0206, was 6.02).
- `audio.occlusion.curves.*` over 64 keys keep the first 64 with "at most 64 keys; the rest are dropped.".

## Deprecates

`audioCurveLimit.ts` (`audioCurve`, `MAX_CURVE_KEYS`) is removed; its callers use `LenientReader.curve(…, { minKeys: 1 })`.
The copies above are removed; `settings.ts`, `encoding/format.ts`, `project/format.ts`, `occlusionMaterials.ts` and
`musicFormat.ts`, `musicRules.ts` keep one-line wrappers that only choose wording, and the legacy event `Reader` extends `LenientReader`.

## As built

- `lenientRead.ts`: `NumberOptions`, `PairOptions`, `optNum`, `pair` with an optional fallback, `curve` with
  `minKeys`, the shared private `readNumber`. `commandWriter.ts` `CORE_CURVE_KEYS` is `CURVE_KEY_LIMIT`.
- `audio/numberRule.test.ts`: each case through a format's own parse (`parseAudioSettings`,
  `parseSidecarEncoding`, `parseAudioProject`, `parseOccluderMaterials`, `parseOcclusionCurves`, legacy
  `parseAudioEvent` and `parseMusicSegment`): fractions, past-the-bound fractions, −0, and the 64-key occlusion cap
  (which fails on the old `occlusionCurves.ts`).

## References

- ADR 0306 (lenient parse), ADR 0343 / 0346 (64 keys per curve), ADR 0362 item 6 (occlusion curves).
