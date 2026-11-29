// The Playlists screen's live panels (ADR 0343, 0362 §1, 0517): Plays now (the voices playing, or what the next trigger
// plays) and Voices (the audition's voice log with its scrub cursor), frozen while paused.
import { docVersion } from "../../../editor/state";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { audioHost } from "../../shell/studioServices";
import { playbackOpen, shownLog, shownNow, shownTime } from "./auditionView";
import { pathTo, previewCards } from "./liveModel";
import { changeText } from "./ModeToolbar";
import { sampleLength } from "./panelReaders";
import { auditioning, clearLog } from "./playlistAudition";
import { PlaylistHistoryScope } from "./PlaylistHistoryScope";
import { allParameters, frozen, lastChange, loadPlaylist, logCursor, openBody, openDoc, openName, testValues } from "./playlistsScreen";
import { PlaysNowView, VoicesLogView } from "./VoicesView";

export function PlaysNowPanel() {
  void docVersion.value;
  const state = audioHost().state.value;
  const body = openBody.value;
  const name = openName.value;
  const change = lastChange.value;
  const nowVoices = shownNow().map((v) => ({ ...v, path: body ? pathTo(name, body, v.clip, loadPlaylist) : [] }));
  return (
    <Panel bodyClass="pl-panel-body">
      <PlaylistHistoryScope doc={openDoc.value}>
      <PlaysNowView
        now={nowVoices}
        preview={body ? previewCards(name, body, allParameters.value, testValues.value, loadPlaylist) : []}
        empty={!body ? "Make a playlist, then press Trigger" : body.type !== "sequence" && body.entries.length === 0 ? "Add entries, then press Trigger" : undefined}
        transition={change && auditioning.value ? { playlist: change.playlist, from: change.from, to: change.to, how: changeText(change.change) } : null}
        paused={!!frozen.value}
        blocked={state.kind === "failed" ? state.reason : state.kind === "idle" ? "The audio runtime isn't running." : undefined}
      />
      </PlaylistHistoryScope>
    </Panel>
  );
}

export function VoicesLogPanel() {
  void docVersion.value;
  const body = openBody.value;
  const name = openName.value;
  return (
    <Panel bodyClass="pl-panel-body">
      <PlaylistHistoryScope doc={openDoc.value}>
      <VoicesLogView
        log={shownLog()}
        cursor={logCursor.value}
        time={shownTime()}
        lengthOf={sampleLength()}
        pathOf={(clip) => (body ? pathTo(name, body, clip, loadPlaylist) : [])}
        onClear={clearLog}
        onSeek={(t) => (logCursor.value = t)}
        onRule={() => (playbackOpen.value = true) /* Rule ›: Playback opens in the Inspector, where the refusing rule is */}
      />
      </PlaylistHistoryScope>
    </Panel>
  );
}
