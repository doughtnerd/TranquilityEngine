// The Sample panel's toolbar row (spec §4.1.5, ADR 0530): Save split, History, Source version, A/B, Root note,
// Normalize, Add marker, Add loop, Razor and Snap. A view: it renders the session's edits and calls the screen's actions.
import { HistoryPopover } from "../../../editor/historyPopover";
import { assetHistory } from "../../../editor/activeHistory";
import { formatKeys, isMacPlatform } from "../../../editor/widgets/keyCombo";
import type { SampleEdits } from "../../../engine/audio/sample/types";
import * as act from "./sampleActions";
import { addLoop, setSnapToZero, type SampleEdit } from "./sampleEditing";
import { SampleIcon, type SampleIconName } from "./sampleIcons";
import { fileName } from "../../../editor/projectPath";
import { loudnessOf, wavMetadataOf, type SampleSession } from "./sampleSession";
import { NormalizePopover, RootPopover, SnapSplit, type DetectRun } from "./SampleTools";
import { abSource, dialog, razorOn, snapSetting, timeFormat } from "./samplesState";
import { SaveSplitButton } from "./SaveSplitButton";
import { VersionMenu } from "./VersionMenu";

/** A compact toolbar icon button (the prototype's `.ibtn`). */
function IconTool(props: { icon: SampleIconName; label: string; title: string; pressed?: boolean; disabled?: boolean; onClick(): void }) {
  return (
    <button type="button" class={`smp-ibtn${props.pressed ? " on" : ""}`} aria-label={props.label} aria-pressed={props.pressed} title={props.title} disabled={props.disabled} onClick={props.onClick}>
      <SampleIcon name={props.icon} size={14} />
    </button>
  );
}

export function TimelineToolbar(props: { session: SampleSession; edits: SampleEdits; length: number; commit(r: SampleEdit): void; detect: DetectRun }) {
  const { session, edits: e, length, commit, detect } = props;
  const ro = session.readOnly;
  const source = session.source.value;
  const project = session.project;
  const mac = isMacPlatform();
  const ab = abSource.value;
  const wav = wavMetadataOf(project, source);
  return (
    <div class="smp-toolbar" role="toolbar" aria-label="Sample tools">
      <span class="smp-file" title={session.path}>{fileName(session.path)}</span>
      <SaveSplitButton
        canSave={!ro}
        whyNoWrite={ro ? "The project is read-only" : !/\.wave?$/i.test(source) ? "Only a WAV file can carry markers and loops" : null}
        canFork={!ro}
        saveKeys={formatKeys("Mod+S", mac)}
        forkKeys={formatKeys("Mod+Shift+S", mac)}
        onSave={act.save}
        onWrite={() => (dialog.value = { kind: "write" })}
        onFork={() => (dialog.value = { kind: "fork", mode: "fork" })}
      />
      <span class="smp-vsep" aria-hidden="true" />
      <HistoryPopover none="No edits yet" of={assetHistory(session.document)} />
      <span class="smp-vsep" aria-hidden="true" />
      <VersionMenu session={session} />
      <button type="button" class={`smp-sbtn smp-ab${ab ? " on" : ""}`} aria-pressed={ab} aria-label="A/B: hear the source without edits"
        title={ab ? "Hearing and showing the source without edits · click to show the edits" : "A/B: hear and show the source with every edit bypassed (not Hear as, which compares platforms)"} onClick={() => (abSource.value = !ab)}>
        A/B
      </button>
      <span class="smp-flex" />
      <RootPopover edits={e} commit={commit} detect={detect} disabled={ro} />
      <NormalizePopover edits={e} measured={loudnessOf(project, source)} bextLoudness={wav?.bext?.loudnessValue ?? null} commit={commit} disabled={ro} />
      <IconTool icon="addMarker" label="Add marker" title="Add marker at the playhead (M)" disabled={ro} onClick={act.addMarkerAtPlayhead} />
      <IconTool icon="addLoop" label="Add loop" title={`Add loop: in the largest free space (${e.loops.length} loop${e.loops.length === 1 ? "" : "s"}). You can also double-click the pickup, a link or the tail; L adds one at the playhead. Plays pickup → each loop in order → tail.`} disabled={ro} onClick={() => commit(addLoop(e, length))} />
      <IconTool icon="razor" label="Razor snipping" title="Razor snipping (C): click the waveform to snip; S snips at the playhead · Esc to stop" pressed={razorOn.value} disabled={ro} onClick={act.toggleRazor} />
      <SnapSplit snap={snapSetting.value} zero={e.snapToZero} format={timeFormat.value} hasTempo={!!e.tempo} onSnap={(s) => (snapSetting.value = s)} onZero={(on) => commit(setSnapToZero(e, on))} />
    </div>
  );
}
