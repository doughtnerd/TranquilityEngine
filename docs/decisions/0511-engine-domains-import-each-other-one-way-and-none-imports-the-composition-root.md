# 0511. Engine domains import each other one way, and none imports the composition root

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0112, 0348, 0356, 0423, 0474, 0478, 0503, 0507

## Context

`npm run deps -- metrics` showed four small cycles, each held up by one or two files:

| Pair | Edges (a→b / b→a) | What closed it |
|---|---|---|
| engine/render ↔ engine/sky | 6 / 1 | `sky/skyAsset.ts` read the `Environment` component (render) to find the World's sky asset. |
| engine/localisation ↔ engine/scene | 5 / 1 | `scene/Assets.ts` imported `localisation/variants.ts` to serve localised textures and fonts; localisation imported `scene/formatHeader.ts` and `scene/Assets.ts`. |
| engine/audio ↔ engine/boot | 1 / 5 | `audio/take/extensions.ts` typed a take source's host with `Engine` from the composition root. |
| plugins ↔ projectCode (top level) | 1 / 4 | `plugins/ui/svelte/runtimeModules.ts` imported `projectCode/uiModules.ts` only to check at load that it had a loader for every specifier. |

`scene/formatHeader.ts` (`checkFormat`, `formatProblem`) is a pure helper with no imports, used by audio, animation, input,
sky, localisation, scene, the editor's caches and plugins: it was in scene only because the first readers were.

## Decision

We will keep each of these pairs one way, and no engine domain imports `engine/boot`:

- **Sky → render: none.** `worldSkyPath(world)` (which sky asset the World's first active `Environment` names) moves to
  `engine/render/worldSky.ts`; render owns the Environment. `engine/sky/skyAsset.ts` keeps `readSkyAsset` and `LiveSky`.
- **Scene → localisation: none.** `Assets` takes a port instead of knowing the folder rule:
  ```ts
  export type AssetVariantResolver = (path: string, exists: (path: string) => boolean) => string | null;
  export function setAssetVariantResolver(resolve: AssetVariantResolver | null): void;
  ```
  The resolver returns null for a reference outside every asset root, else the file to load (the reference itself
  when no language of the chain has it). `engine/localisation/runtime/assets.ts` installs one on every language change
  from `localisedParts`/`variantPath`. It replaces `setAssetLanguage(roots, chain)` (internal).
- **The header check is core.** `engine/scene/formatHeader.ts` → `engine/core/formatHeader.ts`, a core leaf (it
  imports nothing; listed in `coreImports.test.ts`'s leaves).
- **Audio → boot: none.** `TakeSourceHost.engine` is a `TakeEngine` declared in `audio/take/extensions.ts`:
  `Pick<WorldOwner, "worlds" | "_world">` plus `_addFrameHook(hook)`. `Engine` satisfies it structurally; the audio
  plugin still passes the Engine.
- **Plugins → projectCode: none.** `runtimeModules.ts` no longer imports the specifier list; the check that every
  `UI_RUNTIME_SPECIFIERS` entry has a loader is a test in `projectCode/uiModules.test.ts`, through `loadUIRuntimeModule`.

Guard: `src/engine/tests/domainImports.test.ts` fails when a file under an engine domain other than `boot`, `editor`
or `debugLink` (the apps over the Engine, imported by nothing in the engine) imports `engine/boot/`, and when any of
the three former cycles above returns (sky→render, scene→localisation, plugins→projectCode).

## Alternatives considered

- **Move `variants.ts` into scene** — pure, so possible, but the language folder rule is localisation's (audio lines
  use it too); a port keeps scene ignorant of languages.
- **Keep `formatHeader` in scene** — localisation→scene is the right direction anyway, so the cycle would break without
  it; moved because six domains and the editor import it and it belongs to none of them.
- **Type `engine: unknown` on the take host** — loses the animation plugin's typing for nothing.
- **Keep the loader check at load, importing the list** — the import was the cycle; a test catches the same mistake.

## Consequences

**Positive**
- Engine-domain mutual pairs 7 → 4 (left: core ↔ audio, input, render, localisation, which ADR 0503 lists); top-level
  pairs 2 → 1 (editor ↔ plugins, being worked separately). The SDP violation scene → localisation is gone.
- Audio, input, animation and sky no longer import scene for the header check.

**Negative / costs**
- The metrics tool now lists core → localisation ×2 (`core/settings.ts`) as an SDP violation: the edges are unchanged,
  but localisation lost scene as a dependent, so its instability rose past the tool's threshold.
- A missing UI runtime loader is now caught by Vitest, not when the editor first loads the module.

No behaviour changes.

## Deprecates

`setAssetLanguage` (internal) — replaced by `setAssetVariantResolver`. The path `engine/scene/formatHeader.ts`.

## Open questions

None.

## References

`npm run deps -- metrics`, `npm run deps -- edges`; `.claude/skills/architecture/SKILL.md`.
