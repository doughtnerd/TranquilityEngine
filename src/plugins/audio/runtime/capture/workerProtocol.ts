// ADR 0516 (from 0171/0172's `format.ts`; contract H3; Rc5 implements `capture/worker.ts`, Rc6 `appendSegment`): the
// capture Worker's messages. The editor posts a `CaptureWorkerRequest` and reads a `CaptureWorkerResponse`; both are
// structured-clone data (typed arrays transferred), so a page that only talks to the Worker needs no codec.
import type { CaptureErrorInfo } from "./captureError";
import type { CaptureHeader, CaptureMeta } from "./format";
import type { LoudnessGap, LoudnessMark, LoudnessTargetLike, LoudnessValues } from "../mix/loudnessTrackModel";

/** A column `range` can return (Rc5 and Pf1 own the vocabulary; a string so H3 needn't guess it). */
export type CaptureColumn = string;

/** What `open` answers: enough for the overview before any `seek`. */
export interface CaptureSummary {
  header: CaptureHeader;
  meta: CaptureMeta;
  recordCount: number;
  keyframeCount: number;
  epochCount: number;
  /** Seconds on the profiler's continuous axis (each EPOCH's `timeOffset`). */
  startSeconds: number;
  endSeconds: number;
  truncated: boolean;
  /** Non-fatal findings: an INDEX that failed its bounds (scanned instead), a differing `audio` section (Rc5). */
  warnings: readonly string[];
}

/** The table at one instant (Rc5 fills the fields beyond the cursor; Rc1b's keyframe types are its parts). */
export interface CaptureSnapshot {
  seconds: number;
  epoch: number;
  frame: number;
  seq: number;
  /** The keyframe it was rebuilt from. */
  keyframeSeq: number;
}

// Pf6 (M5b, W7): the loudness protocol. Times are seconds on the Worker's continuous axis. ADR 0516: the values, gaps,
// marks and targets are the loudness model's own types (`runtime/mix/loudnessTrackModel.ts`, which the Worker runs), under
// the names the editor's views know; only the transferred columns are the Worker's.

/** The values at a time on one bus; LUFS or dBTP, `-Infinity` where undefined. */
export type CaptureLoudnessValues = LoudnessValues;
/** A span the series has no audio for. */
export type CaptureLoudnessGap = LoudnessGap;
/** A span outside the target; warn only. */
export type CaptureLoudnessMark = LoudnessMark;
/** A target as `audio.loudnessTargets` has it; the Worker reads it and changes nothing. */
export type CaptureLoudnessTarget = LoudnessTargetLike;
/** One bus's series, as parallel columns (transferred): sample i is at `time[i]`. `incomplete` is 0 or 1. */
export interface CaptureLoudnessColumns {
  time: Float64Array;
  momentary: Float64Array;
  shortTerm: Float64Array;
  integrated: Float64Array;
  lra: Float64Array;
  truePeak: Float64Array;
  peak: Float64Array;
  incomplete: Uint8Array;
}

/** Editor -> Worker. `id` names the request; `cancel` names the request to cancel. */
export type CaptureWorkerRequest =
  /** Pf6: the buses the capture's STATUS records meter (slot, sample count) and how the series was built. */
  | { type: "loudnessInfo"; id: number }
  /** Pf6: one bus's series over [t0, t1] (the whole capture by default). */
  | { type: "loudnessSeries"; id: number; slot: number; t0?: number; t1?: number }
  /** Pf6: the values at `t` for one bus (every bus when `slot` is omitted): the newest sample at or before `t`. */
  | { type: "loudnessAt"; id: number; t: number; slot?: number }
  /** Pf6: the spans outside `target` for every bus. */
  | { type: "loudnessMarks"; id: number; target: CaptureLoudnessTarget; metrics?: readonly ("integrated" | "shortTerm" | "momentary")[]; truePeak?: boolean }
  /** A file's bytes (transferred), or for a live view the 96 B header plus raw META with no records (`recordCount` 0). */
  | { type: "open"; id: number; source: "file" | "live"; bytes: ArrayBuffer }
  /** Live (R17, Rc6): one sealed segment of raw records (starting at a KEYFRAME, no header), continuing the open view's seq and epoch. */
  | { type: "appendSegment"; id: number; bytes: ArrayBuffer }
  | { type: "seek"; id: number; seconds: number }
  | { type: "range"; id: number; t0: number; t1: number; columns: readonly CaptureColumn[] }
  | { type: "cancel"; id: number }
  | { type: "close"; id: number };

/** Worker -> editor. Typed arrays in `range` and `loudnessSeries` are transferred. */
export type CaptureWorkerResponse =
  | { type: "loudnessInfo"; id: number; mode: "replay" | "seek"; buses: { slot: number; samples: number }[] }
  | { type: "loudnessSeries"; id: number; slot: number; columns: CaptureLoudnessColumns; gaps: CaptureLoudnessGap[] }
  | { type: "loudnessAt"; id: number; t: number; buses: { slot: number; values: CaptureLoudnessValues | null }[] }
  | { type: "loudnessMarks"; id: number; marks: CaptureLoudnessMark[] }
  | { type: "progress"; id: number; phase: "inflate" | "records"; done: number; total: number }
  | { type: "opened"; id: number; summary: CaptureSummary }
  | { type: "appended"; id: number; summary: CaptureSummary }
  | { type: "snapshot"; id: number; snapshot: CaptureSnapshot }
  | { type: "range"; id: number; t0: number; t1: number; columns: Record<CaptureColumn, Float64Array | Float32Array | Uint32Array> }
  | { type: "cancelled"; id: number }
  | { type: "closed"; id: number }
  | { type: "error"; id: number; error: CaptureErrorInfo };
