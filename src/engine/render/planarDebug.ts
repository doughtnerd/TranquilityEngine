/**
 * Planar reflections' debug views (ADR 0785 §1, T25: the scene view's draw modes "Planar reflection culling",
 * `planarVisibility`, and "Planar reflection probes", `planarProbes`), renderer-neutral: what one camera's planar views
 * hold this frame (`PlanarDebugSlot`, filled by the backend's planar feature) and the vertices the overlay draws from it
 * (`packPlanarDebug`). No backend types here; the draw is `babylon/planarDebugView.ts`.
 *
 * - **`planarProbes`**: each ranked probe's mirror rectangle filled with the reflection its view holds (the atlas slot
 *   read where each point of the mirror lands in the view-projection the view was drawn with, as a flat receiver reads
 *   it, `planarSample.ts`), outlined in its slot's colour. Where its view has nothing (off the view, or nothing drawn
 *   there) a checker shows.
 * - **`planarVisibility`**: each probe's outline, and a box around each object its view kept after culling this frame
 *   (the cull's output: selected and GPU-culled as a view of its own, then the mirrored frustum and the layers), in its
 *   slot's colour. A probe whose view was kept from an earlier frame (refresh) shows its outline alone: it culled
 *   nothing this frame.
 *
 * Unity HDRP's Rendering Debugger and Unreal's planar reflection show-flags were the models: the probe's texture on its
 * plane, and what its capture rendered.
 */

/** A slot's colour (linear RGB 0–1), by slot index: orange, green, blue, yellow (`PLANAR_MAX_VIEWS` of them). */
export const PLANAR_DEBUG_COLORS: readonly (readonly [number, number, number])[] = Object.freeze([
  Object.freeze([1, 0.45, 0.1] as const),
  Object.freeze([0.2, 0.85, 0.3] as const),
  Object.freeze([0.25, 0.55, 1] as const),
  Object.freeze([1, 0.85, 0.15] as const),
]);

/** One view slot of a camera this frame, as the debug views read it (kept and refilled by the planar feature). */
export interface PlanarDebugSlot {
  /** It holds a ranked probe's view (drawn this frame or kept from an earlier one). */
  shown: boolean;
  /** Its view drew this frame, so `boxes` hold what its cull kept. */
  drew: boolean;
  /** The probe's rectangle's four corners, world space (x, y, z each; corner k at ±x by bit 0, ±y by bit 1). */
  readonly corners: Float32Array;
  /** The view-projection its view was drawn with (`Matrix.m` order), as its receivers read it. */
  readonly viewProjection: Float32Array;
  /** Its rectangle in the atlas: left, bottom, width, height (fractions). */
  readonly rect: Float32Array;
  /** What its cull kept this frame: min x, y, z, then max x, y, z per object (`boxCount` of them; grown, never shrunk). */
  boxes: Float32Array;
  boxCount: number;
}

/** A slot with nothing in it. */
export function emptyPlanarDebugSlot(): PlanarDebugSlot {
  return { shown: false, drew: false, corners: new Float32Array(12), viewProjection: new Float32Array(16), rect: new Float32Array(4), boxes: new Float32Array(6 * 16), boxCount: 0 };
}

/** Room for `count` boxes in `slot` (grown to twice what's asked; kept). */
export function reservePlanarDebugBoxes(slot: PlanarDebugSlot, count: number): void {
  if (slot.boxes.length < count * 6) slot.boxes = new Float32Array(count * 12);
}

/** Floats per vertex in `packPlanarDebug`'s output: world x, y, z, then the slot index. */
export const PLANAR_DEBUG_VERTEX_FLOATS = 4;

/** How many vertices `packPlanarDebug` writes: the fills (triangles), then the lines. */
export interface PlanarDebugCounts {
  fill: number;
  lines: number;
}

/** The vertices `packPlanarDebug` writes for `slots[0..count)` in `view`, into `out` (kept by the caller), which it returns. */
export function planarDebugVertices(slots: readonly PlanarDebugSlot[], count: number, view: "planarVisibility" | "planarProbes", out: PlanarDebugCounts = { fill: 0, lines: 0 }): PlanarDebugCounts {
  let fill = 0, lines = 0;
  for (let k = 0; k < count; k++) {
    const s = slots[k]!;
    if (!s.shown) continue;
    lines += 8; // the rectangle's outline
    if (view === "planarProbes") fill += 6;
    else if (s.drew) lines += 24 * s.boxCount;
  }
  out.fill = fill;
  out.lines = lines;
  return out;
}

/** The rectangle's two triangles, by corner (corner k: ±x by bit 0, ±y by bit 1). */
const FILL_CORNERS = [0, 1, 3, 0, 3, 2] as const;
/** Its outline's four edges. */
const OUTLINE_CORNERS = [0, 1, 1, 3, 3, 2, 2, 0] as const;
/** A box's twelve edges, by corner (bit 0 x, bit 1 y, bit 2 z: max where set). */
const BOX_EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7] as const;

/**
 * The overlay's vertices for `view` into `out` (`PLANAR_DEBUG_VERTEX_FLOATS` each; `planarDebugVertices` says how many,
 * and `out` must hold them): the mirrors' fills first (`planarProbes`, a triangle list), then the lines (a line list):
 * each shown slot's outline, and under `planarVisibility` the edges of each box its view kept this frame. Allocates
 * nothing.
 */
export function packPlanarDebug(slots: readonly PlanarDebugSlot[], count: number, view: "planarVisibility" | "planarProbes", out: Float32Array): void {
  cursor = 0;
  if (view === "planarProbes") {
    for (let k = 0; k < count; k++) {
      const s = slots[k]!;
      if (!s.shown) continue;
      for (let i = 0; i < 6; i++) {
        const c = FILL_CORNERS[i]! * 3;
        put(out, s.corners[c]!, s.corners[c + 1]!, s.corners[c + 2]!, k);
      }
    }
  }
  for (let k = 0; k < count; k++) {
    const s = slots[k]!;
    if (!s.shown) continue;
    for (let i = 0; i < 8; i++) {
      const c = OUTLINE_CORNERS[i]! * 3;
      put(out, s.corners[c]!, s.corners[c + 1]!, s.corners[c + 2]!, k);
    }
    if (view !== "planarVisibility" || !s.drew) continue;
    const b = s.boxes;
    for (let n = 0; n < s.boxCount; n++) {
      const at = n * 6;
      for (let i = 0; i < 24; i++) {
        const corner = BOX_EDGES[i]!;
        put(out, b[at + (corner & 1 ? 3 : 0)]!, b[at + 1 + (corner & 2 ? 3 : 0)]!, b[at + 2 + (corner & 4 ? 3 : 0)]!, k);
      }
    }
  }
}

/** Where `put` writes next (module scratch: no closure a frame). */
let cursor = 0;

function put(out: Float32Array, x: number, y: number, z: number, slot: number): void {
  out[cursor] = x;
  out[cursor + 1] = y;
  out[cursor + 2] = z;
  out[cursor + 3] = slot;
  cursor += PLANAR_DEBUG_VERTEX_FLOATS;
}
