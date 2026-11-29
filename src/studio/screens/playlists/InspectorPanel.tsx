// The Playlists screen's Inspector and Parameters panels (ADR 0343, 0357 §6, 0517): the open playlist's playback rules,
// output, effects, spatial settings and the selected entry's (a sequence's selection above them), and the test values
// of the parameters it uses.
import { audioProject } from "../../shell/audioProject";
import { docVersion } from "../../../editor/state";
import { Section } from "../../../editor/ui/PanelFields";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { ATTENUATION_SUFFIX } from "../../../engine/audio/attenuation/types";
import { ParameterPanel } from "../../components/ParameterPanel";
import { openRoute } from "../../shell/studioServices";
import { captionTable, createCaptionKey } from "../dialogue/dialogueProject";
import { AutomateMenu } from "./AutomateMenu";
import { playbackOpen, voiceTime } from "./auditionView";
import { captionPlaceholder } from "./captionEdit";
import { automateEffect, automateMenu, editCurves, unlinkIn } from "./entryActions";
import { usedParameters, voiceCards } from "./liveModel";
import { newPlaylistParameter } from "./newParameter";
import { bodyOfEntry, sampleLength, writable } from "./panelReaders";
import { setTestValue } from "./playlistAudition";
import { PlaylistHistoryScope } from "./PlaylistHistoryScope";
import { PlaylistInspector } from "./PlaylistInspector";
import { childPath, effectiveOutput, filePath, whereOf } from "./playlistPaths";
import { allParameters, busNames, busPaths, editContext, editOpen, linkedBy, loadPlaylist, openBody, openDoc, openFile, openLints, openName, openPath, openPlaylist, selectedEntry, target, testValues } from "./playlistsScreen";
import { SequenceInspectorPanel, SequenceParametersPanel } from "./sequence/SequencePanel";

export function InspectorPanel() {
  void docVersion.value;
  const path = openPath.value;
  const body = openBody.value;
  const t = target.value;
  const doc = openDoc.value;
  const project = audioProject.value;
  if (!path || !body || !t || !doc) {
    return (
      <Panel bodyClass="pl-panel-body">
        <EmptyState compact title="Select a playlist to edit it here." body="The open playlist's playback rules, output, effects and spatial settings, and the selected entry's." />
      </Panel>
    );
  }
  const linkedIn = t.indices.length ? [] : (linkedBy.value.get(t.file) ?? []);
  const captions = project ? captionTable(project) : null; // ADR 0357 §6: the Caption field's keys
  const name = openName.value;
  const canEdit = writable() && !doc.readOnly;
  const inspector = (
    <PlaylistInspector
      body={body}
      name={name}
      selected={selectedEntry.value}
      writable={canEdit}
      ctx={editContext.value}
      buses={busNames.value}
      busPath={(b) => busPaths.value.get(b) ?? b}
      output={effectiveOutput(path, loadPlaylist)}
      presets={(project?.files ?? []).filter((f) => f.toLowerCase().endsWith(ATTENUATION_SUFFIX))}
      usedBy={t.indices.length ? [t.file] : linkedIn}
      linkedIn={linkedIn}
      cards={voiceCards(name, body, allParameters.value, testValues.value, voiceTime())}
      parameters={body.type === "sequence" ? undefined : <TestValues />}
      values={testValues.value}
      bodyOf={bodyOfEntry}
      lengthOf={sampleLength()}
      onEdit={(label, edit, drag) => editOpen(label, edit, drag)}
      onEditCurves={editCurves}
      onOpenBus={(bus) => openRoute({ screen: "mixer", select: bus })}
      onOpenPlaylist={(p) => openPlaylist(filePath(p))}
      onOpenEntry={(i) => {
        const next = childPath(path, body, i);
        if (next) openPlaylist(next);
      }}
      onAutomate={automateEffect}
      onAutomateMenu={(effectId, entry, at) => (automateMenu.value = { effectId, entry, at })}
      onUnlinkIn={unlinkIn}
      playbackOpen={playbackOpen.value}
      onPlaybackOpen={(on) => (playbackOpen.value = on)}
      captionKeys={captions?.keys}
      captionTable={captions?.path}
      onCreateCaptionKey={(key) => project && createCaptionKey(project, key, captionPlaceholder(key))}
    />
  );
  return (
    <Panel bodyClass="pl-panel-body">
      <PlaylistHistoryScope doc={openDoc.value}>
      <div class="pl-doc" data-asset-document={doc.path} tabIndex={-1}>
        {body.type === "sequence" ? (
          <SequenceInspectorPanel body={body} writable={canEdit} lints={openLints.value} where={whereOf(t.indices)} title={name} onEdit={(label, edit) => editOpen(label, edit)}>
            {inspector}
            <Section title="Parameters" open={allParameters.value.length > 0}>
              <TestValues />
            </Section>
          </SequenceInspectorPanel>
        ) : (
          inspector
        )}
      </div>
      <AutomateMenu />
      </PlaylistHistoryScope>
    </Panel>
  );
}

/** The test values of the parameters the open playlist uses (all of them when it uses none), inside the panel's gutter (I3). */
function TestValues() {
  // A sequence lists only the parameters it uses, with use chips and Held (spec §4.2.9).
  const body = openBody.value;
  if (body?.type === "sequence" && body.sequence) return <div class="pl-test-values"><SequenceParametersPanel body={body} writable={writable()} /></div>;
  const used = body ? usedParameters(body, loadPlaylist) : new Set<string>();
  const shown = allParameters.value.filter((p) => used.has(p.name));
  return (
    <div class="pl-test-values">
      <ParameterPanel parameters={shown.length ? shown : allParameters.value} values={testValues.value} empty="No game parameters yet." onValue={(name, v) => setTestValue(name, v)} onNewParameter={writable() ? () => void newPlaylistParameter() : undefined} />
    </div>
  );
}

export function ParametersPanel() {
  void openFile.value;
  return (
    <Panel bodyClass="pl-panel-body">
      <PlaylistHistoryScope doc={openDoc.value}>
      <TestValues />
      </PlaylistHistoryScope>
    </Panel>
  );
}
