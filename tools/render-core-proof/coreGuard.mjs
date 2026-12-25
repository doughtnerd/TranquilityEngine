// A load whose core arm never ran the core measured nothing: both arms drew with the TypeScript path and the paired
// difference is noise around zero. The engine says so on the page's console (BabylonRenderer.ts, loadCore); the runner
// fails the load on these lines. Only the warnings that put a whole renderer on the TypeScript path count: the cascades
// warning (coreCascades.ts) is a partial fallback, and the core still runs.
/** The engine's warning prefix, then the two causes that leave a renderer without the core (keep in step with loadCore). */
const WHOLE_RENDERER = /^\[myco\] Graphics\.renderCore is on, and (the render core could not start for this renderer|another renderer of this page has the render core)/;

/** The reason a page console line fails the load, or null for any other line. */
export function coreFallbackProblem(text) {
  if (!WHOLE_RENDERER.test(text)) return null;
  const hint = /could not start/.test(text)
    ? " A scalar run usually means a stale scalar module: run `node native/render/build.mjs --scalar`; a SIMD run means the committed module is stale: run `npm run build:render`."
    : "";
  return `the render core never ran for a renderer of this page, so the core arm drew with the TypeScript path and the result would measure nothing. The page said: ${text}${hint}`;
}
