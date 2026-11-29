// The open take's player-bar parts (ADR 0348, 0408): the replay transport (also the Profiler's: one recording for both
// screens) and the scrub row. Views over the Studio's replay; the actions are `takeActions.ts`'s.
import { timecode } from "../../../engine/core/timeText";
import { TransportButton } from "../../components/PlayerBar";
import { replayStore } from "../../shell/replay";
import { goToStart, toggleLoop } from "./takeActions";

/**
 * The open take's replay controls: go to start, replay or pause, loop, restart instances. The Take screen's transport,
 * and the Profiler's (ADR 0408: one recording for both screens), where a running recording makes them inactive.
 */
export function ReplayTransport(props: { readonly disabled?: boolean }) {
  const open = replayStore().open.value;
  if (!open) return null;
  const r = open.replay;
  const playing = r.playing.value;
  const loop = r.loop.value;
  const off = !!props.disabled;
  return (
    <>
      <TransportButton icon="skipBack" label="Go to start" title="Go to start (Home)" disabled={off} onClick={goToStart} />
      <TransportButton icon={playing ? "pause" : "play"} label={playing ? "Pause" : "Replay"} title={off ? "Inactive while a recording runs" : playing ? "Pause (Space)" : "Replay the take against your current audio (Space)"} primary pressed={playing} disabled={off} onClick={() => r.toggle()} />
      <TransportButton icon="loop" label="Loop" pressed={!!loop} title={loop ? `Looping ${timecode(loop.from)}–${timecode(loop.to)}: click to stop` : "Loop the selected region, or the whole take"} disabled={off} onClick={toggleLoop} />
      <TransportButton icon="redo" label="Restart instances" title="Changed during Play: restart the playing copies with the new version" disabled={off || !playing} onClick={() => r.restartInstances()} />
    </>
  );
}

/** The player bar's scrub row: the playhead, a slider over the take and its length. */
export function TakeScrub() {
  const open = replayStore().open.value;
  if (!open) return null;
  const t = open.replay.time.value;
  return (
    <>
      <span>{timecode(t)}</span>
      <input type="range" aria-label="Take position" aria-valuetext={`${timecode(t)} of ${timecode(open.take.duration)}`} min={0} max={Math.max(0.001, open.take.duration)} step={0.01} value={t} style={{ flex: 1 }} onInput={(e) => open.replay.seek(Number((e.currentTarget as HTMLInputElement).value))} />
      <span>{timecode(open.take.duration)}</span>
    </>
  );
}
