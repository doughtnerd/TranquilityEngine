# 0574. Scene swaps, sidecar keys, keyword defines and prefab cycles fail safe

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0013, 0016, 0080, 0106, 0280, 0467, 0472, 0504

## Context

The engine/scene review noted five likely bugs. Each was confirmed with a test through the real interface:

1. A non-additive `SceneManager.load` destroyed the loaded scenes before it instantiated the new one. A scene that failed
   half way (an unknown component type, a missing prefab, an override aimed at nothing) left the game with no scene.
   (A missing scene file, a parse error and a migration refusal were already thrown first, by `loadSceneFile`.)
2. `parseImportSettings` read only the keys it knew, so rewriting a sidecar (`*.meta.json`) dropped top-level keys from a
   newer engine or a third-party tool. ADR 0504 kept unregistered *sections*, but not other keys.
3. Keyword defines join name and value with `_`: a boolean `A_B` and an enum `A` with value `B` were both `KW_A_B`, so
   switching one switched the other.
4. `warmKeywordVariants` built every combination of the `"variants": "all"` keywords before applying its cap of 16:
   2ⁿ objects for n keywords.
5. The prefab fold's self-containment check compared raw path spellings, so `prefabs/a.prefab.json` holding
   `./prefabs/a.prefab.json` (one file, ADR 0472) was expanded one more level before it was refused.

## Decision

1. **Build, then swap.** `SceneManager.load` creates the new scene node and instantiates its file first, inside one
   lifecycle batch; only when that succeeds does it destroy the old scene nodes (non-additive) and mark the new one a scene
   node. Because it is one batch, the old scenes' `onDisable`/`onDestroy` still run before the new scene's `awake`. On
   failure the new node is taken back, the old scenes stay, and the promise rejects with the error. Autoloads still load
   first, before the new scene.
2. **Unknown sidecar keys are kept.** `ImportSettings.unknownKeys?: Readonly<Record<string, unknown>>` holds the top-level
   keys the engine doesn't read (no problem is reported); `formatImportSettings` writes them back after the known keys.
   Unknown keys inside `platforms` stay reported and dropped, as before (they can't differ per platform).
3. **Clashing keywords are refused.** The encoding stays (`KW_NAME`, `KW_NAME_VALUE`: shader assets' hand-written code
   reads these defines). `shaderKeywords.ts` gains the one rule:

   ```ts
   keywordClash(others: readonly ShaderKeyword[], keyword: ShaderKeyword): string | null
   ```

   It names the shared define, or null. `parseKeywords` skips a clashing keyword with a problem. The shader graph
   editor's `whyNotKeywordName` refuses a rename that would clash, and `setKeyword` refuses values that would. The compiler
   reports a sub-graph keyword that clashes with the shader's keywords and leaves it out.
4. **The warm-up cap applies while generating.** `warmKeywordVariants` walks the combinations one at a time (the last
   `all` keyword turning fastest, the order it had) and stops one past the cap.
5. **Prefab cycles compare path keys.** `assetPath.ts` gains `assetPathKey(ref)`: the project path in lower case. Files
   may not differ only in case (`check:filenames`), and a case-insensitive disk serves either spelling. The fold's stack
   of files being expanded holds these keys.

## Alternatives considered

- **Re-encode enum defines (`KW_A__B`)** — breaks every hand-written shader asset that reads `KW_QUALITY_HIGH`, and
  doesn't help: `A__B` is still a valid keyword name. Refusing the clash keeps the defines readable.
- **Validate a scene with a dry run before the swap** — doubles the work and still misses failures that appear only when
  the scene is built. Building first and swapping after costs nothing.

## Consequences

**Positive**
- A scene load that fails leaves the game playable and reports why.
- Sidecars round-trip through the editor without losing keys.
- No two keywords can set the same define. Warm-up stays cheap however many `all` keywords a shader has.

**Negative / costs** (behaviour changed on purpose)
- During a non-additive load, the new scene's nodes exist (not yet awake) while the old scenes are destroyed. A script's
  `onDestroy` that searches the tree may now see them. `world.activeScene` doesn't return the new scene until the old
  scenes are gone.
- A shader, graph or sub-graph that declared clashing keywords loses the later keyword, with a problem.
- A misspelled top-level sidecar key is now kept silently rather than dropped silently.

## Deprecates

Nothing.

## As built

- `src/engine/scene/SceneManager.ts` (`load`), `src/engine/scene/importSettings.ts` (`unknownKeys`, `KNOWN_KEYS`),
  `src/engine/scene/shaderKeywords.ts` (`keywordClash`, `warmKeywordVariants`),
  `src/plugins/materials/editor/shaderGraph/graphEdit.ts`, `src/engine/render/shaderGraph/compile.ts`,
  `src/engine/scene/assetPath.ts` (`assetPathKey`), `src/engine/scene/overrideFold.ts`.
- Tests: `scene.test.ts` ("a scene swap that fails"), `importSettings.test.ts`, `shaderAssets.test.ts`,
  `shaderSubGraphs.test.ts`, `graphEdit.test.ts`, `resolvedScene.test.ts`.
