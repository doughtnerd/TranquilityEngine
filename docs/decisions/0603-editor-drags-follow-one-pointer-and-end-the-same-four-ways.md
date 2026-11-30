# 0603. Editor drags follow one pointer and end the same four ways

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0077, 0231, 0455, 0174

## Context

Three editor drags each kept their own window listeners for "follow this press until it ends": the press-and-drag (`pointerDrag.ts`, ADR 0455: hierarchy rows, asset tiles, dock tabs), the scene view's UI handles (`uiHandles.ts`, ADR 0077 §4) and the scene view's selection box (`viewportSelection.ts`). Each copy listed a different set of endings, and none listened for the window losing focus. A release outside a window that lost focus (Alt+Tab mid-drag) may never arrive, so the drag stayed open, following a pointer whose button was up. For a UI handle drag, the undo step stayed open too. `pointerDrag.ts` also took moves and releases from any pointer, so a second finger could end a drag. The viewport tool host (ADR 0231) already ended gestures on blur, and its rule is that only Escape reverts a gesture. The UI handles instead reverted on a cancelled pointer.

The review of this area also found that the UI resize handles mishandled an absolutely positioned element placed by `right`/`bottom`. Dragging its east (south) handle changed only the width (height). The far offset stayed fixed, so the west (north) edge moved and the edge under the pointer didn't. `parseLength` also read `.5%` as `auto`, so a resize rewrote it in pixels.

## Decision

We will follow every one of these drags through `followPointer` in `src/editor/pointerGesture.ts`:

```ts
type PointerGestureEnd = "release" | "escape" | "pointercancel" | "blur";
interface PointerGestureHandlers {
  move(e: PointerEvent): void;
  end(how: PointerGestureEnd, e?: PointerEvent): void; // listeners already gone; e: the release
  escapes?(): boolean;                                 // whether Escape ends it now (default always); swallowed when it does
}
function followPointer(win: EventTarget, pointerId: number | undefined, h: PointerGestureHandlers, o?: { capture?: boolean }): () => void; // stop without ending
```

The gesture follows only the pointer that pressed. Blur is heard only on the window itself, not from an element inside it losing focus. Each caller decides what an ending does:
- `startPointerDrag` (ADR 0455, unchanged interface): a release is `drop` or `click`, and every other ending is `cancel`. A lost focus now cancels too. Escape counts only once the press is a drag.
- UI handle drags: Escape puts the files back. A release, a cancelled pointer and a lost focus keep what the drag wrote, as ADR 0231 has it for every gesture. Before, a cancelled pointer reverted.
- The selection box: Escape restores the selection from before the box. A release, a cancelled pointer and a lost focus keep the box's selection. Before, a cancelled pointer restored.

Resize handles (an amendment to the 0077 row's decisions, `uiHandleMath.ts`): on an absolute element placed by `right` (`bottom`) and not by `left` (`top`), the east (south) handle changes that offset by what the size changed. So the dragged edge follows the pointer and the far edge stays. Percentages such as `.5%` and `+5%` read as percentages.

## Alternatives considered

- **Add a blur listener to each copy.** That keeps three lists of endings that drift apart, which is how blur and the pointer-id check went missing.
- **Run the handles and the box through `startPointerDrag`.** Its threshold and its `drop`/`click`/`cancel` result fit row drags. The handle drag starts already past its own threshold, and both scene-view drags need to tell Escape from the other endings.

## Consequences

**Positive**
- One place lists how a drag ends. Lost focus and stray pointers are handled for all three drags.
- A UI handle drag interrupted by the browser or by Alt+Tab is one closed undo step, like every viewport tool gesture.

**Negative / costs**
- Behaviour changes on purpose: a cancelled pointer keeps a UI handle drag's edit and the selection box's selection, where both used to be put back.

## Deprecates

The hand-written window listeners in `pointerDrag.ts`, `uiHandles.ts` and the selection box of `viewportSelection.ts`, and the box's canvas `pointercancel` listener.

## Open questions

- The transform gizmo's drag runs in the Babylon viewport (`engine/editor`). Whether it ends on blur depends on Babylon's pointer handling and wasn't checked.
- Other drags outside the scene view (the graph canvas, ADR 0259; the timeline and curve editors) keep their own listeners.

## References

- Tests: `pointerGesture.test.ts`; `pointerDrag.test.ts` (blur, a second pointer); `uiHandleMath.test.ts` and `uiHandles.test.ts` (right/bottom resize, `.5%`).
