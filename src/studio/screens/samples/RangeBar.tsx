// The Sample panel's range scrollbar (spec §4.1.6, ADR 0530): the visible span over the whole length. A view over the
// panel's view span.
import { useRef } from "preact/hooks";
import { fitView, sampleTimeline } from "../../components/waveformModel";
import { drag, timeAt } from "./laneInput";

/**
 * The range scrollbar: the visible span over the whole length; drag the body to scroll, a round end handle to zoom,
 * press the track to centre there; double-click fits. From the keyboard, the arrows scroll a tenth of the span (Page
 * Up/Down a whole span), Home and End go to the ends.
 */
export function RangeBar(props: { view: { start: number; end: number }; length: number; label: string; onView(v: { start: number; end: number }): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const { view, length } = props;
  const pct = (t: number) => `${(t / length) * 100}%`;
  const span = view.end - view.start;
  const scrollTo = (start: number) => props.onView(sampleTimeline.clamp({ start, end: start + span }, length));
  const onKeyDown = (ev: KeyboardEvent) => {
    const to = ({ ArrowLeft: view.start - span / 10, ArrowRight: view.start + span / 10, PageUp: view.start - span, PageDown: view.start + span, Home: 0, End: length - span } as Record<string, number>)[ev.key];
    if (to === undefined) return;
    ev.preventDefault();
    ev.stopPropagation();
    scrollTo(to);
  };
  const full = { start: 0, end: length };
  const dragPart = (part: "body" | "start" | "end") => (ev: PointerEvent) => {
    ev.stopPropagation();
    const grab = timeAt(ev, ref.current!, full) - view.start;
    drag(ev, ref.current!, full, (t) => {
      if (part === "body") props.onView(sampleTimeline.clamp({ start: t - grab, end: t - grab + span }, length));
      else if (part === "start") props.onView(sampleTimeline.clamp({ start: Math.min(t, view.end - sampleTimeline.minSpan), end: view.end }, length));
      else props.onView(sampleTimeline.clamp({ start: view.start, end: Math.max(t, view.start + sampleTimeline.minSpan) }, length));
    });
  };
  return (
    <div
      ref={ref}
      class="smp-range"
      title={`${props.label} · drag to scroll · drag an end to zoom · double-click to fit`}
      onPointerDown={(ev) => {
        if (ev.button !== 0) return;
        scrollTo(timeAt(ev, ref.current!, full) - span / 2);
      }}
      onDblClick={() => props.onView(fitView(length))}
    >
      <div
        class="smp-range-thumb"
        role="scrollbar"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={length}
        aria-valuenow={view.start}
        aria-valuetext={props.label}
        aria-label="Timeline view"
        onKeyDown={onKeyDown}
        style={{ left: pct(view.start), width: pct(span) }}
        onPointerDown={dragPart("body")}
      >
        <span class="smp-range-knob start" title="Drag to zoom" onPointerDown={dragPart("start")} />
        <span class="smp-range-knob end" title="Drag to zoom" onPointerDown={dragPart("end")} />
      </div>
    </div>
  );
}
