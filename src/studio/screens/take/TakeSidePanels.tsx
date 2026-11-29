// The Take screen's left dock (ADR 0348, 0408, 0530): Takes (record from a connected build above the takes tree) and
// Playlists in this take. Views: they render the screen's store and call its actions.
import { currentProject, docVersion } from "../../../editor/state";
import { whyNotImportable } from "../../../editor/assetImportFiles";
import { isTakesFolder } from "../../../editor/projects";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { buildSession } from "../../runtime/buildSession";
import { changeTakesFolder } from "../../shell/liveConnect";
import { runMoveFolders, runTreeFolders } from "../profiler/captureTree";
import { deleteFile, deleteFolder, duplicateFile, importInto, moveItems, newRunFolder, renameFile, renameFolder } from "../profiler/runFileActions";
import { durationsVersion, fileDuration } from "../profiler/runFileDurations";
import { BuildTakeControls } from "./BuildTakeControls";
import { asksWhereToSaveTakes } from "./buildTakes";
import { PlaylistsInTake } from "./PlaylistsInTake";
import { isTakePath } from "./takeFiles";
import { TakeList } from "./TakeList";
import { playlistRows } from "./takeReaders";
import { openSource, openTake, takeFileKind, takeScreen } from "./takeScreen";

/** Where a browser with no project saves a take (ADR 0408): each one where the user says. */
const ASK_WHERE = "a file you choose on Save";

/** Record from a build, above the Takes list: offered only while a build is connected (or to show why its take failed). */
function BuildTakeSection() {
  const session = buildSession.value;
  const rec = session?.recorder ?? null;
  // While the build is connected; after it left, only to show why its take failed (until dismissed).
  if (!session || !rec || (session.show.value.kind !== "live" && rec.state.value.kind !== "failed")) return null;
  const project = currentProject.value;
  const takesOnly = isTakesFolder(project);
  const asks = asksWhereToSaveTakes();
  return (
    <BuildTakeControls
      build={rec.build.name}
      state={rec.state.value}
      whyNotSave={asks ? null : whyNotImportable(project)}
      into={asks ? ASK_WHERE : takesOnly && project?.root ? project.root : undefined}
      onChangeFolder={takesOnly && !asks && project?.fileSystem ? () => void changeTakesFolder(project.fileSystem!) : undefined}
      onStart={() => void session.start()}
      onMark={(text) => void session.mark(text)}
      onStop={() => void session.stop()}
      onSave={() => void rec.save()}
      onDismiss={() => rec.dismiss()}
    />
  );
}

export function TakesPanel() {
  void docVersion.value; // the project's file list grows and shrinks with it
  void durationsVersion.value; // a take's duration arrived
  const project = currentProject.value;
  const files = project?.files ?? [];
  const folders = project?.folders ?? [];
  const k = takeFileKind;
  return (
    <Panel bodyClass="tk-panel-body">
      <BuildTakeSection />
      <TakeList
        files={files}
        // A new project's scenes/, scripts/ and the sample and playlist folders aren't take folders (UI pass T5).
        folders={runTreeFolders(folders, files, isTakePath, [])}
        moveFolders={runMoveFolders(folders, files, isTakePath, [])}
        rootName={project?.name}
        openPath={takeScreen().shownPath()}
        writable={!!project?.canSave && !!project.fileSystem}
        duration={(p) => fileDuration(project, p)}
        onFolder={(f) => (takeScreen().folder.value = f)}
        onOpen={openTake}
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

export function PlaylistsPanel() {
  return (
    <Panel bodyClass="tk-panel-body">
      <PlaylistsInTake rows={playlistRows(takeScreen().timeline.value)} onOpen={openSource} />
    </Panel>
  );
}
