# 0622. Repository tools read imports from the syntax tree, and the e2e build's inputs are guarded

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0023, 0403, 0407

## Context

Wave 27 reviewed the repository's own tooling (`tools/`, `scripts/`, the Vite/Vitest configs). Several tools carried
their own copy of a fact they got wrong:

- The dependency graph (`tools/depmap/graph.mjs`, `npm run deps`) found imports with a regex. It counted `import("./x")`
  in comments, prose and code templates (7 phantom edges, such as `editor/scriptTemplates.ts → myco.ts`), and lost real
  imports after a comment with an apostrophe and every `declare module "./x"` augmentation (8 missing edges, such as
  five renderers → `engine/render/RenderSurface.ts`). Benchmarks (`*.bench.ts`) and `__fixtures__/` counted as product code.
- The e2e server (`scripts/e2e-server.mjs`) rebuilds the editor only when a hash of its inputs changes, but its list
  missed `studio.html`, `tools/rendezvous` (built by `build:editor`), `tsconfig.engine.json`, `package.json` and the
  files outside `src/` the editor bundles as text, so e2e ran against a stale build.
- Four commands decided whether they were the started script by comparing `process.argv[1]` with `import.meta.url` as
  strings; through a symlinked folder, or from a lower-case drive letter on Windows, they did nothing and exited 0.
- `check:filenames`, `check:links`, `docs:wiki` and `test:quick` each had an edge case (below) that passes on Linux and
  fails, or does damage, elsewhere.

## Decision

We will keep each fact in one tooling module, tested through its own interface:

- `tools/depmap/specifiers.mjs`: `moduleReferences(path, text) → { specifiers, globs, urls }`, read from TypeScript's
  syntax tree (imports, `export … from` including `export * as`, `import()`, `require()`, import types, module
  augmentations; `import.meta.glob` patterns; `new URL("…", import.meta.url)` files). The graph and the e2e guard use it.
  The graph also leaves out `*.bench.*` and `__fixtures__/`.
- `scripts/e2eBuildInputs.mjs`: `E2E_BUILD_INPUTS` and `e2eInputsHash(cwd)`. Its test walks what `build:editor` reads
  (the configs in its `--config` chain, the pages, every module, glob and `new URL` file their scripts reach) and fails
  on a path outside the list.
- `tools/caseCollisions.mjs`: `caseCollisions(paths)`, the rule `check:filenames` applies; it now also catches names
  differing only in the extension's case (`foo.ts`/`foo.TS`) and folders differing only in case.
- `tools/isMainModule.mjs`: `isMainModule(import.meta.url)`, comparing real paths, case-insensitively on Windows.
- `check:links` matches file names case-sensitively (folder listings), keeps literal underscores in heading anchors as
  GitHub does, resolves `/path` links from the repository root and reports a bad `%`-escape instead of crashing.
- `docs:wiki --out` needs a folder (a missing value emptied the current folder) that doesn't hold the checkout.
- `npm run test:quick` is `vitest --mode quick` (the `MYCO_SKIP_SLOW=1` prefix fails in Windows' cmd.exe; the variable
  still works), and its slow-suite glob also takes `*.loopback.test.ts` (13 loopback suites ran in quick runs). `npm run test:tools` runs `tools/**` and `scripts/**` tests.

## Alternatives considered

- **`ts.preProcessFile`** for imports — misses `export * as ns from`, so the graph lost `editor/sdk/index.ts → editor/shapeKit3d.ts`.
- **Hashing everything tracked for the e2e build** — any doc or test edit would rebuild the editor (a minute); a guard keeps the list exact.

## Consequences

**Positive**
- Dependency metrics count real imports: 2841 files and 14569 edges (was 2847 and 14583); `projectCode` I 0.50 → 0.43.
- E2e no longer serves a stale editor after a change to the files above; adding a new out-of-`src/` read fails a test.
- Tools behave the same on Windows, macOS and Linux in the cases above.

**Negative / costs**
- The graph parses every file with TypeScript (about 4 s for `npm run deps`).

## Deprecates

The regex import scan in `graph.mjs`, the inline input list in `e2e-server.mjs`, the per-tool `argv[1]` comparisons,
and the `MYCO_SKIP_SLOW=1` prefix in `test:quick`.

## Open questions

- `npm run bench:audio-events` names `src/plugins/audio/runtime/events/eventBench.test.ts`, which no longer exists.
- `samples/sound-lab/tools/makeAmbisonic.mjs` keeps its own `argv[1]` comparison (samples don't import `tools/`).

## References

Wave 27 agent B (repository tooling).
