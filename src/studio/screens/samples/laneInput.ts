// Pointer and key input on a timeline lane (the Sample panel's markers, loops, trim and the range scrollbar; ADR 0530):
// a drag, where the pressed element captures the pointer (so a finger or pen keeps the drag when it leaves it) and a
// cancelled pointer ends it too; and a key on a focused item. DOM only; what a drag or a key edits is
// `timelineGestures.ts`'s.
import { pxToTime } from "../../../engine/core/timeWindow";
import { itemKey, type ItemSpan } from "./timelineGestures";

/** How near an edge (px) a press grabs it rather than the body: wider for a finger. */
export const edgePx = (e: PointerEvent, mouse: number): number => (e.pointerType === "touch" || e.pointerType === "pen" ? Math.max(mouse, 14) : mouse);

/** The lane time under the pointer, over `lane` showing `view`. */
export function timeAt(e: { clientX: number }, lane: HTMLElement, view: { start: number; end: number }): number {
  const r = lane.getBoundingClientRect();
  return pxToTime(e.clientX - r.left, view, r.width);
}

/** Drag along `lane` (showing `view`): `move` gets the lane time under the pointer; `done` on release. */
export function drag(e: PointerEvent, lane: HTMLElement, view: { start: number; end: number }, move: (v: number, done: boolean) => void): void {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const grabbed = e.currentTarget instanceof Element ? e.currentTarget : null;
  try {
    grabbed?.setPointerCapture(e.pointerId);
  } catch {
    // The pointer is already gone (a synthetic or ended press): the window listeners still follow it.
  }
  const r = lane.getBoundingClientRect();
  const at = (ev: PointerEvent) => pxToTime(ev.clientX - r.left, view, r.width);
  const onMove = (ev: PointerEvent) => ev.pointerId === e.pointerId && move(at(ev), false);
  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    move(at(ev), true);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

/** What a focused timeline item can do from the keyboard. */
export interface KeyedItem extends ItemSpan {
  move(at: number, end?: number): void;
  remove(): void;
  menu(at: { x: number; y: number }): void;
  rename?(at: { x: number; y: number }): void;
}

/** A key on a focused item (spec §4.1.11, `itemKey`), nudging by `step` seconds; menus open under the item. */
export function onItemKey(ev: KeyboardEvent, it: KeyedItem, step: number, movePlayhead: (t: number) => void): void {
  const action = itemKey(ev, it, step);
  if (!action || (action.kind === "rename" && !it.rename)) return;
  const box = (ev.currentTarget as HTMLElement).getBoundingClientRect();
  const at = { x: box.left, y: box.bottom + 2 };
  if (action.kind === "move") it.move(action.at, action.end);
  else if (action.kind === "playhead") movePlayhead(action.at);
  else if (action.kind === "remove") it.remove();
  else if (action.kind === "rename") it.rename!(at);
  else if (action.kind === "menu") it.menu(at);
  else (ev.currentTarget as HTMLElement).closest<HTMLElement>(".smp-tl")?.focus();
  ev.preventDefault();
  ev.stopPropagation();
}
