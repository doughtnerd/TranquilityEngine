// The visible window of a zoomable time view (ADR 0488, moved here by 0501 so the editor's plugins and the Studio share
// it): clamp, zoom about a time, scroll, follow the playhead, the scrollbar's thumb dragged or stretched, time <-> x, and
// what a wheel event does. One model for every view that zooms through time (the Studio's Sequence, Take, Profiler and
// Samples timelines, the audio plugin's mix timeline), so they feel alike; each view passes its own narrowest span and
// follow behaviour. Pure.

/** A visible span of time, seconds. */
export interface TimeSpan {
  readonly start: number;
  readonly end: number;
}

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

/**
 * One zoomable view's rules; `limit` is the end of the time the view may show (it starts at 0). A limit that isn't a
 * positive finite number is 0: the view is then `[0, minSpan]`.
 */
export interface TimelineModel {
  readonly minSpan: number;
  /** `view` kept inside `[0, limit]` and no narrower than `minSpan` (a span wider than the limit is the limit). */
  clamp(view: TimeSpan, limit: number): TimeSpan;
  /** Zoom by `factor` (>1 zooms in) keeping time `at` under the same pixel, also where the span stops at a bound. */
  zoom(view: TimeSpan, factor: number, at: number, limit: number): TimeSpan;
  /** Scroll by `seconds` (negative: earlier). */
  scroll(view: TimeSpan, seconds: number, limit: number): TimeSpan;
  /** The view with its span ending at `limit` (or as near as the clamp allows): a live view pinned to the growing end. */
  pinEnd(view: TimeSpan, limit: number): TimeSpan;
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

/** The zoom a wheel's `deltaY` (pixels) asks for (>1 zooms in): every zoomable time view zooms at this rate. */
export const wheelZoomFactor = (deltaY: number): number => Math.exp(-deltaY * 0.002);

/** A view model with `options`' narrowest span and follow behaviour. */
export function timelineModel(options: TimelineOptions): TimelineModel {
  const { minSpan, follow } = options;
  /** The widest span: the limit, or `minSpan` when the limit is shorter or isn't a positive finite number. */
  const widest = (limit: number): number => Math.max(minSpan, Number.isFinite(limit) && limit > 0 ? limit : 0);
  const clamp = (view: TimeSpan, limit: number): TimeSpan => {
    const len = widest(limit);
    let span = Math.min(len, Math.max(minSpan, view.end - view.start));
    if (!Number.isFinite(span)) span = len;
    let start = Math.min(Math.max(0, view.start), len - span);
    if (!Number.isFinite(start)) start = 0;
    return { start, end: start + span };
  };
  const zoom = (view: TimeSpan, factor: number, at: number, limit: number): TimeSpan => {
    if (!(factor > 0) || !Number.isFinite(factor)) return clamp(view, limit);
    const old = view.end - view.start;
    // The span stops at its bounds before the start is placed, so `at` stays put when the zoom can go no further.
    const span = Math.min(widest(limit), Math.max(minSpan, old / factor));
    const k = (at - view.start) / Math.max(1e-9, old);
    return clamp({ start: at - k * span, end: at - k * span + span }, limit);
  };
  const scroll = (view: TimeSpan, seconds: number, limit: number): TimeSpan => clamp({ start: view.start + seconds, end: view.end + seconds }, limit);
  return {
    minSpan,
    clamp,
    zoom,
    scroll,
    pinEnd: (view, limit) => {
      const c = clamp(view, limit);
      const span = c.end - c.start;
      return clamp({ start: limit - span, end: limit }, limit);
    },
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

/** The scrollbar thumb as fractions of the track. */
export function thumbOf(view: TimeSpan, limit: number): { left: number; width: number } {
  return { left: view.start / limit, width: (view.end - view.start) / limit };
}

export const timeToPx = (t: number, view: TimeSpan, width: number): number => ((t - view.start) / (view.end - view.start)) * width;
export const pxToTime = (x: number, view: TimeSpan, width: number): number => view.start + (x / Math.max(1, width)) * (view.end - view.start);

/** The zoom readout: the share of `full` seconds now shown ("100%" whole, "400%" a quarter). */
export const zoomPercentOf = (view: TimeSpan, full: number): number => Math.round((full / Math.max(1e-9, view.end - view.start)) * 100);
