/**
 * Makes a World's drawing surface: Babylon.js (ADR 0075, 0081), or, for a game World made while
 * `Graphics.renderCore.frame` is on, the render core's own frame (ADR 0834; `core/frame/CoreSurface.ts`). The switch is
 * read here, once a World: turned on later, it takes effect at the next World. Each surface loads its renderer on demand,
 * so a page downloads Babylon only when it draws with it, and the core only when the switch chose it.
 */
import type { ProjectSettings } from "../core/settings";
import type { WorldKind } from "../core/World";
import { BabylonSurface } from "./babylon/BabylonSurface";
import { renderCoreSwitches } from "./core/flags";
import { CoreSurface } from "./core/frame/CoreSurface";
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

/** @internal A drawing surface for one World in `container`. */
export function createRenderSurface(container: HTMLElement, settings: ProjectSettings, kind: WorldKind = "runtime"): RenderSurface {
  if (renderCoreSwitches.frame && gameWorld(kind)) {
    if (hasWebGpu()) return new CoreSurface(container, settings, kind);
    console.warn("[myco] Graphics.renderCore.frame is on, and this browser has no WebGPU: this World draws with Babylon.js, as it does with the switch off.");
  }
  return new BabylonSurface(container, settings, kind);
}
