// The menu bar's live side (ADR 0550): reads the editor's state into a `MenuState` and wires the `MenuActions` to the
// editor's commands; `menuBar.ts` turns them into the menus and `ui/MenuBar.tsx` draws them. Edit's clipboard items use
// the commands' own rules: the node commands' (`whyNotNodeCommand`) or, when an Assets panel has the editor focus (in
// any editor window, ADR 0174), the Assets commands' (ADR 0241), the same ones the keyboard shortcuts and the panels'
// menus apply.
import { isTauri } from "../engine/platform/FileSystem";
import { activeHistory, redo, undo } from "./activeHistory";
import { panelTarget, runAsset, whyNotAsset, type AssetCommandId, type AssetTarget } from "./assetActions";
import { deleteSelected } from "./deleteSelection";
import { copySelection, cutSelection, duplicateSelection, nodeClipboard, pasteClipboard, whyNotNodeCommand } from "./hierarchyActions";
import { createMenuItems } from "./hierarchyMenus";
import { layout, requestAddPanel, showPanel } from "./layout/store";
import { typeOf, type PanelId } from "./layout/model";
import { registeredPanels } from "./layout/registeredPanels";
import { activeLayoutFile, applyDefaultLayout, applySavedLayout, layoutModified, savedLayouts, saveLayout, whyNoSave } from "./layout/savedStore";
import { manageLayoutsOpen, saveLayoutAsOpen } from "./layout/layoutDialogs";
import { scopeLabel, scopesOf } from "./layout/saved";
import { buildMenus, DOCS_URL, type ClipboardReasons, type Menu, type MenuActions, type MenuState } from "./menuBar";
import { logOpen, unseenErrors } from "./messages";
import { createAsset } from "./assetKindHost";
import { canOpenFolders } from "./projectFs";
import { recentProjects } from "./recentProjects";
import { openProject } from "./editorOpening";
import { closeProject, reloadScripts, save } from "./session";
import { openAudioStudioOnProject } from "./studioLaunch";
import { currentProject, docVersion, openScene } from "./state";
import { aboutOpen, exportOpen, openInputDialog, settingsOpen } from "./dialogState";
import { editorFocus } from "./windows/editorFocus";

const RECENT_IN_MENU = 5;

/** What the menu bar's view gives the live menus. */
export interface MenuBarHost {
  /** Open the New Project dialog (a view, handed in by the menu bar). */
  newProject(): void;
}

/**
 * The last-used Assets panel's selection when an Assets panel has the editor focus (`editorFocus`: focus or the last
 * press, in whichever editor window, a detached one included; presses in the menu bar keep it), else null: Edit's
 * clipboard items then act on the files, as Ctrl+C/X/V/D/Delete do there (ADR 0241), and otherwise on the nodes.
 */
const assetTarget = (): AssetTarget | null => (editorFocus.peek()?.closest?.(".asset-browser") ? panelTarget() : null);

const CLIPBOARD = ["cut", "copy", "paste", "duplicate", "delete"] as const satisfies readonly (keyof ClipboardReasons & AssetCommandId)[];

/** Why each of Edit's clipboard items can't act: on the Assets panel's selection with `target`, else on the nodes. */
function clipboardReasons(target: AssetTarget | null): ClipboardReasons {
  const why = (id: (typeof CLIPBOARD)[number]) => (target ? whyNotAsset(id, target) : whyNotNodeCommand(id));
  return { cut: why("cut"), copy: why("copy"), paste: why("paste"), duplicate: why("duplicate"), delete: why("delete") };
}

async function openDocs(): Promise<void> {
  if (isTauri()) {
    try {
      const opener = await import("@tauri-apps/plugin-opener");
      await opener.openUrl(DOCS_URL);
      return;
    } catch (err) {
      console.error(err);
    }
  }
  window.open(DOCS_URL, "_blank", "noopener");
}

async function exit(): Promise<void> {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().close(); // the close guard asks about unsaved changes
}

/** The menu bar's actions: the editor's commands; the clipboard's go where their shortcut would (`assetTarget`). */
function menuActions(host: MenuBarHost): MenuActions {
  const clipboard = (command: AssetCommandId, nodes: () => void) => () => {
    const target = assetTarget();
    if (target) void runAsset(command, target);
    else nodes();
  };
  return {
    newProject: () => host.newProject(),
    openProject: () => void openProject({ kind: "pick-folder" }),
    openRecent: (id) => {
      const entry = recentProjects().list().find((e) => e.id === id);
      if (entry) void openProject({ kind: "recent", entry });
    },
    save: () => void save(),
    newScene: () => void createAsset("scene"),
    reloadScripts: () => void reloadScripts(),
    exportBuild: () => (exportOpen.value = true),
    openInput: () => openInputDialog(),
    showPanel,
    addPanel: () => requestAddPanel(),
    resetLayout: applyDefaultLayout,
    openAudioStudio: () => void openAudioStudioOnProject(),
    applyLayout: (file) => (file === null ? applyDefaultLayout() : void applySavedLayout(file)),
    saveLayout: () => void saveLayout(),
    saveLayoutAs: () => (saveLayoutAsOpen.value = true),
    manageLayouts: () => (manageLayoutsOpen.value = true),
    closeProject: () => void closeProject(),
    exit: () => void exit(),
    undo: () => void undo(),
    redo: () => void redo(),
    cut: clipboard("cut", () => void cutSelection()),
    copy: clipboard("copy", () => void copySelection()),
    paste: clipboard("paste", () => void pasteClipboard(false)),
    duplicate: clipboard("duplicate", () => void duplicateSelection()),
    remove: clipboard("delete", () => void deleteSelected()),
    openSettings: () => (settingsOpen.value = true),
    openDocs: () => void openDocs(),
    openLog: () => {
      logOpen.value = true;
      unseenErrors.value = 0;
    },
    openAbout: () => (aboutOpen.value = true),
  };
}

const actionsOf = new WeakMap<MenuBarHost, MenuActions>();

/** The panel types showing now: the active tab of each group, in docks that aren't collapsed. */
function visiblePanels(): Set<PanelId> {
  const visible = new Set<PanelId>();
  const current = layout.value;
  for (const dock of current.docks) if (!dock.collapsed) for (const g of dock.groups) visible.add(typeOf(current, g.active));
  return visible;
}

/** The editor's state as the menus read it (reads signals, so a view calling this redraws when they change). */
export function liveMenuState(): MenuState {
  docVersion.value; // the undo stack and dirty flag change without a new scene
  recentProjects().version.value;
  nodeClipboard.value;
  const project = currentProject.value;
  const scene = openScene.value;
  const stack = scene?.stack;
  const history = activeHistory.value?.history;
  const folders = canOpenFolders();
  const assets = assetTarget();
  return {
    project: project ? { name: project.name, canSave: project.canSave, hasRoot: project.root != null } : null,
    scene: scene && stack ? { path: scene.path, dirty: stack.dirty } : null,
    history: history ? { undoLabel: history.undoLabel ?? null, redoLabel: history.redoLabel ?? null, canUndo: history.canUndo, canRedo: history.canRedo } : null,
    canOpenFolders: folders,
    isDesktop: isTauri(),
    recent: folders
      ? recentProjects()
          .list()
          .filter((e) => e.path !== project?.root)
          .slice(0, RECENT_IN_MENU)
          .map((e) => ({ id: e.id, name: e.name, path: e.path }))
      : [],
    panels: registeredPanels(),
    visiblePanels: visiblePanels(),
    nodes: clipboardReasons(null),
    assets: assets ? clipboardReasons(assets) : null,
    createItems: scene ? createMenuItems(scene) : [],
    layouts: {
      saved: savedLayouts.value.map((l) => ({ file: l.file, name: l.name, scope: scopeLabel(scopesOf(l)) })),
      active: activeLayoutFile.value !== null && savedLayouts.value.some((l) => l.file === activeLayoutFile.value) ? activeLayoutFile.value : null,
      modified: layoutModified.value,
      saveBlocked: whyNoSave(),
    },
  };
}

/** The menus for the editor's state right now, wired to its commands. */
export function liveMenus(host: MenuBarHost): Menu[] {
  let actions = actionsOf.get(host);
  if (!actions) actionsOf.set(host, (actions = menuActions(host)));
  return buildMenus(liveMenuState(), actions);
}
