// What the Sample panel's rows (markers, loops, trim) are given (ADR 0530): the edits and the view, the time mappings,
// the lane to measure drags against, and the actions they call. The panel builds it once per render.
import type { SampleEdits, SampleLoop, SampleMarker } from "../../../engine/audio/sample/types";
import type { KeyedItem } from "./laneInput";
import type { SampleEdit } from "./sampleEditing";
import type { SampleSelection } from "./sampleView";

type At = { readonly x: number; readonly y: number };

export interface LaneContext {
  readonly edits: SampleEdits;
  /** The source's length, seconds. */
  readonly length: number;
  /** The lanes' view (timeline time) and width, px. */
  readonly view: { readonly start: number; readonly end: number };
  readonly width: number;
  readonly readOnly: boolean;
  readonly selection: SampleSelection;
  /** The trim, source seconds. */
  readonly trim: readonly [number, number];
  /** A source time in timeline time (closed gaps removed). */
  v(t: number): number;
  /** A source time's x on the lanes. */
  x(t: number): number;
  /** A source time as the time display shows it. */
  timeText(t: number): string;
  /** A length in seconds as the time display shows it. */
  lengthText(seconds: number): string;
  /** The lanes column, which drags measure against. */
  lane(): HTMLElement;
  /** The lane time under a pointer. */
  laneTime(e: { clientX: number }): number;
  /** A lane time to a snapped source time (`zero`: and to the nearest zero crossing when the sample snaps to them). */
  toSrc(vt: number, zero?: boolean): number;
  /** The edits now (a drag commits against them). */
  now(): SampleEdits;
  /** Commit an edit as one step (`coalesce`: into the drag's step); false when refused. */
  commit(r: SampleEdit, coalesce?: boolean): boolean;
  select(s: SampleSelection): void;
  /** A key on a focused item. */
  keys(e: KeyboardEvent, item: KeyedItem): void;
  markerMenu(m: SampleMarker, at: At): void;
  loopMenu(l: SampleLoop, at: At): void;
  reservedMenu(s: SampleSelection, at: At): void;
  /** Rename marker `m` in the inline editor at `at`. */
  renameMarker(m: SampleMarker, at: At): void;
}
