// The Spatial screen's Scene panel and Voices panel (ADR 0347, 0557): the Scene view over its host (`spatialHost.ts`),
// with the attenuation choice dialog, or a way to make a scene; and the playing scene's voices. Showing the Scene panel
// starts what the screen does while it shows (`spatialShown.tsx`).
import { useEffect } from "preact/hooks";
import { currentProject, docVersion } from "../../../editor/state";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { Icon } from "../../components/Icon";
import { whyNotPlayable } from "../../runtime/studioAudioHost";
import { audioHost } from "../../shell/studioServices";
import { newScene } from "./sceneFiles";
import { SceneView } from "./SceneView";
import { chooseAttenuation, occlusionOnFor } from "./soundActions";
import { AttenuationChoiceDialog } from "./SpatialDialogs";
import { mute, playScene, silenced, solo } from "./spatialAudition";
import { sceneHost } from "./spatialHost";
import { attenuationChoice, audition, baseImport, motion, playing, scene, selected, voices } from "./spatialScreen";
import { showSpatialScreen } from "./spatialShown";
import { voiceTable } from "./voicesTable";
import { VoicesPanel } from "./VoicesPanel";

export function ScenePanel() {
  useEffect(showSpatialScreen, []);
  void docVersion.value;
  const host = sceneHost();
  if (!host) {
    return (
      <Panel bodyClass="sp-panel-body">
        <EmptyState
          title="No test scene open"
          icon={<Icon name="spatial" size={28} />}
          body="Pick a test scene in the Scenes panel, or make one."
          action={{ label: "New test scene", title: "Test scenes place emitters, listeners, obstacles and zones to hear how distance, occlusion, reverb zones and Doppler sound, through the engine's own spatial audio", disabled: !currentProject.value?.canSave, run: () => newScene("blank", "") }}
        />
      </Panel>
    );
  }
  return (
    <Panel bodyClass="sp-panel-body">
      <SceneView host={host} />
      {attenuationChoice.value && <AttenuationChoiceDialog playlist={attenuationChoice.value.playlist} onCancel={() => (attenuationChoice.value = null)} onChoose={(how) => void chooseAttenuation(how)} />}
    </Panel>
  );
}

export function VoicesListPanel() {
  const s = scene.value;
  const blocked = !s ? "Open a test scene to play it." : (whyNotPlayable(audioHost().state.value) ?? undefined);
  const rows = s ? voiceTable(s, voices.value, silenced, { base: baseImport.value, motion: playing.value ? motion.value : [], occlusionOn: occlusionOnFor }) : [];
  return (
    <Panel bodyClass="sp-panel-body">
      <VoicesPanel rows={rows} playing={playing.value} blocked={blocked} selected={selected.value} onSelect={(id) => (selected.value = id)} onPlay={playScene} solo={audition.value.solo} muted={(id) => silenced(id) && audition.value.solo === null} onSolo={solo} onMute={mute} />
    </Panel>
  );
}
