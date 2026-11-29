// The Take screen's Mixer strip (ADR 0348, 0530): while the open take's replay plays, the runtime's levels; paused (or
// with no runtime), each bus's level as the take recorded it at the playhead, read from the take's profile
// (`recordedBus`), so a scrub moves the meters. A view: the rows are `takeInspectorModel.ts`'s.
import { useEffect, useState } from "preact/hooks";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { replayStore } from "../../shell/replay";
import { openMixer } from "../../shell/openMixer";
import { audioHost } from "../../shell/studioServices";
import { openMixDocument } from "../mixer/mixerDocument";
import { recordedBus } from "../mixer/recordedBus";
import { MixerStrip } from "./TakeInspector";
import { effectsLine, mixerStripRows, stripSources, type LiveBus } from "./takeInspectorModel";

/** The runtime's bus readings at 10 Hz while the panel shows and the runtime is up. */
function useLiveBuses(running: boolean): readonly LiveBus[] {
  const host = audioHost();
  const [buses, setBuses] = useState<readonly LiveBus[]>([]);
  useEffect(() => {
    if (!running) return;
    const read = () => {
      const a = host.audio;
      setBuses(
        a.buses
          .map((name) => a.bus(name))
          .filter((b) => b.exists)
          .map((b) => ({ name: b.name, authored: b.authoredVolume, gains: { runtime: b.volume, duck: b.duckGain, peak: b.peak } })),
      );
    };
    read();
    const timer = setInterval(read, 100);
    return () => clearInterval(timer);
  }, [running]);
  return running ? buses : [];
}

export function MixerPanel() {
  const running = audioHost().playable.value;
  const live = useLiveBuses(running);
  const replay = replayStore();
  const open = replay.open.value;
  const atPlayhead = !!open && (!replay.playing.value || !running);
  const mix = openMixDocument()?.value.value;
  const rows = mixerStripRows(stripSources(running, live, mix?.buses ?? [], atPlayhead, recordedBus), atPlayhead);
  const fx = (name: string) => effectsLine(mix?.buses.find((x) => x.name === name)?.effects ?? []);
  return (
    <Panel bodyClass="tk-panel-body">
      <MixerStrip
        running={running}
        at={rows.some((r) => r.recorded) ? replay.time.value : null}
        strips={rows.map((r) => ({ ...r, fx: fx(r.name) }))}
        onOpenMixer={() => openMixer()}
      />
    </Panel>
  );
}
