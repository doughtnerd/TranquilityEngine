# 0618. Shader graph renames follow into the materials and graphs that name them

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0047, 0048, 0106, 0134, 0262, 0302, 0308

## Context

A material drawn with a shader graph keys its values by the graph's names: `properties` by property name, `keywords` by keyword name (ADR 0047, 0106). A sub-graph's inputs and outputs are the ports of its Sub Graph nodes in the graphs that use it (ADR 0048): their wires (`"node.Port"`) and input values name them. Renaming a property, keyword or output in the Shader Graph panel changed only the graph, so every material lost its value for it (silently, back to the graph's default) and every graph using the sub-graph lost those wires and values. Wave 19 reported it open.

Moves (ADR 0148, 0302) and renamed settings names (ADR 0262) already follow into other files through the project file loop (`projectFileEdits.ts`), which asks each file's owner: an open asset document in every state of its history, else the kind's format; the Code panel's unsaved text follows (ADR 0308). Plugins couldn't reach that loop: it isn't in `myco/editor`.

## Decision

1. `myco/editor` gains `editor.assets.rewrite(project, edit): Promise<string[]>` with `AssetRewrite { mentioned(text): boolean; json(json, path): unknown }`: the project file loop over asset and other JSON files (not scenes, prefabs or project.json), each applied by its owner. It resolves to the files changed.
2. The Materials plugin's `graphRenames.ts` owns what a shader graph rename means for other files: `followGraphRename(project, graphPath, { what: "property" | "keyword" | "output", from, to })`.
   - A graph's property or keyword: each material whose `shader` names the graph has its `properties` / `keywords` key renamed in place (a stale value under the new name is replaced).
   - A sub-graph's input (property) or output: each graph with Sub Graph nodes naming the sub-graph has those nodes' `inputs` key and the wires ending (input) or starting (output) at the old port renamed.
   - The status bar says which files changed.
3. The Shader Graph panel's Blackboard, keyword list and sub-graph outputs call it after committing the rename.

## Alternatives considered

- **Keep the rename local and warn** — leaves every material to be fixed by hand; the editor knows exactly what to change.
- **Expose `editProjectFiles` itself** — its scene and settings hooks are the shell's (scene names, layers); plugins need only asset JSON.
- **A confirm dialog listing the files (as settings renames do)** — a property rename is frequent and its follow-up is never unwanted; the status message names the files.

## Consequences

**Positive**
- Renaming a property, keyword or sub-graph port keeps every material's value and every user graph's wires.
- Other plugins can follow their own renames through one SDK call (the particle graph's properties have the same shape).

**Negative / costs**
- As with moves (ADR 0302), the follow-up is no undo step: undoing the rename in the graph leaves the other files on the new name. Renaming back follows again.
- Scripts that set a renamed property by name (`setMaterialProperty("Tint", …)`) aren't rewritten.

## Deprecates

Nothing.

## As built

- `src/editor/sdk/project.ts` (`AssetsSurface.rewrite`, `AssetRewrite`), re-exported from `src/editor/sdk/index.ts`.
- `src/plugins/materials/editor/graphRenames.ts`; wired in `ShaderGraphPanel.tsx` / `ShaderGraphSide.tsx`.
- Tests: `src/plugins/materials/editor/graphRenames.test.ts` (closed files, an open material document's history, sub-graph inputs and outputs, no-ops).
