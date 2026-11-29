// The Playlists screen's Playlist panel (ADR 0343, 0360 §9, 0517): the open playlist's editor with its Add and Delete
// dialogs, the Generator editor when a generator is open, or the "nothing open" card. While it shows, the screen
// follows the route and owns the Space key and the player bar (`screenShown.ts`).
import { useEffect } from "preact/hooks";
import { audioProject } from "../../shell/audioProject";
import { docVersion } from "../../../editor/state";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { isSamplePath } from "../../../engine/audio/audioFiles";
import { isGeneratorPath } from "../../../engine/audio/generators/format";
import { isPlaylistPath } from "../../../engine/audio/playlist/format";
import { Icon } from "../../components/Icon";
import { openRoute } from "../../shell/studioServices";
import { timeFormat } from "../samples/samplesState";
import { AddDialog } from "./AddDialog";
import { addItems, addLabel, entriesFor } from "./addDialogModel";
import { AutomateMenu } from "./AutomateMenu";
import { shownNow, voiceTime } from "./auditionView";
import { liveWeights } from "./blendViewModel";
import { addSample, editCurves, editWeightCurve, removeAt } from "./entryActions";
import { GeneratorPanel } from "./generator/GeneratorPanel";
import { addGeneratorToOpen, generatorTarget, loadGenerator } from "./generator/generatorScreen";
import { entryLevels } from "./liveModel";
import { bodyOfEntry, factsOfEntry, sampleFacts, sampleLength, writable } from "./panelReaders";
import { auditioning, setTestValue } from "./playlistAudition";
import { DeleteDialog } from "./PlaylistDialogs";
import { addEntries } from "./playlistEdits";
import { PlaylistEditor } from "./PlaylistEditor";
import { confirmDelete, deleting, makeShared, newPlaylist, newPlaylistFolder, newSequence, renamePlaylistFile, unlink } from "./playlistFiles";
import { PlaylistHistoryScope } from "./PlaylistHistoryScope";
import { childPath, playlistTitle, whereOf } from "./playlistPaths";
import { adding, editContext, editOpen, lastChange, linkedBy, loadPlaylist, openBody, openCrumbs, openDoc, openLints, openName, openPath, openPlaylist, renamingOpen, selectedEntry, target, testValues } from "./playlistsScreen";
import { renameFolderRow } from "./PlaylistTreeView";
import { projectPeaks } from "./sequence/sequenceSources";
import { showPlaylistsScreen } from "./screenShown";

/** The centre with nothing open: the spec's card (New playlist / New sequence / New folder), and the no-samples line. */
function NothingOpen() {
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

export function EditorPanel() {
  useEffect(showPlaylistsScreen, []);
  void docVersion.value;
  const path = openPath.value;
  const body = openBody.value;
  const t = target.value;
  const doc = openDoc.value;
  const ctx = editContext.value;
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
        <NothingOpen />
      </Panel>
    );
  }
  const crumbs = openCrumbs.value;
  const files = audioProject.value?.files ?? [];
  const title = openName.value;
  const linkedIn = t.indices.length ? [] : (linkedBy.value.get(t.file) ?? []);
  const levels = body.type === "blend" ? liveWeights(body, ctx.parameters, testValues.value, voiceTime() ?? 0) : entryLevels(body, shownNow(), loadPlaylist);
  const change = lastChange.value;
  const clipSample = body.type === "clip" && body.entries[0]?.kind === "sample" ? body.entries[0].sample : null;
  const facts = clipSample ? sampleFacts()(clipSample) : null;
  const items = () => addItems(files, t.file, body.type, loadPlaylist, loadGenerator);
  return (
    <Panel bodyClass="pl-panel-body">
      <PlaylistHistoryScope doc={openDoc.value}>
      <div class="pl-doc" data-asset-document={doc.path} tabIndex={-1}>
        <PlaylistEditor
          body={body}
          crumbs={crumbs}
          title={title}
          renamable={t.indices.length === 0}
          renaming={renamingOpen.value}
          onRenaming={(on) => (renamingOpen.value = on)}
          linkedIn={linkedIn.map(playlistTitle)}
          usedIn={linkedIn.map(playlistTitle)}
          writable={writable() && !doc.readOnly}
          ctx={ctx}
          lints={openLints.value}
          where={whereOf(t.indices)}
          selected={selectedEntry.value}
          values={testValues.value}
          playlists={files.filter((f) => isPlaylistPath(f) && f !== t.file)}
          facts={factsOfEntry}
          bodyOf={bodyOfEntry}
          lengthOf={sampleLength()}
          levels={levels}
          fired={change && auditioning.value ? change.rule : null}
          clipSource={clipSample ? { peaks: projectPeaks(clipSample), start: facts?.start ?? 0, length: facts?.length ?? null, loops: facts?.loops ?? [] } : null}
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
          items={items()}
          single={body.type === "clip"}
          title={body.type === "clip" ? (body.entries.length ? "Replace sample…" : "Choose sample…") : `Add to ${title}`}
          onClose={() => (adding.value = false)}
          onAdd={(paths, mode) => {
            adding.value = false;
            // ADR 0360: a Clip plays a picked generator as its source.
            if (body.type === "clip" && paths[0] && isGeneratorPath(paths[0])) return void addGeneratorToOpen(paths[0], body.entries.length ? "Replace with generator" : "Choose generator");
            const entries = entriesFor(paths, items(), mode, loadPlaylist);
            editOpen(body.type === "clip" ? (body.entries.length ? "Replace sample" : "Choose sample") : addLabel(entries.length), (b) => addEntries(b, entries, editContext.peek()));
          }}
        />
      )}
      {deleting.value && <DeleteDialog plan={deleting.value} onCancel={() => (deleting.value = null)} onConfirm={(c, l) => void confirmDelete(deleting.value!, c, l)} />}
      <AutomateMenu />
      </PlaylistHistoryScope>
    </Panel>
  );
}
