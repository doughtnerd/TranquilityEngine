/**
 * How an asset reference string names a project path (ADR 0013, 0472): the one rule.
 *
 * A reference names a project path, written bare or with an `asset:` prefix and a leading `./` or `/`, all optional,
 * and may end in a `#sub-asset` (a sprite slice `images/sheet.png#walk_0`, ADR 0040; a model's clip
 * `models/hero.glb#Anim/Run`, ADR 0371): `images/a.png`, `asset:images/a.png`, `asset:./images/a.png` and
 * `/images/a.png` all name `images/a.png`. Everything that turns a reference into a path goes through here; the editor's
 * reference parsing (`assetRefValues.ts`) builds on `assetRefPrefix`.
 *
 * Pure: no imports, so any module (the asset store, import settings, the animation compiler) can use it.
 */

const SCHEME = "asset:";

/** How long a reference's prefix is: `asset:`, then `./` or `/`, each optional. Asked many times a frame, so no pattern. */
function prefixLength(ref: string): number {
  const at = ref.startsWith(SCHEME) ? SCHEME.length : 0;
  if (ref.startsWith("/", at)) return at + 1;
  return ref.startsWith("./", at) ? at + 2 : at;
}

/** The prefix a reference was written with: `asset:`, `./`, `/`, `asset:./`, `asset:/` or "" (`asset:./a.png` → `asset:./`). */
export const assetRefPrefix = (ref: string): string => ref.slice(0, prefixLength(ref));

/** `normalizeAssetPath`'s answers for prefixed references. */
const normalized = new Map<string, string>();

/**
 * The project path a reference names, its `#sub-asset` kept: without `asset:` or a leading `./` or `/`
 * (`asset:./images/a.png#walk` → `images/a.png#walk`).
 */
export function normalizeAssetPath(ref: string): string {
  const n = prefixLength(ref);
  if (n === 0) return ref;
  // Kept per reference: slicing made a string every call, and a renderer's `asset:` references are looked up every frame.
  let path = normalized.get(ref);
  if (path === undefined) {
    if (normalized.size >= 4096) normalized.clear();
    normalized.set(ref, (path = ref.slice(n)));
  }
  return path;
}

/**
 * A key under which two references to one file are equal, for telling whether a chain of references comes back to a
 * file (a prefab that contains itself, ADR 0574): the project path, in lower case, since a project's file names may
 * not differ only in case (`check:filenames`) and a case-insensitive disk (Windows, macOS) serves either spelling.
 * Not a path to load: `Assets` looks paths up as written.
 */
export const assetPathKey = (ref: string): string => normalizeAssetPath(ref).toLowerCase();

/**
 * A reference without its `asset:` scheme only, a leading `./` or `/` kept: for paths a document resolves against its
 * own folder, where `./x` and `/x` (the project root) differ (the CSS a UI field writes, `uiFieldSources.ts`; a
 * document resolves such a path with `resolveRelative` in `core/projectPath.ts`, ADR 0466).
 * Anything that wants the project path uses `normalizeAssetPath`.
 */
export const withoutAssetScheme = (ref: string): string => (ref.startsWith(SCHEME) ? ref.slice(SCHEME.length) : ref);
