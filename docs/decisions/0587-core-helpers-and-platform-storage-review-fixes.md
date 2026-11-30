# 0587. A newer format version is refused under every header policy, and core helpers and storage fix review bugs

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0024, 0026, 0068, 0317, 0396, 0474, 0478 (amended: newer versions refused under every policy), 0487, 0498

## Context

Wave 20 reviewed the parts of `src/engine/core/` no earlier wave had reviewed for bugs (settings and its sections,
hash, uuid, uniqueName, naturalOrder, timeText, timeWindow, rulerStep, byteSize, jsonText, formatHeader, lenientRead,
tidy, snap, deepEqual, curve, gradient, colorSpace, random, frame2d, the Transform helpers, worldHandles,
lobbyOptions, networkTime) and `src/engine/platform/` (storage, file access, environment detection). The modules
are small, pure and cohesive, each one rule behind a small interface; nothing needed splitting or moving. It found six
bugs:

- **`formatJson` rewrote text inside strings.** Its inlining patterns didn't know where strings were, so with
  `inlineArrays` a string holding `[ 1, 2 ]` was saved as `[1, 2]`, and `" [ 1 ] "` lost its spaces.
- **`clock(..., { round: "down" })` lost a unit to float noise.** `1.001 * 1000` is `1000.9999999999999`, so
  1.001 s at three decimals read `0:01.000`.
- **`checkFormat` read a newer version as the old one.** Under a `wrong: "read"` policy (skies) a file headed
  `myco.sky@2` was read as `@1` with an "unknown format" warning; read and saved again, the newer fields were gone.
  Lenient readers (ADR 0478) reported it as an unknown format, not as one needing a newer Myco.
- **Browser saves resolved before they committed.** `IndexedDbRecords` settled on the request's success, but a full
  disk's `QuotaExceededError` aborts the transaction after that, so `Storage.save` resolved for a save that was never
  kept. A failed open (storage blocked) was cached, so storage stayed broken for the session.
- **Desktop writes left temp files behind.** `TauriFileSystem.writeText`/`writeBinary` left `<file>.tmp-…` in the
  user's folder when the write or the rename failed.
- **`{ minPlayers: 10 }` without `maxPlayers` was cut to 8 silently.** The check compared against `maxPlayers` only
  when it was written.
- **`evaluateGradient` assumed sorted keys.** It is public API, and a gradient set from a script (line renderers)
  with keys out of order held its first key everywhere before it.

## Decision

- `formatJson`'s patterns match a whole JSON string first and give it back unchanged; an array's string items are
  matched with escapes, so an array holding `"a\"b"` is inlined like any other array of plain values.
- `timeText`'s truncation reads `t × 10^decimals` to 15 significant digits before flooring.
- `checkFormat` refuses a later version of an expected format (`newer` set) **whatever the policy**, before the
  `wrong` policy is applied. `formatProblem` gives that refusal's message, so lenient readers report "is newer than
  this build reads … update Myco" and read on as before.
- `IndexedDbRecords` settles each request when its transaction completes and rejects when it aborts (with the
  transaction's error). A failed open, or a connection the browser closed, is forgotten so the next call opens again.
- `TauriFileSystem` writes through one helper that removes the temp file and rethrows when either step fails.
- `lobbyOptionProblems` checks `minPlayers` against the default room size (8) when `maxPlayers` is left out;
  `resolveLobbyOptions` no longer clamps, since a valid config can't need it.
- `evaluateGradient` reads keys in `t` order: the list itself when it already is (checked without allocating),
  else a stably sorted copy (equal `t` keep their order: a jump), as particle files are sorted when parsed.

## Alternatives considered

- **Write JSON with a custom serialiser instead of patterns** — exact, but a second writer to keep in step with
  `JSON.stringify`'s layout; matching strings first is enough.
- **Let lenient readers refuse a newer file outright** — each reader decides what a problem means (ADR 0478); the
  header check only gives the right refusal.
- **Require sorted gradient keys** — a malformed script value would still draw wrongly with no warning.

## Consequences

**Positive**
- Saved JSON never changes string content; browser saves that fail say so; skies from a newer Myco aren't
  overwritten as older ones.

**Negative / costs**
- Behaviour changed on purpose: a sky with a newer version is refused (default sky, an error problem); lenient
  readers' header problem for a newer version is worded as needing an update; a lobby config with `minPlayers`
  above 8 and no `maxPlayers` is now invalid; scalar arrays holding strings with escaped quotes are now inlined in
  files written with `inlineArrays: "scalars"` (particle graphs and assets), a one-time layout change.
- `Storage.save` in a browser resolves a moment later (on commit, not on request success).

## Deprecates

Nothing.

## Open questions

None.

## References

- As built: `src/engine/core/{jsonText,timeText,formatHeader,lobbyOptions,gradient}.ts`,
  `src/engine/platform/{indexedDbRecords,TauriFileSystem}.ts`. Tests: `jsonText.test.ts`, `timeText.test.ts`,
  `gradient.test.ts`, `src/engine/tests/{formatHeader,lobby,storage,platform}.test.ts` (each new case fails without
  its fix; the IndexedDB cases use a small fake in `storage.test.ts`).
