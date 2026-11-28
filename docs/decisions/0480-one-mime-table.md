# 0480. One MIME table

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0119, 0410, 0479

## Context

Six modules mapped file extensions to MIME types, each with its own subset:

- the editor's object URLs (`editor/projects.ts`),
- the glTF loader's texture types (`engine/scene/gltf.ts`),
- the export's image encoder (`export/imagesBrowser.ts`),
- the web build's `serve.mjs`, inside a template string (`export/webBuild.ts`),
- the Studio's build-audio object URLs (`studio/runtime/buildAudioSets.ts`),
- and the reverse map in material extraction (`editor/materialExtract.ts`).

The server's table had no `.opus`, `.oga`, `.aac`, `.avif`, `.obj` or `.webm`. The export ships converted sounds as
`.opus` (ADR 0351), so `node serve.mjs` sent them as `application/octet-stream`. The editor's table had no `.opus`
either.

## Decision

We will keep one table in `src/engine/core/mimeTypes.ts` (not public `myco` API):

```ts
MIME_TYPES: Readonly<Record<string, string>>  // ".png" → "image/png"; text types carry "; charset=utf-8"
mimeOf(path): string | undefined              // path, file name or bare ".ext", any case
extensionOfMime(mime): string | undefined     // "image/jpeg" → "jpg"; parameters ignored; first extension wins
```

- The audio rows cover `AUDIO_EXTENSIONS` (ADR 0479). The table type requires a row for every one, so a new sound
  format can't ship untyped. Ogg Opus is `audio/ogg`, AIFF is `audio/aiff` and AAC (ADTS) is `audio/aac`.
- An unknown extension returns `undefined`. Each caller keeps its own default: bytes get `application/octet-stream`,
  the image encoder falls back to PNG, and glTF uses the image's own `mimeType` or none. The editor's explicit
  octet-stream rows (fbx, hdr, exr, env, dds, bin) became that default.
- `serve.mjs` embeds the table as `JSON.stringify(MIME_TYPES)` in the generated script, so it stays dependency-free.
- glTF and material extraction take only `image/*` rows. The encoder takes only the types a canvas encodes (PNG, JPEG
  and WebP).
- The function is `extensionOfMime`, not `extensionOf`, because `scene/projectFiles.ts` already exports an
  `extensionOf(path)`.

## Alternatives considered

- **A MIME library (`mime`, `mime-types`).** Rejected: a new dependency for some 40 rows, and `serve.mjs` must stay
  dependency-free.

## Consequences

**Positive**
- `serve.mjs` serves `.opus`, `.oga`, `.aac`, AIFF, `.avif`, `.obj`, `.mtl`, `.cube`, `.webm` and `.mp4` with their
  types. The editor's object URLs type `.opus`, `.oga`, `.aac` and AIFF.

**Negative / costs**
- A release `serve.mjs` is one line longer, and its type table is on one line.

## Deprecates

The six tables above. All removed.

## Open questions

None.

## References

`src/engine/core/mimeTypes.ts`, `mimeTypes.test.ts`; `src/export/export.test.ts` (serve.mjs rows).
