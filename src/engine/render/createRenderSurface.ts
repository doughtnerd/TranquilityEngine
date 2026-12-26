/**
 * Makes a World's drawing surface: Babylon.js (ADR 0075, 0081), or, for a game World made while
 * `Graphics.renderCore.frame` is on, the render core's own frame (ADR 0834; `core/frame/CoreSurface.ts`). The switch is
 * read here, once a World: turned on later, it takes effect at the next World. With `Graphics.renderCore.worker` on as
 * well, the core's frame runs in a web worker (`core/worker/WorkerSurface.ts`); a page that cannot host one draws the core
 * frame itself, with a console warning, and with `frame` off `worker` is not read. Each surface loads its renderer on demand,
 * so a page downloads Babylon only when it draws with it, and the core only when the switch chose it.
 */
import type { ProjectSettings } from "../core/settings";
import type { WorldKind } from "../core/World";
import { BabylonSurface } from "./babylon/BabylonSurface";
import { renderCoreSwitches } from "./core/flags";
import { CoreSurface } from "./core/frame/CoreSurface";
import { WorkerSurface } from "./core/worker/WorkerSurface";
import "./core/frame/parts";
import type { RenderSurface } from "./RenderSurface";

/**
 * Whether a World of `kind` is a game's, which the core frame may draw: `"runtime"` (a game's Worlds, in the player and
 * in the editor's play mode). The editor's scene view (`"editor"`) moves last (stage (e)), and a `"server"` World draws
 * nothing; previews and thumbnails make their own engines and never come here.
 */
function gameWorld(kind: WorldKind): boolean {
  return kind === "runtime";
}

/** Whether the page has WebGPU at all (`navigator.gpu`); a device that can't be had is the surface's to find out. */
function hasWebGpu(): boolean {
  return typeof navigator !== "undefined" && (navigator as { gpu?: unknown }).gpu !== undefined;
}

/**
 * Why the page cannot host the core frame's worker (`Graphics.renderCore.worker`): it needs `Worker` and
 * `OffscreenCanvas`, and a canvas that can be handed over (`transferControlToOffscreen`). Null when it can.
 */
function workerMissing(): string | null {
  if (typeof Worker === "undefined") return "no Worker";
  if (typeof OffscreenCanvas === "undefined") return "no OffscreenCanvas";
  if (typeof HTMLCanvasElement === "undefined" || typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== "function") return "canvases cannot be transferred to a worker (no transferControlToOffscreen)";
  return null;
}

/** @internal A drawing surface for one World in `container`. */
export function createRenderSurface(container: HTMLElement, settings: ProjectSettings, kind: WorldKind = "runtime"): RenderSurface {
  if (renderCoreSwitches.frame && gameWorld(kind)) {
    if (hasWebGpu()) {
      if (renderCoreSwitches.worker) {
        const missing = workerMissing();
        if (!missing) {
          // A worker that cannot start leaves the page's canvas the page's; `CoreSurface` makes a canvas of its own (it has
          // no option to adopt one yet), so the worker surface's is taken off the page for it.
          const fallback = (canvas: HTMLCanvasElement): RenderSurface => {
            canvas.remove();
            return new CoreSurface(container, settings, kind);
          };
          return new WorkerSurface(container, settings, kind, { fallback });
        }
        console.warn(`[myco] Graphics.renderCore.worker is on, and this browser cannot host the core frame's worker (${missing}): this World draws the core frame on the page.`);
      }
      return new CoreSurface(container, settings, kind);
    }
    console.warn("[myco] Graphics.renderCore.frame is on, and this browser has no WebGPU: this World draws with Babylon.js, as it does with the switch off.");
  }
  return new BabylonSurface(container, settings, kind);
}
