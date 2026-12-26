/**
 * @internal The page canvas of a worker surface, and the canvases drawn in its place once a worker that had it is gone
 * (task W5′).
 *
 * **Why a canvas is laid over the page's, not swapped for it.** A canvas handed to a worker
 * (`transferControlToOffscreen`) can never be used by the page again, for another context or another transfer, and the
 * `OffscreenCanvas` it became cannot come back either once it has a context (the HTML standard's transfer steps throw
 * `InvalidStateError`), so a new worker, or the page's own core frame after the last restart, needs a canvas never
 * handed over. The page canvas is also the element everything else holds: the World's surface handle
 * (`RenderSurface.surface`), the one `Input` listens to (`input/domDevices.ts`: pointer, wheel and context-menu
 * listeners on it, `focus` and `setPointerCapture` called on it, positions read from its box) and the one the view
 * allocator lays out, hides and shows (`boot/viewAllocator.ts`). Listeners cannot be moved from one element to another,
 * so swapping the element would leave input on the old one. The page canvas therefore stays where it is, with its size,
 * style, attributes, listeners and focus, and the canvas drawn on is laid over it: positioned on its box, after it (so
 * it paints above it), with `pointer-events: none` (so every pointer event still reaches the page canvas under it),
 * out of the tab order and hidden from assistive technology (the page canvas is the one focused and named).
 *
 * **Kept over it** ({@link CanvasStandIn.place}): its CSS size and position, and whether it is shown (`display`,
 * `visibility`), after every resize and whenever the page canvas's style changes (a `MutationObserver` on it, where
 * there is one: the view allocator hides a surface's canvas by its style).
 */

/** See the file's header. One a worker surface. */
export class CanvasStandIn {
  /** The canvas drawn on now: the page's own until it was handed to a worker that is gone, then one laid over it. */
  private drawn: HTMLCanvasElement;
  /** `drawn` was handed to a worker: it can never be drawn on by anyone else. */
  private handed = false;
  private watcher: MutationObserver | null = null;

  /** @param page the canvas the surface made, laid out in its container: the one everything else holds */
  constructor(readonly page: HTMLCanvasElement) {
    this.drawn = page;
  }

  /** The canvas drawn on now (the page's own, or the one laid over it). */
  get current(): HTMLCanvasElement {
    return this.drawn;
  }

  /** Whether the canvas drawn on is one laid over the page's. */
  get laidOver(): boolean {
    return this.drawn !== this.page;
  }

  /**
   * A canvas never handed to a worker, `width` × `height` drawing-buffer pixels: the one drawn on now if it was not
   * handed over, otherwise a new one laid over the page canvas (the one before it, dead with its worker, taken off).
   */
  fresh(width: number, height: number): HTMLCanvasElement {
    if (!this.handed) return this.drawn;
    const page = this.page, before = this.drawn;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    canvas.tabIndex = -1;
    canvas.setAttribute?.("aria-hidden", "true");
    const style = canvas.style;
    style.pointerEvents = "none";
    style.outline = "none";
    style.objectFit = page.style.objectFit;
    page.parentNode?.insertBefore(canvas, page.nextSibling);
    if (before !== page) before.remove();
    this.drawn = canvas;
    this.handed = false;
    this.watch();
    this.place();
    return canvas;
  }

  /** The canvas drawn on now was handed to a worker (transferred). */
  handedOver(): void {
    this.handed = true;
  }

  /** Lays the canvas drawn on over the page canvas's box, shown as it is shown (the file's header, "Kept over it"). */
  place(): void {
    const canvas = this.drawn, page = this.page;
    if (canvas === page) return;
    const from = page.style, to = canvas.style;
    to.width = from.width;
    to.height = from.height;
    to.display = from.display;
    to.visibility = from.visibility;
    if (from.position === "fixed") {
      to.position = "fixed";
      to.left = from.left;
      to.top = from.top;
    } else {
      // The offset parent is the nearest positioned ancestor: the box an absolutely positioned sibling is placed in.
      to.position = "absolute";
      to.left = `${page.offsetLeft ?? 0}px`;
      to.top = `${page.offsetTop ?? 0}px`;
    }
  }

  /** Takes the canvases off the page: the one laid over, and the page canvas. */
  remove(): void {
    this.watcher?.disconnect();
    this.watcher = null;
    if (this.drawn !== this.page) this.drawn.remove();
    this.drawn = this.page;
    this.page.remove();
  }

  /** Follows the page canvas's style (once a canvas is laid over it). */
  private watch(): void {
    if (this.watcher || typeof MutationObserver === "undefined") return;
    this.watcher = new MutationObserver(() => this.place());
    this.watcher.observe(this.page, { attributes: true, attributeFilter: ["style"] });
  }
}
