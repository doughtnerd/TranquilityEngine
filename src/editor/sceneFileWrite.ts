// Writing a scene or prefab file (ADR 0026), keeping its layout: the one way the editor writes one, whether a tab is
// saved (`project.ts`), Apply writes a prefab (`prefabs.ts`), a project file edit changes one (`projectFileEdits.ts`)
// or a new scene is made. Apart from saving so the file edits can be used by saving without an import cycle.
import type { SceneFile } from "./document";
import { formatSceneJSON, originalLayout } from "./document/format";
import type { EditorProject } from "./projects";

/**
 * Write a scene or prefab file in `project`, keeping an existing file's layout (unchanged nodes
 * keep their text) and line endings (Windows checkouts often have CRLF).
 */
export async function writeSceneFile(project: EditorProject, path: string, file: SceneFile): Promise<void> {
  const original = project.textOf(path);
  const text = formatSceneJSON(file, original ? originalLayout(original.replace(/\r\n/g, "\n")) : {});
  await project.writeText(path, original?.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text);
}
