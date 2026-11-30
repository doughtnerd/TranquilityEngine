// The Profiler's detail panels (ADR 0348, 0352 §9, 0557): At cursor, Voice, Why it played, Messages and Plugins. Each
// renders the screen's store through `ProfilerDetails.tsx` and opens other screens through the shell.
import { Panel } from "../../../editor/widgets/panel/Panel";
import { resetPluginEffect, usePluginHealth } from "../../components/EffectChainHealth";
import { openMixer } from "../../shell/openMixer";
import { openRoute } from "../../shell/studioServices";
import { PluginHealth } from "./PluginHealth";
import { AtCursor, MessageList, OpenInTake, VoiceDetails, WhyItPlayed } from "./ProfilerDetails";
import { captureTake, selectedDecision, whyRoute } from "./profilerReaders";
import { openInTake, profilerStore } from "./profilerScreen";
import { valueAt } from "./timelineGeometry";

/** "Open in Mixer ›" from a voice or a message: the Mixer with the bus selected (its route's `select`). */
const openBusInMixer = (bus: string): void => openMixer(bus);

export function CursorPanel() {
  const store = profilerStore();
  const data = store.data.value;
  const t = store.cursor.value;
  const l = data?.loudness;
  return (
    <Panel bodyClass="pf-panel-body">
      <AtCursor open={!!data} time={t} readouts={store.readouts.value} loudness={l ? { name: l.name, lufs: valueAt(l.shortTerm, t), target: l.target } : null} />
    </Panel>
  );
}

export function VoicePanel() {
  const store = profilerStore();
  const voice = store.selectedVoice.value;
  const take = captureTake(store);
  return (
    <Panel bodyClass="pf-panel-body">
      <VoiceDetails
        voice={voice}
        decision={selectedDecision(store)}
        bus={voice ? (store.readouts.value.find((r) => r.name === voice.busName) ?? null) : null}
        onOpenBus={openBusInMixer}
        onOpenPlaylist={(path) => openRoute({ screen: "playlists", asset: path })}
        take={take}
        onOpenTake={openInTake}
      />
    </Panel>
  );
}

export function WhyPanel() {
  const store = profilerStore();
  const take = captureTake(store);
  return (
    <Panel bodyClass="pf-panel-body">
      <WhyItPlayed voice={store.selectedVoice.value} decision={selectedDecision(store)} onOpen={(screen, target) => openRoute(whyRoute(screen, target))} />
      {take && (
        <p class="pf-why-take">
          <OpenInTake take={take} onOpen={openInTake} />
        </p>
      )}
    </Panel>
  );
}

export function MessagesPanel() {
  const store = profilerStore();
  const data = store.data.value;
  return (
    <Panel bodyClass="pf-panel-body">
      <MessageList
        open={!!data}
        messages={data?.messages ?? []}
        selected={store.selected.value}
        onPick={(m) => {
          if (m.voice) store.select(m.voice);
          store.seekTo(m.time);
        }}
        onOpenBus={openBusInMixer}
      />
    </Panel>
  );
}

/** ADR 0352 §9: the running plugin effects' health, live from the runtime, with Reset plugin. */
export function PluginsPanel() {
  const rows = usePluginHealth(true);
  return (
    <Panel bodyClass="pf-panel-body">
      <PluginHealth rows={rows} onReset={(type) => void resetPluginEffect(type)} />
    </Panel>
  );
}
