// The Playlists screen's Playlist panel (ADR 0343, 0360 §9, 0517, 0562): the open playlist's editor with its Add and
// Delete dialogs, the Generator editor when a generator is open, or the "nothing open" card. While it shows, the screen
// follows the route and owns the Space key and the player bar (`screenShown.ts`). What the editor reads beside the
// playlist is `panelReaders.ts`'s, the Add dialog's list and picks `openAdd.ts`'s.
import { useEffect } from "preact/hooks";
import { audioProject } from "../../shell/audioProject";
import { docVersion } from "../../../editor/state";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { isPlaylistPath } from "../../../engine/audio/playlist/format";
import { openRoute } from "../../shell/studioServices";
import { timeFormat } from "../samples/samplesState";
import { AddDialog } from "./AddDialog";
import { AutomateMenu } from "./AutomateMenu";
import { addSample, editCurves, editWeightCurve, removeAt } from "./entryActions";
import { GeneratorPanel } from "./generator/GeneratorPanel";
import { generatorTarget } from "./generator/generatorScreen";
import { addPicked, openAddItems, openAddTitle } from "./openAdd";
import { bodyOfEntry, clipSourceOf, factsOfEntry, openEntryLevels, sampleLength, writable } from "./panelReaders";
import { auditioning, setTestValue } from "./playlistAudition";
import { DeleteDialog } from "./PlaylistDialogs";
import { PlaylistEditor } from "./PlaylistEditor";
import { confirmDelete, deleting, makeShared, renamePlaylistFile, unlink } from "./playlistFiles";
import { PlaylistHistoryScope } from "./PlaylistHistoryScope";
import { PlaylistNothingOpen } from "./PlaylistNothingOpen";
import { childPath, playlistTitle, whereOf } from "./playlistPaths";
import { adding, editContext, editOpen, lastChange, openBody, openCrumbs, openDoc, openLinkedIn, openLints, openName, openPath, openPlaylist, renamingOpen, selectedEntry, target, testValues } from "./playlistsScreen";
import { showPlaylistsScreen } from "./screenShown";

export function EditorPanel() {
  useEffect(showPlaylistsScreen, []);
  void docVersion.value;
  const path = openPath.value;
  const body = openBody.value;
  const t = target.value;
  const doc = openDoc.value;
  // ADR 0360 §9: a generator (a `*.generator.json`, or the one a Clip plays) opens the Generator editor here.
  if (generatorTarget.value) {
    return (
      <Panel bodyClass="pl-panel-body">
        <GeneratorPanel />
      </Panel>
    );
  }
  if (!path || !t || !body || !doc) {
    return (
      <Panel bodyClass="pl-panel-body">
        <PlaylistNothingOpen />
      </Panel>
    );
  }
  const files = audioProject.value?.files ?? [];
  const linkedIn = openLinkedIn.value.map(playlistTitle);
  const change = lastChange.value;
  return (
    <Panel bodyClass="pl-panel-body">
      <PlaylistHistoryScope doc={doc}>
      <div class="pl-doc" data-asset-document={doc.path} tabIndex={-1}>
        <PlaylistEditor
          body={body}
          crumbs={openCrumbs.value}
          title={openName.value}
          renamable={t.indices.length === 0}
          renaming={renamingOpen.value}
          onRenaming={(on) => (renamingOpen.value = on)}
          linkedIn={linkedIn}
          usedIn={linkedIn}
          writable={writable() && !doc.readOnly}
          ctx={editContext.value}
          lints={openLints.value}
          where={whereOf(t.indices)}
          selected={selectedEntry.value}
          values={testValues.value}
          playlists={files.filter((f) => isPlaylistPath(f) && f !== t.file)}
          facts={factsOfEntry}
          bodyOf={bodyOfEntry}
          lengthOf={sampleLength()}
          levels={openEntryLevels(body)}
          fired={change && auditioning.value ? change.rule : null}
          clipSource={clipSourceOf(body)}
          timeFormat={timeFormat.value}
          onTimeFormat={(f) => (timeFormat.value = f)}
          embedded={t.indices.length > 0}
          onMakeSharedOpen={() => void makeShared(t.file, t.indices.slice(0, -1), t.indices[t.indices.length - 1]!)}
          onEdit={(label, edit, drag) => editOpen(label, edit, drag)}
          onSelect={(i) => (selectedEntry.value = i)}
          onOpen={(i) => {
            const next = childPath(path, body, i);
            if (next) openPlaylist(next);
          }}
          onRemove={removeAt}
          onMakeShared={(i) => void makeShared(t.file, t.indices, i)}
          onUnlink={(i) => unlink(t.file, t.indices, i)}
          onEditCurves={editCurves}
          onEditWeightCurve={editWeightCurve}
          onCrumb={openPlaylist}
          onRename={(name) => void renamePlaylistFile(t.file, name)}
          onAdd={() => (adding.value = true)}
          onDropSample={addSample}
          onTestValue={(name, v) => setTestValue(name, v)}
          onOpenSamples={(sample) => openRoute({ screen: "samples", asset: sample })}
        />
      </div>
      {adding.value && (
        <AddDialog
          items={openAddItems()}
          single={body.type === "clip"}
          title={openAddTitle()}
          onClose={() => (adding.value = false)}
          onAdd={(paths, mode) => {
            adding.value = false;
            addPicked(paths, mode);
          }}
        />
      )}
      {deleting.value && <DeleteDialog plan={deleting.value} onCancel={() => (deleting.value = null)} onConfirm={(c, l) => void confirmDelete(deleting.value!, c, l)} />}
      <AutomateMenu />
      </PlaylistHistoryScope>
    </Panel>
  );
}
