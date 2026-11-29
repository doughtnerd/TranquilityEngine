// One app's side of sharing an open project folder with the other apps (ADR 0341, "One app owns each file; both
// watch"), the part the editor (`editorProjectWatch.ts`) and the Studio (`studio/boot/studioProjectWatch.ts`) share:
// while a project folder is open the app holds `.myco/locks/<app>.json` (`{app, pid, started}`; the pid from the
// desktop shell's `process_id`) and follows outside changes to the project's files (projectWatch.ts: live on the
// desktop; in the browser when the window gets the focus); the lock goes on `pagehide`. Changed files are read again
// into the project (`readChangedFiles`: `EditorProject.rereadFiles`, so `project.assets` and `Assets.onChanged`
// listeners see them), and open asset documents take what their file holds now through their amend path (ADR 0141): no
// undo step, the history kept. What else a change means (pending moves, a script reload, audio effects) is each app's.
import { isTauri } from "../engine/platform/FileSystem";
import { assetDocumentsDeleted } from "./assetDocuments";
import { acquireLock, type HeldLock, type ProjectApp } from "./projectLocks";
import type { EditorProject, FileChanges } from "./projects";
import { watchProject, type ProjectChanges, type ProjectWatch } from "./projectWatch";
import { currentProject, docVersion } from "./state";

/** The desktop shell's process id, for the lock (null in the browser, or if the shell can't say). */
export async function processId(): Promise<number | null> {
  if (!isTauri()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<number>("process_id");
  } catch {
    return null;
  }
}

const NONE: FileChanges = { changed: [], added: [], removed: [] };

/**
 * Read `files` (changed outside) again into `project`, the open project: open documents of deleted files are dropped,
 * and the rest take the new contents when `docVersion` moves. Nothing happens once another project is open. Resolves
 * to what changed.
 */
export async function readChangedFiles(project: EditorProject, files: readonly string[]): Promise<FileChanges> {
  if (files.length === 0 || currentProject.peek() !== project) return NONE;
  const result = await project.rereadFiles(files);
  if (result.removed.length > 0) await assetDocumentsDeleted(result.removed);
  if (result.changed.length + result.added.length + result.removed.length > 0) docVersion.value++;
  return result;
}

/** What an app does with a shared project, passed to `ProjectShare.start`. */
export interface ShareHooks {
  /** Apply outside `changes` (the watch's callback). */
  readonly apply: (changes: ProjectChanges) => Promise<unknown>;
  /** Run once the lock is held, before watching starts (the editor applies the Studio's pending moves). */
  readonly onStart?: () => Promise<unknown>;
  /** The lock's process id (default: the desktop shell's). */
  readonly pid?: () => Promise<number | null>;
}

/** One app's share of the open project: at most one project at a time. */
export interface ProjectShare {
  /**
   * Start sharing `project` (just opened): hold the app's lock and follow outside changes until `stop` or the next
   * `start`. Does nothing for a project in memory or a read-only one (a sample).
   */
  start(project: EditorProject, hooks: ShareHooks): Promise<void>;
  /** Stop following the project's folder and release the lock (the project closed). */
  stop(): Promise<void>;
  /** Look for outside changes now and apply them; resolves once applied. */
  sync(): Promise<void>;
}

interface Watching {
  watch: ProjectWatch | null;
  lock: HeldLock | null;
  stopped: boolean;
  readonly dispose: () => void;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `app`'s share of the open project (the lock file's name and the warnings' prefix). */
export function projectShare(app: ProjectApp): ProjectShare {
  let watching: Watching | null = null;
  const share: ProjectShare = {
    async start(project, hooks) {
      await share.stop();
      const fs = project.fileSystem, root = project.root;
      if (!fs || !root || !project.canSave) return;
      const onFocus = () => void share.sync();
      const onHide = () => void watching?.lock?.release();
      const w: Watching = {
        watch: null,
        lock: null,
        stopped: false,
        dispose: () => {
          if (typeof window === "undefined") return;
          window.removeEventListener("focus", onFocus);
          window.removeEventListener("pagehide", onHide);
        },
      };
      watching = w;
      try {
        w.lock = await acquireLock(fs, root, app, await (hooks.pid ?? processId)());
      } catch (err) {
        console.warn(`[${app}] couldn't write the project's lock file: ${message(err)}`);
      }
      if (w.stopped) return void (await w.lock?.release());
      await hooks.onStart?.();
      try {
        const watch = await watchProject(fs, root, (changes) => hooks.apply(changes).then(() => undefined));
        if (w.stopped) return watch.stop();
        w.watch = watch;
      } catch (err) {
        console.warn(`[${app}] can't watch the project folder for changes: ${message(err)}`);
      }
      if (typeof window !== "undefined") {
        if (w.watch?.mode === "on-demand") window.addEventListener("focus", onFocus);
        window.addEventListener("pagehide", onHide); // best effort: a closing page may not finish the removal
      }
    },
    async stop() {
      const w = watching;
      watching = null;
      if (!w) return;
      w.stopped = true;
      w.dispose();
      w.watch?.stop();
      await w.lock?.release().catch(() => undefined);
    },
    async sync() {
      const w = watching;
      if (!w || w.stopped) return;
      await w.watch?.rescan().catch((err: unknown) => console.warn(`[${app}] couldn't look for changes to the project:`, err));
    },
  };
  return share;
}
