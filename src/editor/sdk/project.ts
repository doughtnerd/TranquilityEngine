// The editor SDK's project and assets surfaces (ADR 0147): the open project, its change version,
// paths, creating a file, and what a path is, so a plugin's editor half never reads the shell's signals (state.ts) itself.
// Reading `editor.project.current` or `editor.project.version` inside a component, `computed` or `effect`
// tracks it, as reading the signal would.
import { computed, untracked } from "@preact/signals";
import type { ImportSettings } from "../../engine/scene/importSettings";
import { formatJson } from "../../engine/core/jsonText";
import { IMPOSTOR_SUFFIX, impostorColorPath, impostorNormalPath, type ImpostorSettings } from "../../engine/scene/lod/types";
import { bakeImpostor } from "../thumbnails";
import type { SceneFile } from "../../engine/scene/SceneLoader";
import { readImportSettings, writeImportSettings } from "../assetImport";
import { showAsset } from "../inspectorTarget";
import { assetKind, type AssetKind } from "../assetKindLookup";
import { freeFilePath, freePath } from "../freePath";
import type { Numbering } from "../../engine/core/uniqueName";
import { openScript } from "../openScript";
import { listedFiles } from "../assetBrowser";
import { fileName, folderOf, isSceneFile } from "../projectPath";
import { joinPath } from "../projectPaths";
import type { EditorProject } from "../projects";
import { currentProject, docVersion } from "../state";
import { onSectionChanged, type SectionChange } from "../sectionChanged";
import { projectSettings } from "../projectSettingsInstance";
import type { SettingsDraft } from "../projectSettingsModel";
import { createAsset, createProjectFile, openAsset, openIn, refuseReadOnly, type CreateAssetOptions, type CreateFileOptions } from "../assetKindHost";
import { readAsset, type AssetRead } from "../assetDocuments";
import { editProjectFiles } from "../projectFileEdits";

export type { AssetKind, EditorProject, SectionChange, SettingsDraft, AssetRead, CreateAssetOptions, CreateFileOptions };

/**
 * The project's settings as the Project Settings panel edits them (ADR 0173): its draft, one-step edits and its undo
 * history, the panel's own (one instance, `projectSettingsInstance.ts`), so an edit or undo here is one in the panel and
 * the reverse. Works whether or not the panel is open: the session for the open project opens on demand and the panel
 * shares it. With no project open the draft is empty and edits, undo and redo do nothing.
 */
export interface ProjectSettingsSurface {
  /** The current settings draft (a deep copy). */
  draft(): SettingsDraft;
  /**
   * Commit `next` as one undo step named `label` in the Project Settings history (the panel's own); resolves when saved or failed.
   * An edit that renames an entry of a named list renames what names it, asking first when files do (ADR 0262).
   */
  edit(label: string, next: SettingsDraft): Promise<void>;
  /** Step the Project Settings history (what the panel's Undo/Redo do). */
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  /** Bumped on every draft change (an edit, an undo, an outside change). Tracks, like `version`. */
  readonly version: number;
}

export interface ProjectSurface {
  /** The open project, or null before one opens. Tracks. */
  readonly current: EditorProject | null;
  /** `current` without tracking (in event handlers and async code that must not subscribe). */
  peek(): EditorProject | null;
  /**
   * Bumped whenever the open scene or a project file changes. Read it in a component or `computed`
   * that shows project files or the scene, so it re-renders. Tracks.
   */
  readonly version: number;
  /** `version` without tracking (a cache key computed inside a draw callback). */
  peekVersion(): number;
  /** Say that files or the open scene changed, so everything reading `version` re-renders. */
  changed(): void;
  /**
   * Listen for changes to the top-level `project.json` key `key` (ADR 0147's 2026-11-13 amendment). The listener runs
   * synchronously when an edit, undo or redo leaves a valid draft whose `key` value differs from before, never for a
   * draft with problems and never for a preview that skips the undo history. Returns the unsubscribe. Not `changed()`.
   */
  onSectionChanged(key: string, listener: (change: SectionChange) => void): () => void;
  /** The project's settings draft, its one-step edits and the Project Settings undo history (ADR 0173). */
  readonly settings: ProjectSettingsSurface;
  /** True (after an info message naming `what`, plural) when the project is read-only (a sample). */
  refuseReadOnly(project: EditorProject, what: string): boolean;
  /**
   * Create a file: refuses in a read-only project, picks a free name, writes it, reports success
   * or the error in the status bar and bumps `version`. Returns its path, or null when nothing was
   * written (no project, read-only, or the write failed).
   */
  createFile(options: CreateFileOptions): Promise<string | null>;
  /** A free project path in `folder` for `name`: the name, else "<base> 2"…; with `copy`, "<base> copy"… */
  freePath(project: EditorProject, folder: string, name: string, copy?: boolean): string;
  /**
   * A free project path in `folder` for a file `<stem><ext>`: that, else `stem` numbered by `numbering` (default
   * "<stem> 2"…) before `ext`. Taken means a file or folder is there in any letter case (ADR 0465).
   */
  freeFilePath(project: EditorProject, folder: string, stem: string, ext: string, numbering?: Numbering): string;
  /** A project path on disk: `root` joined with the project-relative `path`, in the root's separator style. */
  joinPath(root: string, path: string): string;
}

/** The shell section's session for the open project (opened on demand, shared with the panel), or null with none open. */
function settingsSession() {
  const p = currentProject.peek();
  return p ? projectSettings.open(p) : null;
}

// `settings.version` counts the draft changes it has seen. The section bumps on an edit, undo, redo or save; the project
// (`docVersion`) on a file change, after which opening the session reads an outside change to the section's keys again
// (a new draft); another project is a new draft too.
let seenDraft: unknown = undefined;
let seenSectionVersion = -1;
let draftChanges = 0;
const settingsVersion = computed(() => {
  const sectionVersion = projectSettings.version.value;
  void docVersion.value;
  const p = currentProject.value;
  const draft = p ? untracked(() => projectSettings.open(p).draft) : null;
  if (draft !== seenDraft || sectionVersion !== seenSectionVersion) {
    seenDraft = draft;
    seenSectionVersion = sectionVersion;
    draftChanges++;
  }
  return draftChanges;
});

const settings: ProjectSettingsSurface = {
  draft: () => {
    const s = settingsSession();
    return s ? structuredClone(s.draft) : {};
  },
  edit: (label, next) => settingsSession()?.edit(label, next) ?? Promise.resolve(),
  undo: () => void settingsSession()?.undo(),
  redo: () => void settingsSession()?.redo(),
  canUndo: () => !!settingsSession()?.canUndo,
  canRedo: () => !!settingsSession()?.canRedo,
  get version() {
    return settingsVersion.value;
  },
};

export const project: ProjectSurface = {
  get current() {
    return currentProject.value;
  },
  peek: () => currentProject.peek(),
  get version() {
    return docVersion.value;
  },
  peekVersion: () => docVersion.peek(),
  changed() {
    docVersion.value++;
  },
  onSectionChanged,
  settings,
  refuseReadOnly,
  createFile: createProjectFile,
  freePath,
  freeFilePath,
  joinPath,
};

/** An asset's import settings as its sidecar holds them (defaults when it has none). */
export interface AssetImportSettings {
  settings: ImportSettings;
  /** Whether the sidecar exists. */
  exists: boolean;
  /** What's wrong with it (bad values read as the defaults). */
  problems: string[];
}

export interface AssetsSurface {
  /** The registered asset kind of `path` (ADR 0134), "other" when none claims it. */
  kindOf(path: string): AssetKind;
  /** The last segment of a project path: `images/bird.png` → `bird.png`. */
  fileName(path: string): string;
  /** The folder of a project path: `images/bird.png` → `images`, `project.json` → `""`. */
  folderOf(path: string): string;
  /** The files the Assets panel lists (import-settings sidecars left out). */
  listed(files: readonly string[]): string[];
  /** True for a scene or prefab file. */
  isScene(path: string): boolean;
  /** An asset's import settings (ADR 0040). */
  importSettings(project: EditorProject, path: string): AssetImportSettings;
  /** Write an asset's import settings to its sidecar (ADR 0040) and tell the Inspector and pickers it changed. Throws for a read-only project. */
  writeImportSettings(project: EditorProject, path: string, settings: ImportSettings): Promise<void>;
  /** Reveal `path` in the Assets panel, select it and show it in the Inspector. */
  reveal(path: string): void;
  /** Open a script in the Code panel, optionally at a 1-based line and column. */
  openScript(path: string, at?: { line: number; column: number }): void;
  /**
   * Create a file of a registered asset kind (ADR 0233), written with its format: in `folder`, else the kind's own
   * folder when the project has it, else the root; named `name`, else its New… entry's. Its path, or null when nothing
   * was written (read-only, the write failed).
   */
  create<T>(kind: string, options?: CreateAssetOptions<T>): Promise<string | null>;
  /**
   * The current value of an asset file (ADR 0233): its open asset document's (edits not yet written included), else
   * what the file holds, read with its kind's format. Read it with `project.version` to follow file changes.
   */
  read<T>(project: EditorProject, path: string): AssetRead<T>;
  /** Open a file as its kind says: the kind's `open`, its panel, or the Code panel. False when its kind doesn't open. */
  open(path: string): boolean;
  /** The file opened in the panel `panel` (a kind's `panel`) in the open project, or null. Tracks. */
  openIn(panel: string): string | null;
  /**
   * Change asset files across the project (ADR 0618), the way moves and renamed settings names are followed: each
   * JSON file (not scenes, prefabs or project.json) whose text `edit.mentioned` accepts is parsed and handed to
   * `edit.json` with its path, which returns the new JSON, or null for no change. Each file's owner applies it
   * (ADR 0302): an open asset document in every state of its history (no undo step of its own), else the kind's
   * format; unsaved text in the Code panel follows (ADR 0308). With `edit.scene`, scenes and prefabs change too
   * (ADR 0620): written keeping their layout, instances of a changed prefab in the open scene rebuilt, and a scene open
   * in a tab (the active one or one put aside, ADR 0645) as one undo step of its document labelled `edit.label`.
   * Resolves to the files changed (a tab's scene as "<path> (unsaved)").
   */
  rewrite(project: EditorProject, edit: AssetRewrite): Promise<string[]>;
  /**
   * Bake a model's octahedral impostor (ADR 0770 §2) with `settings` on the thumbnail renderer's GPU context and write
   * it beside the model: `<model>.impostor.json`, `.impostor.color.png`, `.impostor.normal.png`. The model then loads
   * again with it. Throws for a read-only project or a failed bake.
   */
  bakeImpostor(project: EditorProject, path: string, settings: ImpostorSettings): Promise<void>;
}

/** A change `assets.rewrite` applies across the project's asset files (ADR 0618). */
export interface AssetRewrite {
  /** Only files whose text this accepts are parsed (a quick check: the change may still leave a file alone). */
  mentioned(text: string): boolean;
  /** The file's new JSON, or null to leave it as it is. Also called on each state of an open document's history. */
  json(json: unknown, path: string): unknown;
  /** A scene or prefab file's new contents, or null to leave it as it is (ADR 0620). Omitted: scenes and prefabs aren't changed. */
  scene?(file: SceneFile): SceneFile | null;
  /** The open scene's undo step, when `scene` changes it. */
  label?: string;
}

export const assets: AssetsSurface = {
  kindOf: assetKind,
  fileName,
  folderOf,
  listed: listedFiles,
  isScene: isSceneFile,
  importSettings: readImportSettings,
  async writeImportSettings(project, path, settings) {
    await writeImportSettings(project, path, settings);
    docVersion.value++;
  },
  reveal: showAsset,
  openScript,
  create: createAsset,
  read: (project, path) => readAsset(project, path),
  open: openAsset,
  openIn,
  rewrite: (project, edit) =>
    editProjectFiles(
      project,
      { mentioned: (text) => edit.mentioned(text), json: (json, path) => edit.json(json, path), scene: (file) => edit.scene?.(file) ?? null, settings: () => null },
      edit.label ?? "Update project files",
    ),
  async bakeImpostor(project, path, settings) {
    if (!project.canSave) throw new Error("the project is read-only");
    const baked = await bakeImpostor(path, settings);
    await project.writeBinary(impostorColorPath(path), baked.color);
    await project.writeBinary(impostorNormalPath(path), baked.normal);
    // The description last: a model reloads when it changes, by then with both atlases in place.
    await project.writeBinary(path + IMPOSTOR_SUFFIX, new TextEncoder().encode(formatJson(baked.description, { inlineArrays: "numbers" })));
    docVersion.value++;
  },
};
