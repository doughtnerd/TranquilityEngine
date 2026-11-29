// The Studio's side of sharing a project folder with the editor and other apps (ADR 0341, "One app owns each file;
// both watch"), the counterpart of the editor's editorProjectWatch.ts: while a project folder is open the Studio holds
// `.myco/locks/studio.json` and follows outside changes to the project's files (`editor/projectShare.ts`, shared with
// the editor; in the browser when the window gets the focus), so `Assets.onChanged` listeners, the Studio's audio
// runtime among them, see them. The pending moves file is the editor's to apply, never the Studio's (the Studio
// writes it: studioAssetMoves.ts).
import type { EditorProject, FileChanges } from "../../editor/projects";
import { processId, projectShare, readChangedFiles } from "../../editor/projectShare";
import type { ProjectChanges } from "../../editor/projectWatch";
import { affectsAudioEffects, applyProjectAudioEffects } from "../../editor/plugins/projectAudioEffects";

const share = projectShare("studio");

/**
 * Apply outside `changes` to `project`, the open project: the changed files read again, open documents of deleted
 * files dropped, and the rest taking the new contents when `docVersion` moves. Resolves to what changed.
 */
export async function applyStudioChanges(project: EditorProject, changes: Pick<ProjectChanges, "files">): Promise<FileChanges> {
  const result = await readChangedFiles(project, changes.files);
  // ADR 0352 §8: a plugin's manifest or module file changed (a rebuilt .wasm): its audio effects reload.
  if ([...result.changed, ...result.added, ...result.removed].some(affectsAudioEffects)) await applyProjectAudioEffects(project);
  return result;
}

/**
 * Start sharing `project` (just opened in the Studio) with other apps: hold the Studio's lock and follow outside
 * changes until `stopStudioProjectWatch` or another project opens. Does nothing for a project in memory or a read-only
 * one (a sample). `pid` is the lock's process id (default: the desktop shell's).
 */
export function startStudioProjectWatch(project: EditorProject, pid: () => Promise<number | null> = processId): Promise<void> {
  return share.start(project, { pid, apply: (changes) => applyStudioChanges(project, changes) });
}

/** Stop following the open project's folder and release the Studio's lock (the project closed). */
export const stopStudioProjectWatch = (): Promise<void> => share.stop();

/** Look for outside changes now and apply them (on window focus in the browser); resolves once applied. */
export const syncStudioProjectFiles = (): Promise<void> => share.sync();
