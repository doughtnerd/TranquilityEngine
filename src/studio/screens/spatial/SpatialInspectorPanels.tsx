// The Spatial screen's right panels (ADR 0347, 0349, 0557): the Inspector (the selected object's sound, place, shape
// and height, its attenuation) and Scene settings (the project's spatial settings and the scene's own). Views over
// `spatialScreen.ts` and its actions.
import { currentProject, docVersion } from "../../../editor/state";
import { EmptyState } from "../../../editor/widgets/EmptyState";
import { Panel } from "../../../editor/widgets/panel/Panel";
import { applyAttenuationPreset } from "../../../engine/audio/attenuation/format";
import { audioProject } from "../../shell/audioProject";
import { attenuationSummary, canMakeSpatial, ownedAttenuation, ownerText, whyNotEditAttenuation } from "./attenuationModel";
import { baseBanner } from "./baseLayer";
import { InspectorPanel } from "./InspectorPanel";
import { isGameScenePath } from "./sceneEdits";
import { SettingsPanel } from "./SettingsPanel";
import { materialText } from "./settingsEdits";
import { applyRolloff, editAttenuation, editOcclusionCurves, makeSpatial, occlusionOnFor, openPlaylist, ownerOf, soundItems } from "./soundActions";
import { listenHere, mute, silenced, solo } from "./spatialAudition";
import { audition, baseImport, busNames, deleteSelected, editMix, editScene, endDrag, materials, mix, mixDoc, motion, openDoc, playing, readOnly, scene, selected, tools, voices } from "./spatialScreen";

export function InspectorListPanel() {
  void docVersion.value;
  const s = scene.value;
  if (!s) return <Panel bodyClass="sp-panel-body"><EmptyState compact title="Nothing selected" body="The selected object's sound, place, shape and height." /></Panel>;
  const sel = selected.value;
  const owner = sel ? ownerOf(sel) : null;
  const att = owner ? ownedAttenuation(owner) : null;
  return (
    <Panel bodyClass="sp-panel-body">
      <div class="sp-doc" data-asset-document={openDoc.value?.path} tabIndex={-1}>
        <InspectorPanel
          scene={s}
          gameScenes={(audioProject.value?.files ?? []).filter(isGameScenePath)}
          baseNote={baseBanner(baseImport.value)?.text ?? null}
          selected={sel}
          readOnly={readOnly.value}
          voices={voices.value}
          motion={motion.value}
          playing={playing.value}
          buses={busNames.value}
          materials={materials.value.map((m) => m.name)}
          blocks={(name) => {
            const m = materials.value.find((x) => x.name === name);
            return m ? materialText(m) : null;
          }}
          attenuation={owner ? { summary: att ? attenuationSummary(att) : null, owner: ownerText(owner), whyNotEdit: whyNotEditAttenuation(owner), rolloff: !!att && !readOnly.value, makeSpatial: canMakeSpatial(owner) } : null}
          solo={audition.value.solo}
          silenced={silenced}
          sounds={soundItems}
          onEdit={editScene}
          onEndDrag={endDrag}
          onSolo={solo}
          onMute={mute}
          onEditAttenuation={(id) => editAttenuation(id)}
          onRolloff={(id, preset) => applyRolloff(id, (a) => applyAttenuationPreset(a, preset))}
          onMakeSpatial={(id) => void makeSpatial(id)}
          occlusionOn={occlusionOnFor}
          onListenHere={listenHere}
          onEditPath={(id) => (tools.value = { tool: "select", pathEdit: id })}
          onDelete={(id) => void deleteSelected(id)}
          onOpenSound={openPlaylist}
        />
      </div>
    </Panel>
  );
}

export function SettingsListPanel() {
  void docVersion.value;
  const m = mix.value;
  if (!m) return <Panel bodyClass="sp-panel-body"><EmptyState compact title="No project open" body="The project's spatial settings." /></Panel>;
  return (
    <Panel bodyClass="sp-panel-body">
      <div class="sp-doc" data-asset-document={mixDoc.value?.path} tabIndex={-1}>
        <SettingsPanel mix={m} readOnly={!currentProject.value?.canSave || !!mixDoc.value?.readOnly} onEdit={editMix} onEndDrag={() => void mixDoc.peek()?.flush()}
          scene={scene.value} sceneReadOnly={readOnly.value} onEditScene={editScene} onOpenCurves={() => editOcclusionCurves()} />
      </div>
    </Panel>
  );
}
