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
 * `visibility`), after every resize, whenever the page canvas's style changes (a `MutationObserver` on it, where
 * there is one: the view allocator hides a surface's canvas by its style) and **once every page frame**
 * ({@link CanvasStandIn.follow}), which reads where layout has put the page canvas now: layout moves it without
 * telling anyone (a sibling's height changes, the container moves, a scroller scrolls), and no resize or style change
 * says so. The frame's read is also what puts the stand-in back after its page canvas was taken out of the document
 * and returned. Nothing is written in a frame in which nothing moved.
 */

/** The styles of the canvas laid over the page's that {@link CanvasStandIn.place} writes, as last written (null: none yet). */
type Placed = Record<"width" | "height" | "display" | "visibility" | "position" | "left" | "top", string | null>;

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
    for (const name in this.put) this.put[name as keyof Placed] = null; // a new canvas has none of it written
    this.watch();
    this.place();
    return canvas;
  }

  /** The canvas drawn on now was handed to a worker (transferred). */
  handedOver(): void {
    this.handed = true;
  }

  /**
   * Lays the canvas drawn on over the page canvas's box, shown as it is shown (the file's header, "Kept over it"). A
   * style is written only when the value differs from the one last written, so calling it every frame
   * ({@link follow}) costs the reads and nothing else while the page canvas stays where it is.
   */
  place(): void {
    const canvas = this.drawn, page = this.page;
    if (canvas === page) return;
    const from = page.style, to = canvas.style, put = this.put;
    put.width = this.write(to, "width", put.width, from.width);
    put.height = this.write(to, "height", put.height, from.height);
    put.display = this.write(to, "display", put.display, from.display);
    put.visibility = this.write(to, "visibility", put.visibility, from.visibility);
    if (from.position === "fixed") {
      put.position = this.write(to, "position", put.position, "fixed");
      put.left = this.write(to, "left", put.left, from.left);
      put.top = this.write(to, "top", put.top, from.top);
    } else {
      // The offset parent is the nearest positioned ancestor, the box an absolutely positioned sibling is placed in; its
      // offsets are layout's (whole CSS pixels), read where the page canvas is now, so no event has to announce a move.
      put.position = this.write(to, "position", put.position, "absolute");
      put.left = this.write(to, "left", put.left, `${page.offsetLeft ?? 0}px`);
      put.top = this.write(to, "top", put.top, `${page.offsetTop ?? 0}px`);
    }
  }

  /**
   * Called once a page frame: keeps the canvas laid over the page canvas where the page canvas is, however its layout
   * moved (content above it changed height, a sibling came or went, its container moved, a scroller scrolled: all
   * leave the offsets read here different). It also keeps it in the document next to the page canvas: a page canvas
   * taken out and put back elsewhere (the view allocator, a framework re-rendering its container) leaves the canvas
   * laid over it behind, so it is taken off with it and put after it again when it returns.
   *
   * Cost, per page frame: two layout reads (`offsetLeft`, `offsetTop`: a style and layout flush only if the page
   * dirtied layout since the last one, which the browser does before painting that frame anyway) and a handful of style
   * string compares; no allocation, and no write while nothing moved. Without a canvas laid over the page's: nothing.
   */
  follow(): void {
    const canvas = this.drawn, page = this.page;
    if (canvas === page) return;
    const parent = page.parentNode;
    if (!parent) {
      if (canvas.parentNode) canvas.remove();
      return;
    }
    if (page.nextSibling !== canvas) parent.insertBefore(canvas, page.nextSibling);
    this.place();
  }

  /** The value last written for each style of the canvas laid over the page's (so a frame writes only what changed). */
  private readonly put: Placed = { width: null, height: null, display: null, visibility: null, position: null, left: null, top: null };

  /** Writes `value` to `style[name]` unless it was the last one written; returns what is now written. */
  private write(style: CSSStyleDeclaration, name: keyof Placed, last: string | null, value: string): string {
    if (last !== value) style[name] = value;
    return value;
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
