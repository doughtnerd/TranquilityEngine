// The Sequence Inspector on selected clips (proto A9, spec §4.2.9; ADR 0538): the "follows" banner with Make Async; the
// track and sample's folder with Open sample in Samples; Enabled (A), Start, Length and Offset as timecode fields,
// Direction and Timing, Gain, Pitch (A) and Pan (A) sliders; clip effects (Amp envelope, no Delay or Reverb, spec B.2);
// the sample's loops as cards (Inherited / Override, reset, the behaviour fields) and markers (use or "Off here"); its
// automation. Selected points on the clip show above its fields.
import { effectTypesAt } from "../../../../engine/audio/effects/catalogue";
import type { EffectType } from "../../../../engine/audio/effects/types";
import { seriesColourCss } from "../../../../engine/audio/markColour";
import { Section } from "../../../../editor/ui/PanelFields";
import { SegmentedControl } from "../../../../editor/widgets/SegmentedControl";
import { EmptyState } from "../../../../editor/widgets/EmptyState";
import { Checkbox } from "../../../components/Checkbox";
import { EffectChain } from "../../../components/EffectChain";
import { Icon } from "../../../components/Icon";
import { SliderField } from "../../../components/SliderField";
import { formatTime } from "../../../components/timeRulerModel";
import { chainNote } from "../chainCost";
import { automateLane } from "./automationEdits";
import { clipFollows, clipLoops } from "./clipGeometry";
import { AutomationList, AutoSlider, EnabledRow, Fld, Header, Timecode, BehaviourFields, type InspectorKit } from "./inspectorKit";
import { clearLoopOverride, setLoopOverride, setMarkerHidden } from "./loopMarkerEdits";
import { PointsSection } from "./PointsInspector";
import { activeIcon, SeqIcon } from "./sequenceIcons";
import { makeAsync, setClip, setClipEffects, type ClipPatch } from "./sequenceEdits";
import { clipLength, clipName, findClip } from "./sequenceModel";
import type { SeqSelection } from "./sequenceSelection";

/** Spec B.2: a clip's Add effect list is the sequencer's minus Delay and Reverb, with the Amp envelope first. */
const CLIP_EFFECT_TYPES: readonly EffectType[] = ["envelope", ...effectTypesAt("instance").filter((t) => t !== "delay" && t !== "reverb" && t !== "envelope")];

export interface ClipInspectorProps {
  readonly kit: InspectorKit;
  /** The selection: its clips (the first is shown), and its points when they're focused. */
  readonly sel: SeqSelection;
  onOpenSamples?(sample: string): void;
}

/** Null when the first selected clip is gone. */
export function ClipInspector({ kit, sel, onOpenSamples }: ClipInspectorProps) {
  const { s, writable, runSeq } = kit;
  const f = findClip(s, sel.clips[0]!);
  if (!f) return null;
  const c = f.clip;
  const ids = sel.clips;
  const src = kit.sourceOf(c);
  const len = clipLength(c, src);
  const set = (label: string, patch: ClipPatch) => runSeq(label, (q) => setClip(q, c.id, patch));
  const follows = clipFollows(s, c.id, kit.sourceOf);
  const followsTrack = follows ? s.tracks.find((t) => t.clips.some((x) => x.id === follows.id))?.name : null;
  const loops = clipLoops(c, src);
  const name = clipName(c);
  const owner = { clip: c.id };
  const dir = c.sample?.includes("/") ? c.sample.slice(0, c.sample.lastIndexOf("/")) : "";
  // On while any selected clip is: Enable/Disable (E) disables them all then, else enables them all.
  const anyEnabled = ids.some((id) => findClip(s, id)?.clip.enabled);
  const auto = { kit, owner, list: c.automation, ownerName: name, length: len };
  return (
    <div class="sq-inspector">
      <Header color={seriesColourCss(f.track.color)} kind={ids.length > 1 ? `Clip · ${ids.length} selected` : "Clip"} title={name} />
      {follows && (
        <div class="sq-warnb" role="note">
          <Icon name="warning" size={14} />
          <span class="sq-warnb-text" title="It overlaps the Sync clip before it on this track, whose loop drives the playhead here, so this clip's loop is ignored">Follows {followsTrack} · {clipName(follows)}</span>
          <button type="button" class="sq-btn" disabled={!writable} onClick={() => runSeq("Clip async", (q) => makeAsync(q, c.id))}>Make Async</button>
        </div>
      )}
      {sel.focus === "points" && sel.points && <PointsSection kit={kit} points={sel.points} />}
      <div class="sq-isec">
        <div class="sq-context">
          <span class="sq-context-text" title={c.sample ?? (typeof c.playlist === "string" ? c.playlist : "An embedded playlist; it resolves once when the playhead enters")}>{f.track.name}{dir ? ` · ${dir}` : typeof c.playlist === "string" ? ` · ${c.playlist}` : ""}</span>
          {c.sample !== undefined && onOpenSamples && (
            <button type="button" class="sq-ib" aria-label="Open sample in Samples" title="Open sample in Samples (Ctrl/⌘+1)" onClick={() => onOpenSamples(c.sample!)}><Icon name="samples" size={14} /></button>
          )}
        </div>
        <EnabledRow {...auto} on={ids.length > 1 ? anyEnabled : c.enabled} toggle={() => kit.cmd.toggleEnabled(ids)} />
        <Fld label="Start"><Timecode kit={kit} label="Clip start" value={c.at} onValue={(v) => set("Clip start", { at: v })} title="Where the clip starts in the sequence · type a timecode or seconds · Enter to apply, Esc to cancel" /></Fld>
        <Fld label="Length"><Timecode kit={kit} label="Clip length" value={len} onValue={(v) => set("Clip length", { length: v })} title="How long the clip plays (past the sample's end, its loop repeats to fill it) · Enter to apply, Esc to cancel" /></Fld>
        <Fld label="Offset"><Timecode kit={kit} label="Clip offset" value={c.offset} onValue={(v) => set("Clip offset", { offset: v })} title="Where in the sample it starts · Enter to apply, Esc to cancel" /></Fld>
        <Fld label="Direction">
          <SegmentedControl<"forward" | "reverse"> size="small" label="Direction" value={c.reverse ? "reverse" : "forward"}
            options={[{ value: "forward", label: "Forward" }, { value: "reverse", label: "Reverse", title: "Plays the clip's span backwards: its tail first, its loop's passes backwards inside the span" }]}
            onChange={(v) => writable && set(v === "reverse" ? "Reverse clip" : "Forward clip", { reverse: v === "reverse" })} />
        </Fld>
        <Fld label="Timing">
          <SegmentedControl<"sync" | "async"> size="small" label="Clip timing" value={c.sync ? "sync" : "async"}
            options={[
              { value: "sync", label: "Sync", title: "Locked to the sequence playhead: when this clip loops, leaves at an Exit marker or skips to its tail, the playhead moves with it" },
              { value: "async", label: "Async", title: "Runs on its own clock: the clip keeps looping or plays its tail while the sequence playhead moves on or waits at a hold point" },
            ]}
            onChange={(v) => writable && set(v === "sync" ? "Clip sync" : "Clip async", { sync: v === "sync" })} />
        </Fld>
        <div class="sq-arow">
          <SliderField label="Gain" value={c.gain} min={Math.min(-48, c.gain)} max={Math.max(12, c.gain)} step={0.5} unit="dB" disabled={!writable} onValue={(v, drag) => !drag && set("Clip gain", { gain: v })} />
          <span class="sq-abtn-space" />
        </div>
        <AutoSlider {...auto} target="pitch" label="Pitch" origin={c.at} value={c.pitch} min={-12} max={12} step={0.1} unit="st" set={(v) => set("Clip pitch", { pitch: v })} />
        <AutoSlider {...auto} target="pan" label="Pan" origin={c.at} value={Math.round(c.pan * 100)} min={-100} max={100} step={1} unit="%" scale={100} set={(v) => set("Clip pan", { pan: v / 100 })} />
      </div>
      <div class="sq-isec">
        <EffectChain effects={c.effects} level="instance" types={CLIP_EFFECT_TYPES} readOnly={!writable} title="Clip effects" note={chainNote("clip", c.effects)}
          onEdit={(r, label) => kit.run(label, (q) => ("refused" in r ? r : setClipEffects(q, c.id, r.next)), (x) => x)}
          onAutomate={(fxId) => kit.curves(owner, len, name, automateLane(c.effects, fxId))} />
      </div>
      {c.sample !== undefined && (
        <Section title={`Loops${loops.length ? ` · ${loops.length}` : ""}`} hint="The sample's loops. Changing one here overrides it in this clip only; reset goes back to the sample's settings.">
          {loops.length === 0 && <EmptyState compact title="No loops" />}
          {loops.map((l, i) => (
            <div key={l.id} class="sq-lpb">
              <div class="sq-lph">
                <SeqIcon name={activeIcon(l.active)} size={12} />
                <strong>Loop {i + 1}</strong>
                <span class="sq-faint">{l.start === l.end ? `at ${formatTime(l.start, "timecode", kit.timeCtx)}` : `${l.start.toFixed(2)} s – ${l.end.toFixed(2)} s`}</span>
                <span class="sq-push" />
                <span class={`sq-badge ${l.overridden ? "override" : "inherited"}`} title={l.overridden ? "This clip uses its own settings for this loop" : "Uses the settings stored on the sample"}>{l.overridden ? "Override" : "Inherited"}</span>
                <button type="button" class="sq-ib" aria-label="Use the sample's settings" title="Use the sample's settings" disabled={!writable || !l.overridden} onClick={() => runSeq("Use sample loop settings", (q) => clearLoopOverride(q, c.id, l.id))}><Icon name="undo" size={13} /></button>
              </div>
              <BehaviourFields kit={kit} b={l} hold={l.start === l.end} set={(label, patch) => runSeq(label, (q) => setLoopOverride(q, c.id, l.id, patch))} />
            </div>
          ))}
        </Section>
      )}
      {c.sample !== undefined && (
        <Section title={`Markers${src?.markers.length ? ` · ${src.markers.length}` : ""}`} hint="The sample's markers. Turn one off for this clip only (an Exit marker turned off isn't a way out here).">
          {!src?.markers.length && <EmptyState compact title="No markers" />}
          {src?.markers.map((m) => {
            const on = !c.hiddenMarkers.includes(m.id);
            return (
              <div key={m.id} class={`sq-mrow${on ? "" : " off"}`} title={m.type === "cue" ? "Cue marker: the game is told when the clip passes it" : m.type === "exit" ? "Exit marker: music may leave here" : "Marker from the sample"}>
                <Checkbox checked={on} ariaLabel={`Use ${m.name} in this clip`} disabled={!writable} onChange={(use) => runSeq(use ? "Use marker in clip" : "Ignore marker in clip", (q) => setMarkerHidden(q, c.id, m.id, !use))} />
                <span class="sq-mrow-name">{m.name}</span>
                <span class="sq-faint sq-mono">{m.at.toFixed(2)} s</span>
                <span class="sq-push" />
                <span class={`sq-badge ${on ? "inherited" : "override"}`}>{on ? "Inherited" : "Off here"}</span>
              </div>
            );
          })}
        </Section>
      )}
      <AutomationList {...auto} effects={c.effects} clipId={c.id} />
    </div>
  );
}
