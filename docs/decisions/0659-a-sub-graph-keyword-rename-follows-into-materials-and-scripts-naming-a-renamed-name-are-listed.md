# 0659. A sub-graph keyword rename follows into materials; scripts naming a renamed name are listed

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0047, 0048, 0106, 0107, 0302, 0618

## Context

ADR 0618 made a shader graph's property, keyword and sub-graph port renames follow into the materials and graphs that name them, and left two things open: undoing the rename in the graph doesn't revert the other files, and scripts that pass the old name (`setMaterialProperty("Tint", …)`, `material.setKeyword("RIM", …)`) aren't rewritten.

Wave 35's review found a third gap: a sub-graph's keyword becomes the keyword of every graph using it that doesn't declare one of that name itself (ADR 0106, `compile.ts`), so materials drawn with those graphs key a value by it. Renaming the keyword in the sub-graph followed into no file, so those materials silently fell back to the default.

## Decision

1. **A sub-graph's keyword rename follows into materials.** `followGraphRename` finds the shader graphs taking the keyword: every graph using the sub-graph, directly or through other sub-graphs, that doesn't declare a keyword of that name itself (its own would win). Materials drawn with those graphs have their `keywords` key renamed, as for a graph's own keyword.
2. **Scripts are listed, not rewritten.** After a property or keyword rename that materials can see, `followGraphRename` scans the project's scripts for a material method call (`setMaterialProperty`, `getMaterialProperty`, `clearMaterialProperty`, `Material`'s `set`/`get` `Color`/`Float`/`Vector`/`Texture`, `hasOverride`, `clear`, and the keyword methods `setKeyword`, `getKeyword`, `isKeywordEnabled`, `clearKeyword`) whose first argument is the old name as a string literal. The status message says how many lines still name it (the detail lists `path:line`); its **Open** button opens the first one in the Code panel. A sub-graph's input or output is no material property, so those renames list no scripts.
3. **Undo stays per file.** Undoing the rename in the graph changes only the graph, as for moves and settings renames (ADR 0302): each file's history is its own, and a project-wide edit has no undo step that spans files. Renaming back follows again.

## Alternatives considered

- **Rewrite the script literals** — a name like `"Tint"` in a script can be any string; rewriting would change unrelated code. The scripts can't tell which material a call targets either.
- **A scriptCheck diagnostic** — the type checker knows no graph's property names; a lasting diagnostic would need the editor to feed it every graph's names. The status message reaches the user at the moment of the rename.
- **Make undo follow** — would need one undo step across many files' histories (open documents and closed files), which ADR 0302 chose not to have.

## Consequences

**Positive**
- Renaming a sub-graph's keyword keeps every material's value for it.
- A rename that breaks a script says where.

**Negative / costs**
- A name held in a variable or built at run time isn't found; the scan matches string literals at the call only.
- Animation clips animating `material.<name>` on a MeshRenderer (ADR 0452) still keep the old name and aren't listed.

## Deprecates

Nothing.

## As built

- `src/plugins/materials/editor/graphRenames.ts`: `graphsTakingSubKeyword`, `scriptUses`, the combined status message.
- Tests: `src/plugins/materials/editor/graphRenames.test.ts` (sub-graph keyword through a nested sub-graph, a graph declaring the keyword itself left alone; script lines listed for a property and a keyword, none for a sub-graph input).
- Also in this wave: the shader graph Inspector named every non-lit target "Unlit"; it reads the Target list's names now (`graphTargets.ts`, tested in `shaderGraphInspector.test.ts`). The Material Inspector marks an on/off keyword the material sets with `*`, as it does enum keywords.
