/**
 * The UI host's cascade, loaded on demand (ADR 0423, 0519): `hostSupport` (the cascade and the selector reader, no CSS
 * parser) is imported the first time a view needs it, so games without UI never load it. Every part of the host reads
 * it through `requireCascade` once it's loaded, and parses selector lists through one cache.
 */
import type { Selector, StyleTarget } from "../document/types";

export type Cascade = typeof import("./hostSupport");

let cascade: Cascade | null = null;
let loading: Promise<Cascade> | null = null;

/**
 * Load the cascade (ADR 0423: without the CSS parser, since components' styles arrive parsed). Trees can
 * be made once it resolves.
 */
export function loadUIHostSupport(): Promise<void> {
  if (cascade) return Promise.resolve();
  loading ??= import("./hostSupport").then(
    (m) => (cascade = m),
    (err: unknown) => {
      loading = null;
      throw err;
    },
  );
  return loading.then(() => undefined);
}

/** The loaded cascade; throws when it isn't loaded yet. */
export function requireCascade(): Cascade {
  if (!cascade) throw new Error("The UI host's cascade isn't loaded: await loadUIHostSupport() first.");
  return cascade;
}

/** The cascade when it's loaded, else null (for hooks that may run before any tree exists). */
export function loadedCascade(): Cascade | null {
  return cascade;
}

/** Parsed selector lists by text: queries' (the UI's element tags) and `matchesUISelector`'s (any tag). */
const queryLists = new Map<string, readonly Selector[]>();
const anyTagLists = new Map<string, readonly Selector[]>();

/**
 * A selector list in the cascade's grammar (ADR 0422 wave 5), parsed once: `anyTag` reads any tag name (a renderer's
 * nodes), otherwise the UI's element tags. Throws "Bad selector" for one outside that grammar. The cascade must be loaded.
 */
export function selectorList(selector: string, anyTag = false): readonly Selector[] {
  const cache = anyTag ? anyTagLists : queryLists;
  let list = cache.get(selector);
  if (!list) {
    const P = requireCascade();
    try {
      list = anyTag ? P.parseSelectorQuery(selector, { anyTag: true }) : P.parseSelectorQuery(selector);
    } catch (err) {
      throw new Error(`Bad selector "${selector}": ${(err as Error).message}.`);
    }
    cache.set(selector, list);
  }
  return list;
}

/**
 * Whether `target` matches a selector list in the cascade's grammar (ADR 0422 wave 5), as `UIView.query` reads it:
 * the Svelte renderer's nodes answer `querySelector`, `matches` and `closest` with it (ADR 0423). Throws for a selector
 * outside that grammar. The cascade must be loaded.
 */
export function matchesUISelector(selector: string, target: StyleTarget): boolean {
  const P = requireCascade();
  return selectorList(selector, true).some((s) => P.matchSelector(s, target));
}
