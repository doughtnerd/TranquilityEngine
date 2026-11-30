// Small per-user editor preferences, remembered in browser storage (a per-viewer convenience;
// anything unreadable falls back to the default). A preference changed in another window of the
// editor (the desktop editor's Projects window and editor window share the storage, ADR 0059) is
// followed here through the storage event, so a theme or font chosen in one shows in the other.
import { effect, signal, type Signal } from "@preact/signals";

/**
 * Whether a stored `value` is the same kind of JSON value as the preference's `fallback`: a string for a string, a
 * finite number for a number, a boolean, an array, or a (non-array) object; a null fallback takes any value. Edited,
 * corrupt or old storage that holds another kind (`null` for a setting object, `"14"` for a size) would otherwise
 * reach code that trusts the type.
 */
function sameKind(value: unknown, fallback: unknown): boolean {
  if (fallback === null) return true;
  if (Array.isArray(fallback)) return Array.isArray(value);
  if (typeof fallback === "object") return typeof value === "object" && value !== null && !Array.isArray(value);
  return typeof value === typeof fallback && (typeof value !== "number" || Number.isFinite(value));
}

/** `raw` parsed, or `fallback` when it's missing, unreadable, of another kind than `fallback`, or not `accept`ed. */
function parsed<T>(raw: string | null | undefined, fallback: T, accept?: (value: unknown) => boolean): T {
  if (raw === null || raw === undefined) return fallback;
  try {
    const value: unknown = JSON.parse(raw);
    return sameKind(value, fallback) && (!accept || accept(value)) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Accepts one of `values` (a preference that is a choice, such as `"grid" | "list"`). */
export const oneOf =
  (...values: readonly unknown[]) =>
  (value: unknown): boolean =>
    values.includes(value);

/** Accepts a string or null (a preference whose default is null: "none chosen"). */
export const textOrNull = (value: unknown): boolean => value === null || typeof value === "string";

/**
 * A preference remembered in browser storage under `key`. A stored value that isn't the same kind of JSON value as
 * `fallback` (see `sameKind`), or that `accept` refuses, reads as `fallback`.
 */
export function persisted<T>(key: string, fallback: T, accept?: (value: unknown) => boolean): Signal<T> {
  let raw: string | null | undefined;
  try {
    // Fall back to the key under the engine's former name (ADR 0037), so preferences carry over.
    raw = globalThis.localStorage?.getItem(key) ?? globalThis.localStorage?.getItem(key.replace(/^myco\./, "tranquility."));
  } catch {
    // unreadable: keep the default
  }
  const s = signal<T>(parsed(raw, fallback, accept));
  // Another window wrote this key (null: it was removed, or the storage cleared). The write back below then
  // stores what is already there, which raises no further event.
  globalThis.addEventListener?.("storage", (e: StorageEvent) => {
    if (e.key !== key && e.key !== null) return;
    try {
      if (e.storageArea && e.storageArea !== globalThis.localStorage) return;
    } catch {
      return;
    }
    s.value = parsed(e.newValue, fallback, accept);
  });
  effect(() => {
    const value = s.value;
    try {
      globalThis.localStorage?.setItem(key, JSON.stringify(value));
    } catch {
      // storage blocked: the preference just isn't remembered
    }
  });
  return s;
}

/** Ask before deleting an asset or script file from the project (it can't be undone). */
export const askBeforeDeletingAssets = persisted("myco.editor.askBeforeDeletingAssets", true);

/**
 * Load the Code panel's editor (Monaco and, with scripts, its TypeScript worker) in the background when a project opens,
 * so the first file opens without the wait. Off saves seconds of CPU on a slow machine; opening a file or Play loads it.
 */
export const preloadCodeEditor = persisted("myco.editor.preloadCodeEditor", true);

/** Type-check project scripts before Play, stopping at a dialog when there are errors (ADR 0125). */
export const checkScriptsBeforePlay = persisted("myco.editor.checkScriptsBeforePlay", true);

/** Ask before deleting a node that other nodes reference (their fields are set to None). */
export const askBeforeClearingReferences = persisted("myco.editor.askBeforeClearingReferences", true);

/**
 * Where edit history files go (ADR 0027): the project folder (`.myco/history/`, and `.myco/asset-history/` for asset documents, ADR 0141; the
 * default) or per-user storage outside the project. Read-only projects always use per-user storage.
 */
export const historyLocation = persisted<"project" | "user">("myco.editor.historyLocation", "project", oneOf("project", "user"));

/**
 * Prune saved edit history older than this many days when it's loaded and saved (ADR 0116);
 * 0 keeps everything. States on the way to the current state or the saved one are always kept.
 */
export const historyPruneDays = persisted<number>("myco.editor.historyPruneDays", 0);

/** How the Inspector shows rotations as Euler angles (ADR 0165): radians (the default) or degrees. A field's own `view` option wins. */
export const rotationAngles = persisted<"radians" | "degrees">("myco.editor.rotationAngles", "radians", oneOf("radians", "degrees"));

/** How the Assets panel lists files: tiles in a grid, or rows with kind and size. */
export const assetView = persisted<"grid" | "list">("myco.editor.assetView", "grid", oneOf("grid", "list"));

/** Play an audio clip as soon as it's selected in the Assets panel (ADR 0061). Off by default. */
export const autoPlayAudio = persisted("myco.editor.autoPlayAudio", false);

/** The Assets panel's tile size in the grid (CSS px of the thumbnail's width). */
export const assetTileSize = persisted("myco.editor.assetTileSize", 56);

/**
 * Multiplayer play mode (ADR 0033 §9, `netPlay.ts`): whether Play runs N client Worlds plus T thin
 * clients instead of the project's own client Worlds, how many, and what thin clients send.
 */
export const netPlaySetup = persisted<{ enabled: boolean; clients: number; thin: number; thinInput: "random" | "zeros"; clientScenes?: "server" | "own" }>("myco.editor.netPlay", {
  enabled: false,
  clients: 2,
  thin: 0,
  thinInput: "random",
  // Host pattern (a server template): the clients load the server's scenes and join directly, or their own (a menu).
  clientScenes: "server",
});

/** The simulated network conditions on play mode's loopback links (all off by default). */
export const netConditionsSetting = persisted<{ latencyMs: number; jitterMs: number; lossPercent: number }>("myco.editor.netConditions", {
  latencyMs: 0,
  jitterMs: 0,
  lossPercent: 0,
});

/** The component types last added from the Add Component menu, newest first (at most 5). */
export const recentComponents = persisted<string[]>("myco.editor.recentComponents", []);

/** The Project panel's selected settings category (its title), remembered per user. */
export const projectSettingsCategory = persisted("myco.editor.projectSettingsCategory", "Project");
