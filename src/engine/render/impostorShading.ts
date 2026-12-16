/**
 * The maths of octahedral impostors (ADR 0770), renderer-neutral: written once in KSL (`shaderSource`, ADR 0250), so
 * the Babylon impostor material compiles it into WGSL and GLSL, the baker places its frames with the very same
 * functions run as JavaScript, and the tests check them.
 *
 * Unreal's Impostor Baker method (Ryan Brucks, "Octahedral Impostors", 2018). Everything is in the model's space,
 * relative to the centre of its bounding sphere, Y up:
 * - **Layout.** A direction maps to a point of the square [-1, 1]² through an octahedron: the full sphere (`hemi` 0),
 *   the lower half folded over the corners, or the upper hemisphere alone (`hemi` 1), the octahedron's top turned 45°
 *   to fill the square. Frame `(i, j)` of `frames` × `frames` is the direction at grid point `(i, j) / (frames - 1)`.
 * - **Frames.** Frame `(i, j)` is the model seen from its direction `d` through an orthographic view the size of the
 *   bounding sphere: its right axis is `normalize(cross(up, -d))` and its up axis `cross(-d, right)` (`up` is +Y, or
 *   -Z looking straight down or up), as a left-handed look-at gives them; a point at `p` lands at local
 *   `(dot(p, right), dot(p, up)) / (2 r) + 0.5`.
 * - **Blending.** A view direction falls in one grid cell; the cell's triangle holding it gives three frames and their
 *   barycentric weights (`mycoImpostorGrid`, `mycoImpostorFrame`).
 * - **Projection.** A pixel's ray (from the camera through the card) meets each frame's plane (through the centre,
 *   facing `d`) at a point whose local coordinates give the texel; the frame's depth there moves it once along the ray
 *   to the surface it saw (`mycoImpostorParallax`), Unreal's parallax.
 * - **Atlas.** Frame `(i, j)` covers `[i, i + 1] × [j, j + 1] / frames` of the atlas's UVs (v up), its local
 *   coordinates kept half a texel inside it (`mycoImpostorAtlasUv`).
 */
import type { ImpostorLayout } from "../scene/lod/types";
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** The impostor functions in KSL. */
export const IMPOSTOR_SHADING: ShaderSource = shaderSource(/* KSL */ `
FN(KV2, mycoImpostorOctEncode, KV3 dir, KF hemi) {
  VAR(KV3, d) = dir;
  if (hemi > 0.5) {
    d = KV3(d.x, max(d.y, 0.0), d.z);
  }
  d = d / max(abs(d.x) + abs(d.y) + abs(d.z), 1e-6);
  if (hemi > 0.5) {
    return KV2(d.x + d.z, d.x - d.z);
  }
  if (d.y < 0.0) {
    return KV2((1.0 - abs(d.z)) * select(-1.0, 1.0, d.x >= 0.0), (1.0 - abs(d.x)) * select(-1.0, 1.0, d.z >= 0.0));
  }
  return KV2(d.x, d.z);
}

FN(KV3, mycoImpostorOctDecode, KV2 uv, KF hemi) {
  if (hemi > 0.5) {
    VAR(KF, x) = 0.5 * (uv.x + uv.y);
    VAR(KF, z) = 0.5 * (uv.x - uv.y);
    return normalize(KV3(x, max(1.0 - abs(x) - abs(z), 0.0), z));
  }
  VAR(KF, y) = 1.0 - abs(uv.x) - abs(uv.y);
  VAR(KF, x) = uv.x;
  VAR(KF, z) = uv.y;
  if (y < 0.0) {
    x = (1.0 - abs(uv.y)) * select(-1.0, 1.0, uv.x >= 0.0);
    z = (1.0 - abs(uv.x)) * select(-1.0, 1.0, uv.y >= 0.0);
  }
  return normalize(KV3(x, y, z));
}

FN(KV3, mycoImpostorFrameDir, KV2 ij, KF frames, KF hemi) {
  return mycoImpostorOctDecode(ij / max(frames - 1.0, 1.0) * 2.0 - 1.0, hemi);
}

FN(KV4, mycoImpostorGrid, KV3 dir, KF frames, KF hemi) {
  VAR(KV2, g) = (mycoImpostorOctEncode(dir, hemi) * 0.5 + 0.5) * (frames - 1.0);
  VAR(KV2, cell) = clamp(floor(g), KV2(0.0), KV2(frames - 2.0));
  VAR(KV2, f) = clamp(g - cell, KV2(0.0), KV2(1.0));
  return KV4(cell.x, cell.y, f.x, f.y);
}

FN(KV3, mycoImpostorFrame, KV4 grid, KI k) {
  VAR(KF, fx) = grid.z;
  VAR(KF, fy) = grid.w;
  VAR(KB, lower) = fx + fy < 1.0;
  if (k == 0) {
    if (lower) {
      return KV3(grid.x, grid.y, 1.0 - fx - fy);
    }
    return KV3(grid.x + 1.0, grid.y + 1.0, fx + fy - 1.0);
  }
  if (k == 1) {
    return KV3(grid.x + 1.0, grid.y, select(1.0 - fy, fx, lower));
  }
  return KV3(grid.x, grid.y + 1.0, select(1.0 - fx, fy, lower));
}

FN(KV3, mycoImpostorRight, KV3 d) {
  VAR(KV3, up) = KV3(0.0, 1.0, 0.0);
  if (abs(d.y) > 0.999) {
    up = KV3(0.0, 0.0, -1.0);
  }
  return normalize(cross(up, -d));
}

FN(KV2, mycoImpostorLocal, KV3 d, KV3 p, KF radius) {
  VAR(KV3, right) = mycoImpostorRight(d);
  VAR(KV3, up) = cross(-d, right);
  return KV2(dot(p, right), dot(p, up)) / (2.0 * radius) + 0.5;
}

FN(KV3, mycoImpostorRayPlane, KV3 cam, KV3 ray, KV3 d) {
  VAR(KF, k) = dot(ray, d);
  k = select(k, -1e-4, abs(k) < 1e-4);
  return cam + ray * (-dot(cam, d) / k);
}

FN(KV3, mycoImpostorParallax, KV3 q, KV3 ray, KV3 d, KF depth, KF radius) {
  VAR(KF, h) = (depth - 0.5) * 2.0 * radius;
  VAR(KF, k) = min(dot(ray, d), -0.2);
  return q + ray * (h / k);
}

FN(KV2, mycoImpostorAtlasUv, KV2 ij, KV2 local, KF frames, KF framePx) {
  VAR(KF, inset) = 0.5 / max(framePx, 1.0);
  return (ij + clamp(local, KV2(inset), KV2(1.0 - inset))) / frames;
}
`);

/** Directions and grids from the KSL above, run as JavaScript (the baker places its frames with these). */
const program = IMPOSTOR_SHADING.js();
const frameDir = program.fn("mycoImpostorFrameDir") as unknown as (ij: number[], frames: number, hemi: number) => number[];
const right = program.fn("mycoImpostorRight") as unknown as (d: number[]) => number[];

/** Frame `(i, j)`'s direction (unit, from the centre towards the viewer) and its view's right and up axes. */
export function impostorFrame(i: number, j: number, frames: number, layout: ImpostorLayout): { dir: number[]; right: number[]; up: number[] } {
  const dir = frameDir([i, j], frames, layout === "hemisphere" ? 1 : 0);
  const r = right(dir);
  const up = [-dir[1] * r[2] + dir[2] * r[1], -dir[2] * r[0] + dir[0] * r[2], -dir[0] * r[1] + dir[1] * r[0]];
  return { dir, right: r, up };
}
