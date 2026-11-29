// What a drag or a key on a Sample panel timeline item edits (spec §4.1.5, §4.1.11, ADR 0530): a marker's body or ends,
// a loop's body or ends, the trim's body or ends, and the keys on a focused item (nudge by the snap step, move the
// playhead, delete, rename, menu). Pure: source times in, a `SampleEdit` or an action out; the panel does the DOM.
import type { SampleEdits } from "../../../engine/audio/sample/types";
import type { TimeContext } from "../../components/timeRulerModel";
import { moveLoop, moveMarker, setTrim, slideLoop, type SampleEdit } from "./sampleEditing";
import { trimOf } from "./sampleTime";
import { snapSeconds, type SnapSetting } from "./sampleView";

/** The part of an item a press grabbed. */
export type DragPart = "body" | "start" | "end";

/** Marker `id` dragged by `part` to source time `t` (the body keeps a range's length); null when it is gone. */
export function markerDrag(e: SampleEdits, id: string, part: DragPart, t: number, length: number): SampleEdit | null {
  const cur = e.markers.find((y) => y.id === id);
  if (!cur) return null;
  if (part === "end") return moveMarker(e, id, cur.at, length, Math.max(cur.at + 0.001, t));
  if (part === "start" && cur.end !== undefined) return moveMarker(e, id, Math.min(t, cur.end - 0.001), length, cur.end);
  return moveMarker(e, id, t, length, cur.end !== undefined ? t + (cur.end - cur.at) : undefined);
}

/** Loop `id` dragged by `part` to source time `t` (the body slides it); null when it is gone. */
export function loopDrag(e: SampleEdits, id: string, part: DragPart, t: number, length: number): SampleEdit | null {
  const cur = e.loops.find((y) => y.id === id);
  if (!cur) return null;
  if (part === "body") return slideLoop(e, id, t, length);
  if (part === "start") return moveLoop(e, id, t, cur.end, length);
  return moveLoop(e, id, cur.start, t, length);
}

/** The trim dragged by `part` to source time `t` (the body slides it, keeping its length). */
export function trimDrag(e: SampleEdits, part: DragPart, t: number, length: number): SampleEdit {
  const [a, b] = trimOf(e, length);
  if (part === "start") return setTrim(e, t, b, length);
  if (part === "end") return setTrim(e, a, t, length);
  return setTrim(e, t, t + (b - a), length);
}

/** Which part of a `width` px wide item a press `x` px from its left grabs: an end within `near` px, else the body. */
export function partAt(x: number, width: number, near: number): DragPart {
  const n = Math.min(near, width / 3);
  return x < n ? "start" : x > width - n ? "end" : "body";
}

/** One nudge step in seconds: the snap grid's step (10 ms when it has none, as beats without a tempo). */
export function nudgeSeconds(snap: SnapSetting, ctx: TimeContext): number {
  const sec = snapSeconds(snap, ctx);
  return sec && sec > 0 ? sec : 0.01;
}

/** A focused timeline item's place: its start, and its end when it is a range. */
export interface ItemSpan {
  readonly at: number;
  readonly end?: number;
}

/** What a key on a focused item does. */
export type ItemKeyAction =
  | { readonly kind: "move"; readonly at: number; readonly end?: number }
  | { readonly kind: "playhead"; readonly at: number }
  | { readonly kind: "remove" }
  | { readonly kind: "rename" }
  | { readonly kind: "menu" }
  | { readonly kind: "leave" }
  | null;

/**
 * Spec §4.1.11: the arrows move the item a step (Shift: ten), Alt+arrow its start alone, Alt+Shift+arrow a range's end
 * alone; Enter moves the playhead there; Delete or Backspace removes it; F2 renames; Shift+F10 or the menu key opens its
 * menu; Escape leaves it for the timeline. Null: not the item's key.
 */
export function itemKey(key: { key: string; shiftKey: boolean; altKey: boolean }, item: ItemSpan, step: number): ItemKeyAction {
  if (key.key === "ArrowLeft" || key.key === "ArrowRight") {
    const dir = key.key === "ArrowLeft" ? -1 : 1;
    if (key.altKey && item.end !== undefined && key.shiftKey) return { kind: "move", at: item.at, end: item.end + dir * step };
    if (key.altKey) return { kind: "move", at: item.at + dir * step, end: item.end };
    const d = dir * (key.shiftKey ? 10 : 1) * step;
    return { kind: "move", at: item.at + d, end: item.end !== undefined ? item.end + d : undefined };
  }
  if (key.key === "Enter") return { kind: "playhead", at: item.at };
  if (key.key === "Delete" || key.key === "Backspace") return { kind: "remove" };
  if (key.key === "F2") return { kind: "rename" };
  if ((key.key === "F10" && key.shiftKey) || key.key === "ContextMenu") return { kind: "menu" };
  if (key.key === "Escape") return { kind: "leave" };
  return null;
}
