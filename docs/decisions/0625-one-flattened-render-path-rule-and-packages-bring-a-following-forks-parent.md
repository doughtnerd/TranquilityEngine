# 0625. One flattened-render path rule, and packages bring a following fork's parent

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0342, 0351, 0148, 0162

## Context

A sample's flattened render (ADR 0342 "Flatten") is named by its edits' `sample.source`: a project path, or a bare name
beside the audio file it renders. That rule was written out five times (the runtime resolver `sample/resolve.ts`,
packaging's `audioDependencies`, the Studio's `renderPathOf`, and the render-owner maps in `studio/encoding/studioPlan.ts`
and `export/audio.ts`) in two variants: the resolver tries the project path first, the others took a bare name as
beside the source without looking. Packaging also read the render beside a derived sample's own `source`, which may be
another derived sample, where the runtime reads it beside the audio file at the chain's end.

Packaging (`audioDependencies`) left out a following fork's `lineage.parent`, which the resolver reads the fork's
unchanged edits from: a fork packaged without its parent played only its own edits. The editor's derived-sample
reference reader left out the render, so deleting a render gave no "used by" warning.

## Decision

We will keep the rule in one engine module, `src/engine/audio/sample/renderPath.ts`:

```ts
/** Where the render `name` of audio file `audio` can be, in the order tried: `name`, then (bare) beside `audio`. */
export function flatRenderCandidates(audio: string, name: string): string[];
/** The first candidate `has`, else where it would be (beside `audio` for a bare name, else `name`). */
export function flatRenderPath(audio: string, name: string, has: (path: string) => boolean): string;
```

Every place above calls it. `audioDependencies(readJson, has)` takes whether the project has a file (each caller
passes its file set) and lists, for a derived sample: its `source`; its `lineage.parent` when it is a following fork
with a baseline (as the resolver reads it); and its render, found against the audio file at the end of its source
chain. The editor reader returns the render's candidates (paths that aren't project files are ignored by the
reference index, ADR 0148).

Also in this round (no design change): the zone slot count `zoneSlots` lives in the runtime's leaf
`runtime/core/initParams.ts` and the editor's `zoneBudget.ts` imports it.

## Alternatives considered

- **Package through `resolveSample` itself** — exact, but it needs sidecar reads and drops a render that is missing
  instead of reporting it as a missing dependency.
- **Pass `has` to every dependency call from `packageContents`** — several callers call the dependency function
  directly (export splits, the Packages screen), so the existence check belongs to the function's construction.

## Consequences

**Positive**
- Runtime, packaging, build plan, Studio and editor agree on which file is a sample's render.
- A following fork ships with its parent (and the parent's render); deleting a render warns.

**Negative / costs**
- Behaviour changes on purpose: a bare render name the project has at its root is now that file everywhere (the
  resolver's order); the Studio no longer reads a missing `dir/name` render as `<source folder>/dir/name`.
- The editor reader can't follow a source chain (it reads one file), so for a derived sample whose `source` is another
  derived sample in a different folder it names the render beside that sample.

## Deprecates

The four copied path expressions (removed).

## Open questions

None.

## References

As built: `renderPath.ts`; tests in `packaging/definitions.test.ts` ("audioDependencies of derived samples", checked
against `resolveSample`), `plugins/audio/editor/studioAssets.test.ts`, `studio/screens/samples/sampleFlatten.test.ts`.
