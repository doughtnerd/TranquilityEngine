/**
 * @internal The core frame's presenter (task D23; ADR 0834; the present slot of `hooks.ts`): which views the core's
 * present pass draws over the canvas. The surface (`CoreSurface.ts`) attaches its canvas as the core's present surface,
 * sizes it after the attach and at every resize, names it to `execute_frame` each frame and releases it; the core's
 * present pass (`render-core/src/passes/present.rs`) then draws, in view-row order, each view whose `presentSurface`
 * is that surface: a fullscreen draw of the frame's finish into the view's rectangle on the canvas (`View.rect`).
 *
 * **What this part does:** it knows the surface's handle (`configured`, `released`) and, each frame after `plan`,
 * stamps it into the `presentSurface` column of every view row a canvas camera made (kinds camera and preview), so the
 * World's cameras present in camera order (the planner's row order) without the view writer knowing the handle. A
 * render texture's or a probe's view keeps what its writer gave it (0: shown on no surface).
 *
 * Allocates nothing a frame. Imports nothing of Babylon.
 */
import type { World } from "../../../core/World";
import { VIEW_KIND_CAMERA, VIEW_KIND_PREVIEW } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreFrameContext, Presenter } from "./hooks";

/** The presenter of one surface: see the file's header. */
class CorePresenter implements Presenter {
  /** The present surface's handle while it is sized; 0 before and after it is released. */
  private surface = 0;

  constructor(private readonly host: CoreHost) {}

  configured(surface: number): void {
    this.surface = surface >>> 0;
  }

  released(surface: number): void {
    if (this.surface === surface >>> 0) this.surface = 0;
  }

  frame(_world: World): void {
    const planned = this.host.plannedViews();
    const { kind, presentSurface } = planned.columns;
    if (!kind || !presentSurface) return; // the view table is not reserved yet
    const surface = this.surface;
    const rows = Math.min(planned.count, kind.length, presentSurface.length);
    for (let row = 0; row < rows; row++) {
      const k = kind[row];
      if (k === VIEW_KIND_CAMERA || k === VIEW_KIND_PREVIEW) presentSurface[row] = surface;
    }
  }
}

/** The present slot's factory (`registerPresenter`, `hooks.ts`). */
export function presenter(context: CoreFrameContext): Presenter {
  return new CorePresenter(context.host);
}
