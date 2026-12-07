/**
 * A project folder read in Node (ADR 0507), for the Node commands: the dedicated server (T14), `npm run export`
 * (ADR 0041) and the nav bake CLI. `project.json`, every project file as an asset value (ADR 0254), the project's
 * scripts (`scripts/**\/*.ts`, ADR 0030) and UI code as text. Loading the scripts is the server's
 * (`server/project.ts`); exporting compiles them for the build. Reading the folder is separate from the editor's
 * `projects.ts`, which reads through the platform FileSystem and serves binary assets as blob URLs.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { AssetSource, ProjectSettingsInput } from "../engine";
import { isProjectFile, isScriptPath, loadProjectFiles, projectFileKind, skipsFolder } from "../engine/scene/projectFiles";
import { isUISourcePath } from "../projectCode/uiModules";
import { LEGACY_AUDIO_MESSAGE, projectWithAudio } from "../engine/audio/project/load";
import { AUDIO_PROJECT_FILE } from "../engine/audio/project/types";
import { audioEventRefusal, isAudioEventPath } from "../engine/audio/retiredAudioEvent";

/** A bad project folder: the message says what's wrong, for the command line. */
export class ProjectFolderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectFolderError";
  }
}

export interface ProjectFolder {
  /** The folder, absolute. */
  readonly root: string;
  /** `project.json`, parsed, with `audio` set to `audio.json`'s runtime view (ADR 0344). */
  readonly settings: ProjectSettingsInput;
  /**
   * Every project file by project-relative path, as its asset value (ADR 0254): parsed JSON, a
   * text file's text, a `file:` URL otherwise (images and audio aren't loaded headless, but
   * lookups of their paths succeed).
   */
  readonly assets: AssetSource;
  /** The JSON files' text, by path (scripts can import them). */
  readonly json: ReadonlyMap<string, string>;
  /** The scripts' source, by path. */
  readonly scripts: ReadonlyMap<string, string>;
  /** The UI code's text, by path (ADR 0423): Svelte components, rune modules and `.css` files, for game builds (the server doesn't load UI). */
  readonly ui: ReadonlyMap<string, string>;

  /** Every file read, project-relative and sorted (hidden files and dependency and build folders left out). For game builds (ADR 0041). */
  readonly files: readonly string[];
}


/** Read a project folder. Throws a `ProjectFolderError` if it isn't one or a JSON file doesn't parse. */
export async function readProject(dir: string): Promise<ProjectFolder> {
  const root = resolve(dir);
  const info = await stat(root).catch(() => null);
  if (!info) throw new ProjectFolderError(`There's no folder "${root}".`);
  if (!info.isDirectory()) throw new ProjectFolderError(`"${root}" is a file, not a project folder.`);

  const files = await listFiles(root);
  if (!files.includes("project.json")) throw new ProjectFolderError(`"${root}" isn't a project folder: it has no project.json.`);
  // ADR 0343: the retired audio event format isn't read; the project migrates its events to playlists first.
  const event = files.find(isAudioEventPath);
  if (event !== undefined) throw new ProjectFolderError(audioEventRefusal(join(root, ...event.split("/")), event));

  const fullPath = (path: string) => join(root, ...path.split("/"));
  const scripts = new Map<string, string>();
  for (const path of files) if (isScriptPath(path)) scripts.set(path, await readFile(fullPath(path), "utf8"));
  // Every project file as the same asset value as in the editor and the player (ADR 0254); images and
  // audio aren't loaded headless, but their paths resolve to `file:` URLs.
  const { values, texts, problems } = await loadProjectFiles(files.filter(isProjectFile), {
    readText: (path) => readFile(fullPath(path), "utf8"),
    url: (path) => pathToFileURL(fullPath(path)).href,
  });
  if (problems.length > 0) throw new ProjectFolderError(`Some JSON files in "${root}" don't parse:\n${problems.map((p) => `  - ${p.path}: ${p.message}`).join("\n")}`);
  const json = new Map([...texts].filter(([path]) => projectFileKind(path) === "json"));
  const ui = new Map([...texts].filter(([path]) => isUISourcePath(path) || path.endsWith(".css")));

  const settings = values.get("project.json");
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new ProjectFolderError(`${join(root, "project.json")} must hold an object of project settings.`);
  // The mix lives in audio.json (ADR 0344); an old project.json audio section is refused, not read.
  const withAudio = projectWithAudio(settings, values.get(AUDIO_PROJECT_FILE));
  if (withAudio.legacyAudio) throw new ProjectFolderError(`${join(root, "project.json")}: ${LEGACY_AUDIO_MESSAGE}`);
  return {
    root,
    settings: withAudio.project, // a headless server plays no sound: audio.json's warnings aren't its to report
    assets: { has: (p) => values.has(p), get: (p) => values.get(p), paths: () => values.keys() }, // listed, so string tables are found by name (ADR 0356)
    json,
    scripts,
    ui,
    files,
  };
}


/** Project-relative paths ("/"-separated) of every file under `root`, sorted. */
async function listFiles(root: string, dir = root): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipsFolder(entry.name)) out.push(...(await listFiles(root, full)));
    } else if (entry.isFile()) {
      out.push(relative(root, full).split(sep).join("/"));
    }
  }
  return out.sort();
}
