// The Profiler's transport slot in the player bar (ADR 0348, 0408, 0557).
import { TransportButton } from "../../components/PlayerBar";
import { buildSession, takeOnShow } from "../../runtime/buildSession";
import { replayStore } from "../../shell/replay";
import { audioHost } from "../../shell/studioServices";
import { ReplayTransport } from "../take/ReplayTransport";
import { profilerRecorder } from "./profilerScreen";
import { RecordButton, whyNotRecord } from "./RecordButton";

/**
 * While a game build is connected the Profiler is live (ADR 0408): the live label, with Rejoin when the feed ended.
 * Otherwise the open take's replay controls (the Take screen's, ADR 0408: one recording for both screens; inactive
 * while a recording runs) and Record, which records the Studio's own runtime.
 */
export function ProfilerTransport() {
  const session = buildSession.value;
  const recorder = profilerRecorder();
  const r = recorder.state.value;
  const recording = r.kind === "recording" || r.kind === "starting" || r.kind === "saving";
  if (session && takeOnShow.value.kind === "live") {
    const follow = session.follow;
    const build = session.build;
    const k = follow.state.value.kind;
    const on = k === "starting" || k === "following";
    return (
      <span class={`pf-record${on ? " on" : ""}`}>
        {on ? (
          <span class="studio-live on" title={`The Profiler shows ${build.name}'s live capture while it is connected`}>
            Live
          </span>
        ) : (
          <TransportButton icon="profiler" text label="Rejoin" title={`Join ${build.name}'s live capture again`} onClick={() => void follow.start()} />
        )}
      </span>
    );
  }
  const host = audioHost();
  return (
    <>
      <ReplayTransport disabled={recording} />
      <RecordButton recording={r.kind === "recording" || r.kind === "starting"} busy={r.kind === "saving"} blocked={whyNotRecord({ playable: host.playable.value, voices: host.stats.value?.voices ?? 0, replaying: replayStore().playing.value })} onToggle={() => void recorder.toggle()} />
    </>
  );
}
