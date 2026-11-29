// The Code panel's file saves and the project's scripts in an outside editor (ADR 0030, 0423, 0513): writes through the
// open project, then reloads the project's code through the session when what was saved compiles with it.
import { errorStatus } from "./messages";
import { isUISourcePath } from "../projectCode/uiModules";
import { joinPath, uiFiles } from "./projects";
import { isScriptPath } from "./scriptLoader";
import { reloadScripts } from "./session";
import { currentProject, docVersion, scriptsVersion, status } from "./state";

/** Open a project script with the system's default app for it (its code editor). */
export async function openScriptExternally(path: string): Promise<void> {
  const project = currentProject.value;
  if (!project?.fileSystem?.openExternally || !project.root) return;
  try {
    await project.fileSystem.openExternally(joinPath(project.root, path));
  } catch (err) {
    status.value = errorStatus(`Couldn't open ${path}`, err);
  }
}

/**
 * Save a file from the Code panel: a script (then scripts reload), or a JSON (which must parse)
 * or JavaScript file. Scripts also reload after saving JSON one of them mentions, since scripts
 * can import JSON, and after saving UI code (ADR 0423: a Svelte component or rune module, or a `.css`
 * file one of them mentions), which compiles with them: mounted `UIView`s show the new version.
 */
export async function saveCodeFile(path: string, text: string): Promise<void> {
  const project = currentProject.value;
  if (!project) throw new Error("No project is open.");
  if (isScriptPath(path)) return saveScript(path, text);
  await project.writeFile(path, text);
  scriptsVersion.value++;
  docVersion.value++; // e.g. the Assets panel
  const name = path.slice(path.lastIndexOf("/") + 1);
  // A plugin's manifest (ADR 0139) decides what loads, so saving one reloads the project's code too.
  if (/^plugins\/[^/]+\/plugin\.json$/.test(path) || (path.endsWith(".json") && [...project.scripts.values()].some((s) => s.includes(name))) || isUISourcePath(path) || (path.endsWith(".css") && [...uiFiles(project)].some(([p, s]) => isUISourcePath(p) && s.includes(name)))) await reloadScripts();

  else status.value = { kind: "info", text: `Saved ${path}.` };
}

/** Save a script of the current project, then reload scripts (ADR 0030). */
export async function saveScript(path: string, text: string): Promise<void> {
  const project = currentProject.value;
  if (!project) throw new Error("No project is open.");
  await project.writeScript(path, text);
  await reloadScripts();
}
