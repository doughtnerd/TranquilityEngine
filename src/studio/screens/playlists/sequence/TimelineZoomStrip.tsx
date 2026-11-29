// The Sequence view's zoom strip (ADR 0343, 0517; proto A13): zoom out, in, to the selection and fit, the zoom
// percentage, and the scrollbar whose thumb scrolls (drag it) and zooms (drag an end). A view over the visible span.
import type { TimeSpan } from "../../../components/timeRulerModel";
import { Icon } from "../../../components/Icon";
import { beginDrag } from "./pointerDrag";
import { SeqIcon } from "./sequenceIcons";
import { thumbOf, viewFromThumb, zoomPercent } from "./timelineLayout";

export interface TimelineZoomStripProps {
  /** The visible span, the furthest it can scroll, and the sequence's length. */
  readonly view: TimeSpan;
  readonly limit: number;
  readonly length: number;
  /** The view is zoomed or scrolled (Fit is offered). */
  readonly zoomed: boolean;
  fmt(t: number): string;
  zoom(factor: number): void;
  zoomToSelection(): void;
  fit(): void;
  /** Show this span. */
  onView(view: TimeSpan): void;
}

export function TimelineZoomStrip(props: TimelineZoomStripProps) {
  const { view, limit, length, fmt } = props;
  const thumb = thumbOf(view, limit);
  const pct = zoomPercent(view, length);
  return (
    <div class="sq-zoom-strip">
      <div class="sq-zoom" role="group" aria-label="Zoom">
        <button type="button" class="sq-ibtn small" aria-label="Zoom out" title="Zoom out (−) · Shift + wheel or a sideways swipe scrolls" disabled={pct <= 100} onClick={() => props.zoom(1 / 1.5)}><Icon name="zoomOut" size={13} /></button>
        <button type="button" class="sq-ibtn small" aria-label="Zoom in" title="Zoom in at the playhead (=) · Ctrl/⌘ + wheel or pinch zooms at the pointer" onClick={() => props.zoom(1.5)}><Icon name="zoomIn" size={13} /></button>
        <button type="button" class="sq-ibtn small" aria-label="Zoom to selection" title="Zoom to the selection (Z)" onClick={props.zoomToSelection}><SeqIcon name="zoomSel" size={13} /></button>
        <button type="button" class="sq-ibtn small" aria-label="Fit" title="Fit the whole sequence (0) · or double-click the scrollbar" disabled={!props.zoomed} onClick={props.fit}><Icon name="fit" size={13} /></button>
        <span class="sq-zoom-pct">{pct}%</span>
      </div>
      <div class="sq-scrollbar" role="scrollbar" aria-orientation="horizontal" aria-label="Scroll and zoom the timeline" aria-valuenow={Math.round(thumb.left * 100)}
        title={`Showing ${fmt(view.start)} – ${fmt(view.end)} of ${fmt(length)} · drag to scroll · drag an end to zoom · double-click to fit`}
        onDblClick={props.fit}
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget || e.button !== 0) return;
          const bar = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const f = (e.clientX - bar.left) / Math.max(1, bar.width);
          props.onView(viewFromThumb(f - thumb.width / 2, thumb.width, limit));
        }}>
        <div class="sq-thumb" style={{ left: `${thumb.left * 100}%`, width: `${Math.max(1, thumb.width * 100)}%` }}
          onPointerDown={(e) => {
            const bar = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
            const part = (e.target as HTMLElement).classList.contains("start") ? "start" : (e.target as HTMLElement).classList.contains("end") ? "end" : "body";
            const t0 = thumb;
            beginDrag(e, {
              threshold: 1,
              move: (dx) => {
                const f = dx / Math.max(1, bar.width);
                if (part === "body") props.onView(viewFromThumb(t0.left + f, t0.width, limit));
                else if (part === "start") props.onView(viewFromThumb(t0.left + f, t0.width - f, limit));
                else props.onView(viewFromThumb(t0.left, t0.width + f, limit));
              },
              up: () => {},
            });
          }}>
          <span class="sq-thumb-edge start" title="Drag to zoom" />
          <span class="sq-thumb-edge end" title="Drag to zoom" />
        </div>
      </div>
    </div>
  );
}
