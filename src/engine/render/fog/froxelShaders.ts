/**
 * Volumetric fog's froxel passes (ADR 0675) as shader source (KSL, ADR 0250), but for the media and lighting pass
 * (`froxelMedia.ts`): what the passes share, the GPU particles' cells, the temporal blend, the integration (the prefix
 * scan, and the compute pass of WebGPU) and the apply-to-opaque pass. Renderer-neutral: who runs them registers each with
 * its entry function and binds its uniforms and textures (on Babylon, `babylon/froxelPasses.ts`). The lookup they share
 * with the analytic fog is `froxelLookup.ts`; conventions (atlas layout, slices, matrix rows) are
 * `render/volumetricGrid.ts`'s.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { CELL_SLICES, CELL_TEXEL_SLOTS, GPU_CELL_TEXELS, TILE_FROXELS, VOLUMETRIC_GPU_SYSTEMS } from "../volumetricGrid";
import { fogMediaShader } from "./analyticFog";
import { FROXEL_CAMERA, FROXEL_LOOKUP, FROXEL_MATH } from "./froxelLookup";

export const CELL_TEXELS = GPU_CELL_TEXELS;

/** The froxel passes' segment maths: phase, a froxel's own segment, composing two, the ray's length per unit of depth. */
export const FROXEL_SEGMENTS = shaderSource(/* KSL */ `
FN(KF, mycoHGPhase, KF cosTheta, KF g) {
  VAR(KF, g2) = g * g;
  VAR(KF, d) = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
  return (1.0 - g2) / (12.566370614359172 * d * sqrt(d));
}
FN(KV4, mycoFroxelSegment, KV4 media, KF len) {
  VAR(KF, sigma) = max(media.w, 0.0);
  VAR(KF, t) = exp(-sigma * len);
  if (sigma > 1e-6) {
    VAR(KF, k) = (1.0 - t) / sigma;
    return KV4(media.x * k, media.y * k, media.z * k, t);
  }
  return KV4(media.x * len, media.y * len, media.z * len, t);
}
FN(KV4, mycoFroxelCompose, KV4 near, KV4 far) {
  return KV4(near.x + near.w * far.x, near.y + near.w * far.y, near.z + near.w * far.z, near.w * far.w);
}
FN(KF, mycoFroxelRayScale, KV2 uv, KV4 proj, KV4 proj2) {
  VAR(KF, dx) = ((uv.x * 2.0 - 1.0) * proj2.z - proj.z) / proj.x;
  VAR(KF, dy) = ((uv.y * 2.0 - 1.0) * proj2.z - proj.w) / proj.y;
  return sqrt(1.0 + dx * dx + dy * dy);
}
`);

/** What every pass shares: a froxel's indices from its atlas texel, its screen position, and a point's world position. */
export const PASS_COMMON = shaderSource(/* KSL */ `
UNIFORM(KV4[3], mycoVolInvView);
FN(KV4, mycoFroxelAt, KV2 uv) {
  VAR(KV4, g) = UNI(mycoVolGrid);
  VAR(KF, px) = floor(uv.x * g.x * g.z);
  VAR(KF, py) = floor(uv.y * g.y * g.w);
  VAR(KF, tx) = floor((px + 0.5) / g.x);
  VAR(KF, ty) = floor((py + 0.5) / g.y);
  return KV4(px - tx * g.x, py - ty * g.y, tx + ty * g.z, 0.0);
}
FN(KV2, mycoFroxelScreen, KV4 f) {
  return KV2((f.x + 0.5) / UNI(mycoVolGrid).x, (f.y + 0.5) / UNI(mycoVolGrid).y);
}
FN(KV3, mycoFroxelWorld, KV2 uv, KF z) {
  VAR(KV4, p) = UNI(mycoVolProj);
  VAR(KV4, q) = UNI(mycoVolProj2);
  VAR(KF, w) = q.z * z + q.w;
  VAR(KF, x) = ((uv.x * 2.0 - 1.0) * w - p.z * z - q.x) / p.x;
  VAR(KF, y) = ((uv.y * 2.0 - 1.0) * w - p.w * z - q.y) / p.y;
  return mycoFroxelToView(KV3(x, y, z), UNI(mycoVolInvView)[0], UNI(mycoVolInvView)[1], UNI(mycoVolInvView)[2]);
}
FN(KV3, mycoFroxelEye) {
  return KV3(UNI(mycoVolInvView)[0].w, UNI(mycoVolInvView)[1].w, UNI(mycoVolInvView)[2].w);
}
FN(KV3, mycoFroxelViewDir, KV3 p) {
  if (abs(UNI(mycoVolProj2).w) < 1e-6) { return normalize(p - mycoFroxelEye()); }
  return normalize(KV3(UNI(mycoVolInvView)[0].z, UNI(mycoVolInvView)[1].z, UNI(mycoVolInvView)[2].z));
}
`);

export const each = (line: (k: number) => string): string => Array.from({ length: VOLUMETRIC_GPU_SYSTEMS }, (_, k) => line(k)).join("\n");

/**
 * What the cells pass writes and the media pass reads: the systems, and how a grid's cells lie in the texture
 * (`gpuCellsSize`): `mycoVolCellCounts()` is (tiles across, tiles down, depth cells, 0).
 */
export const GPU_CELLS = shaderSource(/* KSL */ `
UNIFORM(KV4[${VOLUMETRIC_GPU_SYSTEMS * 2}], mycoVolGpuInfo);
FN(KV4, mycoVolCellCounts) {
  return KV4(ceil(UNI(mycoVolGrid).x / ${TILE_FROXELS}.0), ceil(UNI(mycoVolGrid).y / ${TILE_FROXELS}.0), ceil(UNI(mycoVolInfo).y / ${CELL_SLICES}.0), 0.0);
}
`);

/**
 * Before pass 1 (ADR 0750): which of the GPU systems' spheres reach each cell of the grid (8 × 8 columns by
 * `CELL_SLICES` slices), as a bit per slot, so a froxel reads only those near it. A cell is tested by the box
 * around its piece of the view. The systems seldom have bounds: without this every froxel read every particle.
 */
const CELLS = shaderSource(/* KSL */ `
${each((k) => `TEXTURE2D(mycoVolGpu${k});`)}
FN(KV4, mycoVolCellSphere, KF system, KF slot) {
  VAR(KV4, info) = UNI(mycoVolGpuInfo)[KI(system + 0.5) * 2 + 1];
  if (slot >= info.x) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KV2, at) = KV2((slot + 0.5) / info.y, 0.5 / 3.0);
${each((k) => `  if (system < ${k}.5) { return KTEX(mycoVolGpu${k}, at); }`)}
  return KV4(0.0, 0.0, 0.0, 0.0);
}
FN(KV2, mycoVolCellViewAt, KV2 uv, KF z) {
  VAR(KV4, p) = UNI(mycoVolProj);
  VAR(KV4, q) = UNI(mycoVolProj2);
  VAR(KF, w) = q.z * z + q.w;
  return KV2(((uv.x * 2.0 - 1.0) * w - p.z * z - q.x) / p.x, ((uv.y * 2.0 - 1.0) * w - p.w * z - q.y) / p.y);
}
FN(KV4, mycoVolCellsAt, KV2 uv) {
  VAR(KV4, n) = mycoVolCellCounts();
  VAR(KF, px) = floor(uv.x * n.x * ${CELL_TEXELS}.0);
  VAR(KF, py) = floor(uv.y * n.y * n.z * ${VOLUMETRIC_GPU_SYSTEMS}.0);
  VAR(KF, tx) = floor((px + 0.5) / ${CELL_TEXELS}.0);
  VAR(KF, row) = floor((py + 0.5) / n.y);
  VAR(KF, system) = floor((row + 0.5) / n.z);
  VAR(KF, cell) = row - system * n.z;
  VAR(KV2, t) = KV2(tx, py - row * n.y);
  VAR(KV2, uv0) = t * ${TILE_FROXELS}.0 / UNI(mycoVolGrid).xy;
  VAR(KV2, uv1) = (t + KV2(1.0, 1.0)) * ${TILE_FROXELS}.0 / UNI(mycoVolGrid).xy;
  VAR(KF, z0) = mycoFroxelDepth(cell * ${CELL_SLICES}.0, UNI(mycoVolInfo));
  VAR(KF, z1) = mycoFroxelDepth((cell + 1.0) * ${CELL_SLICES}.0, UNI(mycoVolInfo));
  VAR(KV2, a) = mycoVolCellViewAt(uv0, z0);
  VAR(KV2, b) = mycoVolCellViewAt(uv1, z0);
  VAR(KV2, c) = mycoVolCellViewAt(uv0, z1);
  VAR(KV2, d) = mycoVolCellViewAt(uv1, z1);
  VAR(KV3, lo) = KV3(min(min(a, b), min(c, d)), z0);
  VAR(KV3, hi) = KV3(max(max(a, b), max(c, d)), z1);
  VAR(KF, first) = (px - tx * ${CELL_TEXELS}.0) * ${CELL_TEXEL_SLOTS}.0;
  VAR(KV4, bits) = KV4(0.0, 0.0, 0.0, 0.0);
  VAR(KF, bit) = 1.0;
  for (VAR(KI, i) = 0; i < 8; i++) {
    VAR(KV4, hit) = KV4(0.0, 0.0, 0.0, 0.0);
    for (VAR(KI, k) = 0; k < 4; k++) {
      VAR(KV4, s) = mycoVolCellSphere(system, first + KF(k * 8 + i));
      if (s.w > 0.0) {
        VAR(KV3, v) = mycoFroxelToView(s.xyz, UNI(mycoVolView)[0], UNI(mycoVolView)[1], UNI(mycoVolView)[2]);
        VAR(KV3, o) = max(max(lo - v, v - hi), KV3(0.0, 0.0, 0.0));
        if (dot(o, o) <= s.w * s.w * 1.001) {
          if (k == 0) { hit.x = bit; }
          if (k == 1) { hit.y = bit; }
          if (k == 2) { hit.z = bit; }
          if (k == 3) { hit.w = bit; }
        }
      }
    }
    bits = bits + hit;
    bit = bit * 2.0;
  }
  return bits / 255.0;
}
`);

/** Pass 2: the temporal blend with the reprojected history. */
const TEMPORAL = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolPrevInfo);
UNIFORM(KV4, mycoVolPrevGrid);
UNIFORM(KV4[3], mycoVolPrevView);
UNIFORM(KV4, mycoVolPrevProj);
UNIFORM(KV4, mycoVolPrevProj2);
TEXTURE2D(mycoVolCurrent);
TEXTURE2D(mycoVolHistory);
FN(KV4, mycoVolTemporalAt, KV2 uv) {
  VAR(KV4, f) = mycoFroxelAt(uv);
  VAR(KF, n) = UNI(mycoVolInfo).y;
  if (f.z >= n) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KV2, suv) = mycoFroxelScreen(f);
  VAR(KV4, cur) = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(suv, f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  if (UNI(mycoVolPrevInfo).x < 0.5) { return cur; }
  VAR(KV3, p) = mycoFroxelWorld(suv, mycoFroxelDepth(f.z + 0.5, UNI(mycoVolInfo)));
  VAR(KV3, v) = mycoFroxelToView(p, UNI(mycoVolPrevView)[0], UNI(mycoVolPrevView)[1], UNI(mycoVolPrevView)[2]);
  if (v.z <= 0.0) { return cur; }
  VAR(KV2, puv) = mycoFroxelUv(v, UNI(mycoVolPrevProj), UNI(mycoVolPrevProj2));
  VAR(KF, w) = mycoFroxelSliceOf(v.z, UNI(mycoVolPrevInfo));
  if (puv.x < 0.0 || puv.x > 1.0 || puv.y < 0.0 || puv.y > 1.0 || w < 0.0 || w > n) { return cur; }
  VAR(KF, s) = clamp(w - 0.5, 0.0, n - 1.0);
  VAR(KF, k0) = floor(s);
  VAR(KV4, h0) = KTEX(mycoVolHistory, mycoFroxelAtlasUv(puv, k0, UNI(mycoVolPrevGrid), UNI(mycoVolAtlas)));
  VAR(KV4, h1) = KTEX(mycoVolHistory, mycoFroxelAtlasUv(puv, min(k0 + 1.0, n - 1.0), UNI(mycoVolPrevGrid), UNI(mycoVolAtlas)));
  VAR(KV4, h) = max(mix(h0, h1, s - k0), KV4(0.0, 0.0, 0.0, 0.0));
  // The history, clamped to what this frame has around the froxel (its six neighbours and itself). Reprojection holds
  // only for still fog; fog that moves (a graph's noise drifting with the wind) left its last frames behind as fading
  // echoes of its edges, lines along one side of a cloud. Clamped, history only steadies what this frame agrees with.
  VAR(KV2, d) = KV2(1.0 / UNI(mycoVolGrid).x, 1.0 / UNI(mycoVolGrid).y);
  VAR(KV4, lo) = cur;
  VAR(KV4, hi) = cur;
  VAR(KV4, nb) = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(KV2(suv.x - d.x, suv.y), f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(KV2(suv.x + d.x, suv.y), f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(KV2(suv.x, suv.y - d.y), f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(KV2(suv.x, suv.y + d.y), f.z, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(suv, max(f.z - 1.0, 0.0), UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  nb = KTEX(mycoVolCurrent, mycoFroxelAtlasUv(suv, min(f.z + 1.0, n - 1.0), UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  lo = min(lo, nb);
  hi = max(hi, nb);
  return mix(cur, min(max(h, lo), hi), 0.9);
}
`);

/** Pass 3: one step of the prefix scan (the first forms each froxel's segment from its scattering and extinction). */
const SCAN = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolScan);
TEXTURE2D(mycoVolScanIn);
FN(KV4, mycoVolScanSegment, KV2 suv, KF k) {
  VAR(KV4, v) = KTEX(mycoVolScanIn, mycoFroxelAtlasUv(suv, k, UNI(mycoVolGrid), UNI(mycoVolAtlas)));
  if (UNI(mycoVolScan).y < 0.5) { return v; }
  VAR(KF, len) = (mycoFroxelDepth(k + 1.0, UNI(mycoVolInfo)) - mycoFroxelDepth(k, UNI(mycoVolInfo))) * mycoFroxelRayScale(suv, UNI(mycoVolProj), UNI(mycoVolProj2));
  return mycoFroxelSegment(v, len);
}
FN(KV4, mycoVolScanAt, KV2 uv) {
  VAR(KV4, f) = mycoFroxelAt(uv);
  if (f.z >= UNI(mycoVolInfo).y) { return KV4(0.0, 0.0, 0.0, 1.0); }
  VAR(KV2, suv) = mycoFroxelScreen(f);
  VAR(KV4, cur) = mycoVolScanSegment(suv, f.z);
  VAR(KF, off) = UNI(mycoVolScan).x;
  if (f.z >= off) { cur = mycoFroxelCompose(mycoVolScanSegment(suv, f.z - off), cur); }
  return cur;
}
`);

/**
 * Pass 3 on WebGPU (ADR 0792): one compute invocation per froxel column walks its slices front to back, forming each
 * froxel's segment and composing it onto the column's running total, as Godot's `volumetric_fog_process.glsl` (MODE_FOG)
 * and Unreal's final integration do. One dispatch replaces the ⌈log₂ Z⌉ full-atlas scan passes; same maths
 * (`mycoFroxelSegment`, `mycoFroxelCompose`), so the same atlas. Texels of the unused tiles hold (0, 0, 0, 1), as the
 * scan leaves them.
 */
export const VOLUMETRIC_INTEGRATE_WGSL = /* wgsl */ `struct IntegrateParams {
  info: vec4f, // mycoVolInfo
  grid: vec4f, // mycoVolGrid
  proj: vec4f, // mycoVolProj
  proj2: vec4f, // mycoVolProj2
};
@group(0) @binding(0) var scanIn: texture_2d<f32>;
@group(0) @binding(1) var integrated: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> params: IntegrateParams;
${FROXEL_MATH.text("wgsl")}
${FROXEL_SEGMENTS.text("wgsl")}
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let g = params.grid;
  let columns = u32(g.x);
  let rows = u32(g.y);
  if (id.x >= columns || id.y >= rows) { return; }
  let tiles = u32(g.z);
  let slices = u32(params.info.y);
  let suv = (vec2f(id.xy) + 0.5) / g.xy;
  let rayScale = mycoFroxelRayScale(suv, params.proj, params.proj2);
  var total = vec4f(0.0, 0.0, 0.0, 1.0);
  var near = mycoFroxelDepth(0.0, params.info);
  for (var k = 0u; k < slices; k++) {
    let far = mycoFroxelDepth(f32(k + 1u), params.info);
    let texel = vec2u((k % tiles) * columns + id.x, (k / tiles) * rows + id.y);
    total = mycoFroxelCompose(total, mycoFroxelSegment(textureLoad(scanIn, texel, 0), (far - near) * rayScale));
    textureStore(integrated, texel, total);
    near = far;
  }
  for (var k = slices; k < tiles * u32(g.w); k++) {
    textureStore(integrated, vec2u((k % tiles) * columns + id.x, (k / tiles) * rows + id.y), vec4f(0.0, 0.0, 0.0, 1.0));
  }
}
`;

/**
 * Pass 4: apply to the opaque scene from its view depth; the analytic fog beyond the grid. ADR 0780 §2.2: it draws this
 * frame's sub-rectangle of the camera's targets, `uv` is a whole-view UV (the grid's), and the colour and depth are read
 * through `mycoViewUv`. (The grid itself is addressed in screen fractions, ADR 0771, so passes 1-3 and the temporal
 * blend's reprojection don't depend on the scale.)
 */
const APPLY = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoVolApply);
TEXTURE2D(mycoVolColor);
TEXTURE2D(mycoVolDepth);
FN(KV4, mycoVolApplyAt, KV2 uv) {
  VAR(KV2, at) = mycoViewUv(uv);
  VAR(KV4, c) = KTEX(mycoVolColor, at);
  VAR(KF, z) = KTEX(mycoVolDepth, at).x;
  VAR(KF, end) = UNI(mycoVolInfo).w;
  VAR(KV4, s) = KV4(0.0, 0.0, 0.0, 1.0);
  if (z >= UNI(mycoVolApply).x || z <= end) {
    s = mycoFroxelIntegrated(uv, min(z, end));
  } else {
    VAR(KV3, p) = mycoFroxelWorld(uv, z);
    s = mycoFroxelCompose(mycoFroxelIntegrated(uv, end), mycoAnalyticFog(p, mycoFroxelEnd(p, mycoFroxelEye(), z)));
  }
  return KV4(c.x * s.w + s.x, c.y * s.w + s.y, c.z * s.w + s.z, c.w);
}
`);

/** The GPU systems' sphere textures, by slot. */
export const VOLUMETRIC_GPU_SAMPLERS: readonly string[] = Array.from({ length: VOLUMETRIC_GPU_SYSTEMS }, (_, k) => `mycoVolGpu${k}`);

/** Pass 0, the GPU systems' cells: entry `mycoVolCellsAt`. */
export const FROXEL_CELLS_SOURCE: ShaderSource = shaderSource(FROXEL_MATH, FROXEL_CAMERA, GPU_CELLS, CELLS);
/** Pass 2, the temporal blend: entry `mycoVolTemporalAt`. */
export const FROXEL_TEMPORAL_SOURCE: ShaderSource = shaderSource(FROXEL_MATH, FROXEL_CAMERA, PASS_COMMON, TEMPORAL);
/** Pass 3, one step of the prefix scan: entry `mycoVolScanAt`. */
export const FROXEL_SCAN_SOURCE: ShaderSource = shaderSource(FROXEL_MATH, FROXEL_CAMERA, PASS_COMMON, FROXEL_SEGMENTS, SCAN);

/** Pass 4, apply to the opaque scene: entry `mycoVolApplyAt`. `viewport` is the caller's `mycoViewUv(uv)`. */
export function froxelApplySource(viewport: ShaderSource): ShaderSource {
  return shaderSource(fogMediaShader(), FROXEL_LOOKUP, PASS_COMMON, FROXEL_SEGMENTS, viewport, APPLY);
}
