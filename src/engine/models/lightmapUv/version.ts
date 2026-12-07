/**
 * The xatlas build lightmap UVs are generated with (ADR 0690 §2), apart from the adapter (`xatlas.ts`) so the cache key
 * can name it without loading the library. Part of every generated layout's cache key, so a new build (whose charts may
 * differ) never reuses an older one's results; `xatlas.test.ts` checks it against the installed package. Internal: not
 * public API.
 */
export const XATLAS_VERSION = "xatlas-wasm@0.2.0";
