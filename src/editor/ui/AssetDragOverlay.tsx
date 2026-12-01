import { createPortal, type ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { ownerDocumentOf } from "../windows/dom";
import { assetDrag, dropDescription } from "../assetDrag";
import { nodeDrag, nodeDropDescription } from "../nodeDrag";
import { openScene } from "../state";

/**
 * The label following the pointer while something is dragged, saying what releasing will do (or why
 * it can't). While it shows, the body carries `dragging` (and `drag-invalid` when releasing would do
 * nothing), which sets the cursor everywhere. A class rather than `body:has(.asset-drag-ghost)`: with a
 * `:has()` rule on the body, every change anywhere on the page restyled the whole editor, and the play
 * view's per-frame updates made that about 8 ms a frame.
 */
export function DragGhost(props: { x: number; y: number; invalid: boolean; children: ComponentChildren }) {
  const { invalid } = props;
  const el = useRef<HTMLDivElement>(null);
  // The body of the window the label is in: a detached panel window's (ADR 0174), not always the main one.
  const body = () => ownerDocumentOf(el.current).body;
  useLayoutEffect(() => {
    const b = body();
    b.classList.add("dragging");
    return () => b.classList.remove("dragging");
  }, []);
  useLayoutEffect(() => {
    const b = body();
    b.classList.toggle("drag-invalid", invalid);
    return () => b.classList.remove("drag-invalid");
  }, [invalid]);
  return (
    <div ref={el} class={`asset-drag-ghost${invalid ? " invalid" : ""}`} style={{ left: `${props.x + 14}px`, top: `${props.y + 14}px` }} role="status">
      {props.children}
    </div>
  );
}

/**
 * The label following a dragged asset or hierarchy node, saying what releasing will do (or why it can't). Mounted once,
 * in the main window; a drag in a detached panel window (ADR 0174) draws it in that window, where its coordinates are.
 */
export function AssetDragGhost() {
  const doc = openScene.value?.doc ?? null;
  const asset = assetDrag.value, node = nodeDrag.value;
  const drag = asset ?? node;
  if (!drag) return null;
  const text = asset ? dropDescription(asset, doc) : nodeDropDescription(node!, doc);
  const ghost = (
    <DragGhost x={drag.x} y={drag.y} invalid={!drag.target}>
      {text}
    </DragGhost>
  );
  return drag.doc === document ? ghost : createPortal(ghost, drag.doc.body);
}

/** Highlights the viewport while it's a valid drop target for a dragged asset. */
export function ViewportDropHighlight() {
  const t = assetDrag.value?.target;
  return t?.kind === "viewport" ? <div class="viewport-drop-highlight" /> : null;
}
