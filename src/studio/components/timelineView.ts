// The Studio's zoomable timelines (ADR 0488; the Sequence editor, the Take and Profiler timelines): the shared time
// window (`engine/core/timeWindow.ts`, ADR 0501) built with their narrowest span and lead follow. Pure.
import { LEAD_FOLLOW, timelineModel } from "../../engine/core/timeWindow";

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
