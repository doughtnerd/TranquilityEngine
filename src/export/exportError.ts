// The exporter's one error (ADR 0041): a project that can't be built, with a message for the command line or the
// editor's dialog. Its own module, so the pure parts of the export (desktop.ts) can refuse without importing the
// web build planner and everything it links.
import type { ScriptProblem } from "../projectCode/compile";

/** A project that can't be built: scripts that don't compile, a missing bootstrap script or scene, bad build settings. */
export class ExportError extends Error {
  constructor(message: string, readonly problems: readonly ScriptProblem[] = []) {
    super(message);
    this.name = "ExportError";
  }
}
