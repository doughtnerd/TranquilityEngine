# 0485. One SHA-256 and one bytes-to-hex codec

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0061, 0352, 0354, 0475

## Context

ADR 0475 put the engine's hashes in `src/engine/core/hash.ts`, but SHA-256 was still written by hand in nine
modules: the export's plugin audio module hash and audio cache key, the player's check of that module hash, the offline
render host, the effect plugin loader, the animation node module loader, the sample render cache key, the thumbnail
key, and a synchronous FIPS 180-4 copy in `localisation/textHash.ts`. Each called `crypto.subtle.digest` and turned the
digest into hex its own way.

They also disagreed about what happens when `crypto.subtle` is missing. Browsers leave it out on pages that aren't a
secure context, such as a build that `serve.mjs --debug-lan` serves over plain http on a LAN address. The effect
plugin loader fell back to a 31-multiplier checksum. Every other module threw. In the player, that throw rejected
the module's `read`, the loader reported the module as missing, and **every plugin audio effect passed audio through
on a LAN page**.

Bytes were also turned into hex (and back) by about a dozen local helpers. The input recording's `fromHex` read
`"zz"` as `[0]` and dropped the last digit of an odd-length string, so a damaged recording replayed made-up bytes.

## Decision

`src/engine/core/hash.ts` owns SHA-256 and the bytes-to-hex codec:

```ts
sha256Hex(bytes: Uint8Array): Promise<string>     // 64 lower-case hex digits
sha256HexSync(bytes: Uint8Array): string          // the same digest in plain JS, for pure models that can't await
contentHash(parts, hexChars?): Promise<string>    // unchanged output; now through sha256Hex
bytesToHex(bytes: ArrayLike<number> | ArrayBuffer): string
hexToBytes(hex: string): Uint8Array | null        // null for an odd length or a non-hex character
```

- **One fallback policy.** `sha256Hex` uses WebCrypto when `globalThis.crypto.subtle` exists and `sha256HexSync`
  when it doesn't. Both give the same digest, so a hash the export wrote matches the one the player checks wherever the
  player runs. No caller can choose a different fallback.
- `hexToBytes` refuses input it can't read. Callers decide what that means: `parseInputRecording` rejects a recording
  whose HID report data isn't hex, and the golden fixture reader throws.
- A guard in `hash.test.ts` fails if any non-test module other than `hash.ts` calls `digest("SHA-256"` or contains
  the SHA-256 round constant. Navigation is exempt while it is frozen.

## Alternatives considered

- **Keep WebCrypto only and require a secure context.** Rejected: `--debug-lan` exists so a build can be tried on a
  phone on the local network, and that page is plain http.
- **Always use the plain-JS digest.** Rejected: WebCrypto is much faster on multi-megabyte wasm modules and audio files,
  and it's there in nearly every real case.

## Consequences

**Positive**
- Plugin audio effects run on non-secure pages (the bug). There is one SHA-256, tested against FIPS 180-4 vectors and
  Node's `createHash`, and the result is the same with or without WebCrypto.
- Persisted values are unchanged: module hashes in `game.json`, the audio and render cache keys, thumbnail keys, text
  hashes, generator patch hashes and record ids are all the same digests, formatted the same way.

**Negative / costs**
- On a non-secure page, hashing a large module or file is slower because the plain-JS digest runs on the main thread.

**Behaviour changed on purpose**
- The player no longer refuses plugin audio modules on pages without `crypto.subtle`.
- The effect plugin loader's in-memory validation key is a real SHA-256 on those pages, not the old checksum.
- `parseInputRecording` (and so `replayInputRecording`) throws on report data that isn't hex instead of replaying
  zeros. Golden fixtures with non-hex data throw.

## Deprecates

Removed: `toHex`/`fromHex` in `engine/input/recording.ts`. Also the local `hex`/`sha256`/`digest`/`contentHash`
helpers in `export/audioEffects.ts`, `export/audio.ts`, `export/audioEncoderWasm.ts`, `player/audioEffects.ts`,
`audio/sample/renderCache.ts`, `effectPlugins/{offline,load}.ts`, `animation/.../nodes/loader.ts`,
`audio/runtime/{decoder/wasm,worklet/coreMemory,golden/seamReference}.ts` and `editor/thumbnails/keys.ts`, the hex loops
in `net/lobby/wire.ts`, `core/uuid.ts` and `audio/sample/wavChunks.ts`, and `sha256Hex` in `localisation/textHash.ts`
(moved to core as `sha256HexSync`).

## Open questions

- `plugins/audio/runtime/capture/format.ts` still has its own `hex16`. It sits in the take header reader, which another
  change was editing at the same time, so it was left for a follow-up.

## As built

- `src/engine/core/hash.ts` (+ `hash.test.ts`: vectors sync and async, the no-`subtle` digest, `contentHash` framing,
  the codec's refusals, and the SHA-256 guard).
- Bug test: `src/export/audioEffects.test.ts`, "the player runs the module on a page without crypto.subtle". Without the
  fix it fails with "module dsp … is missing".
- Recording test: `src/engine/tests/inputRecording.test.ts`, "refuses a recording whose report data isn't hex".
