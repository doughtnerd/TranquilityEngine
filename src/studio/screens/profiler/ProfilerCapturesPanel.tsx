// The Profiler's Captures panel (ADR 0348, 0557): the project's capture files by folder, with the file actions of
// `runFileActions.ts` and the durations of `runFileDurations.ts`.
import { currentProject, docVersion } from "../../../editor/state";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { CaptureList } from "./CaptureList";
import { isCaptureFile, runMoveFolders, runTreeFolders } from "./captureTree";
import { captureFileKind, captureFolder, openCapture, profilerStore } from "./profilerScreen";
import { deleteFile, deleteFolder, duplicateFile, importInto, moveItems, newRunFolder, renameFile, renameFolder } from "./runFileActions";
import { durationsVersion, fileDuration } from "./runFileDurations";

export function CapturesPanel() {
  void docVersion.value; // the project's file list grows and shrinks with it
  void durationsVersion.value; // a capture's duration arrived
  const project = currentProject.value;
  const files = project?.files ?? [];
  const folders = project?.folders ?? [];
  const state = profilerStore().state.value;
  const openPath = state.kind === "open" || state.kind === "opening" || state.kind === "failed" ? state.path : null;
  const k = captureFileKind;
  return (
    <Panel bodyClass="pf-panel-body">
      <CaptureList
        files={files}
        // A new project's scenes/, scripts/ and the sample and playlist folders aren't capture folders (UI pass T5).
        folders={runTreeFolders(folders, files, isCaptureFile, [])}
        moveFolders={runMoveFolders(folders, files, isCaptureFile, [])}
        rootName={project?.name}
        openPath={openPath}
        writable={!!project?.canSave && !!project.fileSystem}
        duration={(p) => fileDuration(project, p)}
        onFolder={(f) => (captureFolder.value = f)}
        onOpen={openCapture}
        onImport={(chosen, folder) => void importInto(k, chosen, folder)}
        onNewFolder={newRunFolder}
        onRename={(path, name) => void renameFile(k, path, name)}
        onRenameFolder={(folder, name) => void renameFolder(k, folder, name)}
        onMove={(items, folder) => void moveItems(k, items, folder)}
        onDuplicate={(path) => void duplicateFile(k, path)}
        onDelete={(path) => void deleteFile(k, path)}
        onDeleteFolder={(folder) => void deleteFolder(k, folder)}
      />
    </Panel>
  );
}
