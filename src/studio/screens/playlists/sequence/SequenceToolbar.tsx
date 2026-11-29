// The Sequence view's header parts (ADR 0343, 0517; proto A1, A2): the toolbar (add track split button, add loop, add
// hold point, razor, Write, the Playlists link; the Waveform and Spectrogram views, Tempo and the Snap split button), the
// ruler (click or drag moves the playhead) and the playhead readout with its Time display menu. Views over props and
// the shared sequence state (`sequenceState.ts`).
import { useState } from "preact/hooks";
import type { SequenceSettings } from "../../../../engine/audio/playlist/types";
import { ContextMenu, type MenuEntry } from "../../../../editor/widgets/ContextMenu";
import { Icon } from "../../../components/Icon";
import { formatTime, type TimeFormat } from "../../../components/timeRulerModel";
import { snapLabel, toggleSnap, type SequenceTimeContext } from "./sequenceGrid";
import { SeqIcon } from "./sequenceIcons";
import { seqAudioView, seqRazor, seqSnap, seqTimeFormat, seqWrite } from "./sequenceState";
import { pxToTime, rulerMarks, timeToPx } from "./timelineLayout";
import { SnapPopover, TempoPopover } from "./TimelinePopovers";

// --- the ruler ---------------------------------------------------------------------------------------------------------

export function SequenceRuler(props: { readonly view: { start: number; end: number }; readonly width: number; readonly format: TimeFormat; readonly timeCtx: SequenceTimeContext; readonly length: number; onScrub(t: number): void }) {
  const { view, width } = props;
  const marks = rulerMarks(view, width, props.format, props.timeCtx);
  const at = (e: PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return pxToTime(e.clientX - r.left, view, r.width);
  };
  return (
    <div class="sq-ruler" role="slider" tabIndex={-1} aria-label="Sequence time" aria-valuemin={0} aria-valuemax={props.length} title="Click or drag to move the playhead"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        props.onScrub(at(e));
      }}
      onPointerMove={(e) => (e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId) && props.onScrub(at(e))}>
      {marks.map((m, i) => {
        const x = timeToPx(m.t, view, width);
        return (
          <span key={m.t}>
            <span class="sq-tick-label" style={{ left: `${x}px`, transform: i === 0 && x < 4 ? "none" : "translateX(-50%)" }}>{m.label}</span>
            <span class="sq-tick" style={{ left: `${x}px` }} />
          </span>
        );
      })}
    </div>
  );
}

// --- the playhead readout and its Time display menu ------------------------------------------------------------------

export function TimeDisplay(props: { readonly format: TimeFormat; readonly rawFormat: TimeFormat; readonly text: string; readonly hasTempo: boolean; readonly timeCtx: SequenceTimeContext }) {
  const [open, setOpen] = useState<Element | null>(null);
  const item = (id: TimeFormat, label: string): MenuEntry => ({
    id, label, checked: props.format === id, note: formatTime(0, id, { ...props.timeCtx, bpm: props.timeCtx.bpm ?? 120 }),
    disabled: id === "bars" && !props.hasTempo, title: id === "bars" && !props.hasTempo ? "Needs a tempo: set one in the Tempo menu" : undefined,
    run: () => (seqTimeFormat.value = id),
  });
  return (
    <div class="sq-readout-head">
      <span class="sq-playhead-time" title="Playhead">{props.text}</span>
      <button type="button" class="sq-tcb" aria-haspopup="menu" aria-expanded={!!open} aria-label="Time display" title="Time display: timecode, samples or bars (also sets the ruler and grid)" onClick={(e) => setOpen(open ? null : e.currentTarget)}>
        <SeqIcon name="caret" size={10} />
      </button>
      {open && <ContextMenu at={open} label="Time display" onClose={() => setOpen(null)} entries={[{ kind: "group", label: "Time display" }, item("timecode", "Timecode"), item("samples", "Samples"), item("bars", "Bars")]} />}
    </div>
  );
}

// --- the toolbar -------------------------------------------------------------------------------------------------------

interface ToolbarProps {
  readonly s: SequenceSettings;
  readonly writable: boolean;
  readonly format: TimeFormat;
  readonly back?: { readonly name: string; open(): void };
  readonly taps: number;
  onAddTrack(kind: "audio" | "playlist"): void;
  onAddLoop(): void;
  onAddHold(): void;
  onTempo(bpm: number | null): void;
  onTap(): void;
  onMeter(meter: string): void;
}

/** The audio view toggles: either flips, but one view always stays on. */
function toggleView(v: { readonly wave: boolean; readonly spec: boolean }, which: "wave" | "spec"): { wave: boolean; spec: boolean } {
  const next = { ...v, [which]: !v[which] };
  return next.wave || next.spec ? next : { ...v };
}

export function SequenceToolbar(props: ToolbarProps) {
  const { s, writable } = props;
  const [trackMenu, setTrackMenu] = useState<Element | null>(null);
  const [tempoPop, setTempoPop] = useState<Element | null>(null);
  const [snapPop, setSnapPop] = useState<Element | null>(null);
  const snap = seqSnap.value;
  const snapOn = snap.mode !== "off";
  const snapText = snapLabel(snap, props.format, s.tempo);
  const v = seqAudioView.value;
  const write = seqWrite.value;
  const viewTip = (name: string, on: boolean, other: boolean) => `${name} · ${on ? (other ? "on, click to hide" : "on (one view stays on)") : "click to show"}`;
  return (
    <div class="sq-toolbar" role="toolbar" aria-label="Sequence tools">
      <div class="sq-split" role="group" aria-label="Add track">
        <button type="button" class="sq-sbtn main" disabled={!writable} aria-label="Add audio track" title="Add audio track" onClick={() => props.onAddTrack("audio")}><SeqIcon name="addTrack" size={15} /></button>
        <button type="button" class="sq-sbtn caret" disabled={!writable} aria-label="Add track" aria-haspopup="menu" aria-expanded={!!trackMenu} title="Add a track of another type" onClick={(e) => setTrackMenu(trackMenu ? null : e.currentTarget)}><SeqIcon name="caret" size={10} /></button>
      </div>
      {trackMenu && (
        <ContextMenu at={trackMenu} label="Add track" onClose={() => setTrackMenu(null)}
          entries={[
            { id: "audio", label: "Audio track", note: "samples", title: "A track of clips, each one use of a sample", run: () => props.onAddTrack("audio") },
            { id: "playlist", label: "Playlist track", note: "playlists", title: "A track that plays a playlist (its clips trigger the playlist)", run: () => props.onAddTrack("playlist") },
          ]} />
      )}
      <button type="button" class="sq-ibtn" disabled={!writable} aria-label="Add loop" title="Add loop at the playhead · or drag in the Loops row" onClick={props.onAddLoop}><SeqIcon name="addLoop" size={15} /></button>
      <button type="button" class="sq-ibtn" disabled={!writable} aria-label="Add hold point" title="Add hold point at the playhead: a zero-length loop where the playhead parks while it is active · or double-click the Loops row" onClick={props.onAddHold}><SeqIcon name="addHold" /></button>
      <button type="button" class={`sq-ibtn${seqRazor.value ? " on" : ""}`} aria-pressed={seqRazor.value} aria-label="Razor" title="Razor (C): click a clip to split it · Esc to stop" onClick={() => (seqRazor.value = !seqRazor.peek())}><Icon name="razor" size={14} /></button>
      <button type="button" class={`sq-ibtn write${write ? " on" : ""}`} aria-pressed={write} aria-label="Write automation"
        title={write ? "Write automation is armed: moving a control writes its curve at the playhead (W to disarm)" : "Write automation (W): arm, then move controls while playing to record their curves"}
        onClick={() => (seqWrite.value = !seqWrite.peek())}><Icon name="record" size={10} /></button>
      <button type="button" class="sq-ibtn" aria-label="Playlists" title={props.back ? `Playlists: back to ${props.back.name} · transitions between states are Switch change rules` : "Playlists: transitions between states are Switch change rules"}
        onClick={(e) => (props.back ? props.back.open() : (e.currentTarget.ownerDocument.querySelector<HTMLElement>("[data-pl-key][aria-selected=true], [data-pl-key]")?.focus()))}><SeqIcon name="link" size={15} /></button>
      <span class="sq-spacer" />
      <div class="sq-views" role="group" aria-label="Audio view">
        <button type="button" class={`sq-sbtn solo${v.wave ? " on" : ""}`} aria-pressed={v.wave} aria-label="Waveform" title={viewTip("Waveform: level over time", v.wave, v.spec)} onClick={() => (seqAudioView.value = toggleView(v, "wave"))}><SeqIcon name="wave" /></button>
        <button type="button" class={`sq-sbtn solo${v.spec ? " on" : ""}`} aria-pressed={v.spec} aria-label="Spectrogram" title={viewTip("Spectrogram: level by frequency band over time", v.spec, v.wave)} onClick={() => (seqAudioView.value = toggleView(v, "spec"))}><SeqIcon name="spectrogram" /></button>
      </div>
      <button type="button" class={`sq-sbtn solo tempo${s.tempo ? " on" : ""}`} aria-haspopup="dialog" aria-expanded={!!tempoPop} aria-label="Tempo" title={s.tempo ? `Tempo ${s.tempo.bpm} BPM, ${s.tempo.meter}` : "No tempo: set one to use bars"} onClick={(e) => setTempoPop(tempoPop ? null : e.currentTarget)}>
        <SeqIcon name="tempo" size={13} /><span class="sq-tnum">{s.tempo ? `${s.tempo.bpm} · ${s.tempo.meter}` : "No tempo"}</span><SeqIcon name="caret" size={9} />
      </button>
      {tempoPop && <TempoPopover anchor={tempoPop} tempo={s.tempo} writable={writable} taps={props.taps} onTempo={props.onTempo} onTap={props.onTap} onMeter={props.onMeter} onClose={() => setTempoPop(null)} />}
      <div class="sq-split" role="group" aria-label="Snapping">
        <button type="button" class={`sq-sbtn main${snapOn ? " on" : ""}`} aria-pressed={snapOn} aria-label="Snap"
          title={snapOn ? `Snapping on · every ${snapText}${snap.edges ? " · and to edges" : ""} (click to turn off)` : "Snapping off (click to turn on)"}
          onClick={() => (seqSnap.value = toggleSnap(seqSnap.peek(), props.format === "bars" ? "bars" : props.format))}>
          <SeqIcon name="snap" size={13} /><span class="sq-tnum">{snapText}</span>
        </button>
        <button type="button" class="sq-sbtn caret" aria-haspopup="dialog" aria-expanded={!!snapPop} aria-label="Snap settings" title="Snap increment" onClick={(e) => setSnapPop(snapPop ? null : e.currentTarget)}><SeqIcon name="caret" size={10} /></button>
      </div>
      {snapPop && <SnapPopover anchor={snapPop} snap={snap} format={props.format} tempo={s.tempo} onSnap={(n) => (seqSnap.value = n)} onClose={() => setSnapPop(null)} />}
    </div>
  );
}
