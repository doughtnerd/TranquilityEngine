// Scripting files and the scripts watch for the open project folder (ADR 0030, 0139, 0562): write the `tsconfig.json`
// and engine declarations external editors need, and watch the project's scripts (anywhere in it, ADR 0669) to reload scripts edited
// outside the editor. One watch at a time: setting up a project stops the previous one, and a watch reloads only while
// its project is still the open one.
import type { EditorProject } from "./projects";
import { watchScripts, writeScriptingFiles } from "./scriptingSetup";

export interface ProjectScriptingPorts {
  /** The open project (null with none). */
  current(): EditorProject | null;
  /** Scripts changed on disk: reload them. */
  reload(): void;
  /** The engine's declarations for external editors (`virtual:myco-types`). */
  declarations(): Promise<Readonly<Record<string, string>>>;
}

export interface ProjectScripting {
  /** For a project folder that can be saved: write the files, then watch. Stops the previous project's watch first. */
  setUp(project: EditorProject): Promise<void>;
  /** Stop watching (the project closed). */
  stop(): void;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createProjectScripting(ports: ProjectScriptingPorts): ProjectScripting {
  let stopWatching: (() => void) | null = null;
  const stop = () => {
    stopWatching?.();
    stopWatching = null;
  };
  return {
    stop,
    async setUp(project) {
      stop();
      const fs = project.fileSystem, root = project.root;
      if (!fs || !root || !project.canSave) return;
      try {
        await writeScriptingFiles(fs, root, await ports.declarations());
      } catch (err) {
        console.warn(`[editor] couldn't write the project's tsconfig.json and engine types: ${message(err)}`);
      }
      if (ports.current() !== project) return;
      try {
        const stopNow = await watchScripts(fs, root, () => {
          if (ports.current() === project) ports.reload();
        });
        if (ports.current() === project) stopWatching = stopNow;
        else stopNow?.();
      } catch (err) {
        console.warn(`[editor] can't watch the project's scripts for changes: ${message(err)}`);
      }
    },
  };
}
