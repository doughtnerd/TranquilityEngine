# 0669. Scripts and UI code live anywhere in the project

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0030's rule on where scripts live)
- **Related:** 0030, 0139, 0254, 0423

## Context

0030 made a project's scripts the `.ts` files under `scripts/`. Every host found them with one predicate,
`isScriptPath` (`engine/scene/projectFiles.ts`), and the editor read and watched only `scripts/` and `plugins/`. A
`.ts` file in any other folder was neither a script nor a project file, so nothing loaded it and nothing said so.
Owners want to keep a feature's code beside its scenes, prefabs and UI (`ships/Ship.ts` beside `ships/ship.prefab.json`).
Svelte UI code (0423) never had a folder rule: components and rune modules compile wherever they are.

## Decision

- A **script** is a `.ts` file anywhere in the project folder, found the same way project files are (0254): no
  part of its path hidden (`.myco/`) or a skipped folder (`node_modules`, `dist`, `target`, test output). Declaration
  files (`.d.ts`) and Svelte rune modules (`.svelte.ts`, UI code, 0423) are not scripts. `isScriptPath` stays the one
  rule every host uses.
- Files under `plugins/<folder>/` are still that project plugin's halves (0139): they compile like scripts and load
  only while the plugin is on.
- **Svelte UI code** (`.svelte`, `.svelte.ts`, the `.css` it imports) stays location-free, as 0423 already has it.
- The editor reads scripts from the whole project and watches the whole project for script changes. The generated
  `tsconfig.json` includes `**/*.ts`, leaving out rune modules and the skipped folders.
- New Script writes into the folder showing in the Assets panel, or `scripts/` at the project's top. New projects still
  get a `scripts/` folder; it is a convention, not a rule. Moving or copying a script is refused only into a folder
  scripts aren't read from.

## Alternatives considered

- **A list of script folders in `project.json`.** Configurable, but one more setting to keep right on every host, and
  a `.ts` file outside the list would still be silently ignored.
- **Keep `scripts/` and let scenes reference code elsewhere.** Doesn't let code sit beside what it belongs to.

## Consequences

**Positive**
- Code can sit beside the assets it belongs to; a `.ts` file is never silently ignored.

**Negative**
- Any `.ts` file in the project loads as game code, a build config or tool script at the project's top included.
  Such files belong in a skipped or hidden folder, or as `.mjs`.
- The editor walks and watches the whole folder for scripts, not just `scripts/`.
