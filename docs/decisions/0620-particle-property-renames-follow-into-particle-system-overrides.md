# 0620. Particle property renames follow into ParticleSystem overrides; search folds accents

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0060, 0147, 0262, 0302, 0618

## Context

A ParticleSystem keys its per-instance `overrides` by its effect's property names (ADR 0060). Renaming a property in the Particle Graph's Blackboard changed only the effect, so every ParticleSystem drawing it lost its override silently: the Inspector showed the effect's default, and the old key stayed in the scene unused. ADR 0618 fixed the same bug for shader graphs through `editor.assets.rewrite`, but that call skips scenes and prefabs, which is where ParticleSystem overrides live.

Separately, the Add Component search folded case but not accents ("echo" didn't find "Écho"), and the editor had no shared rule for how search text matches; each search box lower-cased its own words.

## Decision

1. `AssetRewrite` (`myco/editor`, ADR 0618) gains two optional members: `scene?(file: SceneFile): SceneFile | null` and `label?: string`. With `scene`, `editor.assets.rewrite` changes scenes and prefabs too, through the scene format's owner (layout kept, instances of a changed prefab in the open scene rebuilt), and the open scene as one undo step labelled `label`. Without it, behaviour is ADR 0618's.
2. The Particles plugin's `particleGraph/propertyRenames.ts` owns what a property rename means for other files: `followPropertyRename(project, effectPath, from, to)`.
   - A ParticleSystem component whose `effect` names the effect has its `overrides` key renamed in place (a stale value under the new name is replaced), in nodes, added components and added nodes.
   - A prefab instance's override of a ParticleSystem's `overrides` follows when the system draws the effect: by the instance's own `effect` override for that target, else by the prefab's component, following nested prefab instances.
   - The status bar says which files changed. The Blackboard calls it after committing the rename.
3. `src/editor/searchText.ts` is the editor's rule for matching search text: `foldForSearch(text)` (lower case, combining marks removed after NFD), `searchWords(query)`, `matchesSearch(words, ...fields)` (every word in some field). The Add Component search uses it; other search boxes may move to it as they are touched.

## Alternatives considered

- **A particle-specific scene walk in the plugin writing files itself** — would bypass the owners (the open scene's undo, prefab instance rebuilds, Code panel buffers) that the project file loop already handles.
- **Expose `editProjectFiles` whole** — its settings hook is the shell's; a plugin needs scenes and asset JSON only.
- **`localeCompare` with `sensitivity: "base"` for search** — compares whole strings, not substrings; folding once is simpler and fast.

## Consequences

**Positive**
- Renaming a particle property keeps every ParticleSystem's override, in scenes, prefabs and instances.
- Any plugin whose names are keyed in component data can follow its renames through one SDK call.
- Search ignores accents in Add Component; one rule to adopt elsewhere.

**Negative / costs**
- As with ADR 0618, the follow-up is no undo step of the graph's: undoing the rename leaves the scenes on the new name (the open scene's change is its own undo step).
- Scripts calling `setProperty("Speed", …)` aren't rewritten.

## Deprecates

Nothing.

## As built (wave 26 E)

- `src/editor/sdk/project.ts` (`AssetRewrite.scene`, `label`), `src/plugins/particles/editor/particleGraph/propertyRenames.ts` (+ test), `Blackboard.tsx` calls it.
- `src/editor/searchText.ts` (+ test), used by `ui/AddComponentMenu.tsx`.
- Same wave, no design change: editor `moveAssets` refuses two moves bound for one path, the rule shared with the Studio (`whyMovesClash`, `assetOps.ts`); the drag ghost and the `dragging` body class draw in the window the drag is in (`AssetDrag.doc`, `NodeDrag.doc`); the Export dialog lists every unsaved scene tab and Code panel buffer (`unsavedFiles`, `dialogs.ts`); start screens show a failed sample listing (`listSamples` rejects except on 404; `listSamplesForScreen`); Debug link rendezvous and ICE fields stay editable with listening off.

## References

- ADR 0618 (shader graph renames), ADR 0060 (particle graph properties and overrides).
