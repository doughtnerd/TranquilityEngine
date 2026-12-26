// The reference harness: differences a fixture's README records as expected, printed beside the rows they touch so a
// reader does not take them for the core's defects. Pure: a sample's name, a report row and the scene the capture held
// in, a line out (or null).
import { cameraRects } from "./compare.mjs";
import { rectsOverlap } from "./stations.mjs";

/**
 * The cameras3d fixture (`fixtures/cameras3d/README.md`, "The inset's and the overlay's aspect: a Babylon defect, not
 * the core's"): on Babylon's path every camera after the first projects with the canvas's aspect, the core with the
 * camera's rectangle's, so a small view's contents differ in width by the ratio of the two (about 6 % for the inset,
 * 13 % for the overlay on 1280 × 720).
 */
export const EXPECTED_SOURCE = Object.freeze({ cameras3d: "fixtures/cameras3d/README.md" });

/**
 * The expected difference for `row` (a report row: `camera`, `target`) of a run of `sample`, the cameras as `held`
 * (a capture's `held` at the row's station), as a line; null when the sample records none for the row. For cameras3d:
 * each camera after the first whose rectangle's aspect is not the canvas's, on every row of its own, and the canvas
 * (which holds those cameras) on every camera's canvas row.
 */
export function expectedDifference(sample, row, held) {
  if (sample !== "cameras3d" || !held?.canvas) return null;
  const rects = cameraRects(held);
  const canvasAspect = held.canvas.width / held.canvas.height;
  const squeezed = rects
    .map((r, camera) => ({ camera, rect: r.rect }))
    .filter((c) => c.camera > 0 && c.rect)
    .map((c) => ({ ...c, aspect: c.rect.width / c.rect.height }))
    .map((c) => ({ ...c, pct: Math.round((canvasAspect / c.aspect - 1) * 100) }))
    .filter((c) => c.pct !== 0);
  const why = `expected (${EXPECTED_SOURCE.cameras3d}): Babylon's path projects every camera after the first with the canvas's aspect (${canvasAspect.toFixed(2)}), the core with the camera's rectangle's`;
  // The canvas, or a camera's part of it standing for its finish, holds the later cameras drawn over it.
  const own = rects[row.camera]?.rect ?? null;
  const under = row.target === "canvas" ? squeezed : row.babylonTarget === "canvas" && own ? squeezed.filter((c) => c.camera > row.camera && rectsOverlap(c.rect, own)) : [];
  if (under.length) {
    return `${why}: ${row.target === "canvas" ? "the canvas" : "the canvas at this camera's rectangle"} holds ${under.map((c) => `camera ${c.camera} (${c.aspect.toFixed(2)}, its contents about ${Math.abs(c.pct)} % narrower on Babylon's side)`).join(" and ")}; a Babylon defect, not the core's`;
  }
  const mine = squeezed.find((c) => c.camera === row.camera);
  if (!mine) return null;
  return `${why} (${mine.aspect.toFixed(2)}): this camera's contents differ in width by about ${Math.abs(mine.pct)} %; a Babylon defect, not the core's`;
}
