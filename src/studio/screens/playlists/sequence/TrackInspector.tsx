// The Sequence Inspector on a track (proto A9, spec §4.2.9; ADR 0538): Name, Enabled (A), Colour (theme swatches, saved
// and custom colours), Volume (A) and Pan (A) sliders, Output; track effects with the "Move to track" hint; its clips;
// its automation.
import { effectSpec } from "../../../../engine/audio/effects/catalogue";
import { seriesColourCss, seriesColourOf } from "../../../../engine/audio/markColour";
import type { Track } from "../../../../engine/audio/playlist/types";
import { SelectBox, Section } from "../../../../editor/ui/PanelFields";
import { EmptyState } from "../../../../editor/widgets/EmptyState";
import { ColourPicker, type ColourPreset } from "../../../components/ColourPicker";
import { EffectChain } from "../../../components/EffectChain";
import { formatTime } from "../../../components/timeRulerModel";
import { savedColours } from "../../samples/samplesState";
import { chainNote } from "../chainCost";
import { automateLane } from "./automationEdits";
import { AutomationList, AutoSlider, EnabledRow, Fld, Header, NameField, type InspectorKit } from "./inspectorKit";
import { moveEffectToTrack, setTrack, setTrackEffects, sharedClipEffect } from "./sequenceEdits";
import { clipName, sequenceLength } from "./sequenceModel";
import { clickClip, type SeqSelection } from "./sequenceSelection";

/** The track colour swatches (proto: six theme colours). */
const TRACK_COLOURS: readonly ColourPreset[] = [
  { name: "Teal", color: "var(--series-1)" }, { name: "Green", color: "var(--series-2)" }, { name: "Amber", color: "var(--series-3)" },
  { name: "Blue", color: "var(--series-4)" }, { name: "Pink", color: "var(--series-5)" }, { name: "Violet", color: "var(--series-6)" },
];

export interface TrackInspectorProps {
  readonly kit: InspectorKit;
  readonly track: Track;
  readonly buses: readonly string[];
  /** The selection, which a click on one of its clips changes. */
  readonly sel: SeqSelection;
  select(next: SeqSelection): void;
}

export function TrackInspector({ kit, track: t, buses, sel, select }: TrackInspectorProps) {
  const { writable, runSeq } = kit;
  const set = (label: string, patch: Parameters<typeof setTrack>[2]) => runSeq(label, (q) => setTrack(q, t.id, patch));
  const length = sequenceLength(kit.s, kit.sourceOf);
  const owner = { track: t.id };
  const shared = sharedClipEffect(t);
  const auto = { kit, owner, list: t.automation, ownerName: t.name, length };
  return (
    <div class="sq-inspector">
      <Header color={seriesColourCss(t.color)} kind={t.kind === "audio" ? "Track" : "Synth track"} title={t.name} />
      <div class="sq-isec">
        <Fld label="Name"><NameField value={t.name} label="Track name" disabled={!writable} onValue={(v) => set("Rename track", { name: v })} /></Fld>
        <EnabledRow {...auto} on={t.enabled} toggle={() => kit.cmd.toggleTrack(t.id, "enabled")} />
        <Fld label="Colour">
          <ColourPicker label="Track colour" value={seriesColourCss(t.color)} presets={TRACK_COLOURS} saved={savedColours.value} disabled={!writable}
            onChange={(css) => {
              const color = seriesColourOf(css);
              if (color !== null) set("Track colour", { color });
            }} onSavedChange={(list) => (savedColours.value = list)} />
        </Fld>
        <AutoSlider {...auto} target="volume" label="Volume" value={t.volume} min={-60} max={12} step={0.5} unit="dB" set={(v) => set("Track volume", { volume: v })} />
        <AutoSlider {...auto} target="pan" label="Pan" value={Math.round(t.pan * 100)} min={-100} max={100} step={1} unit="%" scale={100} set={(v) => set("Track pan", { pan: v / 100 })} />
        <Fld label="Output">
          <SelectBox label="Track output" value={t.output ?? ""} disabled={!writable} options={[{ value: "", label: "Sequence" }, ...buses.map((b) => ({ value: b, label: b }))]} onValue={(v) => set("Track output", { output: v || null })} />
        </Fld>
      </div>
      <div class="sq-isec">
        <EffectChain effects={t.effects} level="instance" readOnly={!writable} title="Track effects" note={chainNote("track", t.effects)}
          onEdit={(r, label) => kit.run(label, (q) => ("refused" in r ? r : setTrackEffects(q, t.id, r.next)), (x) => x)}
          onAutomate={(fxId) => kit.curves(owner, length, t.name, automateLane(t.effects, fxId))} />
        {shared && (
          <div class="sq-fxmv">
            <span>Every clip on this track has {effectSpec(shared).label}. Moving it here runs it once on the track mix instead of on each voice.</span>
            <button type="button" class="sq-btn" disabled={!writable} onClick={() => runSeq(`Move ${effectSpec(shared).label} to track`, (q) => moveEffectToTrack(q, t.id, shared))}>Move to track</button>
          </div>
        )}
      </div>
      <Section title={`Clips · ${t.clips.length}`} hint="Click one to select it">
        {t.clips.length === 0 && <EmptyState compact title="No clips" />}
        {[...t.clips].sort((a, b) => a.at - b.at).map((c) => (
          <button key={c.id} type="button" class="sq-frow" onClick={() => select(clickClip(sel, c.id, t.id))}>
            <span class="sq-frow-name">{clipName(c)}</span>
            <span class="sq-faint sq-mono">{formatTime(c.at, kit.format, kit.timeCtx)}</span>
          </button>
        ))}
      </Section>
      <AutomationList {...auto} effects={t.effects} />
    </div>
  );
}
