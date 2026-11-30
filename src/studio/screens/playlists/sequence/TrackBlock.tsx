// One track of the Sequence timeline (ADR 0343, 0557; proto A3–A6): its header, its clip lane (the clips with their
// curves, ADSR handles and Async voice cursors, the crossfade zones, a drop's ghost) and its open automation lanes. It
// draws what it is given and reports gestures through `actions`; the gestures and edits stay in `SequenceView.tsx`.
// The sequence it draws is a new object after every edit, so the props change whenever it does.
import type { PlaylistBody, SequenceSettings } from "../../../../engine/audio/playlist/types";
import type { PeakMips } from "../../../../plugins/audio/editor/music/peaksMip";
import type { Pcm } from "../../samples/seam";
import type { AdsrHandle } from "./adsrModel";
import { isTimeInput, type AutomationOwner, type shownCurve } from "./automationEdits";
import { liveAutomationValue, type LiveInputs } from "./automationLive";
import { AutomationLaneRow, type AutomationLaneRowProps } from "./AutomationLaneRow";
import { clipFollows } from "./clipGeometry";
import { clipLength, clipName, findClip, type SourceOf } from "./sequenceModel";
import { laneKeys, type SeqSelection } from "./sequenceSelection";
import { TimelineClip } from "./TimelineClip";
import { clipVoice, crossfadeZones } from "./timelineOverlays";
import type { TrackRow } from "./timelineLayout";
import { TrackHeader, type TrackHeaderProps } from "./TrackHeader";

/** Where a drop would land: a track row (or a new track below them), its time and length, and what it says. */
export interface Ghost {
  readonly ti: number | "new";
  readonly at: number;
  readonly length: number;
  readonly ok: boolean;
  readonly text: string;
}

/** What a track's rows report; each gesture is the view's. */
export interface TrackBlockActions {
  pressHeader(e: PointerEvent): void;
  trackMenu(e: MouseEvent): void;
  toggle: TrackHeaderProps["onToggle"];
  toggleLanes(): void;
  volume(value: number, dragging: boolean): void;
  deleteTrack(): void;
  pressLane(e: PointerEvent): void;
  laneMenu(e: MouseEvent): void;
  laneMove(e: PointerEvent): void;
  laneLeave(): void;
  pressClip(e: PointerEvent, clip: string, part: "body" | "start" | "end"): void;
  dblClickClip(e: MouseEvent, clip: string): void;
  clipMenu(e: MouseEvent, clip: string): void;
  hoverClip(e: PointerEvent | null, clip: string): void;
  pressAdsr(e: PointerEvent, clip: string, handle: AdsrHandle, box: { width: number; height: number }): void;
  selectClip(clip: string, add: boolean): void;
  pressPoint(e: PointerEvent, owner: AutomationOwner, automation: string, index: number, laneHeight: number, xScale?: (dx: number) => number): void;
  removePoints(owner: AutomationOwner, automation: string, keys: number[]): void;
  pointMenu(e: MouseEvent, owner: AutomationOwner, automation: string, index: number, title: string, curveLength: number): void;
  editLaneCurve(automation: string): void;
  removeLane(automation: string): void;
  drivenBy(automation: string, ...args: Parameters<AutomationLaneRowProps["onDrivenBy"]>): void;
  addLanePoint(e: MouseEvent, automation: string): void;
}

export interface TrackBlockProps {
  readonly row: TrackRow;
  /** The sequence drawn (a drag's preview while one runs). */
  readonly s: SequenceSettings;
  readonly sel: SeqSelection;
  readonly writable: boolean;
  /** Some track is soloed (the others sound silent). */
  readonly anySolo: boolean;
  readonly lanesOpen: boolean;
  readonly razor: boolean;
  /** The lanes' width in pixels, and the time ↔ pixel maps over the view. */
  readonly width: number;
  toPx(t: number): number;
  toT(px: number): number;
  visible(a: number, b: number): boolean;
  readonly length: number;
  readonly playhead: number;
  /** Playing (with Release pressed or not), else null. */
  readonly playing: { readonly released: boolean } | null;
  readonly live: LiveInputs;
  readonly audioView: { readonly wave: boolean; readonly spec: boolean };
  readonly sourceOf: SourceOf;
  peaksOf(path: string): PeakMips | null;
  pcmOf?(path: string): Pcm | null;
  loadPlaylist(path: string): PlaylistBody | null;
  /** The curve each clip shows (the chosen one, else its first time curve). */
  shownCurve(clip: string): ReturnType<typeof shownCurve>;
  /** A header drag reordering the tracks. */
  readonly reorder: { readonly from: number; readonly to: number } | null;
  readonly ghost: Ghost | null;
  readonly actions: TrackBlockActions;
}

export function TrackBlock(props: TrackBlockProps) {
  const { row: r, s, sel, toPx, visible, sourceOf, playing, playhead, actions: on } = props;
  const t = r.track;
  const silent = t.mute || (props.anySolo && !t.solo);
  const vol = t.automation.find((a) => a.target === "volume" && !a.bypass);
  const zones = crossfadeZones(t, sourceOf);
  const reorder = props.reorder;
  const ghost = props.ghost;
  const loops = { released: !!playing?.released, values: props.live.values };
  return (
    <div class={`sq-track-block${reorder?.from === r.ti ? " dragging" : ""}${reorder && reorder.to === r.ti && reorder.from !== r.ti ? (reorder.to > reorder.from ? " drop-after" : " drop-before") : ""}`}>
      <div class="sq-row" style={{ height: `${r.h}px` }}>
        <TrackHeader
          track={t}
          selected={(sel.focus === "track" && sel.track === t.id) || sel.clips.some((id) => findClip(s, id)?.track.id === t.id)}
          writable={props.writable}
          lanesOpen={props.lanesOpen}
          height={r.h}
          volumeNow={vol ? { value: liveAutomationValue(vol, props.live), by: isTimeInput(vol.input) ? "the timeline" : (vol.input as { parameter: string }).parameter } : null}
          onPress={on.pressHeader}
          onMenu={on.trackMenu}
          onToggle={on.toggle}
          onToggleLanes={on.toggleLanes}
          onVolume={on.volume}
          onDelete={on.deleteTrack}
        />
        <div class={`sq-lane${t.enabled ? "" : " disabled"}`} onPointerDown={on.pressLane} onContextMenu={on.laneMenu} onPointerMove={on.laneMove} onPointerLeave={on.laneLeave}>
          {t.clips.map((c) => {
            const src = sourceOf(c);
            const len = clipLength(c, src);
            if (!visible(c.at, c.at + len)) return null;
            const x = toPx(c.at);
            const shown = props.shownCurve(c.id);
            const owner = { clip: c.id };
            return (
              <TimelineClip
                key={c.id}
                clip={c}
                track={t}
                src={src}
                peaks={c.sample !== undefined && props.audioView.wave ? props.peaksOf(c.sample) : null}
                pcm={c.sample !== undefined && props.audioView.spec && props.pcmOf ? props.pcmOf(c.sample) : null}
                view={props.audioView}
                left={x}
                width={toPx(c.at + len) - x}
                height={r.h - 6}
                selected={sel.clips.includes(c.id)}
                silent={silent}
                follows={!!clipFollows(s, c.id, sourceOf)}
                razor={props.razor}
                playingHere={!!playing && playhead >= c.at && playhead < c.at + len}
                voice={playing ? clipVoice(t, c, src, playhead - c.at, loops) : null}
                playlistType={typeof c.playlist === "string" ? props.loadPlaylist(c.playlist)?.type ?? null : typeof c.playlist === "object" ? c.playlist.type : null}
                playlistCount={typeof c.playlist === "object" ? c.playlist.entries.length : null}
                curve={shown ? { ...shown, keys: laneKeys(sel, owner, shown.automation.id) } : null}
                onPress={(e, part) => on.pressClip(e, c.id, part)}
                onDoubleClick={(e) => on.dblClickClip(e, c.id)}
                onMenu={(e) => on.clipMenu(e, c.id)}
                onHover={(e) => on.hoverClip(e, c.id)}
                onPointPress={(i, e) => shown && on.pressPoint(e, owner, shown.automation.id, i, r.h - 6)}
                onPointDoubleClick={(i) => shown && on.removePoints(owner, shown.automation.id, [i])}
                onPointMenu={(i, e) => shown && on.pointMenu(e, owner, shown.automation.id, i, clipName(c), len)}
                onAdsrPress={(h, e, box) => on.pressAdsr(e, c.id, h, box)}
                onKeySelect={(add) => on.selectClip(c.id, add)}
              />
            );
          })}
          {zones.map((z) => visible(z.from, z.to) && (
            <div key={`${z.a}-${z.b}`} class="sq-xfade" style={{ left: `${toPx(z.from)}px`, width: `${Math.max(2, toPx(z.to) - toPx(z.from))}px` }}
              title={`Crossfade ${Math.round((z.to - z.from) * 1000)} ms: ${clipName(t.clips.find((c) => c.id === z.a)!)} → ${clipName(t.clips.find((c) => c.id === z.b)!)}`}>
              <svg viewBox="0 0 10 10" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0L10 10M10 0L0 10" vector-effect="non-scaling-stroke" /></svg>
            </div>
          ))}
          {ghost && ghost.ti === r.ti && <div class={`sq-ghost${ghost.ok ? "" : " refused"}`} style={{ left: `${toPx(ghost.at)}px`, width: `${Math.max(8, toPx(ghost.at + ghost.length) - toPx(ghost.at))}px` }}>{ghost.text}</div>}
        </div>
      </div>
      {r.lanes.map((lane) => {
        const owner = { track: t.id };
        return (
          <AutomationLaneRow key={lane.automation} track={t} automation={t.automation.find((x) => x.id === lane.automation)!} height={lane.h} width={props.width} toX={toPx} fromX={props.toT}
            inputs={props.live} length={props.length} writable={props.writable} selected={laneKeys(sel, owner, lane.automation)}
            onEditCurve={() => on.editLaneCurve(lane.automation)}
            onDelete={() => on.removeLane(lane.automation)}
            onDrivenBy={(...args) => on.drivenBy(lane.automation, ...args)}
            onAddPoint={(e) => on.addLanePoint(e, lane.automation)}
            onPointPress={(i, e, xScale) => on.pressPoint(e, owner, lane.automation, i, lane.h, xScale)}
            onPointDoubleClick={(i) => on.removePoints(owner, lane.automation, [i])}
            onPointMenu={(i, e) => on.pointMenu(e, owner, lane.automation, i, t.name, props.length)} />
        );
      })}
    </div>
  );
}
