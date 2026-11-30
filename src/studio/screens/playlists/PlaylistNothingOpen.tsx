// The Playlist panel with nothing open (ADR 0343, 0562): the spec's card (New playlist / New sequence / New folder), and
// the no-samples line. It reads the project's files itself (they change in place; `docVersion` announces it).
import { audioProject } from "../../shell/audioProject";
import { docVersion } from "../../../editor/state";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { isSamplePath } from "../../../engine/audio/audioFiles";
import { isPlaylistPath } from "../../../engine/audio/playlist/format";
import { Icon } from "../../components/Icon";
import { openRoute } from "../../shell/studioServices";
import { writable } from "./panelReaders";
import { newPlaylist, newPlaylistFolder, newSequence } from "./playlistFiles";
import { renameFolderRow } from "./PlaylistTreeView";

export function PlaylistNothingOpen() {
  void docVersion.value;
  const files = audioProject.value?.files ?? [];
  const none = !files.some(isPlaylistPath);
  const w = writable();
  return (
    <EmptyState
      title={none ? "No playlists yet" : "No playlist open"}
      icon={<Icon name="playlists" size={28} />}
      body={
        <>
          <p>{none ? "A playlist decides which sample plays: pick at random, step through in order, layer, blend by a game parameter, or switch by a label. For a timeline of samples and playlists, make a sequence." : "Pick a playlist in the Playlists panel, or make one."}</p>
          {!files.some(isSamplePath) && (
            <p>
              This project has no samples yet. <button type="button" class="pl-link" onClick={() => openRoute({ screen: "samples" })}>Import some in Samples</button> first, or make an empty playlist now and fill it later.
            </p>
          )}
        </>
      }
      action={{ label: "New playlist", disabled: !w, run: () => void newPlaylist("", false) }}
    >
      <button type="button" class="pl-small" disabled={!w} onClick={() => void newSequence("")}>New sequence</button>
      <button type="button" class="pl-small" disabled={!w} onClick={() => void newPlaylistFolder("").then((path) => path && renameFolderRow(path))}>New folder</button>
    </EmptyState>
  );
}
