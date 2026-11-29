// The editor window's project opening (ADR 0318, 0513): what the start screen, the File menu or the desktop Projects
// window asks for is resolved by the project-opening module (`projectOpening.ts`), asking about unsaved changes first,
// and loads into the editor session (`session.ts` `loadProject`). Results go to the status line.
import { errorStatus } from "./messages";
import type { OpenRequest } from "./launcher/handoff";
import { NO_FOLDERS_NOTE, projectFileSystem } from "./projectFs";
import { projectOpening, type LocationOutcome, type OpenIntent, type OpenOutcome, type OpenResult, type ProjectSource } from "./projectOpening";
import { recentProjects, rememberProject } from "./recentProjects";
import { confirmDiscard } from "./dialogs";
import { copySample, findSample, openSampleProject } from "./samples";
import { confirmInEditor } from "./confirm";
import { migrationSummary, offerAudioEventMigration } from "./audioEventMigration";
import { joinPath, openFolderProject } from "./projects";
import { loadProject } from "./session";
import { status } from "./state";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * End-to-end test hook: open the Flappy sample's files as a project folder in memory, plus `extra`
 * files (project path → text, e.g. scripts, or bytes, e.g. clips), as if opened from disk. The folder is left on
 * `window.testFolder` (path → contents) so tests can see what the editor wrote.
 */
export async function openTestProject(extra: Record<string, string | Uint8Array> = {}): Promise<void> {
  const [{ MemoryFileSystem }, sample] = await Promise.all([import("./memoryFs"), findSample("flappy")]);
  const ROOT = "C:\\Games\\flappy";
  const fs = new MemoryFileSystem();
  await copySample(sample, fs, ROOT);
  for (const [path, text] of Object.entries(extra)) fs.files.set(joinPath(ROOT, path), text);
  Object.assign(window, { testFolder: { read: (path: string) => fs.files.get(joinPath(ROOT, path)) } });
  await loadProject(await openFolderProject(fs, ROOT));
}

/**
 * Open `source` in this window (a folder project is remembered in the recent projects). Throws if it can't be read. A
 * folder with old audio events is offered their migration first (ADR 0343, `audioEventMigration.ts`); declined, it
 * opens as it is (the editor no longer edits audio; the Audio Studio opens it read-only).
 */
async function openHere(source: ProjectSource): Promise<OpenResult> {
  const migration = source.kind === "folder" ? await offerAudioEventMigration(source.fs, source.root, (q) => confirmInEditor(q).then((r) => r.ok)) : null;
  const project = source.kind === "folder" ? await openFolderProject(source.fs, source.root) : await openSampleProject(source.sample);
  const { problem } = await loadProject(project);
  void rememberProject(project);
  // What the migration did stays in the status line (the opened note doesn't replace it) unless loading reported a problem.
  if (!problem && migration?.kind === "migrated") status.value = { kind: "info", text: migrationSummary(migration.report) };
  if (!problem && migration?.kind === "failed") status.value = errorStatus("Couldn't migrate the project's audio events", migration.error);
  const reported = migration?.kind === "migrated" || migration?.kind === "failed";
  return { kind: "opened", name: project.name, problem: problem || reported };
}

const opening = projectOpening({
  folders: projectFileSystem,
  recent: { check: (entry, fs) => recentProjects().check(entry, fs), handle: (id) => recentProjects().handle(id) },
  confirm: confirmDiscard,
  progress: (text) => (status.value = { kind: "info", text }),
  async declarations() {
    try {
      return (await import("virtual:myco-types")).default;
    } catch (err) {
      console.warn(`[editor] the engine's declarations aren't available; the project's scripting files are written when it opens: ${message(err)}`);
      return undefined;
    }
  },
  open: openHere,
});

/** Show what came of opening a project in the status line, unless opening already reported a problem there. */
function show<T extends OpenOutcome | LocationOutcome>(outcome: T): T {
  if (outcome.kind === "refused") status.value = outcome.reason;
  else if (outcome.kind === "opened" && outcome.note) status.value = { kind: "info", text: outcome.note };
  return outcome;
}

/**
 * Open what the user asked for (a folder to pick, a recent project, a sample or a copy of one, a new project) in this
 * window; resolves to what came of it, already shown in the status line.
 */
export async function openProject(intent: OpenIntent): Promise<OpenOutcome> {
  return show(await opening.open(intent));
}

/** Pick the folder a new project goes in (the project gets its own folder inside it), or why not. */
export async function pickProjectLocation(): Promise<LocationOutcome> {
  return show(await opening.pickLocation());
}

/**
 * Open the project the desktop editor's Projects window picked (ADR 0059). A refusal's reason goes back to the
 * Projects window, which shows it.
 */
export async function openPickedProject(request: OpenRequest): Promise<OpenOutcome> {
  let source: ProjectSource;
  try {
    if (request.kind === "sample") {
      source = { kind: "sample", sample: await findSample(request.id) };
    } else {
      const fs = await projectFileSystem();
      if (!fs) return show({ kind: "refused", reason: { kind: "info", text: NO_FOLDERS_NOTE } });
      source = { kind: "folder", fs, root: request.root };
    }
  } catch (err) {
    return show({ kind: "refused", reason: errorStatus(null, err) });
  }
  return show(await opening.openResolved(source));
}
