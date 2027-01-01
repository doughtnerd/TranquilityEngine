/**
 * Screen-probe placement (ADR 0784 §6, T33; Wright, "Radiance Caching for Real-Time Global Illumination", SIGGRAPH 2021
 * Advances course, s. 34–39): one probe on a pixel of every 16 × 16 cell, the pixel jittered each frame; at
 * `adaptiveProbes`, an extra probe at the centre region of each 8 × 8 cell whose pixel the grid's four probes can't
 * stand for (the plane-distance test fails), up to half as many again, stored after the grid. Renderer-neutral, no
 * Babylon. Internal: not public API.
 *
 * - `screenProbePlace`: one invocation a grid cell reads its jittered pixel's depth and normal and writes the record
 *   (`EMPTY` on the sky); it also voids its four adaptive cells' indices and, while there are adaptive slots, one
 *   adaptive record (the slot's), so a slot nobody claims this frame traces nothing.
 * - `screenProbeAdaptive`: one invocation an 8 × 8 cell tests its jittered pixel against the grid's four probes around
 *   it; where their summed plane weight is under `GI_ADAPTIVE_THRESHOLD` it claims a slot (an atomic count) and places a
 *   probe there.
 * Reprojection (last frame's probe for this one) is the trace's (`probeTrace.ts`): last frame's grid probe under the
 * pixel's previous position, accepted on plane distance.
 *
 * KSL rules (`SCREEN_PROBE_RULES`, run as JavaScript by `gatherRules.test.ts`): the jittered pixel, the plane weight,
 * the adaptive test and an adaptive probe's share of a pixel.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { SCREEN_PROBE_PIXELS } from "./layout";

/** How far off a pixel's plane a probe may be, as a share of the pixel's view depth, before it stops standing for it. */
export const GI_PLANE_TOLERANCE = 0.05;
/** Under this summed (bilinear × plane) weight of its four grid probes, a pixel's cell takes an adaptive probe. */
export const GI_ADAPTIVE_THRESHOLD = 0.3;

export const SCREEN_PROBE_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_PLANE_TOLERANCE) = ${GI_PLANE_TOLERANCE};
CONST(KF, GI_ADAPTIVE_THRESHOLD) = ${GI_ADAPTIVE_THRESHOLD};

// The pixel offset inside a cell of cellPixels a side for cell index cell in frame frame: a different pixel each frame.
FN(KV2, giProbeJitter, KU cell, KU frame, KF cellPixels) {
  VAR(KF, a) = giHash(cell * 1973u + frame * 9277u);
  VAR(KF, b) = giHash(cell * 7919u + frame * 6007u + 1u);
  return KV2(min(floor(a * cellPixels), cellPixels - 1.0), min(floor(b * cellPixels), cellPixels - 1.0));
}

// How well a probe at q stands for a pixel at p (normal n, view depth depth): 1 on the pixel's plane, 0 at
// GI_PLANE_TOLERANCE of the depth off it.
FN(KF, giPlaneWeight, KV3 p, KV3 n, KV3 q, KF depth) {
  VAR(KF, off) = abs(dot(n, q - p)) / max(depth * GI_PLANE_TOLERANCE, 1e-4);
  return clamp(1.0 - off, 0.0, 1.0);
}

// Whether a pixel whose four grid probes weigh weightSum (bilinear times plane weight, summed) needs an adaptive probe.
FN(KB, giNeedsAdaptive, KF weightSum) {
  return weightSum < GI_ADAPTIVE_THRESHOLD;
}

// An adaptive probe's share of a pixel offset pixels from it, over its plane weight: a tent that reaches a cell each way
// (cellPixels, an adaptive cell's side) and is out a pixel past it, the nearest a probe outside the 3 x 3 cells around
// the pixel's own can be: the probes of those cells are all a pixel hears, and none cuts in or out.
FN(KF, giAdaptiveShare, KV2 offset, KF cellPixels) {
  VAR(KF, reach) = cellPixels + 1.0;
  return max(1.0 - abs(offset.x) / reach, 0.0) * max(1.0 - abs(offset.y) / reach, 0.0);
}
`);

/** The placement entry points (after the view block, `viewLayout.ts`, and the view's bindings). */
export const SCREEN_PROBES_WGSL = /* wgsl */ `
// The probe record words this frame.
fn giWriteRecord(half: u32, probe: u32, px: vec2u, depth: f32, normal: vec3f, flags: u32) {
  let at = giRecordAt(half, probe);
  records[at] = px.x | (px.y << 16u);
  records[at + 1u] = bitcast<u32>(depth);
  records[at + 2u] = giPackNormal(normal);
  records[at + 3u] = flags;
}

fn giRecordPixel(half: u32, probe: u32) -> vec2u {
  let w = records[giRecordAt(half, probe)];
  return vec2u(w & 0xffffu, w >> 16u);
}

fn giRecordDepth(half: u32, probe: u32) -> f32 {
  return bitcast<f32>(records[giRecordAt(half, probe) + 1u]);
}

fn giRecordNormal(half: u32, probe: u32) -> vec3f {
  return giUnpackNormal(records[giRecordAt(half, probe) + 2u]);
}

fn giRecordFlags(half: u32, probe: u32) -> u32 {
  return records[giRecordAt(half, probe) + 3u];
}

// A probe's view-space position, from its record.
fn giRecordPosition(half: u32, probe: u32) -> vec3f {
  return giPixelPosition(vec2f(giRecordPixel(half, probe)), giRecordDepth(half, probe));
}

fn giViewNormalAt(px: vec2u) -> vec3f {
  let n = textureLoad(normalTex, giImageTexel(vec2i(px)), 0).xyz;
  return n / max(length(n), 1e-6);
}

@compute @workgroup_size(8, 8)
fn screenProbePlace(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= view.grid.x || id.y >= view.grid.y) {
    return;
  }
  let cell = id.x + id.y * view.grid.x;
  let half = giThisHalf();
  let jitter = giProbeJitter(cell, view.frame, f32(GI_SCREEN_PROBE_PIXELS));
  let size = vec2u(view.size);
  let px = min(id.xy * GI_SCREEN_PROBE_PIXELS + vec2u(jitter), max(size, vec2u(1u)) - vec2u(1u));
  let depth = textureLoad(depthTex, giImageTexel(vec2i(px)), 0).r;
  if (giIsSkyDepth(depth)) {
    giWriteRecord(half, cell, px, 0.0, vec3f(0.0, 0.0, -1.0), GI_SCREEN_PROBE_FLAG_EMPTY);
  } else {
    giWriteRecord(half, cell, px, depth, giViewNormalAt(px), 0u);
  }
  // The four 8 x 8 cells under this one start without an adaptive probe; slot \`cell\` starts empty.
  let ax = view.grid.x * 2u;
  for (var k = 0u; k < 4u; k++) {
    let a = (id.x * 2u + (k & 1u)) + (id.y * 2u + (k >> 1u)) * ax;
    atomicStore(&adaptiveCount[1u + a], GI_NONE);
  }
  if (cell == 0u) {
    atomicStore(&adaptiveCount[0], 0u);
  }
  if (cell < view.adaptiveCapacity) {
    giWriteRecord(half, view.grid.x * view.grid.y + cell, vec2u(0u), 0.0, vec3f(0.0, 0.0, -1.0), GI_SCREEN_PROBE_FLAG_EMPTY | GI_SCREEN_PROBE_FLAG_ADAPTIVE);
  }
}

// The summed bilinear-times-plane weight of the grid probes around a pixel at p (view), and which they are.
struct GiGridCorners {
  probes: vec4u,
  weights: vec4f,
  sum: f32,
}

fn giGridCorners(half: u32, px: vec2f, p: vec3f, n: vec3f, depth: f32) -> GiGridCorners {
  var out: GiGridCorners;
  // Probe centres sit near each cell's middle: interpolate between the cells whose middles surround the pixel.
  let g = (px - vec2f(f32(GI_SCREEN_PROBE_PIXELS) * 0.5)) / f32(GI_SCREEN_PROBE_PIXELS);
  let base = vec2i(floor(g));
  let f = g - floor(g);
  out.sum = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let c = clamp(base + vec2i(i32(k & 1u), i32(k >> 1u)), vec2i(0), vec2i(view.grid) - vec2i(1));
    let probe = u32(c.x) + u32(c.y) * view.grid.x;
    out.probes[k] = probe;
    let bx = select(1.0 - f.x, f.x, (k & 1u) == 1u);
    let by = select(1.0 - f.y, f.y, (k >> 1u) == 1u);
    var w = 0.0;
    if ((giRecordFlags(half, probe) & GI_SCREEN_PROBE_FLAG_EMPTY) == 0u) {
      w = bx * by * giPlaneWeight(p, n, giRecordPosition(half, probe), depth);
    }
    out.weights[k] = w;
    out.sum += w;
  }
  return out;
}

@compute @workgroup_size(8, 8)
fn screenProbeAdaptive(@builtin(global_invocation_id) id: vec3u) {
  let ax = view.grid.x * 2u;
  if (id.x >= ax || id.y >= view.grid.y * 2u || view.adaptiveCapacity == 0u) {
    return;
  }
  let half = giThisHalf();
  let a = id.x + id.y * ax;
  let jitter = giProbeJitter(a + 65536u, view.frame, f32(GI_ADAPTIVE_PIXELS));
  let size = vec2u(view.size);
  let px = min(id.xy * GI_ADAPTIVE_PIXELS + vec2u(jitter), max(size, vec2u(1u)) - vec2u(1u));
  let depth = textureLoad(depthTex, giImageTexel(vec2i(px)), 0).r;
  if (giIsSkyDepth(depth)) {
    return;
  }
  let n = giViewNormalAt(px);
  let p = giPixelPosition(vec2f(px), depth);
  let corners = giGridCorners(half, vec2f(px), p, n, depth);
  if (!giNeedsAdaptive(corners.sum)) {
    return;
  }
  let slot = atomicAdd(&adaptiveCount[0], 1u);
  if (slot >= view.adaptiveCapacity) {
    return;
  }
  giWriteRecord(half, view.grid.x * view.grid.y + slot, px, depth, n, GI_SCREEN_PROBE_FLAG_ADAPTIVE);
  atomicStore(&adaptiveCount[1u + a], slot);
}
`;
