// The Sample panel's Audio track (spec §4.1.6–4.1.7, ADR 0530): its header (the badge, the Waveform / Spectrogram
// toggles) and its lane: the waveform with the loop and tail bands and `AudioLaneOverlays.tsx`, and/or the spectrogram;
// a press moves the playhead (or snips, with the razor), a right-click on a snippet opens its menu. A view over the lane
// context; `shownAudio` says what the lane shows.
import type { SampleEdits } from "../../../engine/audio/sample/types";
import type { PeakMips } from "../../../plugins/audio/editor/music/peaksMip";
import { formatTime, type TimeContext } from "../../components/timeRulerModel";
import { Waveform } from "../../components/Waveform";
import type { WaveBand } from "../../components/waveformModel";
import { AudioLaneOverlays } from "./AudioLaneOverlays";
import * as act from "./sampleActions";
import { isHold, sourceTime } from "./sampleEditing";
import { effectEdits } from "./sampleEffects";
import { SampleIcon } from "./sampleIcons";
import { fileName } from "../../../editor/projectPath";
import { previewOf } from "./samplePreview";
import { pcmNow, wavMetadataOf, type SampleSession } from "./sampleSession";
import { abSource, fxFocus, fxPreview, hoverTime, razorOn, viewSpan, waveViews } from "./samplesState";
import { musicalSpans, snippetUnder } from "./sampleView";
import { timeAt } from "./laneInput";
import type { LaneContext } from "./timelineLane";
import { audioInfo } from "./timelineReadout";
import { SpectrogramView } from "./WaveOverlays";

/**
 * What the lane shows: the render with its effects (the source as the outline); an effect hovered in Add effect
 * previews at its defaults on top of the chain (spec §4.1.7); under A/B the source (the render as the outline).
 */
export function shownAudio(session: SampleSession, e: SampleEdits, sourceMips: PeakMips | null) {
  const ab = abSource.value;
  const trying = fxPreview.value;
  const preview = previewOf(session, trying ? effectEdits.add(e, trying).next : e, trying ? null : fxFocus.value, ab);
  const shown = ab ? sourceMips : preview.mips ?? sourceMips;
  const outline = ab ? previewOf(session, e, null, false).mips : preview.mips ? sourceMips : null;
  return { preview, shown, outline };
}

export function AudioTrack(props: {
  session: SampleSession;
  lane: LaneContext;
  /** The edited length (timeline time). */
  len: number;
  sourceMips: PeakMips | null;
  audio: ReturnType<typeof shownAudio>;
  failed: string | null;
  ctx: TimeContext;
  /** The audition playing this sample's span (source times), or null. */
  playing: { readonly start: number; readonly end: number } | null;
  onSnippetMenu(index: number, at: { x: number; y: number }): void;
}) {
  const { session, lane, len, failed } = props;
  const { edits: e, length, view, v } = lane;
  const project = session.project;
  const source = session.source.value;
  const wav = wavMetadataOf(project, source);
  const views = waveViews.value;
  const ab = abSource.value;
  const { preview, shown, outline } = props.audio;
  const bands: WaveBand[] = e.loops.filter((l) => !isHold(l)).map((l) => ({ start: v(l.start), end: v(l.end), color: "--range-loop" }));
  // ADR 0350: the post-exit tail and the pre-entry, shaded under the waveform.
  const spans = musicalSpans(e, length);
  if (spans.tail) bands.push({ start: v(spans.tail[0]), end: v(spans.tail[1]), color: "--marker-exit", hatched: true, label: "Tail" });
  if (spans.preEntry) bands.push({ start: v(spans.preEntry[0]), end: v(spans.preEntry[1]), color: "--marker-exit", label: "Pre-entry" });

  const onWavePress = (vt: number, ev: PointerEvent) => {
    if (ev.button !== 0) return;
    if (razorOn.value) return void act.snipAtPlayhead(lane.toSrc(vt, true));
    const t = sourceTime(e, vt);
    act.movePlayhead(t);
    // Between razor cuts a click also selects the snippet under it (the Inspector shows its bar).
    const s = snippetUnder(e, length, t);
    if (s && e.cuts.length) lane.select({ kind: "snippet", index: s.index });
  };

  return (
    <div class="smp-trk smp-trk-audio">
      <div class="smp-th">
        <span class="smp-th-title">Audio</span>
        <span class="smp-badge" title={wav?.bext ? `Timecode origin ${wav.sampleRate ? formatTime(wav.bext.timeReference / wav.sampleRate, "timecode", props.ctx) : wav.bext.timeReference}` : undefined}>{audioInfo(wav, props.sourceMips, length, e.tempo)}</span>
        <div class="smp-views" role="group" aria-label="Audio view">
          <button type="button" class={`smp-sbtn${views.wave ? " on" : ""}`} aria-pressed={views.wave} aria-label="Waveform" title={views.wave && !views.spectrogram ? "Waveform (one view always stays on)" : views.wave ? "Hide the waveform" : "Show the waveform"}
            onClick={() => (waveViews.value = { wave: !views.wave || !views.spectrogram, spectrogram: views.spectrogram || views.wave })}>
            <SampleIcon name="waveform" size={12} />
          </button>
          <button type="button" class={`smp-sbtn${views.spectrogram ? " on" : ""}`} aria-pressed={views.spectrogram} aria-label="Spectrogram" title={views.spectrogram && !views.wave ? "Spectrogram (one view always stays on)" : views.spectrogram ? "Hide the spectrogram" : "Show the spectrogram (both: a split view)"}
            onClick={() => (waveViews.value = { spectrogram: !views.spectrogram || !views.wave, wave: views.wave || views.spectrogram })}>
            <SampleIcon name="spectrogram" size={12} />
          </button>
        </div>
      </div>
      <div
        class={`smp-lane-audio${razorOn.value ? " razor" : e.cuts.length ? " snippets" : ""}`}
        onContextMenu={(ev) => {
          if (e.cuts.length === 0 || razorOn.value) return;
          const s = snippetUnder(e, length, sourceTime(e, timeAt(ev, lane.lane(), view)));
          if (!s) return;
          ev.preventDefault();
          lane.select({ kind: "snippet", index: s.index });
          props.onSnippetMenu(s.index, { x: ev.clientX, y: ev.clientY });
        }}
      >
        {views.wave && (
          <div class="smp-wave-wrap">
            <Waveform
              mips={shown}
              view={view}
              length={len}
              bands={bands}
              label={`${fileName(source)} waveform${preview.mips && !ab ? " with its effects" : ""}`}
              placeholder={failed ? `Couldn't read the audio: ${failed}` : undefined}
              onView={(nv) => (viewSpan.value = nv)}
              onHover={(t) => (hoverTime.value = t)}
              onPress={onWavePress}
              onDoubleClick={(vt) => !razorOn.value && act.addLoopHere(sourceTime(e, vt))}
            >
              <AudioLaneOverlays
                edits={e}
                length={length}
                view={view}
                width={lane.width}
                x={lane.x}
                selection={lane.selection}
                readOnly={lane.readOnly}
                shown={shown}
                outline={outline}
                wave={views.wave}
                playing={props.playing}
                trim={lane.trim}
                commit={(r) => lane.commit(r)}
              />
            </Waveform>
          </div>
        )}
        {views.spectrogram && <div class="smp-spec-wrap"><SpectrogramView pcm={ab ? pcmNow(project, source) : preview.pcm ?? pcmNow(project, source)} view={view} /></div>}
      </div>
    </div>
  );
}
