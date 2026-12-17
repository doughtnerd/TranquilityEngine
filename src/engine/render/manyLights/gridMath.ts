/**
 * The light grid's cell maths (ADR 0783 §2, D37) in KSL: the grid kernels (`lightGrid.ts`) compile these, and the tests
 * run their JavaScript twin. Pure functions of their arguments; no bindings. Internal.
 *
 * - **Slices** (`mlSliceDepth`, `mlDepthSlice`): `GRID_SLICES` slices between near and far, exponential in view depth
 *   (the froxel grid's spacing, ADR 0771): slice `k` starts at `near × (far / near)^(k / 32)`.
 * - **A cell's box** (`mlCellBoxMin`, `mlCellBoxMax`): the view-space box around the frustum piece of a screen rectangle
 *   (pixels `[x0, x1) × [y0, y1)` of the internal viewport) between two view depths. View space is left-handed, +Z
 *   forward, +Y up. **Rows count up from the texture's row 0, which is the bottom of the view** (NDC y = −1): Babylon's
 *   WebGPU render targets store the image that way (the geometry pass's view depth, the cluster pyramid's rows,
 *   `clusters/kernels/shared.ts`'s `occluded`, and the viewport's bottom-left sub-rectangle, `babylon/viewportScale.ts`),
 *   and a fragment's `position.y` is that row. Wave 2 found wave 1 had rows running down from the top, which flipped the
 *   grid's boxes against the pixels that read them.
 * - **Pixels** (`mlPixelPosition`, `mlViewPixel`): a pixel's centre at a view depth as a view-space point, and back,
 *   under this frame's jitter (`PARAMS.JITTER`, in pixels along the rows' axes; zero without TAA or the upscaler). The
 *   geometry pass draws jittered with the render pass (ADR 0685): its texel at pixel `p` holds the surface whose
 *   unjittered position is `p − jitter`, and a view-space point lands at its unjittered pixel `+ jitter` in it, so a
 *   surface rebuilt from the depth and a ray marched through it agree with the image the pass reads. Motion vectors
 *   carry no jitter, so reprojecting the history through them needs none (as TAA's resolve).
 * - **Tests**, each conservative (a light that reaches any point of the box passes):
 *   - `mlSphereHitsBox`: the light's range sphere against the box (point lights, IES spots, tubes);
 *   - `mlConeHitsBox`: a spot's cone against the box's bounding sphere (Wronski, "Cull that cone", 2016), after the
 *     sphere test;
 *   - `mlFrontHitsBox`: a one-sided area light (rectangle, disc) reaches only its front half-space.
 * - **Depth skip** (`mlCellHidden`): a cell wholly past the farthest depth its tile shows, or wholly before the
 *   nearest (the depth chain's texel at the tile's level, `depthChain.ts`), holds no pixel, so none reads it.
 * - **Lists** (`mlCellKeep`, `mlPoolKeep`): a cell keeps at most `cellLights` lights (D37, the lowest indices, so lists
 *   stay ascending), and what the index pool still has room for.
 *
 * References: Godot 4 (MIT) `cluster_builder_rd.cpp:293-300` and `scene_forward_clustered.glsl:551-567` (tiles and
 * slices); Wronski, "Cull that cone! Improved cone/spotlight visibility tests for tiled and clustered lighting", 2016.
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { GRID_SLICES } from "./layout";

export const GRID_MATH = shaderSource(/* KSL */ `
CONST(KF, ML_SLICES) = ${GRID_SLICES.toFixed(1)};

FN(KF, mlSliceDepth, KF k, KF near, KF far) {
  return near * pow(far / near, k / ML_SLICES);
}

FN(KU, mlDepthSlice, KF z, KF near, KF far) {
  if (z <= near) {
    return 0u;
  }
  VAR(KF, s) = floor(log(z / near) / log(far / near) * ML_SLICES);
  return KU(clamp(s, 0.0, ML_SLICES - 1.0));
}

FN(KV3, mlViewRay, KF px, KF py, KV2 size, KF projectX, KF projectY) {
  return KV3((px / size.x * 2.0 - 1.0) * projectX, (py / size.y * 2.0 - 1.0) * projectY, 1.0);
}

FN(KV3, mlPixelPosition, KV2 pixel, KV2 jitter, KF depth, KV2 size, KF projectX, KF projectY) {
  return mlViewRay(pixel.x + 0.5 - jitter.x, pixel.y + 0.5 - jitter.y, size, projectX, projectY) * depth;
}

FN(KV2, mlViewPixel, KV3 p, KV2 jitter, KV2 size, KF projectX, KF projectY) {
  VAR(KF, z) = max(p.z, 1e-6);
  return KV2((p.x / (z * projectX) * 0.5 + 0.5) * size.x + jitter.x, (p.y / (z * projectY) * 0.5 + 0.5) * size.y + jitter.y);
}

FN(KV3, mlCellBoxMin, KV2 p0, KV2 p1, KF z0, KF z1, KV2 size, KF projectX, KF projectY) {
  VAR(KV3, a) = mlViewRay(p0.x, p1.y, size, projectX, projectY);
  VAR(KV3, b) = mlViewRay(p1.x, p0.y, size, projectX, projectY);
  VAR(KF, x) = min(min(a.x * z0, a.x * z1), min(b.x * z0, b.x * z1));
  VAR(KF, y) = min(min(a.y * z0, a.y * z1), min(b.y * z0, b.y * z1));
  return KV3(x, y, z0);
}

FN(KV3, mlCellBoxMax, KV2 p0, KV2 p1, KF z0, KF z1, KV2 size, KF projectX, KF projectY) {
  VAR(KV3, a) = mlViewRay(p0.x, p1.y, size, projectX, projectY);
  VAR(KV3, b) = mlViewRay(p1.x, p0.y, size, projectX, projectY);
  VAR(KF, x) = max(max(a.x * z0, a.x * z1), max(b.x * z0, b.x * z1));
  VAR(KF, y) = max(max(a.y * z0, a.y * z1), max(b.y * z0, b.y * z1));
  return KV3(x, y, z1);
}

FN(KB, mlSphereHitsBox, KV3 center, KF radius, KV3 boxMin, KV3 boxMax) {
  VAR(KV3, d) = center - clamp(center, boxMin, boxMax);
  return dot(d, d) <= radius * radius;
}

FN(KB, mlConeHitsBox, KV3 apex, KV3 axis, KF cosHalf, KF sinHalf, KF range, KV3 boxMin, KV3 boxMax) {
  VAR(KV3, c) = (boxMin + boxMax) * 0.5;
  VAR(KF, r) = length(boxMax - boxMin) * 0.5;
  VAR(KV3, v) = c - apex;
  VAR(KF, along) = dot(v, axis);
  VAR(KF, across) = sqrt(max(dot(v, v) - along * along, 0.0));
  VAR(KF, closest) = cosHalf * across - along * sinHalf;
  if (closest > r) {
    return false;
  }
  if (along > r + range) {
    return false;
  }
  if (along < 0.0 - r) {
    return false;
  }
  return true;
}

FN(KB, mlFrontHitsBox, KV3 center, KV3 normal, KV3 boxMin, KV3 boxMax) {
  VAR(KV3, c) = (boxMin + boxMax) * 0.5;
  VAR(KV3, e) = (boxMax - boxMin) * 0.5;
  return dot(c - center, normal) + dot(e, abs(normal)) >= 0.0;
}

FN(KB, mlCellHidden, KF cellNear, KF cellFar, KF tileNearest, KF tileFarthest) {
  if (cellNear > tileFarthest) {
    return true;
  }
  return cellFar < tileNearest;
}

FN(KU, mlCellKeep, KU found, KU cellLights) {
  return min(found, cellLights);
}

FN(KU, mlPoolKeep, KU offset, KU count, KU capacity) {
  if (offset >= capacity) {
    return 0u;
  }
  return min(count, capacity - offset);
}
`);
