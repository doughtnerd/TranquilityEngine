// The Playlists screen's left column (ADR 0343, 0517): the Playlists tree and the Library, over the screen's state.
import { audioProject } from "../../shell/audioProject";
import { docVersion } from "../../../editor/state";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { isSamplePath } from "../../../engine/audio/audioFiles";
import { isPlaylistPath } from "../../../engine/audio/playlist/format";
import { contentFolders } from "../../components/projectFolders";
import { openRoute } from "../../shell/studioServices";
import { addSample, addSampleTo } from "./entryActions";
import { GeneratorLibraryPanel } from "./generator/GeneratorPanel";
import { LibraryList } from "./LibraryList";
import { preview, previewing } from "./libraryPreview";
import { sampleFacts, writable } from "./panelReaders";
import { FolderDeleteDialog } from "./PlaylistDialogs";
import { deleteFolderKeepingContents, deletingFolder, newPlaylistFromSamples } from "./playlistFiles";
import { PlaylistHistoryScope } from "./PlaylistHistoryScope";
import { loadPlaylist, openBody, openDoc, openName } from "./playlistsScreen";
import { playlistTree } from "./playlistTree";
import { PlaylistTreeView } from "./PlaylistTreeView";
import { projectPeaks } from "./sequence/sequenceSources";
import { openKey, treeActions } from "./treeActions";

/** A playlist that holds entries (not a Clip or a Sequence): what New playlist nests into and the Library adds to. */
const holdsEntries = (type: string | undefined): boolean => !!type && type !== "clip" && type !== "sequence";

export function TreePanel() {
  void docVersion.value;
  const project = audioProject.value;
  const files = project?.files ?? [];
  // A new project's scenes/ and scripts/ aren't playlist folders (T5).
  const folders = contentFolders(project?.folders ?? [], files, isPlaylistPath);
  const nodes = playlistTree(files, folders, loadPlaylist);
  const nestInto = holdsEntries(openBody.value?.type) ? openName.value : null;
  return (
    <Panel bodyClass="pl-panel-body">
      <PlaylistHistoryScope doc={openDoc.value}>
      <PlaylistTreeView nodes={nodes} folders={folders} openKey={openKey()} writable={writable()} hasSamples={files.some(isSamplePath)} nestInto={nestInto} actions={treeActions} />
      {deletingFolder.value && <FolderDeleteDialog folder={deletingFolder.value} onCancel={() => (deletingFolder.value = null)} onConfirm={() => void deleteFolderKeepingContents(deletingFolder.value!.path)} />}
      </PlaylistHistoryScope>
    </Panel>
  );
}

export function LibraryPanel() {
  void docVersion.value;
  const files = audioProject.value?.files ?? [];
  const facts = sampleFacts();
  const body = openBody.value;
  const addTo = body && body.type !== "sequence" ? openName.value : null;
  return (
    <Panel bodyClass="pl-panel-body">
      <PlaylistHistoryScope doc={openDoc.value}>
      <LibraryList files={files} addTo={addTo} previewing={previewing.value?.path ?? null} onPreview={preview} onAdd={addSample} onOpenSamples={(sample) => openRoute({ screen: "samples", ...(sample ? { asset: sample } : {}) })}
        onCreatePlaylist={(paths) => void newPlaylistFromSamples(paths)} writable={writable()} extra={(query) => <GeneratorLibraryPanel query={query} />}
        playlists={files.filter((f) => isPlaylistPath(f) && holdsEntries(loadPlaylist(f)?.type))}
        onAddTo={(playlist, sample) => addSampleTo(playlist, sample)}
        factsOf={(path) => { const f = facts(path); return { peaks: projectPeaks(path), length: f?.length ?? null, loops: (f?.loops.length ?? 0) > 0 }; }} />
      </PlaylistHistoryScope>
    </Panel>
  );
}
