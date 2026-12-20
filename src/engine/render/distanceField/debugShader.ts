/**
 * The field's debug views (ADR 0784 §11), as one full-screen WGSL pass a backend draws over a camera's rectangle:
 * each pixel's ray from the camera traced through the global field (`traceShader.ts`' filtered library) and coloured
 * by the view. Named after Unreal's views:
 * - `fieldDistance` (Global Distance Field, Geometry Normals): the hit shaded by the field's normal; rays that left the
 *   field dark blue, rays out of steps purple.
 * - `fieldMeshes`: the instance nearest the hit in a colour hashed from its mesh, instances with no mesh field red
 *   (a CPU-built grid of instance boxes in xz columns: `FIELD_DEBUG_CELLS`² around the eye).
 * - `fieldUpdate`: the hit's brick tinted green when merged this frame, blue when stashed (movers), red when not yet
 *   valid or stale (`mergeSchedule.ts`' `BRICK_STATE`, one word a brick, written by the CPU while the view is shown).
 * Renderer-neutral, no Babylon. Internal: not public API.
 */
import { distanceFieldWgsl, FIELD_CLIPMAPS } from "./layout";
import { FIELD_TRACE_BINDING_COUNT, fieldTraceWgsl } from "./traceShader";

/** `mode` of the params. */
export const FIELD_DEBUG_MODE = { DISTANCE: 0, MESHES: 1, UPDATE: 2 } as const;

/** Bindings of group 0: the trace library's, then the view's. */
export const FIELD_DEBUG_BINDINGS = {
  TRACE: 0,
  PARAMS: FIELD_TRACE_BINDING_COUNT,
  /** `BRICK_STATE` words, clipmap after clipmap. */
  STATES: FIELD_TRACE_BINDING_COUNT + 1,
  /** Per grid cell: first entry, entry count. */
  CELLS: FIELD_TRACE_BINDING_COUNT + 2,
  /** Entries: two vec4f each, (box min, mesh key bits) and (box max, 1 without a mesh field). */
  ENTRIES: FIELD_TRACE_BINDING_COUNT + 3,
  COUNT: FIELD_TRACE_BINDING_COUNT + 4,
} as const;

/** The params block, in words. */
export const FIELD_DEBUG_PARAMS = { INV_VIEW_PROJECTION: 0, EYE: 16, MODE: 19, VIEW: 20, GRID: 24, MAX_T: 28, BRICKS_PER_AXIS: 29, WORDS: 32 } as const;

/** Grid cells a side for `fieldMeshes`, and the most entries a cell lists. */
export const FIELD_DEBUG_CELLS = 64;
export const FIELD_DEBUG_CELL_ENTRIES = 32;

const BODY = /* wgsl */ `
struct FieldDebugParams {
  invViewProjection: mat4x4f,
  eye: vec3f,
  mode: u32,
  view: vec4f,
  grid: vec4f,
  maxT: f32,
  bricksPerAxis: u32,
  pad0: u32,
  pad1: u32,
}

@group(0) @binding(${FIELD_DEBUG_BINDINGS.PARAMS}) var<uniform> debugParams: FieldDebugParams;
@group(0) @binding(${FIELD_DEBUG_BINDINGS.STATES}) var<storage, read> brickStates: array<u32>;
@group(0) @binding(${FIELD_DEBUG_BINDINGS.CELLS}) var<storage, read> debugCells: array<vec2u>;
@group(0) @binding(${FIELD_DEBUG_BINDINGS.ENTRIES}) var<storage, read> debugEntries: array<vec4f>;

struct DebugVertex {
  @builtin(position) position: vec4f,
}

@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> DebugVertex {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return DebugVertex(vec4f(uv * 2.0 - 1.0, 0.0, 1.0));
}

fn debugHash(key: u32) -> vec3f {
  var h = key * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  h = (h >> 22u) ^ h;
  return vec3f(f32(h & 255u), f32((h >> 8u) & 255u), f32((h >> 16u) & 255u)) / 255.0 * 0.75 + vec3f(0.25);
}

// The brick state at p: of the finest clipmap whose whole box holds it (valid or not).
fn debugBrickState(p: vec3f) -> u32 {
  let B = debugParams.bricksPerAxis;
  for (var k = 0u; k < ${FIELD_CLIPMAPS}u; k++) {
    let c = fieldUniforms.clipmaps[k];
    let v = vec3i(floor(p / c.voxel));
    let rel = v - c.originVoxel;
    if (any(rel < vec3i(0)) || any(rel >= vec3i(i32(c.size)))) { continue; }
    // The world brick (division rounding down), then its texel brick (toroidal).
    let worldBrick = select(v, v - vec3i(7), v < vec3i(0)) / 8;
    let b = vec3u(((worldBrick % i32(B)) + i32(B)) % i32(B));
    return brickStates[k * B * B * B + b.x + b.y * B + b.z * B * B];
  }
  return 0u;
}

// The colour of the instance nearest p in the grid, or grey for none.
fn debugMeshColour(p: vec3f, voxel: f32) -> vec3f {
  let cells = u32(debugParams.grid.w);
  let cell = vec2i(floor((p.xz - debugParams.grid.xy) / debugParams.grid.z));
  if (any(cell < vec2i(0)) || any(cell >= vec2i(i32(cells)))) { return vec3f(0.5); }
  let range = debugCells[u32(cell.x) + u32(cell.y) * cells];
  var best = 1.0e9;
  var colour = vec3f(0.5);
  for (var i = 0u; i < range.y; i++) {
    let lo = debugEntries[(range.x + i) * 2u];
    let hi = debugEntries[(range.x + i) * 2u + 1u];
    let d = length(max(max(lo.xyz - p, p - hi.xyz), vec3f(0.0)));
    if (d < best && d <= 2.0 * voxel) {
      best = d;
      colour = select(debugHash(bitcast<u32>(lo.w)), vec3f(1.0, 0.1, 0.1), hi.w > 0.5);
    }
  }
  return colour;
}

@fragment
fn fragmentMain(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let px = (frag.xy - debugParams.view.xy) / debugParams.view.zw;
  let ndc = vec2f(px.x * 2.0 - 1.0, 1.0 - px.y * 2.0);
  let through = debugParams.invViewProjection * vec4f(ndc, 0.5, 1.0);
  let dir = normalize(through.xyz / through.w - debugParams.eye);
  let r = fieldMarchHit(debugParams.eye, dir, debugParams.maxT, FIELD_RAY_EXPAND);
  let p = debugParams.eye + dir * r.x;
  if (r.y < 0.5) {
    var miss = select(vec3f(0.03, 0.04, 0.09), vec3f(0.25, 0.0, 0.3), r.w > 1.5);
    if (debugParams.mode == ${FIELD_DEBUG_MODE.UPDATE}u && (debugBrickState(p) & 12u) != 0u) { miss = vec3f(0.6, 0.05, 0.05); }
    return vec4f(miss, 1.0);
  }
  let n = fieldNormal(p);
  let light = 0.55 + 0.45 * max(dot(n, normalize(vec3f(0.4, 0.8, 0.3))), 0.0);
  if (debugParams.mode == ${FIELD_DEBUG_MODE.MESHES}u) {
    return vec4f(debugMeshColour(p, fieldVoxelSize(p)) * light, 1.0);
  }
  if (debugParams.mode == ${FIELD_DEBUG_MODE.UPDATE}u) {
    let state = debugBrickState(p);
    var tint = vec3f(0.6);
    if ((state & 1u) != 0u) { tint = vec3f(0.2, 0.9, 0.2); }
    if ((state & 2u) != 0u) { tint = vec3f(0.25, 0.45, 1.0); }
    if ((state & 12u) != 0u) { tint = vec3f(1.0, 0.15, 0.1); }
    return vec4f(tint * light, 1.0);
  }
  return vec4f((n * 0.5 + vec3f(0.5)) * light, 1.0);
}
`;

let code: string | null = null;

/** The debug views' module: entry points `vertexMain` and `fragmentMain`. */
export function fieldDebugWgsl(): string {
  code ??= [distanceFieldWgsl(), fieldTraceWgsl(0, FIELD_DEBUG_BINDINGS.TRACE), BODY].join("\n\n");
  return code;
}
