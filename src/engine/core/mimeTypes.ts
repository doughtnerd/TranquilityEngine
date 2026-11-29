// The one table of file types by extension (ADR 0480): what the editor's object URLs, the glTF loader's textures, the
// export's image encoder and a web build's `serve.mjs` call each file. Its audio rows cover every sound file extension:
// `AUDIO_EXTENSIONS` (`audio/audioFiles.ts`, ADR 0479) is checked against `AUDIO_TYPES`, so the compiler refuses an
// extension without a row. The table imports nothing (ADR 0503: a leaf of the core). An extension it doesn't list is
// the caller's to default (`application/octet-stream` for bytes).

/** The audio rows, by sound file extension. */
export const AUDIO_TYPES = {
  ".wav": "audio/wav", ".wave": "audio/wav", ".flac": "audio/flac", ".aif": "audio/aiff", ".aiff": "audio/aiff", ".aifc": "audio/aiff",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".m4a": "audio/mp4", ".aac": "audio/aac",
} as const;

/**
 * Types by extension (lower case, with the dot). The first extension of a type is the one `extensionOfMime` gives
 * (`image/jpeg` → `jpg`). Text types carry their charset, as a server sends them.
 */
export const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".css": "text/css", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".cube": "text/plain",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".ktx2": "image/ktx2",
  ".gltf": "model/gltf+json", ".glb": "model/gltf-binary", ".obj": "model/obj", ".mtl": "model/mtl",
  ...AUDIO_TYPES,
  ".webm": "video/webm", ".mp4": "video/mp4",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
};

/** The type of the file at `path` (a path, a file name or a bare `.ext`; any case), or undefined when the table doesn't list it. */
export function mimeOf(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? undefined : MIME_TYPES[name.slice(dot).toLowerCase()];
}

/** The usual extension (without the dot) for `mime` (parameters such as `; charset` ignored), or undefined when the table has none. */
export function extensionOfMime(mime: string): string | undefined {
  const base = mime.split(";")[0]!.trim().toLowerCase();
  for (const [ext, type] of Object.entries(MIME_TYPES)) if (type.split(";")[0] === base) return ext.slice(1);
  return undefined;
}
