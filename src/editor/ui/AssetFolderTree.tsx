// The Assets panel's folder tree (the tree view's folder adapter, ADR 0278, 0550): the project's folders, the one
// showing selected and the ones holding it open.
import { runAsset, whyNotAsset, type AssetTarget } from "../assetActions";
import { folderEntry } from "../assetEntry";
import { isDropFolder, openFolderMenu, renameFolderRow, type AssetsView } from "../assetPanel";
import { fileName, parentFolder } from "../projectPath";
import type { EditorProject } from "../projects";
import { docVersion, scriptsVersion } from "../state";
import { setMember } from "../signalSets";
import { TreeView, type TreeRow } from "../widgets/TreeView";

/** The tree name the folder tree's rows are renamed under (`renameRow`, ADR 0278); keys are folder paths. */
const FOLDER_TREE = "folders";

/** The folder tree of `project` in the panel `view`; `current` is the folder showing (null while searching). */
export function AssetFolderTree(props: { view: AssetsView; project: EditorProject; current: string | null }) {
  const { view, project, current } = props;
  // The project object stays the same while its folder list changes, and a component whose props are unchanged isn't
  // drawn again (Preact signals), so the tree follows the file list's versions itself, as the panel does.
  docVersion.value;
  scriptsVersion.value;
  return (
    <nav class="asset-tree">
      <TreeView tree={FOLDER_TREE} label="Folders" class="folder-tree" rows={[folderRow(view, project, "", project.name, current)]} indent={12} />
    </nav>
  );
}

/**
 * A folder's row: clicking or an arrow key shows it, F2 renames it, Delete deletes it (asking first, as the Delete
 * command does), the menu is the folder's. A folder holding the one showing stays open.
 */
function folderRow(view: AssetsView, project: EditorProject, path: string, label: string, current: string | null): TreeRow {
  const children = project.folders.filter((f) => parentFolder(f) === path).sort((a, b) => fileName(a).localeCompare(fileName(b)));
  const open = !view.collapsed.value.has(path) || (current !== null && path !== current && (path === "" || current.startsWith(`${path}/`)));
  const target: AssetTarget | null = path === "" ? null : { project, entries: [folderEntry(path)] };
  return {
    key: path,
    label,
    expandable: children.length > 0,
    open,
    children: open ? children.map((f) => folderRow(view, project, f, fileName(f), current)) : undefined,
    selected: current === path,
    className: `asset-folder${isDropFolder(path) ? " drop-target" : ""}`,
    attrs: { "data-drop-folder": path },
    setOpen: (on) => setMember(view.collapsed, path, !on),
    select: () => view.browser.openFolder(path),
    menu: (x, y) => openFolderMenu(x, y, { project }, path, view),
    rename: target && !whyNotAsset("rename", target) ? { value: label, label: `New name for ${label}`, commit: (value) => void renameFolderRow(view.browser, path, value) } : null,
    remove: target ? () => void runAsset("delete", target) : undefined,
  };
}
