# 0475. One FNV-1a hash

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0061, 0230, 0410, 0437

## Context

`src/engine/animation/compile/hash.ts` had `fnv1aHex` (UTF-8 bytes, eight padded hex digits). Thirteen other modules
wrote FNV-1a by hand: three animation content keys (timeline, ragdoll, graph asset), the take graph hash, the take audio
hash, the sample fork's pinned hash, the storage folder name, the tile map importer's node-id hash, the editor's binary
file stamp, the effect plugin fingerprint, the audio debug rows' parameter hash and a Babylon material define. They
didn't agree. Some hashed UTF-16 code units, some UTF-8 bytes. Some padded their hex and some didn't, and some used
base 36. So the same text could get different keys from different modules.

Some of these keys are written down and must keep their values:

- storage folder names (`storageScope.ts`, on disk),
- a pinned sample fork's `pinnedHash` (in the derived sample file),
- a take's `audioHash` and the build audio index's file hashes (in take files, and compared with the Studio's index),
- the tile map importer's node ids (in saved scenes),
- a take's `graphHash` (in take files; it was already UTF-8-equivalent because it hashes bytes).

All the others are in-memory keys or change checks.

## Decision

We will compute FNV-1a in one place: `src/engine/core/hash.ts`. The module moved there from `animation/compile/`
because nothing in it is about animation. `contentHash` (SHA-256) moved with it.

```ts
FNV1A_OFFSET                                   // 0x811c9dc5, the default seed
fnv1a(data: Uint8Array | string, seed?): number // unsigned 32-bit; a string hashes as UTF-8; seed continues a hash
fnv1aUtf16(text: string, seed?): number         // over UTF-16 code units: only for keys persisted before this record
hex32(h: number): string                        // eight zero-padded hex digits
fnv1aHex(data): string                          // hex32(fnv1a(data))
```

- Persisted keys keep their exact old output. They use `fnv1aUtf16` and their old formatting (`hex32`, base 36, two
  seeds for the sample hash). The take audio hash is one named function, `audioTextHash` in `capture/take.ts`, because
  takes and the build audio index have to agree on it.
- In-memory keys use `fnv1a`/`fnv1aHex`. The animation content keys are now padded, and the graph asset key hashes
  UTF-8.
- The audio debug rows' parameter hash runs every frame. It uses `fnv1aUtf16` with a running seed, which avoids
  allocating a UTF-8 encoding for each row. It is in memory only.
- A guard in `hash.test.ts` fails if FNV-1a's offset basis appears in any non-test module other than `hash.ts`.
  Two places are exempt: the shader graph's `hash` in `render/shaderGraph/compile.ts`, which mixes FNV-1a with a second,
  different hash in one pass and names compiled shaders, and navigation while it is frozen.

## Alternatives considered

- **Move every key to UTF-8 `fnv1aHex`.** Rejected: storage folders, pinned forks, takes and imported scenes would
  silently stop matching their stored keys.
- **Version the persisted keys.** Rejected: that needs a migration for each format, and the old values are just as
  good as hashes.

## Consequences

**Positive**
- There is one implementation, and it is checked against the published FNV-1a test vectors. Every key's encoding is
  stated where it is chosen.

**Negative / costs**
- Two string encodings remain (UTF-8 and UTF-16), and a reader has to know which one a persisted key uses. The doc
  comment on `fnv1aUtf16` lists them.
- In-memory key formats changed (padded hex, UTF-8 for the graph asset). Nothing stores them, so nothing breaks.

## Deprecates

Removed: `src/engine/animation/compile/hash.ts` (moved), `fnv1a` in `capture/take.ts` (now `audioTextHash`), and the
local copies `fnv` (timeline, physical, graph/asset), `fnv1a` (sample/format), `shortHash` (storageScope and
nativeWriter, now one-line wrappers), and the loop bodies of `bytesStamp`, `fingerprint`, `paramsHash`, `graphHash` and
`hashCode`.

## Open questions

- Navigation code may have its own FNV copies. It stays frozen until the upstream merge.

## As built

- `src/engine/core/hash.ts` (+ `hash.test.ts`: vectors, seed chaining, UTF-8/UTF-16, padding, guard).
- Callers: `editor/projects.ts`, `engine/platform/storageScope.ts`, `engine/audio/sample/format.ts`,
  `engine/render/babylon/kernelMaterial.ts`, `engine/animation/compile/keys.ts`, `plugins/audio/runtime/{audioRows,
  capture/take, debugLink/buildAudio, effectPlugins/projectSet}.ts`, `plugins/tilemaps/editor/import/nativeWriter.ts`,
  `plugins/animation/runtime/features/{timeline, physical, graph/asset, debug/takeRecords, clipSources,
  retarget/maps}.ts`, `plugins/animation/runtime/authoring.ts`, `plugins/animation/editor/scene/posedPreview.ts`.
