/** The engine's public declarations by path (`index.d.ts`, …), from the `engineTypes()` Vite plugin (ADR 0030). */
declare module "virtual:myco-types" {
  const files: Record<string, string>;
  export default files;
}

/** The engine's files a game's UI bundle reads, by path from the engine's root, from the `uiRuntimeFiles()` Vite plugin (ADR 0425). */
declare module "virtual:myco-ui-runtime" {
  const files: Record<string, string>;
  export default files;
}

/**
 * Monaco's internal error hub (`vs/base/common/errors`), which ships no declarations: the handler every unexpected
 * error inside Monaco goes to (by default, rethrown on a timer as an uncaught error). `monaco.ts` filters it.
 */
declare module "monaco-editor/base/common/errors.js" {
  export const errorHandler: { unexpectedErrorHandler: (e: unknown) => void };
}
