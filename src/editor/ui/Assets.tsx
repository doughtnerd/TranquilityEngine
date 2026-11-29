// The Assets panel (ADR 0022, 0543): the shell (the folder tree, the path bar, the actions bar) and the grid or list
// with box selection and its keys. Its view state, menus and renames are assetPanel.ts's, its gestures' rules
// assetGestures.ts's, its commands assetActions.ts's; a tile is AssetTile.tsx and the folder tree AssetFolderTree.tsx.
import { useEffect, useRef } from "preact/hooks";
import { Panel, usePanelValue } from "../widgets/panel/Panel";
import { listedEntries, makeFolder, runAsset, shownFolder, whyNotAsset, type AssetTarget } from "../assetActions";
import { assetListKey, boxSelect } from "../assetGestures";
import { assetMenu, AssetsView, isDropFolder, openAssetMenu, showBrowser, markLastUsed } from "../assetPanel";
import { entryPath, fileEntries } from "../assetEntry";
import { listedSelection } from "../assetSelection";
import { selectAssets } from "../inspectorTarget";
import { startPointerDrag } from "../pointerDrag";
import { parentFolder } from "../projectPath";
import { selectModeFor } from "../selectMode";
import { installOsDrop } from "../osDrop";
import { osDrag } from "../osDropController";
import { newScript, scriptFolderFor } from "../newScript";
import { assetTileSize } from "../preferences";
import type { EditorProject } from "../projects";
import { currentProject, docVersion, scriptsVersion } from "../state";
import { AssetFolderTree } from "./AssetFolderTree";
import { AssetTile } from "./AssetTile";
import { PanelMenu } from "./PanelMenu";
import "./assets.css";
import "./assetSlices.css";
import { EmptyState } from "../widgets/EmptyState";

/**
 * The project's files (ADR 0022) as a file browser: a folder tree, a path bar with Back, Forward
 * and Up, and the folder's subfolders and files as a grid of tiles (image thumbnails, adjustable
 * size) or a list with kind and size. Click, Ctrl/Cmd+click, Shift+click, a box dragged on empty
 * space and the arrow keys select; double-click or Enter opens. Files and folders can be renamed
 * (F2), dragged onto folders to move them, duplicated (Ctrl+D), copied or cut and pasted
 * (Ctrl+C/X/V) and deleted (Delete), several at once; a right-click menu has the same. Dragging
 * assets into the viewport or hierarchy adds them to the scene, and a tile's + adds one.
 */
export function AssetsPanel() {
  const view = usePanelValue("assets.view", () => new AssetsView());
  const browser = view.browser;
  useEffect(() => installOsDrop(), []); // files dragged in from the OS (ADR 0085)
  useEffect(() => showBrowser(browser), [browser]); // the first one drawn becomes the last used
  docVersion.value; // the project's file list can change after saves
  scriptsVersion.value; // and its scripts after a reload
  browser.historyVersion.value;
  const project = currentProject.value;
  if (!project)
    return (
      <Panel>
        <EmptyState compact title="No project open" />
      </Panel>
    );
  // A folder that's gone (deleted, moved) shows the root instead.
  const folder = shownFolder(project, browser);
  const query = browser.query.value;
  const searching = query.trim() !== "";
  const entries = listedEntries(project, browser);
  const selected = listedSelection(entries);
  const mode = view.mode.value;
  return (
    <Panel>
      <div
        class={`asset-browser${osDrag.value ? (osDrag.value.refused ? " os-drop refused" : " os-drop") : ""}`}
        onPointerDownCapture={() => markLastUsed(browser)}
        onFocusCapture={() => markLastUsed(browser)}
        onDragEnterCapture={() => markLastUsed(browser)}
      >
        <AssetFolderTree view={view} project={project} current={searching ? null : folder} />
        <div class="asset-main">
          <div class="asset-bar">
            <div class="asset-nav" role="group" aria-label="Navigation">
              <button aria-label="Back" title="Back (Alt+←)" disabled={!browser.canGoBack()} onClick={browser.goBack}>
                ←
              </button>
              <button aria-label="Forward" title="Forward (Alt+→)" disabled={!browser.canGoForward()} onClick={browser.goForward}>
                →
              </button>
              <button aria-label="Up" title="Up a folder (Alt+↑)" disabled={folder === "" || searching} onClick={() => browser.openFolder(parentFolder(folder) ?? "")}>
                ↑
              </button>
            </div>
            <Breadcrumbs view={view} project={project} folder={folder} searching={searching ? query.trim() : null} />
            <input
              type="search"
              class="asset-search"
              placeholder="Search assets"
              aria-label="Search assets"
              value={query}
              onInput={(e) => (browser.query.value = (e.currentTarget as HTMLInputElement).value)}
            />
          </div>
          <div class="asset-bar asset-actions">
            {project.root !== null && (
              <>
                <button disabled={!project.canSave} title="Make a folder here" onClick={() => void makeFolder(folder)}>
                  New Folder
                </button>
                <button
                  class="new-script-button"
                  disabled={!project.canSave}
                  title={project.canSave ? `Write a new script in ${scriptFolderFor(folder)}/ (ADR 0030)` : "This project is read-only."}
                  onClick={() => void newScript({ assetFolder: folder })}
                >
                  New Script
                </button>
                <DeleteButton project={project} selected={selected} />
              </>
            )}
            <span class="asset-spacer" />
            {mode === "grid" && (
              <input
                type="range"
                class="asset-size"
                aria-label="Tile size"
                title="Tile size"
                min={40}
                max={128}
                step={4}
                value={assetTileSize.value}
                onInput={(e) => (assetTileSize.value = Number((e.currentTarget as HTMLInputElement).value))}
              />
            )}
            <div class="asset-view-toggle" role="group" aria-label="View">
              <button aria-pressed={mode === "grid"} class={mode === "grid" ? "active" : ""} onClick={() => view.setMode("grid")}>
                Grid
              </button>
              <button aria-pressed={mode === "list"} class={mode === "list" ? "active" : ""} onClick={() => view.setMode("list")}>
                List
              </button>
            </div>
          </div>
          <AssetItems view={view} project={project} entries={entries} selected={selected} searching={searching} />
        </div>
        <ContextMenu owner={view} />
      </div>
    </Panel>
  );
}

function Breadcrumbs(props: { view: AssetsView; project: EditorProject; folder: string; searching: string | null }) {
  const { project, folder, searching } = props;
  if (searching !== null) return <span class="asset-crumb">Results for “{searching}”</span>;
  const parts = folder === "" ? [] : folder.split("/");
  const { openFolder } = props.view.browser;
  return (
    <nav class="asset-crumb" aria-label="Folder path">
      <button class={`crumb${isDropFolder("") ? " drop-target" : ""}`} data-drop-folder="" onClick={() => openFolder("")}>
        {project.name}
      </button>
      {parts.map((part, i) => {
        const path = parts.slice(0, i + 1).join("/");
        return (
          <span key={path}>
            <span class="crumb-sep">/</span>
            <button class={`crumb${isDropFolder(path) ? " drop-target" : ""}`} data-drop-folder={path} aria-current={i === parts.length - 1 ? "page" : undefined} onClick={() => openFolder(path)}>
              {part}
            </button>
          </span>
        );
      })}
    </nav>
  );
}

/** Delete the selection (asking first); disabled, with the reason, when it can't be (the Delete command's rule, ADR 0241). */
function DeleteButton(props: { project: EditorProject; selected: readonly string[] }) {
  const target: AssetTarget = { project: props.project, entries: props.selected };
  const reason = whyNotAsset("delete", target);
  const selected = fileEntries(props.selected);
  const what = selected.length === 1 ? entryPath(selected[0]) : `${selected.length} items`;
  return (
    <button class="delete-asset-button" disabled={reason !== null} title={reason ? `Can't delete: ${reason}` : `Delete ${what} from disk (Delete)`} onClick={() => void runAsset("delete", target)}>
      Delete
    </button>
  );
}

/** The grid or list of entries, with selection by click, box and keyboard. */
function AssetItems(props: { view: AssetsView; project: EditorProject; entries: string[]; selected: string[]; searching: boolean }) {
  const { view: assetsView, project, entries, selected, searching } = props;
  const list = useRef<HTMLUListElement>(null);
  const { browser, box } = assetsView;
  const view = assetsView.mode.value;

  /** Columns in the grid, from the tiles' positions (1 in the list view). */
  const columns = () => {
    const items = [...(list.current?.querySelectorAll<HTMLElement>(".asset-item") ?? [])];
    if (view === "list" || items.length === 0) return 1;
    const top = items[0].offsetTop;
    return Math.max(1, items.filter((el) => el.offsetTop === top).length);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea")) return;
    const done = assetListKey(project, browser, entries, e, columns());
    if (!done) return;
    e.preventDefault();
    e.stopPropagation(); // not the editor's shortcuts (Delete would delete the scene's selection)
    if (done.focus !== null) list.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(done.focus)}"]`)?.focus();
  };

  /** Press on empty space: drag a selection box (Shift adds, Ctrl/Cmd toggles); a click clears the selection. */
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".asset-item")) return;
    const el = list.current!;
    el.focus();
    const select = boxSelect(entries, selectModeFor(e));
    const x0 = e.clientX, y0 = e.clientY;
    startPointerDrag(e, {
      move: (m) => {
        const r = { left: Math.min(x0, m.clientX), right: Math.max(x0, m.clientX), top: Math.min(y0, m.clientY), bottom: Math.max(y0, m.clientY) };
        box.value = { x0, y0, x1: m.clientX, y1: m.clientY };
        const hits = [...el.querySelectorAll<HTMLElement>(".asset-item")]
          .filter((item) => {
            const b = item.getBoundingClientRect();
            return b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
          })
          .map((item) => item.dataset.entry!);
        select.move(hits);
      },
      end: (how) => {
        box.value = null;
        select.end(how);
      },
    });
  };

  const b = box.value;
  const host = list.current?.getBoundingClientRect();
  return (
    <div class="asset-items-wrap">
      <ul
        ref={list}
        class={`asset-items asset-${view}`}
        style={{ "--tile": `${assetTileSize.value}px` }}
        role="listbox"
        aria-label="Assets"
        aria-multiselectable="true"
        tabIndex={entries.length === 0 ? 0 : -1}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest(".asset-item")) return;
          e.preventDefault();
          selectAssets([]);
          openAssetMenu(e.clientX, e.clientY, { project, entries: [] }, assetsView);
        }}
      >
        {view === "list" && entries.length > 0 && (
          <li class="asset-list-head" aria-hidden="true">
            <span />
            <span>Name</span>
            <span>Kind</span>
            <span>Size</span>
          </li>
        )}
        {entries.map((entry) => (
          <AssetTile key={entry} view={assetsView} project={project} entry={entry} entries={entries} selected={selected.includes(entry)} showFolder={searching} />
        ))}
        {entries.length === 0 && <li role="presentation"><EmptyState compact title={searching ? "No matching assets" : "This folder is empty"} /></li>}
      </ul>
      {b && host && (
        <div
          class="asset-box"
          style={{
            left: `${Math.min(b.x0, b.x1) - host.left}px`,
            top: `${Math.min(b.y0, b.y1) - host.top}px`,
            width: `${Math.abs(b.x1 - b.x0)}px`,
            height: `${Math.abs(b.y1 - b.y0)}px`,
          }}
        />
      )}
    </div>
  );
}

/** The open context menu, drawn by the Assets panel that opened it, in that panel's window (ADR 0174). */
function ContextMenu(props: { owner: AssetsView }) {
  const { owner } = props;
  const m = assetMenu.value?.owner === owner ? assetMenu.value : null;
  return <PanelMenu menu={m} label="Assets menu" onClose={() => (assetMenu.value = null)} />;
}

