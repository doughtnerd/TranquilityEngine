# 0586. Story tests compile game UI components and show no error overlay

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0219, 0423

## Context

Two SequenceView plays ("Trim End Over Curve Key", "Envelope Hold At Zero") failed in most full `npm run test:stories` runs and passed alone. Reproduced under load: `elementFromPoint` returned a `<vite-error-overlay>`. `componentViteConfig()` (the Storybook and story-test Vite settings) had no `svelteUI()`, so each story that reached the built-in game UI (`plugins/ui/builtinUI.ts`, loaded by the editor session) failed to transform its `.svelte` files (about 56 "Internal server error" lines per run). Vite answers each such error by raising its error overlay in every connected page, which covers whatever story is on screen at that moment. A play that hit-tests a point or presses at one fails when the overlay lands mid-play; which story that is depends on timing, so it looked like flakiness. Other stories that failed now and then the same way: `AudioDeviceMenu` "Opens Calibration" and `CaptureList` "Drag Onto Folder".

## Decision

- `componentViteConfig()` includes `svelteUI()`, so a story compiles game UI components the way the editor's own Vite config does.
- `vitest.stories.config.mts` sets `server: { hmr: { overlay: false } }`. A server error still prints in the terminal, and the story that imported the failing module still sees the failed import. Only the overlay goes, because it covered unrelated stories. Storybook itself keeps its overlay (its `viteFinal` replaces the `server` block).

The plays are unchanged: they check the same thing as before.

## Consequences

- With 4 CPU-bound processes running alongside, a full story run has no server errors and both SequenceView plays pass. Before, they failed in the same setup.
- Storybook now renders stories that reach the built-in UI with it loaded, not with a "didn't load" warning.
- What still fails under that artificial load is outside this record: `ShaderGraphPanel` and `AnimGraphPanel` "No Graph Open" and "Select And Delete" (text not found within the default 1 s `findBy` timeout), and `ClipImportSettings` "Take Strip" (15 s test timeout).

## Deprecates

Nothing.

## References

`vite.shared.ts` (`componentViteConfig`), `vitest.stories.config.mts`, `src/studio/screens/playlists/sequence/SequenceView.stories.tsx`.
