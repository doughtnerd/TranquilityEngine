// Which file changes change what the project's code loads (ADR 0030, 0139, 0423, 0605): the one rule every edit that
// writes, creates, copies, imports, moves or deletes project files asks before reloading the project's code.
import { isUISourcePath } from "../projectCode/uiModules";
import { fileName } from "./projectPath";
import { isScriptPath } from "./projectPaths";
import { isWithin, type EditorProject } from "./projects";

/** What the rule reads of a project: its files, its scripts with their text, and a file's text. */
export type ProjectCodeFiles = Pick<EditorProject, "files" | "scripts" | "textOf">;

/**
 * Whether a change at `paths` (files, or folders with everything in them, as the project lists them now) changes what
 * the project code linker loads, so the project's code should reload: a script or project plugin source, a Svelte
 * component or rune module, a project plugin's manifest (it decides what loads), a JSON file a script mentions (scripts
 * import JSON) or a `.css` file a Svelte source mentions. Ask before a move or delete (the old paths), and after a
 * write, copy or import (the new ones).
 */
export function changesProjectCode(project: ProjectCodeFiles, paths: readonly string[]): boolean {
  const folders = paths.map((p) => p.replace(/\/+$/, ""));
  const known = [...project.files, ...project.scripts.keys()];
  const changed = new Set([...folders, ...known.filter((f) => folders.some((d) => isWithin(f, d)))]);
  for (const path of changed) {
    if (isScriptPath(path) || isUISourcePath(path) || /^plugins\/[^/]+\/plugin\.json$/.test(path)) return true;
    const name = fileName(path);
    if (path.endsWith(".json") && [...project.scripts.values()].some((s) => s.includes(name))) return true;
    if (path.endsWith(".css") && project.files.some((p) => isUISourcePath(p) && project.textOf(p)?.includes(name))) return true;
  }
  return false;
}
