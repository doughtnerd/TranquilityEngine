// The Studio opening another project (a hand-off from the editor, the start screen, a takes folder) or closing one:
// the one rule for "another project" (reopening the same folder, after a migration, isn't), and what follows it. The
// open recordings close (`projectRecordings.ts`), and the route lets go of its asset and selection (ADR 0636): they
// name a file in the last project, which the new one may not have, or have as something else.
import { effect } from "@preact/signals";
import type { EditorProject } from "../../editor/projects";
import { currentProject } from "../../editor/state";
import type { StudioRouter } from "./route";

/** The same project on disk: one file system and root (a sample: its name). */
const sameProject = (a: EditorProject | null, b: EditorProject | null): boolean =>
  a === b || (!!a && !!b && a.fileSystem === b.fileSystem && (a.root ?? a.name) === (b.root ?? b.name));

/** Call `fn` each time the open project becomes another one (or none), with the one it was. Returns the stop. */
export function followProjectSwitch(fn: (from: EditorProject | null, to: EditorProject | null) => void): () => void {
  let last = currentProject.peek();
  return effect(() => {
    const project = currentProject.value;
    if (sameProject(project, last)) return;
    const from = last;
    last = project;
    fn(from, project);
  });
}

/**
 * Clear the route's asset and selection when a project closes or another replaces it. The first project opened (none
 * was open: the page's own `?project=` or a reload) keeps them, so a reload opens the same place; a hand-off's own
 * screen and asset come after its project opens, so they stay. Returns the stop.
 */
export function clearRouteOnProjectSwitch(router: Pick<StudioRouter, "clear">): () => void {
  return followProjectSwitch((from) => {
    if (from) router.clear();
  });
}
