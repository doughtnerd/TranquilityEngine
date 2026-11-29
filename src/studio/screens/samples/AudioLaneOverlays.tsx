// What the Sample panel draws over its Audio lane's waveform (spec §4.1.6, ADR 0530): the render's outline, clipping
// ticks, the playing band, the trim's dimmed ends, snippets with Close gap, cut lines with Tape, the razor guide and the
// effect chips. A view: positions come in as `x(source time)`.
import { Fragment } from "preact";
import type { SampleEdits } from "../../../engine/audio/sample/types";
import { effectSpec } from "../../../engine/audio/effects/catalogue";
import type { PeakMips } from "../../../plugins/audio/editor/music/peaksMip";
import { timeToPx } from "../../../engine/core/timeWindow";
import * as act from "./sampleActions";
import { closeGap, normalizeGainText, normalizeTargetText, refusalOf, snippets, tapeSnippet, type SampleEdit } from "./sampleEditing";
import { SampleIcon } from "./sampleIcons";
import { abSource, fxFocus, hoverTime, razorOn } from "./samplesState";
import type { SampleSelection } from "./sampleView";
import { ClipTicks, clipRuns, effectChip, FxChips, WaveOutline, type FxChip } from "./WaveOverlays";

type Span = { readonly start: number; readonly end: number };

export interface AudioLaneOverlaysProps {
  readonly edits: SampleEdits;
  readonly length: number;
  /** The lane's view (timeline time) and width, px. */
  readonly view: Span;
  readonly width: number;
  /** A source time's x on the lane. */
  x(t: number): number;
  readonly selection: SampleSelection;
  readonly readOnly: boolean;
  /** What the lane shows, and the outline drawn over it (null: none). */
  readonly shown: PeakMips | null;
  readonly outline: PeakMips | null;
  readonly wave: boolean;
  /** The audition playing this sample's span (source times), or null. */
  readonly playing: Span | null;
  readonly trim: readonly [number, number];
  commit(r: SampleEdit): void;
}

export function AudioLaneOverlays(props: AudioLaneOverlaysProps) {
  const { edits: e, length, view, width, x, selection: sel, readOnly: ro, commit } = props;
  const [ta, tb] = props.trim;
  const ab = abSource.value;
  const cutSnippets = snippets(e, length);
  const fxChips: FxChip[] = [
    ...(ab ? [{ id: "ab", label: "A/B · source", tip: "Showing the source without edits · click to show the edits", tone: "on" as const, run: () => (abSource.value = false) }] : []),
    ...e.effects.map((f) => ({ id: f.id, label: effectChip(f), tip: `${effectSpec(f.type).label}${f.on ? "" : " · bypassed"} · click to show the waveform after this step`, tone: !f.on ? ("off" as const) : fxFocus.value === f.id ? ("on" as const) : undefined, run: () => (fxFocus.value = fxFocus.value === f.id ? null : f.id) })),
    ...(e.normalize.mode !== "off" ? [{ id: "norm", label: `Norm ${normalizeTargetText(e.normalize)}`, tip: `Normalize · gain ${normalizeGainText(e.normalize.gainDb)}, applied last` }] : []),
    ...(e.frozen ? [{ id: "frozen", label: "Frozen", tip: "The render is kept as fixed audio", tone: "info" as const }] : []),
  ];
  const clips = clipRuns(props.shown, view, width);
  if (clips.length) fxChips.push({ id: "clips", label: "Clips", tip: "The audio reaches full scale here: lower the gain or the normalize target", tone: "danger" });
  const band = props.playing ? { left: x(props.playing.start), width: Math.max(2, x(props.playing.end) - x(props.playing.start)) } : null;
  const dimL = e.trim ? Math.max(0, x(ta)) : 0;
  const dimR = e.trim ? Math.max(0, width - x(tb)) : 0;
  const keep = (ev: Event) => ev.stopPropagation();
  return (
    <>
      {props.outline && props.wave && <WaveOutline mips={props.outline} view={view} />}
      {props.wave && <ClipTicks runs={clips} />}
      {band && <div class="smp-pband" style={{ left: `${band.left}px`, width: `${band.width}px` }} aria-hidden="true" />}
      {dimL > 0 && <div class="smp-dim" style={{ left: 0, width: `${dimL}px` }} aria-hidden="true" />}
      {dimR > 0 && <div class="smp-dim" style={{ right: 0, width: `${dimR}px` }} aria-hidden="true" />}
      {cutSnippets.length > 1 &&
        cutSnippets.map((s) => {
          const sx = x(s.start), sw = x(s.end) - sx;
          if (sx + sw < 0 || sx > width) return null;
          const on = sel.kind === "snippet" && sel.index === s.index;
          const gap = s.deleted ? refusalOf(closeGap(e, s.index, length)) : null;
          return (
            <div key={s.start} class={`smp-seg${on ? " sel" : ""}${s.deleted ? " gone" : ""}`} style={{ left: `${sx}px`, width: `${sw}px` }}>
              <span class="smp-segl" aria-hidden="true">{s.deleted ? `${s.name} · deleted` : s.name}</span>
              {s.deleted && !ro && sw > 60 && (
                <button type="button" class="smp-gapb" disabled={gap !== null} title={gap ?? "Close gap: slide everything after it up to the snippet in front"} aria-label={`Close ${s.name}'s gap`}
                  onPointerDown={keep} onDblClick={keep} onClick={() => act.closeSnippetGap(s.index)}>
                  ⇤ Close gap
                </button>
              )}
            </div>
          );
        })}
      {e.cuts.map((c) => {
        const after = cutSnippets.find((s) => Math.abs(s.start - c) < 1e-6);
        const tape = after ? refusalOf(tapeSnippet(e, after.index, "left", length)) : "no snippet there";
        return (
          <Fragment key={c}>
            <div class="smp-cut" style={{ left: `${x(c)}px` }} aria-hidden="true" />
            {!ro && after && (
              <button type="button" class="smp-tape" style={{ left: `${x(c)}px` }} disabled={tape !== null} title={tape ?? `Tape: join Snippet ${after.index - 1} and ${after.name} back into one`} aria-label={`Tape Snippet ${after.index - 1} to ${after.name}`}
                onPointerDown={keep} onDblClick={keep} onClick={() => commit(tapeSnippet(e, after.index, "left", length))}>
                <SampleIcon name="tape" size={10} />
              </button>
            )}
          </Fragment>
        );
      })}
      {razorOn.value && hoverTime.value !== null && <div class="smp-rzg" style={{ left: `${timeToPx(hoverTime.value, view, width)}px` }} aria-hidden="true" />}
      <FxChips chips={fxChips} />
    </>
  );
}
