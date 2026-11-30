// The open project folder's scripting files and scripts watch (ADR 0562): one watch at a time, reloading only for the
// open project; a closed project's watch stops and no longer reloads.
import { describe, expect, it, vi } from "vitest";
import type { FileSystem } from "../engine/platform/FileSystem";
import { createProjectScripting } from "./projectScripting";
import type { EditorProject } from "./projects";
import { MemoryFileSystem, ROOT } from "./testing";

/** A project folder in memory whose file system can watch: `change()` reports a script edited outside. */
function watchedProject() {
  const fs = new MemoryFileSystem();
  const watchers = new Set<(paths: string[]) => void>();
  (fs as unknown as { watch: FileSystem["watch"] }).watch = async (_path, onChange) => {
    watchers.add(onChange);
    return () => watchers.delete(onChange);
  };
  const project = { fileSystem: fs, root: ROOT, canSave: true } as unknown as EditorProject;
  return { project, fs, change: () => [...watchers].forEach((w) => w([`${ROOT}/scripts/Player.ts`])), watching: () => watchers.size };
}

describe("the open project's scripting", () => {
  it("writes the files external editors need and reloads on an outside edit", async () => {
    const a = watchedProject();
    const reload = vi.fn();
    const scripting = createProjectScripting({ current: () => a.project, reload, declarations: async () => ({ "index.d.ts": "export {};" }) });
    await scripting.setUp(a.project);
    expect([...a.fs.files.keys()].some((p) => p.endsWith("tsconfig.json"))).toBe(true);
    a.change();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("stops the previous project's watch when another is set up", async () => {
    const a = watchedProject(), b = watchedProject();
    let open: EditorProject | null = a.project;
    const reload = vi.fn();
    const scripting = createProjectScripting({ current: () => open, reload, declarations: async () => ({}) });
    await scripting.setUp(a.project);
    open = b.project;
    await scripting.setUp(b.project);
    expect(a.watching()).toBe(0);
    expect(b.watching()).toBe(1);
  });

  it("doesn't reload for a project that is no longer open, and stop ends the watch", async () => {
    const a = watchedProject();
    let open: EditorProject | null = a.project;
    const reload = vi.fn();
    const scripting = createProjectScripting({ current: () => open, reload, declarations: async () => ({}) });
    await scripting.setUp(a.project);
    open = null; // the project closed
    a.change();
    expect(reload).not.toHaveBeenCalled();
    scripting.stop();
    expect(a.watching()).toBe(0);
  });
});
