/**
 * Cached `Intl` formatters for messages and `Locale`'s formatting calls (ADR 0356 §2, §6): one object per kind, tag and
 * options, made once. A tag `Intl` refuses falls back to the runtime's default locale, and options it refuses (an
 * unknown currency) to plain options, so formatting never throws for a bad project setting.
 *
 * Pure; no plugin, no DOM.
 */

const cache = new Map<string, unknown>();

/**
 * The cached `Intl` object `make` builds for `tag` and `options` (`kind` names the constructor in the cache key):
 * `make(tag, options)`, else the default locale's, else plain options. Undefined only when every try threw.
 */
export function cachedIntl<T>(kind: string, make: (tag: string | undefined, options: object) => T, tag: string, options: object = {}): T {
  const key = `${kind}|${tag}|${JSON.stringify(options)}`;
  let v = cache.get(key) as T | undefined;
  if (v === undefined) {
    for (const [t, o] of [[tag, options], [undefined, options], [tag, {}], [undefined, {}]] as const) {
      try {
        v = make(t, o);
        break;
      } catch {
        /* next */
      }
    }
    cache.set(key, v);
  }
  return v!;
}
