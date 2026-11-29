// Deleting a sample (owner decision 2, 2026-11-23): the file and its sidecar go into the project's trash
// (`../../projectTrash.ts`), and the toast's Undo moves both back. What doesn't come back: the sample's edit history
// (its document is dropped with the file, as the editor's delete does); its edits themselves are in the restored
// sidecar.
import { isSidecarPath, sidecarPath } from "../../../engine/scene/importSettings";
import type { EditorProject } from "../../../editor/projects";
import { restoreFiles, trashFiles, whyNotTrashable, type TrashedFiles } from "../../projectTrash";
import { forgetAudio, forgetSession, sampleSession } from "./sampleSession";

/** A deleted sample: where each of its files went (the sample first, then its sidecar). */
export interface TrashedSample extends TrashedFiles {
  /** The sample's path. */
  readonly path: string;
}

/** Move the sample `path` and its sidecar into the trash; the project stops listing them. */
export async function trashSample(project: EditorProject, path: string): Promise<{ trashed: TrashedSample } | { refused: string }> {
  const why = whyNotTrashable(project, [path]);
  if (why) return { refused: why };
  // An edit still waiting to be written goes into the file first, so it comes back with it.
  await sampleSession(project, path).flush();
  const sidecar = sidecarPath(path);
  const paths = [path, ...(!isSidecarPath(path) && project.files.includes(sidecar) ? [sidecar] : [])];
  forgetAudio(project, path);
  const r = await trashFiles(project, paths, () => forgetSession(project, path));
  return "refused" in r ? r : { trashed: { ...r.trashed, path } };
}

/** Undo a delete: move the sample and its sidecar back where they were. Refused when something has taken the name. */
export const restoreSample = (project: EditorProject, t: TrashedSample): Promise<{ restored: string } | { refused: string }> => restoreFiles(project, t);
