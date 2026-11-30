// The Spatial screen's left panels (ADR 0347, 0557): Scenes (the test scenes by folder, with the New from game scene and
// New from take dialogs) and Outline (the open scene's objects by kind). Views over `spatialScreen.ts` and its actions.
import { currentProject, docVersion, status } from "../../../editor/state";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { Icon } from "../../components/Icon";
import { takeFiles } from "../take/takeFiles";
import { gameScenePaths } from "./newScene";
import { OutlinePanel } from "./OutlinePanel";
import { findObject, renameObject, setHidden, setLocked, whyNotDelete } from "./sceneEdits";
import { applyFolderChanges, deleteScenes, duplicateScene, newFromGameScene, newFromTake, newScene, openScene, openTake, renameScene } from "./sceneFiles";
import { ScenesPanel } from "./ScenesPanel";
import { GameSceneDialog, TakeDialog } from "./SpatialDialogs";
import { deleteSelected, editScene, extraFolders, hover, newDialog, openDoc, openPath, readOnly, scene, sceneEntries, selected } from "./spatialScreen";

export function ScenesListPanel() {
  void docVersion.value;
  const files = currentProject.value?.files ?? [];
  return (
    <Panel bodyClass="sp-panel-body">
      <ScenesPanel
        entries={sceneEntries.value}
        openPath={openPath.value}
        writable={!!currentProject.value?.canSave}
        hasOpen={!!scene.value}
        extra={extraFolders.value}
        setExtra={(f) => (extraFolders.value = f)}
        actions={{
          open: openScene,
          newScene,
          rename: (path, name) => void renameScene(path, name),
          duplicate: (path) => void duplicateScene(path),
          remove: (paths) => void deleteScenes(paths),
          setFolders: applyFolderChanges,
          refuse: (label, why) => (status.value = { kind: "info", text: `Can't ${label.toLowerCase()}: ${why}.` }),
        }}
      />
      {newDialog.value?.kind === "game" && (
        <GameSceneDialog scenes={gameScenePaths(files)} onCancel={() => (newDialog.value = null)} onPick={(p) => newFromGameScene(p, newDialog.peek()?.folder ?? "")} />
      )}
      {newDialog.value?.kind === "take" && (
        <TakeDialog
          takes={takeFiles(files)}
          open={async (p) => {
            const t = await openTake(p);
            const folder = newDialog.peek()?.folder ?? "";
            return { duration: t.duration, at: (time) => t.at(time, folder) };
          }}
          onCreate={newFromTake}
          onCancel={() => (newDialog.value = null)}
        />
      )}
    </Panel>
  );
}

export function OutlineListPanel() {
  void docVersion.value;
  const s = scene.value;
  if (!s) return <Panel bodyClass="sp-panel-body"><EmptyState compact icon={<Icon name="spatial" size={28} />} title="No scene open" body="The open scene's objects, by kind." /></Panel>;
  return (
    <Panel bodyClass="sp-panel-body">
      <div class="sp-doc" data-asset-document={openDoc.value?.path} tabIndex={-1}>
        <OutlinePanel
          scene={s}
          selected={selected.value}
          readOnly={readOnly.value}
          onSelect={(id) => (selected.value = id)}
          onHidden={(id, h) => editScene(h ? "Hide" : "Show", (x) => setHidden(x, id, h))}
          onLocked={(id, l) => editScene(l ? "Lock" : "Unlock", (x) => setLocked(x, id, l))}
          onHover={(id) => (hover.value = id)}
          onRename={(id, name) => {
            const o = findObject(s, id);
            if (o) editScene(`Rename ${o.obj.name}`, (x) => renameObject(x, id, name));
          }}
          onDelete={(id) => void deleteSelected(id)}
          whyNotDelete={(id) => whyNotDelete(s, id)}
        />
      </div>
    </Panel>
  );
}
