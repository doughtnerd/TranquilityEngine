// The editor's side of sharing a project folder with the Audio Studio and other apps (ADR 0341): while a project
// folder is open the editor holds `.myco/locks/editor.json` and follows outside changes to the project's files
// (`projectShare.ts`, shared with the Studio; in the browser on window focus and before Play), and applies the moves
// the Studio leaves in `.myco/locks/pending-moves.json`. Scripts keep their own watch (scriptingSetup.ts), which
// reloads them; an outside change to UI code reloads them too.
import { followMovedAssets } from "./assetOps";
import { isUISourcePath } from "../projectCode/uiModules";
import { logMessage } from "./messages";
import { takePendingMoves } from "./projectLocks";
import { projectShare, readChangedFiles } from "./projectShare";
import type { EditorProject, FileChanges } from "./projects";
import type { ProjectChanges } from "./projectWatch";
import { currentProject } from "./state";

const share = projectShare("editor");

/** Compiles the project's code again (the session's script reload), passed in by the session (ADR 0513). */
export type ReloadCode = () => Promise<void>;

/**
 * Apply outside `changes` to `project`, the open project: the Studio's pending moves first (so a file it moved is
 * followed, not read as deleted and added), then the changed files read again; open documents of deleted files are
 * dropped, and the rest take the new contents when `docVersion` moves. A change to UI code runs `reloadCode` (omitted,
 * nothing reloads). Resolves to what changed.
 */
export async function applyProjectChanges(project: EditorProject, changes: Pick<ProjectChanges, "files" | "pendingMoves">, reloadCode?: ReloadCode): Promise<FileChanges> {
  await applyPendingMoves(project);
  const result = await readChangedFiles(project, changes.files);
  // UI code (ADR 0423) compiles with the scripts: an outside edit to it reloads them, as the Code panel's save does.
  if ([...result.changed, ...result.added, ...result.removed].some((p) => isUISourcePath(p) || p.endsWith(".css"))) await reloadCode?.();
  return result;
}

/** Take the moves waiting in `pending-moves.json` (the Studio's, ADR 0341) and follow them. Resolves to whether any moved. */
export async function applyPendingMoves(project: EditorProject): Promise<boolean> {
  const fs = project.fileSystem, root = project.root;
  if (!fs || !root || !project.canSave || currentProject.peek() !== project) return false;
  const { moves, problems } = await takePendingMoves(fs, root);
  for (const p of problems) logMessage("warning", `Skipped a move the Audio Studio left: ${p}`);
  if (moves.length === 0) return false;
  return followMovedAssets(
    moves.map((m) => [m.from, m.to] as const),
    "The Audio Studio",
  );
}

/**
 * Start sharing `project` (just opened in the editor) with other apps: hold the editor's lock, apply pending moves,
 * and follow outside changes until `stopProjectWatch` or another project opens; an outside change to UI code runs
 * `reloadCode`. Does nothing for a project in memory or a read-only one.
 */
export function startProjectWatch(project: EditorProject, reloadCode: ReloadCode): Promise<void> {
  return share.start(project, {
    onStart: () => applyPendingMoves(project).catch((err: unknown) => console.warn("[editor] couldn't apply the Audio Studio's pending moves:", err)),
    apply: (changes) => applyProjectChanges(project, changes, reloadCode),
  });
}

/** Stop following the open project's folder and release the editor's lock (the project closed). */
export const stopProjectWatch = (): Promise<void> => share.stop();

/** Look for outside changes now and apply them (before Play, on window focus in the browser); resolves once applied. */
export const syncProjectFiles = (): Promise<void> => share.sync();
