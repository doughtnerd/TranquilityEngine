/**
 * The far crowd tiers' rules (ADR 0786 §4.2, §4.4; T24): how tier 3 reads its vertex animation texture and how tier 4
 * picks an animated impostor's frame, as KSL, so the crowd draws (T19's vertex fill, `babylon/crowd*.ts`) compile them
 * (`CROWD_FAR_RULES.text("wgsl" | "glsl")`) and the bakes (`models/crowd/vat.ts`, `impostor.ts`) and tests run them as
 * JavaScript (`CROWD_FAR_RULES.js()`), one definition for writer and reader.
 *
 * - **Vertex animation (tier 3):** frames are stored row-major, a vertex a texel: vertex `v` of baked frame `f` is
 *   texel `(v % width, f × rowsPerFrame + v / width)` (`crowdVatTexel`), so a mesh of more vertices than a texture row
 *   wraps onto several rows a frame. A clip's frames run from its `firstFrame`; the phase picks the two frames around it
 *   (`render/crowds/rules.ts`'s `crowdFrame0/1/T`, looping), blended linearly. One clip, no blend between clips (§4.4).
 * - **Animated impostors (tier 4):** an atlas of `IMPOSTOR_LAYOUT.directions` yaw views × `frames` frames per clip, a
 *   tile of `tileWidth × tileHeight` texels each; tiles row-major, `columns` a row. The view is the yaw of the camera
 *   as seen from the agent, relative to the agent's heading (`crowdImpostorDirection`, 0 seen from the front, counting
 *   counter-clockwise seen from above); the frame is the phase's (`crowdImpostorFrame`); the tile is
 *   `(clip × directions + direction) × frames + frame` (`crowdImpostorTile`) and its UV rectangle `crowdImpostorRect`.
 *   Drawn as a camera-facing card about +Y by 0770's impostor shading (`render/impostorShading.ts`) with this tile in
 *   place of the octahedral one.
 * Renderer-neutral. Internal: not public API.
 *
 * References: Houdini's vertex animation textures (SideFX Labs "Vertex Animation Textures", positions per vertex per
 * frame in texture rows); Dudash, "Animated Crowd Rendering", GPU Gems 3 ch. 2; the animated impostor atlas of
 * Kavan et al., "Polypostors: 2D Polygonal Impostors for 3D Crowds" (I3D 2008: views × frames of a walk cycle).
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** §4.2's impostor atlas layout: 8 yaw views × 16 frames of each clip, 64 × 128 texels a tile. */
export const IMPOSTOR_LAYOUT = { directions: 8, frames: 16, tileWidth: 64, tileHeight: 128 } as const;

/** The widest a vertex animation texture's rows are (texels); longer meshes wrap onto more rows a frame. */
export const VAT_MAX_WIDTH = 4096;

/** Rows a frame takes for `vertices` vertices at `width` texels a row. */
export const vatRowsPerFrame = (vertices: number, width: number): number => Math.max(1, Math.ceil(vertices / Math.max(1, width)));

/** A VAT's row width for `vertices` (at most `VAT_MAX_WIDTH`). */
export const vatWidth = (vertices: number): number => Math.max(1, Math.min(VAT_MAX_WIDTH, vertices));

/** An impostor atlas's grid for `tiles` tiles: as square as whole tiles allow, in tile counts. */
export function impostorGrid(tiles: number, tileWidth: number = IMPOSTOR_LAYOUT.tileWidth, tileHeight: number = IMPOSTOR_LAYOUT.tileHeight): { columns: number; rows: number } {
  const n = Math.max(1, tiles);
  // Columns so the atlas's width and height (in texels) are close: columns × tileWidth ≈ rows × tileHeight.
  const columns = Math.max(1, Math.min(n, Math.round(Math.sqrt((n * tileHeight) / tileWidth))));
  return { columns, rows: Math.ceil(n / columns) };
}

export const CROWD_FAR_RULES: ShaderSource = shaderSource(/* KSL */ `
FN(KV2, crowdVatTexel, KU vertex, KU frame, KU width, KU rowsPerFrame) {
  VAR(KU, w) = max(width, 1u);
  return KV2(KF(vertex % w), KF(frame * rowsPerFrame + vertex / w));
}
FN(KU, crowdImpostorDirection, KF heading, KV2 toEye, KU directions) {
  VAR(KF, eyeYaw) = atan2(toEye.x, toEye.y);
  VAR(KF, turns) = fract((eyeYaw - heading) / 6.28318530718 + 0.5 / KF(max(directions, 1u)));
  return min(KU(floor(turns * KF(max(directions, 1u)))), max(directions, 1u) - 1u);
}
FN(KU, crowdImpostorFrame, KF phase, KU frames) {
  VAR(KU, f) = KU(floor(fract(phase) * KF(max(frames, 1u))));
  return min(f, max(frames, 1u) - 1u);
}
FN(KU, crowdImpostorTile, KU clip, KU direction, KU frame, KU directions, KU frames) {
  return (clip * directions + direction) * frames + frame;
}
FN(KV4, crowdImpostorRect, KU tile, KU columns, KU rows) {
  VAR(KF, c) = KF(tile % max(columns, 1u));
  VAR(KF, r) = KF(tile / max(columns, 1u));
  VAR(KF, w) = 1.0 / KF(max(columns, 1u));
  VAR(KF, h) = 1.0 / KF(max(rows, 1u));
  return KV4(c * w, r * h, w, h);
}
`);
