// The guides drawn over every track of the Sequence timeline (ADR 0343, 0557; proto A4, A6): loop bands and hold lines,
// marker lines, the past-end shading, the playhead, the razor's cut line and the marquee. Draws what it is given.
import type { SequenceSettings } from "../../../../engine/audio/playlist/types";
import { markerColourCss } from "./markerLook";
import { HEADER_WIDTH, type TrackRow } from "./timelineLayout";

/** A marquee being dragged over empty lane space: its times and the track rows it spans. */
export interface Marquee {
  readonly t0: number;
  readonly t1: number;
  readonly r0: number;
  readonly r1: number;
}

export interface TimelineGuidesProps {
  readonly s: SequenceSettings;
  readonly rows: readonly TrackRow[];
  /** The rows' total height. */
  readonly height: number;
  readonly width: number;
  toPx(t: number): number;
  visible(a: number, b: number): boolean;
  readonly selectedLoop: string | null;
  readonly length: number;
  /** The playhead, when it is in view. */
  readonly playhead: number | null;
  readonly playing: boolean;
  /** Where the razor would cut (razor mode, over a lane). */
  readonly razorAt: number | null;
  readonly marquee: Marquee | null;
}

export function TimelineGuides(props: TimelineGuidesProps) {
  const { s, rows, toPx, visible, marquee } = props;
  const endX = toPx(props.length);
  let box = null;
  if (marquee) {
    const [a, b] = marquee.t0 <= marquee.t1 ? [marquee.t0, marquee.t1] : [marquee.t1, marquee.t0];
    const [lo, hi] = marquee.r0 <= marquee.r1 ? [marquee.r0, marquee.r1] : [marquee.r1, marquee.r0];
    const top = rows[lo]?.y ?? 0, bottom = (rows[hi]?.y ?? 0) + (rows[hi]?.h ?? 0);
    box = <div class="sq-marquee" style={{ left: `${toPx(a)}px`, width: `${toPx(b) - toPx(a)}px`, top: `${top}px`, height: `${bottom - top}px` }} />;
  }
  return (
    <div class="sq-overlay" style={{ left: `${HEADER_WIDTH}px`, height: `${Math.max(props.height, 1)}px` }}>
      {s.loops.map((l) => visible(l.start, l.end) && (l.start === l.end
        ? <div key={l.id} class={`sq-g-hold${props.selectedLoop === l.id ? " on" : ""}`} style={{ left: `${toPx(l.start)}px` }} />
        : <div key={l.id} class={`sq-g-loop${props.selectedLoop === l.id ? " on" : ""}`} style={{ left: `${toPx(l.start)}px`, width: `${toPx(l.end) - toPx(l.start)}px` }} />))}
      {s.markers.map((m) => visible(m.at, m.at) && <div key={m.id} class={`sq-g-marker ${m.type ?? "note"}`} style={{ left: `${toPx(m.at)}px`, ...(m.colour ? { borderColor: markerColourCss(m) } : {}) }} />)}
      {endX <= props.width && <div class="sq-pastend" style={{ left: `${Math.max(0, endX)}px` }} />}
      {props.playhead !== null && <div class={`sq-ph-line${props.playing ? " playing" : ""}`} style={{ left: `${toPx(props.playhead)}px` }} />}
      {props.razorAt !== null && <div class="sq-razor-line" style={{ left: `${toPx(props.razorAt)}px` }} />}
      {box}
    </div>
  );
}
