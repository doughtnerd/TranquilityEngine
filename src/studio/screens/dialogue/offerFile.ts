// A CSV the Dialogue screen offers (ADR 0354 §9: report, script, coverage): saved in the project's `exports/` on the
// desktop, else downloaded.
import type { EditorProject } from "../../../editor/projects";
import { status } from "../../../editor/state";
import { isTauri } from "../../../engine/platform/FileSystem";

/** Offer `text` as the file `name`. */
export function offerFile(project: EditorProject, name: string, text: string): void {
  if (isTauri() && project.canSave) {
    void project.writeFile(`exports/${name}`, text).then(() => (status.value = { kind: "info", text: `Saved exports/${name}.` }));
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
