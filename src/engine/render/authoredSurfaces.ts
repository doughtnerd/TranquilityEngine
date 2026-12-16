/**
 * The surface (ADR 0779 §3) an authored alpha mode resolves to, for code that reads material settings rather than a
 * renderer's materials: the occluders and the lightmap baker. The Babylon side reads a draw's surface from
 * `babylon/queues.ts` instead. Renderer-neutral; it returns shared frozen surfaces and allocates nothing.
 */
import { OPAQUE_SURFACE, type Surface } from "./renderQueue";

/** A plain transparent surface (alpha blend, no prepass, priority 0). */
export const TRANSPARENT_SURFACE: Surface = Object.freeze({ ...OPAQUE_SURFACE, kind: "transparent" });
/** A plain cutout surface (priority 0). */
export const CUTOUT_SURFACE: Surface = Object.freeze({ ...OPAQUE_SURFACE, kind: "cutout" });

/**
 * The surface of an authored alpha mode: a material asset's `alphaMode` (`auto | opaque | blend | mask`, `cutout` once
 * ADR 0779 §3 renames `mask`) or a model surface's (`opaque | mask | blend`). `auto` blends when `alpha` (the colour's
 * or the surface's opacity) is below 1, as the built-in materials resolve it.
 */
export function authoredSurface(mode: string, alpha: number): Surface {
  switch (mode) {
    case "blend":
    case "transparent":
      return TRANSPARENT_SURFACE;
    case "mask":
    case "cutout":
      return CUTOUT_SURFACE;
    case "auto":
      return alpha < 1 ? TRANSPARENT_SURFACE : OPAQUE_SURFACE;
    default:
      return OPAQUE_SURFACE;
  }
}
