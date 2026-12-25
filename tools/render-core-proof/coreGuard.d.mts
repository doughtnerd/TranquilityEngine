// The type of coreGuard.mjs, for the TypeScript that imports it (tests/e2e/render-core-lists.spec.ts).

/** The reason a page console line means a renderer never got the render core, or null for any other line. */
export function coreFallbackProblem(text: string): string | null;
