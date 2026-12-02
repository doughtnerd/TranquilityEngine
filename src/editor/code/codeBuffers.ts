// The Code panel's buffers (ADR 0030, 0308): the one owner of the files open in the Code panel and their unsaved
// text. Which files are open as tabs, which one shows, the text of each buffer with unsaved edits, and what the panel
// can hold. The discard guard asks it what is unsaved (dialogs.ts); moves and deletes tell it, as they tell asset
// documents (assetOps.ts, assetDelete.ts); and a project-wide edit asks it, as a file's owner, to rewrite unsaved text
// (`codeBufferOwner`, ADR 0302). Monaco (code/monaco.ts) is an adapter: its models hold `bufferTexts`, and the Code
// panel reports typing with `editBuffer`. No Monaco here, so it is tested without it.
import { formatJson } from "../../engine/core/jsonText";
import { Assets } from "../../engine/scene/Assets";
import { isSceneFile } from "../projectPath";
import { signal, type ReadonlySignal } from "@preact/signals";
import { isTextAsset, isWithin, type EditorProject } from "../projects";
import { currentProject } from "../state";

// ---------------------------------------------------------------------------------------------
// What the Code panel holds

/** A text file (not a script) the Code panel edits: scenes and prefabs open in the scene view instead. */
const isCodeTextFile = (path: string) => isTextAsset(path) && !isSceneFile(path);

/**
 * Every file the Code panel can show, by project path, with its text on disk: the scripts, and
 * the project's text files (JSON, `.js`/`.mjs`/`.cjs`, `.mts`/`.cts`, `.md`, `.txt`), which are
 * edited only: tools such as `tools/*.mjs` never load as scripts. Scenes and prefabs open in the
 * scene view instead.
 */
export function codeFiles(project: EditorProject): Map<string, string> {
  const files = new Map(project.scripts);
  for (const path of project.files) {
    if (!isCodeTextFile(path)) continue;
    const text = project.textOf(path);
    if (text !== undefined) files.set(path, text);
  }
  return files;
}

/** The text on disk of one file the Code panel can show (undefined for any other file). */
export function codeFileText(project: EditorProject, path: string): string | undefined {
  return project.scripts.get(path) ?? (isCodeTextFile(path) ? project.textOf(path) : undefined);
}

/** Every file the Code panel can show with its buffer's text: the unsaved text, else the file's. What the models hold. */
export function bufferTexts(project: EditorProject): Map<string, string> {
  const files = codeFiles(project);
  if (project === currentProject.peek()) for (const [path, text] of unsaved) files.set(path, text);
  return files;
}

/** One path segment percent-encoded as Monaco's `Uri.toString()` writes it: all but `A-Z a-z 0-9 - . _ ~`. */
const encodeSegment = (segment: string): string => encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The URI of a file's model in the Code panel: the one place the scheme is written. Each path segment is
 * percent-encoded (a `#`, `?` or `%` in a file name would otherwise start a fragment or query, or an escape, and name
 * another model), in the form Monaco's own `Uri.toString()` gives, so the string compares equal to a model's URI.
 */
export const codeFileUri = (path: string): string => `file:///project/${path.split("/").map(encodeSegment).join("/")}`;

/**
 * Whether a tab shows a declaration file the TypeScript service has (the engine's, a package's, TypeScript's own),
 * read-only, opened by go to definition: its key is the file's URI, never a project path (which holds no `://`).
 */
export const isLibraryTab = (tab: string): boolean => tab.includes("://");

/** The tab key of a model's URI: its project path, or for a declaration file, its URI (`isLibraryTab`). */
export const tabKeyOf = (uri: { readonly scheme: string; readonly path: string; toString(): string }): string => codeFilePath(uri) ?? uri.toString();

/** The project path a Code panel model's URI names, or null for any other URI (the engine's declarations, packages). */
export function codeFilePath(uri: { readonly scheme: string; readonly path: string } | null | undefined): string | null {
  if (!uri || uri.scheme !== "file" || !uri.path.startsWith("/project/")) return null;
  return uri.path.slice("/project/".length);
}

// ---------------------------------------------------------------------------------------------
// Tabs

const tabs = signal<readonly string[]>([]);
const active = signal<string | null>(null);
/** Unsaved text, by path: only buffers whose text differs from the file on disk. */
const unsaved = new Map<string, string>();
/**
 * The file's text on disk each unsaved buffer was edited from (undefined: no file), by path: when the disk no longer
 * holds it, the file changed underneath the buffer (another app, git), and a save would overwrite that (ADR 0650).
 */
const bases = new Map<string, string | undefined>();
const dirty = signal<ReadonlySet<string>>(new Set());
const rewrites = signal(0);

/** Files open as tabs in the Code panel, by project path, in tab order. */
export const openScripts: ReadonlySignal<readonly string[]> = tabs;
/** The tab showing, or null. */
export const activeScript: ReadonlySignal<string | null> = active;
/** Files whose buffer holds unsaved text (it differs from the file on disk). */
export const dirtyScripts: ReadonlySignal<ReadonlySet<string>> = dirty;
/** Bumped when a buffer's text changes other than by typing (a rewrite, a revert, a move, its file changed, ADR 0661): the models follow. */
export const bufferRewrites: ReadonlySignal<number> = rewrites;

/**
 * A text file the Code panel shows changed (written by an asset document or a project-wide edit, or by another app and
 * read again, ADR 0341): the models follow at once (ADR 0661), so a buffer with no unsaved edits shows the new text
 * without waiting for a script reload. Changes reported in one task make one bump. Scripts follow
 * `scriptsVersion`; unsaved text stays (the "changed on disk" marker says the file moved under it).
 */
let followPending = false;
Assets.onChanged((path) => {
  if (followPending || !currentProject.peek() || !isCodeTextFile(path)) return;
  followPending = true;
  queueMicrotask(() => {
    followPending = false;
    rewrites.value++;
  });
});

/** A place to show once its file is open in the Code panel (a type error's line, ADR 0125). The view clears it. */
export const revealAt = signal<{ path: string; line: number; column: number } | null>(null);

/**
 * Open a file as a tab (a new one, or its existing one) and show it; with `at`, put the cursor there. The panel layout
 * isn't this module's: `openScript` (editor/openScript.ts) also brings the Code panel forward, and is what callers use.
 */
export function openScriptTab(path: string, at?: { line: number; column: number }): void {
  if (!tabs.value.includes(path)) tabs.value = [...tabs.value, path];
  active.value = path;
  if (at) revealAt.value = { path, ...at };
}

/** Show an open tab. */
export function showScript(path: string): void {
  if (tabs.value.includes(path)) active.value = path;
}

/** Close a file's tab, dropping its unsaved text (the caller asks first). The tab beside it shows next. */
export function closeScript(path: string): void {
  const at = tabs.value.indexOf(path);
  if (at < 0) return;
  const rest = tabs.value.filter((p) => p !== path);
  tabs.value = rest;
  if (active.value === path) active.value = rest[Math.min(at, rest.length - 1)] ?? null;
  bases.delete(path);
  if (unsaved.delete(path)) {
    updateDirty();
    rewrites.value++; // the model goes back to the file's text
  }
}

/** Close every tab, dropping all unsaved text (another project opened, or the project closed). */
export function closeAllScripts(): void {
  tabs.value = [];
  active.value = null;
  if (unsaved.size > 0) rewrites.value++;
  unsaved.clear();
  bases.clear();
  updateDirty();
}

// ---------------------------------------------------------------------------------------------
// Unsaved text

const diskText = (path: string): string | undefined => {
  const project = currentProject.peek();
  return project ? codeFileText(project, path) : undefined;
};

function updateDirty(): void {
  const now = dirty.peek();
  if (now.size === unsaved.size && [...unsaved.keys()].every((p) => now.has(p))) return;
  dirty.value = new Set(unsaved.keys());
}

/** Hold `text` as the buffer's (the view reports typing): unsaved while it differs from the file on disk. */
export function editBuffer(path: string, text: string): void {
  const disk = diskText(path);
  if (text === disk) {
    unsaved.delete(path);
    bases.delete(path);
  } else {
    if (!unsaved.has(path)) bases.set(path, disk);
    unsaved.set(path, text);
  }
  updateDirty();
}

/**
 * Whether the file changed on disk underneath the buffer's unsaved text (ADR 0650): the disk no longer holds what the
 * edits started from (another app or git wrote or deleted it). Saving then overwrites that change.
 */
export function changedUnderBuffer(path: string): boolean {
  return unsaved.has(path) && bases.get(path) !== diskText(path);
}

/**
 * Reload from disk (ADR 0651): drop the buffer's unsaved text, so it holds the file's text on disk again, and keep
 * its tab open. The models take the disk's text as one edit (code/monaco.ts), so Undo in the editor brings the
 * unsaved text back. False when the buffer had no unsaved text.
 */
export function reloadBuffer(path: string): boolean {
  if (!unsaved.delete(path)) return false;
  bases.delete(path);
  updateDirty();
  rewrites.value++;
  return true;
}

/** The buffer's text: its unsaved text, else the file's on disk. */
export function bufferText(path: string): string | undefined {
  return unsaved.get(path) ?? diskText(path);
}

/** Files at or inside these paths (files or folders) whose buffers hold unsaved text. */
export function unsavedWithin(paths: readonly string[]): string[] {
  return [...unsaved.keys()].filter((file) => paths.some((p) => isWithin(file, p.replace(/\/+$/, ""))));
}

/**
 * Write the buffer's text with `write` (the session's save), then compare again: the buffer is saved unless the user
 * typed while it was written. When the file changed on disk underneath the unsaved text (`changedUnderBuffer`), it is
 * written only if `overwrite` says yes (no `overwrite`: not written). Resolves to whether it was written.
 */
export async function saveBuffer(path: string, write: (path: string, text: string) => Promise<void>, overwrite?: () => Promise<boolean>): Promise<boolean> {
  const text = bufferText(path);
  if (text === undefined) return false;
  if (changedUnderBuffer(path) && !(await overwrite?.())) return false;
  await write(path, text);
  // Typing during the write keeps the newer text unsaved, edited now from what was written.
  if (unsaved.has(path)) bases.set(path, diskText(path));
  editBuffer(path, unsaved.get(path) ?? text);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Moves and deletes

/** Called by moveAssets: tabs, the tab showing and unsaved text at `from`, or inside folder `from`, move to `to`. */
export function codeBuffersMoved(moves: readonly (readonly [string, string])[]): void {
  const rename = (path: string): string => {
    for (const [from, to] of moves) if (isWithin(path, from)) return to + path.slice(from.length);
    return path;
  };
  if (tabs.value.some((p) => rename(p) !== p)) tabs.value = tabs.value.map(rename);
  if (active.value) active.value = rename(active.value);
  const reveal = revealAt.peek();
  if (reveal) revealAt.value = { ...reveal, path: rename(reveal.path) };
  const moved = [...unsaved].filter(([p]) => rename(p) !== p);
  if (moved.length === 0) return;
  const movedBases = moved.map(([p]) => [rename(p), bases.get(p)] as const);
  for (const [p] of moved) {
    unsaved.delete(p);
    bases.delete(p);
  }
  for (const [p, text] of moved) unsaved.set(rename(p), text);
  for (const [p, base] of movedBases) bases.set(p, base);
  updateDirty();
  rewrites.value++;
}

/** Called by deleteAssets: tabs of files at or inside these paths close, their unsaved text dropped. */
export function codeBuffersDeleted(paths: readonly string[]): void {
  for (const path of tabs.value.filter((p) => paths.some((d) => isWithin(p, d.replace(/\/+$/, ""))))) closeScript(path);
}

// ---------------------------------------------------------------------------------------------
// The buffer as a file's owner (ADR 0302)

/** A buffer with unsaved text, as the owner a project-wide edit asks to follow its change. */
export interface CodeBufferOwner {
  /** The unsaved text. */
  readonly text: string;
  /**
   * Apply `change` (the edited JSON, or null for no change) to the unsaved text, which stays unsaved. False when it
   * doesn't change, or the text isn't valid JSON and can't be rewritten.
   */
  follow(change: (json: unknown) => unknown): boolean;
}

/** The owner of `path`'s unsaved text, or null when its buffer has none (the file's own owner writes it alone). */
export function codeBufferOwner(project: EditorProject, path: string): CodeBufferOwner | null {
  const text = project === currentProject.peek() ? unsaved.get(path) : undefined;
  if (text === undefined) return null;
  return {
    text,
    follow(change) {
      let json: unknown;
      try {
        json = JSON.parse(unsaved.get(path) ?? text);
      } catch {
        return false;
      }
      const next = change(json);
      if (next === null) return false;
      editBuffer(path, formatJson(next));
      // The file's owner wrote the same change to the disk first: the buffer is edited from that now.
      if (unsaved.has(path)) bases.set(path, diskText(path));
      rewrites.value++;
      return true;
    },
  };
}

/**
 * Why references to `paths` can't be rewritten in the Code panel's buffers, or null: a JSON buffer whose unsaved text
 * names one of them isn't valid JSON (moves refuse then, ADR 0308).
 */
export function whyBuffersCantFollow(paths: readonly string[]): string | null {
  for (const [file, text] of unsaved) {
    if (!file.endsWith(".json") || !paths.some((p) => text.includes(p))) continue;
    try {
      JSON.parse(text);
    } catch {
      return `${file} has unsaved changes in the Code panel that aren't valid JSON, so its references can't be updated; fix, save or close it first`;
    }
  }
  return null;
}
