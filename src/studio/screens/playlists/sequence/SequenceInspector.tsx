// The Inspector while a sequence is open (proto A9, spec §4.2.9): what the timeline's selection focuses, under a header
// with the colour chip, the kind badge ("Sequence", "Track", "Clip · 3 selected", "Sequence loop", "Hold point",
// "Marker") and the title; explanations live in tooltips (§1.3).
// - A clip: the "follows" banner with Make Async; the track and sample's folder with Open sample in Samples; Enabled (A),
//   Start, Length and Offset as timecode fields, Direction and Timing, Gain, Pitch (A) and Pan (A) sliders; clip effects
//   (Amp envelope, no Delay or Reverb, spec B.2); the sample's loops as cards (Inherited / Override, reset, Active,
//   the parameter condition, Exit, Exit fade, Re-entry) and markers (use or "Off here"); its automation.
// - A track: Name, Enabled (A), Colour (theme swatches, saved and custom colours), Volume (A) and Pan (A) sliders,
//   Output; track effects with the "Move to track" hint; its clips; its automation.
// - A sequence loop or hold point: Start and End (Make hold point beside it) and its behaviour card.
// - A marker: Name, At and its type. Selected automation points: their shape, the curve editor, delete.
// - Nothing: the sequence's Length and Tempo (Tap) above the playlist's own Inspector (playback, output, effects),
//   which the screen passes as children.
// The Automate (A) buttons open the curve editor on a click and the automate menu on a right-click; with Write armed a
// slider moved while playing writes its curve. A view over props and the shared selection; each kind of selection is its
// own view (`ClipInspector`, `TrackInspector`, `LoopInspector`, `MarkerInspector`, `PointsInspector`, ADR 0538) over the
// `InspectorKit` built here, and this file shows the sequence itself.
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { ParameterDef } from "../../../../engine/audio/parameters";
import type { PlaylistLint } from "../../../../engine/audio/playlist/lint";
import type { PlaylistBody } from "../../../../engine/audio/playlist/types";
import { SelectBox } from "../../../../editor/ui/PanelFields";
import { effectiveFormat } from "../../../components/timeRulerModel";
import { ClipInspector } from "./ClipInspector";
import { Fld, Header, Timecode, type InspectorKit } from "./inspectorKit";
import { LoopInspector } from "./LoopInspector";
import { MarkerInspector } from "./MarkerInspector";
import { openSequenceCurves } from "./openSequenceCurves";
import { PointsSection } from "./PointsInspector";
import { sequenceCommands } from "./sequenceCommands";
import { METERS, timeContextOf } from "./sequenceGrid";
import { findClip, sequenceLength, type BodyEdit, type SourceOf } from "./sequenceModel";
import { sequenceRunner } from "./sequenceRunner";
import type { SeqSelection } from "./sequenceSelection";
import { seqPlayhead, seqSelection, seqSnap, seqTimeFormat } from "./sequenceState";
import { TrackInspector } from "./TrackInspector";
import "./sequence.css";

export interface SequenceInspectorProps {
  readonly body: PlaylistBody;
  readonly writable: boolean;
  readonly title: string;
  readonly where: string;
  readonly lints: readonly PlaylistLint[];
  readonly sourceOf: SourceOf;
  readonly buses: readonly string[];
  readonly parameters: readonly ParameterDef[];
  /** The game parameters' test values (an automated control's live value). */
  readonly parameterValues?: Readonly<Record<string, number>>;
  /** "+ New parameter…" in its parameter selects and the curves' Driven by (J6.5): make a game parameter. */
  onNewParameter?(kind?: "numeric" | "labelled"): Promise<ParameterDef | null>;
  onEdit(label: string, edit: BodyEdit): void;
  onNotify(text: string): void;
  onOpenSamples?(sample: string): void;
  /** The playlist's own Inspector, shown under the Sequence section when nothing is selected. */
  readonly children?: ComponentChildren;
}

export function SequenceInspector(props: SequenceInspectorProps) {
  const s = props.body.sequence!;
  const sel = seqSelection.value;
  const { writable } = props;
  const playhead = seqPlayhead.value;
  const timeCtx = timeContextOf(s.tempo);
  const [taps, setTaps] = useState<number[]>([]);
  const runner = sequenceRunner(s, writable, props.onEdit, props.onNotify);
  const select = (next: SeqSelection) => (seqSelection.value = next);
  const curves = (owner: Parameters<InspectorKit["curves"]>[0], length: number, name: string, lane?: string) =>
    openSequenceCurves({ doc: document, seq: s, owner, length, name, context: props.title, parameters: props.parameters, lane, playhead: seqPlayhead.peek(), commit: (label, edit) => void runner.runSeq(label, edit), newParameter: props.onNewParameter });
  const length = sequenceLength(s, props.sourceOf);
  const cmd = sequenceCommands({ seq: s, sel, writable, sourceOf: props.sourceOf, playhead, length, snap: seqSnap.value, runner, select, notify: props.onNotify, openCurves: curves, openSample: props.onOpenSamples });
  const kit: InspectorKit = {
    s, writable, sourceOf: props.sourceOf, parameters: props.parameters, newParameter: props.onNewParameter,
    format: effectiveFormat(seqTimeFormat.value, timeCtx), timeCtx, live: { playhead, values: props.parameterValues ?? {}, parameters: props.parameters },
    cmd, run: runner.run, runSeq: (label, edit) => void runner.runSeq(label, edit), curves, notify: props.onNotify,
  };

  // What the selection focuses, each kind its own view; one that's gone falls through to the next, then the sequence.
  if ((sel.focus === "clips" || sel.focus === "points") && sel.clips.length >= 1) {
    if (findClip(s, sel.clips[0]!)) return <ClipInspector kit={kit} sel={sel} onOpenSamples={props.onOpenSamples} />;
  }
  const track = sel.focus === "track" && sel.track ? s.tracks.find((x) => x.id === sel.track) : undefined;
  if (track) return <TrackInspector kit={kit} track={track} buses={props.buses} sel={sel} select={select} />;
  const loop = sel.focus === "loop" && sel.loop ? s.loops.find((x) => x.id === sel.loop) : undefined;
  if (loop) return <LoopInspector kit={kit} loop={loop} />;
  const marker = sel.focus === "marker" && sel.marker ? s.markers.find((x) => x.id === sel.marker) : undefined;
  if (marker) return <MarkerInspector kit={kit} marker={marker} />;
  if (sel.focus === "points" && sel.points) return <div class="sq-inspector"><PointsSection kit={kit} points={sel.points} /></div>;

  // --- the sequence ---
  return (
    <div class="sq-inspector">
      <Header color="var(--accent)" kind="Sequence" title={props.title} />
      <div class="sq-isec">
        <Fld label="Name" title="Rename it in the Playlist panel's header (the pencil) or the Playlists tree"><span class="sq-readonly">{props.title}</span></Fld>
        <Fld label="Length" title={s.length === 0 ? "To the end of the longest clip until set" : undefined}><Timecode kit={kit} label="Sequence length" value={length} onValue={cmd.endAt} title="The sequence's end · type a timecode or seconds · Enter to apply, Esc to cancel" /></Fld>
        <Fld label="Tempo" title="The grid, the bars display and the musical clock (Switch rules timed to beats and bars)">
          <input class="sq-num tempo" aria-label="Tempo" placeholder="none" disabled={!writable} value={s.tempo?.bpm ?? ""}
            onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
            onChange={(e) => cmd.typeTempo((e.currentTarget as HTMLInputElement).value)} />
          <span class="sq-unit">BPM</span>
          <button type="button" class="sq-btn" disabled={!writable} title="Tap on the beat two or more times; averages the last 8 taps, a pause over 2.5 s starts a new count" onClick={() => setTaps(runner.tap(taps, performance.now()))}>Tap</button>
        </Fld>
        {s.tempo && (
          <Fld label="Meter">
            <SelectBox label="Meter" value={s.tempo.meter} disabled={!writable} options={[...new Set([...METERS, s.tempo.meter])].map((m) => ({ value: m, label: m }))} onValue={cmd.meter} />
          </Fld>
        )}
      </div>
      {props.children}
    </div>
  );
}
