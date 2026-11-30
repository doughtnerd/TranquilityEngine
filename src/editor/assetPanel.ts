// The Assets panel's view state and what its view asks for beyond its commands (ADR 0550): each copy's browsing and
// layout, which copy was used last, which folder a drag would drop into, the right-click menu's layout, renaming in
// place and the tile's "+". What each command does and when is assetActions.ts's (ADR 0241); the gestures'
// selection rules are assetGestures.ts's; `ui/Assets.tsx` renders the panel.
import { signal, type Signal } from "@preact/signals";
import { addAssets } from "./addAssets";
import { assetDrag } from "./assetDrag";
import { AssetBrowserView, defaultAssetBrowser, lastAssetBrowser, renamingAsset } from "./assetSelection";
import { osDrag } from "./osDropController";
import { assetView } from "./preferences";
import { assetCommandLabel, assetCreateItems, assetPluginItems, assetShortcut, runAsset, targetFolder, whyNotAsset, type AssetCommandId, type AssetMenuItem, type AssetTarget } from "./assetActions";
import { entryPath, fileEntries, folderEntry, isFolderEntry, isSliceEntry, renamedEntry } from "./assetEntry";
import { renameAsset } from "./assetOps";
import { select, selectAssets } from "./inspectorTarget";
import { SEPARATOR, type MenuEntry } from "./menuEntry";
import { errorStatus } from "./messages";
import { joinPath } from "./projects";
import { sceneCamera, selection, status } from "./state";
import { studioAssetItems } from "./studioLaunch";
import { warmUpAssetItems } from "./sceneWarmRecording";

/**
 * One Assets panel's view state (ADR 0174): its browsing (folder, Back/Forward, search, the images whose
 * slices it lists, ADR 0040), and grid or list. Each copy has its own; the selection is the editor's. A new
 * copy starts at the project root, in the view mode last chosen.
 */
export class AssetsView {
  readonly browser = new AssetBrowserView();
  /** Grid or list; choosing one also sets the preference new copies start from. */
  readonly mode: Signal<"grid" | "list"> = signal(assetView.peek());
  /** The selection box while dragging on empty space, in client pixels. */
  readonly box = signal<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  /** Folders closed in the folder tree (they start open), by path; "" is the project's root. */
  readonly collapsed = signal<ReadonlySet<string>>(new Set());
  setMode(mode: "grid" | "list"): void {
    this.mode.value = mode;
    assetView.value = mode;
  }
}

/** The Assets panels drawn now, so the last-used one falls back to another when it goes. */
const shownBrowsers = new Set<AssetBrowserView>();

/** Make `browser` the last-used Assets panel's (clicked, focused, dragged over): where imports and OS drops land. */
export function markLastUsed(browser: AssetBrowserView): void {
  if (lastAssetBrowser.peek() !== browser) lastAssetBrowser.value = browser;
}

/**
 * An Assets panel's browsing is drawn: the first one (or one drawn while none is) becomes the last used. Returns what
 * to call when it goes, when the last-used one falls back to another drawn, else the default.
 */
export function showBrowser(browser: AssetBrowserView): () => void {
  shownBrowsers.add(browser);
  if (!shownBrowsers.has(lastAssetBrowser.peek())) markLastUsed(browser);
  return () => {
    shownBrowsers.delete(browser);
    if (lastAssetBrowser.peek() === browser) lastAssetBrowser.value = [...shownBrowsers][0] ?? defaultAssetBrowser;
  };
}

/** True while a drag (files from the OS, ADR 0085, or assets from the panel) would drop into the folder `path`. */
export function isDropFolder(path: string): boolean {
  if (osDrag.value?.folder === path) return true;
  const t = assetDrag.value?.target;
  return t?.kind === "folder" && t.folder === path;
}

/** The open context menu, and the Assets panel that opened it (`owner`: only that copy draws it, ADR 0174). */
export const assetMenu = signal<{ x: number; y: number; items: MenuEntry[]; owner: object } | null>(null);

/** A command as a menu item: its label, key and rule. */
function commandItem(id: AssetCommandId, target: AssetTarget): MenuEntry {
  return { label: assetCommandLabel(id, target), shortcut: assetShortcut(id), disabled: whyNotAsset(id, target), run: () => void runAsset(id, target) };
}

const toMenuItem = (i: AssetMenuItem): MenuEntry => ({ label: i.label, disabled: i.whyNot, run: i.run });
const toMenuItems = (items: readonly AssetMenuItem[]): MenuEntry[] => items.map(toMenuItem);

/** The Create submenu (ADR 0383): Folder, Scene and Script…, then a submenu per category of asset kinds. */
function createSubmenu(target: AssetTarget): MenuEntry {
  const submenu = assetCreateItems(target).map((e): MenuEntry => (e.type === "separator" ? SEPARATOR : e.type === "item" ? toMenuItem(e.item) : { label: e.label, submenu: toMenuItems(e.items) }));
  return { label: "Create", submenu };
}

/** "Clear Recorded Warm-up" finished (ADR 0589 §3): say so in the status bar. */
const clearedWarmUp = (err: unknown | null, scene: string) =>
  (status.value = err ? errorStatus(`Couldn't clear the recorded warm-up of ${scene}`, err) : { kind: "info", text: `Cleared the recorded warm-up of ${scene}.` });

/**
 * The menu for `target.entries` (empty: the background of `target.folder`, by default the folder showing): Create,
 * Paste and Show in File Manager; for a selection, Create (in a folder), Open and plugins' actions, the clipboard,
 * Rename, Duplicate and Delete, then Show in File Manager.
 */
export function assetMenuItems(target: AssetTarget): MenuEntry[] {
  const { project, entries } = target;
  const fs = project.fileSystem;
  const reveal = (path: string) => () => void fs!.reveal!(joinPath(project.root!, path)).catch((err) => (status.value = errorStatus(`Couldn't show ${path}`, err)));
  const canReveal = !!fs?.reveal && project.root !== null;
  if (entries.length === 0) return [createSubmenu(target), SEPARATOR, commandItem("paste", target), ...(canReveal ? [SEPARATOR, { label: "Show in File Manager", run: reveal(targetFolder(target)) }] : [])];
  const plugins = toMenuItems([...studioAssetItems(target), ...assetPluginItems(target), ...warmUpAssetItems(project, entries, clearedWarmUp)]); // Open in Audio Studio first (ADR 0341)
  if (entries.every(isSliceEntry)) return [commandItem("open", target), ...plugins];
  const files = fileEntries(entries);
  const single = files.length === 1 ? files[0] : null;
  const opens = [...(single !== null && whyNotAsset("open", target) === null ? [commandItem("open", target)] : []), ...plugins];
  return [
    ...(single !== null && isFolderEntry(single) ? [createSubmenu(target), SEPARATOR] : []),
    ...(opens.length > 0 ? [...opens, SEPARATOR] : []),
    commandItem("cut", target),
    commandItem("copy", target),
    commandItem("paste", target),
    SEPARATOR,
    commandItem("rename", target),
    commandItem("duplicate", target),
    commandItem("delete", target),
    ...(single !== null && canReveal ? [SEPARATOR, { label: "Show in File Manager", run: reveal(entryPath(single)) }] : []),
  ];
}

/** Open the menu for `target` at a page point, drawn by the Assets panel `owner`. */
export function openAssetMenu(x: number, y: number, target: AssetTarget, owner: object): void {
  assetMenu.value = { x, y, items: assetMenuItems(target), owner };
}

/** The folder tree's menu for the folder `path` ("": the project's root, whose menu acts in the root). */
export function openFolderMenu(x: number, y: number, target: Omit<AssetTarget, "entries" | "folder">, path: string, owner: object): void {
  openAssetMenu(x, y, { ...target, entries: path === "" ? [] : [folderEntry(path)], folder: path }, owner);
}

/**
 * Rename the file or folder `entry` to `name` (a rename typed in place ends; the same name changes nothing). Resolves
 * to the entry it became, or null when it wasn't renamed (the status says why).
 */
export async function renameInPlace(entry: string, name: string): Promise<string | null> {
  return (await renameAsset(entry, name)) ? renamedEntry(entry, name) : null;
}

/** A tile's rename in place ended with `name`: rename it and select what it became. */
export async function renameTile(entry: string, name: string): Promise<void> {
  renamingAsset.value = null;
  const to = await renameInPlace(entry, name);
  if (to !== null) selectAssets([to]);
}

/** The folder tree's rename of the folder at `path` ended with `name`: rename it and show it in `browser`. */
export async function renameFolderRow(browser: { openFolder(path: string): void }, path: string, name: string): Promise<void> {
  const to = await renameInPlace(folderEntry(path), name);
  if (to !== null) browser.openFolder(entryPath(to));
}

/** The tile's +: add the asset under the selected node at the scene camera's focus (`addAssets`, ADR 0149), and select it. */
export async function addAssetToScene(path: string): Promise<void> {
  const focus = sceneCamera.peek()?.focusPoint;
  const { ids, message } = await addAssets([path], { kind: "selection", selected: selection.peek(), position: focus ? [focus.x, focus.y, focus.z] : [0, 0, 0] });
  if (ids[0]) select([ids[0]]);
  status.value = message;
}
