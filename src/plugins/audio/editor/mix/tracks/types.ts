// ADR 0171 amended by 0172 (M5a, wave 7; a coordinator contract for Pf3b, Pf3c, Pf3d and Pf4): what a profiler track
// module hands the panel. Each module in `tracks/` exports one or more `TrackModule`s built from the capture and the pure
// models (`cpuTrack.ts`, `voiceTableModel.ts`, `busFactorsModel.ts`, `cursorModel.ts`); the Audio Studio's Profiler
// (`studio/screens/profiler/profilerData.ts`) reads their `TrackData` and its timeline draws it. Track modules draw
// nothing themselves. (The editor's own canvas timeline, `drawTimeline.ts`, was never mounted and is gone, ADR 0624.)
import type { ProfileSource } from "../profilerSource";
import type { Track } from "../timelineModel";

/** The colour role a series is drawn in, named after the editor theme's tokens (`ThemeTokens`: `bgSunken` is `bg`). */
export type TimelineColorKey = "bg" | "panel" | "border" | "text" | "muted" | "accent" | "accent2" | "accentSoft" | "warning" | "danger";

/** A line over time; `values` the same length as `times` (ascending seconds). */
export interface LineSeries {
  readonly times: ArrayLike<number>;
  readonly values: ArrayLike<number>;
  readonly color: TimelineColorKey;
  /** The scale's top; defaults to the largest value in view. */
  readonly yMax?: number;
}

/** What a track shows: `lines` for "line" (one shared scale) and "lanes" (one band per series), `ticks` for "ticks". */
export interface TrackData {
  readonly lines?: readonly LineSeries[];
  readonly ticks?: ArrayLike<number>;
  readonly tickColor?: TimelineColorKey;
}

/** What a track module reads: the open capture. Names are the capture's at the instant asked (`captureNames(source.summary)`, ADR 0260). */
export interface TrackContext {
  readonly source: ProfileSource;
}

/** One track: its row in the list, its data, and the text a hover shows. */
export interface TrackModule {
  /** Its row (`id` unique across all modules; prefix it with the module's name, e.g. `cpu.load`). */
  readonly track: Track;
  /**
   * Its data over the whole capture (the view downsamples it). Called when the cache is cold or after
   * `refresh`; returns `undefined` when the capture has nothing for it (the panel shows the empty state).
   */
  data(): TrackData | undefined;
  /** Re-reads the source after it grew (live) or changed; resolves when `data()` has the new values. */
  refresh(): Promise<void>;
  /** The hover text at capture time `t` (seconds on the viewport's axis), or `null` for none. A model's string, never built in a view. */
  tooltipAt?(t: number): string | null;
}

/** A module's factory: the panel calls it once per opened capture. */
export type TrackFactory = (ctx: TrackContext) => readonly TrackModule[];
