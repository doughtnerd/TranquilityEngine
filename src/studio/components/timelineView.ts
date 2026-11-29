// The visible span of a zoomable timeline (ADR 0488; the Sequence editor, the Take and Profiler timelines, the Samples
// waveform): clamp, zoom about a time, scroll, follow the playhead, the scrollbar's thumb dragged or stretched, time ↔ x,
// and what a wheel event does. One model for every timeline that zooms, so they feel alike; each view passes its own
// narrowest span and follow behaviour. Pure.
import type { TimeSpan } from "./timeRulerModel";

/**
 * How a view follows the playhead: it stays while `t` is inside it and short of `edge` (a share of the span) before the
 * right edge; otherwise it moves so `t` sits `lead` (a share of the span) after its start.
 */
export interface TimelineFollow {
  readonly edge: number;
  readonly lead: number;
}

/** The Sequence, Take and Profiler timelines: move just before the edge, with `t` a tenth in. */
export const LEAD_FOLLOW: TimelineFollow = { edge: 0.02, lead: 0.1 };
/** The Samples waveform: page when `t` leaves the view, the next page starting at it. */
export const PAGE_FOLLOW: TimelineFollow = { edge: 0, lead: 0 };

export interface TimelineOptions {
  /** The narrowest span the view may zoom to, seconds. */
  readonly minSpan: number;
  readonly follow: TimelineFollow;
}

export interface WheelLike {
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly deltaX: number;
  readonly deltaY: number;
}

/** One zoomable view's rules; `limit` is the end of the time the view may show (it starts at 0). */
export interface TimelineModel {
  readonly minSpan: number;
  /** `view` kept inside `[0, limit]` and no narrower than `minSpan` (a span wider than the limit is the limit). */
  clamp(view: TimeSpan, limit: number): TimeSpan;
  /** Zoom by `factor` (>1 zooms in) keeping time `at` under the same pixel. */
  zoom(view: TimeSpan, factor: number, at: number, limit: number): TimeSpan;
  /** Scroll by `seconds` (negative: earlier). */
  scroll(view: TimeSpan, seconds: number, limit: number): TimeSpan;
  /** The view a dragged or stretched scrollbar thumb shows (scrollbar-zoom: stretching an end zooms). */
  fromThumb(left: number, width: number, limit: number): TimeSpan;
  /** Keep `t` in view while following the playhead (the same view back when it already shows). */
  follow(view: TimeSpan, t: number, limit: number): TimeSpan;
  /**
   * What a wheel event does: Ctrl/⌘ + wheel (and a trackpad pinch, which arrives as a wheel with ctrlKey) zooms about
   * `at`; Shift + wheel or a sideways swipe scrolls (`width` px is the lane's width); anything else leaves the view
   * (null: let the page scroll).
   */
  wheel(view: TimeSpan, e: WheelLike, at: number, width: number, limit: number): TimeSpan | null;
}

/** The zoom a wheel's `deltaY` asks for (>1 zooms in). */
const wheelZoomFactor = (deltaY: number): number => Math.exp(-deltaY * 0.002);

/** A view model with `options`' narrowest span and follow behaviour. */
export function timelineModel(options: TimelineOptions): TimelineModel {
  const { minSpan, follow } = options;
  const clamp = (view: TimeSpan, limit: number): TimeSpan => {
    const len = Math.max(minSpan, limit);
    let span = Math.min(len, Math.max(minSpan, view.end - view.start));
    if (!Number.isFinite(span)) span = len;
    let start = Math.min(Math.max(0, view.start), len - span);
    if (!Number.isFinite(start)) start = 0;
    return { start, end: start + span };
  };
  const zoom = (view: TimeSpan, factor: number, at: number, limit: number): TimeSpan => {
    const span = (view.end - view.start) / (factor > 0 ? factor : 1);
    const k = (at - view.start) / Math.max(1e-9, view.end - view.start);
    return clamp({ start: at - k * span, end: at - k * span + span }, limit);
  };
  const scroll = (view: TimeSpan, seconds: number, limit: number): TimeSpan => clamp({ start: view.start + seconds, end: view.end + seconds }, limit);
  return {
    minSpan,
    clamp,
    zoom,
    scroll,
    fromThumb: (left, width, limit) => clamp({ start: left * limit, end: (left + width) * limit }, limit),
    follow: (view, t, limit) => {
      const span = view.end - view.start;
      if (t >= view.start && t <= view.end - span * follow.edge) return view;
      return clamp({ start: t - span * follow.lead, end: t - span * follow.lead + span }, limit);
    },
    wheel: (view, e, at, width, limit) => {
      if (e.ctrlKey || e.metaKey) return zoom(view, wheelZoomFactor(e.deltaY), at, limit);
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return scroll(view, ((e.deltaX || e.deltaY) / Math.max(1, width)) * (view.end - view.start), limit);
      return null;
    },
  };
}

/** The narrowest span the Sequence, Take and Profiler timelines zoom to, seconds. */
export const MIN_SPAN = 0.05;

/** The Sequence, Take and Profiler timelines' rules. */
export const {
  clamp: clampTimeline,
  zoom: zoomTimeline,
  scroll: scrollTimeline,
  fromThumb: viewFromThumb,
  follow: followView,
  wheel: wheelTimeline,
} = timelineModel({ minSpan: MIN_SPAN, follow: LEAD_FOLLOW });

/** The scrollbar thumb as fractions of the track. */
export function thumbOf(view: TimeSpan, limit: number): { left: number; width: number } {
  return { left: view.start / limit, width: (view.end - view.start) / limit };
}

export const timeToPx = (t: number, view: TimeSpan, width: number): number => ((t - view.start) / (view.end - view.start)) * width;
export const pxToTime = (x: number, view: TimeSpan, width: number): number => view.start + (x / Math.max(1, width)) * (view.end - view.start);

/** The zoom readout: the share of `full` seconds now shown ("100%" whole, "400%" a quarter). */
export const zoomPercentOf = (view: TimeSpan, full: number): number => Math.round((full / Math.max(1e-9, view.end - view.start)) * 100);
