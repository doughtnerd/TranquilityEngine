/**
 * The froxel volume (ADR 0783 §7, T27): volumetric fog's local lights, sampled and traced per froxel. Internal.
 *
 * **The grid** is half volumetric fog's on each axis (`volumeGrid`): one *sampling froxel* covers 2 × 2 × 2 of the fog's,
 * laid out as the fog's atlas is (`volumetricGrid.ts`'s `froxelAtlas`: slices as tiles, nearly square). Each frame a
 * sampling froxel's point moves within its block (the frame's Halton step plus a hash of the froxel), which the fog's
 * temporal blend (0771) averages; the media pass reads the volume between sampling froxels (bilinear in a tile, the two
 * nearest slices blended), so each fog froxel gathers from its nearest sampling froxels (the talk's p. 63). The render core
 * runs the same kernel over sampling froxels as wide as the fog's (`render-core/src/passes/many_lights/volume.rs`, K134).
 *
 * **Sampling** (`volume` kernel, one thread per sampling froxel): the froxel's point in the world (the fog's slice
 * distribution, `mlVolumeDepth`, and the view's rays, `mlViewRay`); `samples` lights (the tier's `volumeSamples`) picked
 * by weighted reservoir sampling over every `mlVolumeStride`-th light of its volume grid cell's list from a random start
 * (at most `VOLUME_CANDIDATES` a froxel), each weighed by its in-scatter's luminance there: colour × the glTF falloff × the cone
 * × Henyey–Greenstein's phase toward the eye (the fog's own loop, `fog/froxelMedia.ts`, with Babylon's falloff, as the
 * surfaces have, but its inverse square the sampling froxel's mean: `fog/froxelFalloff.ts`). Points and spots without an IES profile; area lights don't light the fog (nor did its loop). A light
 * with a cookie (ADR 0785 §2.4, T22) multiplies it in, read at the sampling froxel's footprint (its width at its depth,
 * so the beam takes the cookie's shape at the detail the volume holds) and at its last level while weighing (64
 * candidates a froxel each read one texel then).
 * **The volume grid** (`grid` kernel, ADR 0797, one workgroup a cell of `VOLUME_CELL`³ sampling froxels, dispatched
 * first in the same pass): the lights that can light the fog and reach the cell's box, in light order, at most
 * `VOLUME_CELL_LIGHTS`. The record picks from the froxel's cell of the light grid, but that grid skips the empty air in
 * front of the surfaces (its depth skip), which is where fog is, so the volume keeps its own over the whole frustum.
 * Walking the whole table with a stride instead weighed ~64 lights a froxel that mostly couldn't reach it and scaled
 * the few that could by the stride, which showed as blotchy, too-bright fog near lights.
 *
 * **Tracing** each pick through the visibility contract (`visibility.ts`) from the froxel's point toward a point on the
 * light: the screen, then the light's virtual map, read at the froxel's footprint (`mlVsmFootprintScale`: the coarse
 * mips; it reads what the surfaces' requests made resident and requests none), then the field. A light that casts no
 * shadows is lit.
 *
 * **It writes** (`rgba16float`, storage) rgb: the estimate of the sampled lights' shadowed in-scatter, `Σ V·f / p / n`
 * (radiance per unit of scattering, the phase applied, not pre-exposed: what the fog's `mycoVolLocalLights` returned),
 * and a: the share of the picks that were lit (1 with none), the *froxel ratio* blended materials multiply their
 * clustered lights by (§7).
 *
 * **Bindings** (group 0): params (`MlParams`, the view's), lights, the volume's parameters (`MlVolumeParams`), the output
 * storage texture, then the sources' (the screen's chain, then the map's and the field's in the variants that have
 * them, `TRACE_VARIANT`).
 *
 * References: Tatarchuk et al., "MegaLights", SIGGRAPH 2025 Advances, p. 58–63 (volume sampling and gathering);
 * Wronski, "Volumetric Fog", SIGGRAPH 2014 (froxels). Ideas only.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { FROXEL_SPOT, FROXEL_SPREAD } from "../fog/froxelFalloff";
import { BUFFER, GpuKernel, type GpuBinding, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { shaderSource } from "../shaderSource/shaderSource";
import { DEPTH_DISTRIBUTION_SCALE, halton } from "../volumetricGrid";
import type { ManyLightsTexture, ManyLightsVolume, ManyLightsVolumeGrid } from "./index";
import { LIGHT_COOKIES } from "./lightEval";
import { COOKIE_WGSL, cookieBindingsWgsl, manyLightsMathWgsl, MAX_SAMPLES } from "./sampling";
import { pushFieldResources, type TraceDistanceField } from "./sdfSource";
import { VIRTUAL_MAP_SOURCE } from "./vsmSource";
import { GOAL_SHORTEN, traceSources, traceVariant, TRACE_VARIANT, type TraceVirtualMaps } from "./trace";
import { visibilityWgsl, type VisibilitySources } from "./visibility";

/** The most lights a sampling froxel weighs (the stride grows past it). */
export const VOLUME_CANDIDATES = 64;
/** A volume grid cell is this many sampling froxels along each axis. */
export const VOLUME_CELL = 8;
/** The most lights a volume grid cell lists (a fuller cell keeps its first, in light order). */
export const VOLUME_CELL_LIGHTS = 511;
/** The volume grid's words a cell: its count, then its list. */
const CELL_WORDS = VOLUME_CELL_LIGHTS + 1;

/** The volume grid over a sampling grid of `x × y × z`: cells of `VOLUME_CELL`³ sampling froxels, rounded up. */
export function volumeCells(x: number, y: number, z: number): { x: number; y: number; z: number; count: number } {
  const cx = Math.ceil(x / VOLUME_CELL), cy = Math.ceil(y / VOLUME_CELL), cz = Math.ceil(z / VOLUME_CELL);
  return { x: cx, y: cy, z: cz, count: cx * cy * cz };
}

/** `MlVolumeParams` as words (all `f32`). */
export const VOLUME_PARAMS = {
  WORDS: 16,
  COLUMNS: 0,
  ROWS: 1,
  SLICES: 2,
  START: 3,
  END: 4,
  ANISOTROPY: 5,
  SAMPLES: 6,
  CANDIDATES: 7,
  HALF_X: 8,
  HALF_Y: 9,
  HALF_Z: 10,
  TILES_ACROSS: 11,
  JITTER_X: 12,
  JITTER_Y: 13,
  JITTER_Z: 14,
  FRAME: 15,
} as const;

/** The volume's rules (KSL; the tests run them as JavaScript). */
export const VOLUME_RULES = shaderSource(/* KSL */ `
FN(KF, mlVolumeDepth, KF w, KF slices, KF start, KF end) {
  VAR(KF, s) = max(start, 1e-4);
  VAR(KF, e) = max(end, s * 1.0001);
  VAR(KF, scale) = (exp2(slices / ${DEPTH_DISTRIBUTION_SCALE}.0) - 1.0) / (e - s);
  return s + (exp2(w / ${DEPTH_DISTRIBUTION_SCALE}.0) - 1.0) / scale;
}

FN(KV3, mlVolumePoint, KV3 cell, KV3 jitter, KV3 extent, KF slices) {
  return KV3((cell.x + jitter.x) / extent.x, (cell.y + jitter.y) / extent.y, (cell.z + jitter.z) * slices / extent.z);
}

FN(KV2, mlVolumeTexel, KF i, KF j, KF k, KF halfX, KF halfY, KF tilesAcross) {
  VAR(KF, ty) = floor((k + 0.5) / tilesAcross);
  VAR(KF, tx) = k - ty * tilesAcross;
  return KV2(tx * halfX + i, ty * halfY + j);
}

FN(KU, mlVolumeStride, KU count, KU candidates) {
  VAR(KU, c) = max(candidates, 1u);
  return max(1u, (count + c - 1u) / c);
}

FN(KF, mlHenyeyGreenstein, KF cosTheta, KF g) {
  VAR(KF, g2) = g * g;
  VAR(KF, d) = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
  return (1.0 - g2) / (12.566370614359172 * d * sqrt(d));
}

FN(KF, mlVolumeRatio, KF blocked, KF all) {
  if (all <= 0.0) {
    return 1.0;
  }
  return clamp(1.0 - blocked / all, 0.0, 1.0);
}
`);

/** The sampling froxels of a fog grid of `columns × rows × slices`: half on each axis, rounded up, and their atlas. */
export function volumeGrid(columns: number, rows: number, slices: number): { x: number; y: number; z: number; tilesAcross: number; tilesDown: number; width: number; height: number } {
  const x = Math.max(1, Math.ceil(columns / 2)), y = Math.max(1, Math.ceil(rows / 2)), z = Math.max(1, Math.ceil(slices / 2));
  const tilesAcross = Math.max(1, Math.ceil(Math.sqrt(z)));
  const tilesDown = Math.max(1, Math.ceil(z / tilesAcross));
  return { x, y, z, tilesAcross, tilesDown, width: x * tilesAcross, height: y * tilesDown };
}

const WORKGROUP = 64;
/** The volume kernel's own bindings; the sources' follow from here. */
const FIRST_SOURCE_BINDING = 4;
/** The cookie atlas and its sampler (ADR 0785 T22), past every source's bindings. */
const COOKIE_BINDING = 64;
/** The volume grid (count and list a cell), past the cookie's. */
const CELLS_BINDING = 66;

const PARAMS_STRUCT = /* wgsl */ `
struct MlVolumeParams {
  columns: f32,
  rows: f32,
  slices: f32,
  start: f32,
  end: f32,
  anisotropy: f32,
  samples: f32,
  candidates: f32,
  extent: vec3f,
  tilesAcross: f32,
  jitter: vec3f,
  frame: f32,
}
`;

function volumeWgsl(sources: VisibilitySources, mapped: boolean): { code: string; bindings: GpuBinding[] } {
  const visibility = visibilityWgsl(sources, 0, FIRST_SOURCE_BINDING);
  const code = /* wgsl */ `
${manyLightsMathWgsl()}
${LIGHT_COOKIES.text("wgsl")}
${VOLUME_RULES.text("wgsl")}
${FROXEL_SPOT.text("wgsl")}
${PARAMS_STRUCT}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> lights: array<MlLight>;
@group(0) @binding(2) var<storage, read> vparams: MlVolumeParams;
@group(0) @binding(3) var volumeOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(${CELLS_BINDING}) var<storage, read_write> volumeCells: array<u32>;
${cookieBindingsWgsl(COOKIE_BINDING, COOKIE_BINDING + 1)}
${visibility.code}
${COOKIE_WGSL}

/** The sampling froxel's footprint across and up (world), the cookies' level (ADR 0785 §2.4, T22). */
var<private> froxelStep: array<vec3f, 2>;
/** How far its slice began before its point and ends after it on the view ray, then how wide a light is spread in it. */
var<private> froxelSlice: vec3f;

/** Where the light of the last \`mlVolumeInScatter\` is asked for its shadow (world). */
var<private> froxelAsked: vec3f;

/**
 * The light's in-scatter toward the eye of the froxel lit at \`place\` (world), \`vdir\` from the eye: rgb, and its
 * luminance in w. A cookie multiplies it (ADR 0785 §2.4, T22), at the froxel's footprint.
 */
fn mlVolumeInScatter(light: MlLight, place: vec3f, vdir: vec3f) -> vec4f {
  if (light.kind == ML_LIGHT_AREA || light.ies != ML_NONE) {
    return vec4f(0.0);
  }
  let offset = light.position - place;
  // from the lamp to the place asked, and the light there without the range's window
  var lit = vec4f(-offset, 0.0);
  if (light.kind == ML_LIGHT_SPOT) {
    lit = mycoFroxelSpot(offset, vdir, froxelSlice, light.direction, vec2f(light.coneScale, light.coneOffset));
  } else {
    lit.w = mycoFroxelFalloff(offset, vdir, froxelSlice);
  }
  let p = light.position + lit.xyz;
  let d2 = dot(lit.xyz, lit.xyz);
  let range = max(light.range, 1e-4);
  let att = lit.w * mlRangeWindow(d2, 1.0 / (range * range));
  if (att <= 0.0) {
    return vec4f(0.0);
  }
  froxelAsked = p;
  let l = -lit.xyz / max(sqrt(d2), 1e-4);
  var f = light.color * (att * mlHenyeyGreenstein(dot(vdir, l), vparams.anisotropy));
  if (light.cookie != ML_NONE) {
    f = f * mlLightCookie(light, light.position, light.axisX, light.axisY, light.direction, p, froxelStep[0], froxelStep[1], false);
  }
  return vec4f(f, mlLuminance(f));
}

var<workgroup> scan: array<u32, ${WORKGROUP}>;

/** The exclusive prefix of \`v\` over the workgroup; \`scan[${WORKGROUP - 1}]\` holds the total after. */
fn prefix(l: u32, v: u32) -> u32 {
  workgroupBarrier();
  scan[l] = v;
  workgroupBarrier();
  for (var o = 1u; o < ${WORKGROUP}u; o = o << 1u) {
    var add = 0u;
    if (l >= o) {
      add = scan[l - o];
    }
    workgroupBarrier();
    scan[l] = scan[l] + add;
    workgroupBarrier();
  }
  return scan[l] - v;
}

/** Whether a light that can light the fog (a point, or a spot without an IES profile) reaches the view-space box. */
fn volumeLightHitsBox(light: MlLight, boxMin: vec3f, boxMax: vec3f) -> bool {
  if (light.kind == ML_LIGHT_AREA || light.ies != ML_NONE) {
    return false;
  }
  let center = (params.view * vec4f(light.position, 1.0)).xyz;
  if (!mlSphereHitsBox(center, light.range, boxMin, boxMax)) {
    return false;
  }
  if (light.kind == ML_LIGHT_SPOT) {
    let dir = normalize((params.view * vec4f(light.direction, 0.0)).xyz);
    let cosHalf = clamp(-light.coneOffset / max(light.coneScale, 1e-6), -1.0, 1.0);
    return mlConeHitsBox(center, dir, cosHalf, sqrt(max(1.0 - cosHalf * cosHalf, 0.0)), light.range, boxMin, boxMax);
  }
  return true;
}

/** The depth of sampling slice boundary \`s\`. */
fn volumeSliceDepth(s: u32) -> f32 {
  return mlVolumeDepth(f32(s) * vparams.slices / max(vparams.extent.z, 1.0), vparams.slices, vparams.start, vparams.end);
}

/**
 * The volume grid: one workgroup a cell of ${VOLUME_CELL}³ sampling froxels lists, in light order, the lights that can
 * reach its box (Unreal's froxels pick from their cell of the light grid; this grid covers the air the surfaces' skips).
 */
@compute @workgroup_size(${WORKGROUP})
fn grid(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  let hx = u32(vparams.extent.x);
  let hy = u32(vparams.extent.y);
  let hz = u32(vparams.extent.z);
  let gx = (hx + ${VOLUME_CELL - 1}u) / ${VOLUME_CELL}u;
  let gy = (hy + ${VOLUME_CELL - 1}u) / ${VOLUME_CELL}u;
  let gz = (hz + ${VOLUME_CELL - 1}u) / ${VOLUME_CELL}u;
  let cell = wid.x + wid.y * groups.x;
  if (cell >= gx * gy * gz) {
    return;
  }
  let c = vec3u(cell % gx, (cell / gx) % gy, cell / (gx * gy));
  // (a froxel's width more on each side: a beam is spread to about that)
  let p0 = (vec2f(c.xy * ${VOLUME_CELL}u) - 1.0) / vparams.extent.xy * params.size;
  let p1 = (vec2f((c.xy + 1u) * ${VOLUME_CELL}u) + 1.0) / vparams.extent.xy * params.size;
  let ends = volumeSliceDepth((c.z + 1u) * ${VOLUME_CELL}u);
  let wide = ends * 2.0 * abs(params.projectX) / max(vparams.extent.x, 1.0);
  let z0 = max(volumeSliceDepth(c.z * ${VOLUME_CELL}u) - wide, 0.0);
  let z1 = ends + wide;
  let boxMin = mlCellBoxMin(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let boxMax = mlCellBoxMax(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let first = cell * ${CELL_WORDS}u;
  var found = 0u;
  for (var base = 0u; base < params.lightCount; base = base + ${WORKGROUP}u) {
    let i = base + l;
    var hit = 0u;
    if (i < params.lightCount && volumeLightHitsBox(lights[i], boxMin, boxMax)) {
      hit = 1u;
    }
    let at = found + prefix(l, hit);
    if (hit == 1u && at < ${VOLUME_CELL_LIGHTS}u) {
      volumeCells[first + 1u + at] = i;
    }
    found = found + scan[${WORKGROUP - 1}u];
  }
  if (l == 0u) {
    volumeCells[first] = min(found, ${VOLUME_CELL_LIGHTS}u);
  }
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let hx = u32(vparams.extent.x);
  let hy = u32(vparams.extent.y);
  let hz = u32(vparams.extent.z);
  if (i >= hx * hy * hz) {
    return;
  }
  let frame = u32(vparams.frame);
  let cell = vec3f(f32(i % hx), f32((i / hx) % hy), f32(i / (hx * hy)));
  // The same place in every froxel. One of its own in each made each another brightness each frame: a beam shimmered in
  // squares (K134). A light is spread over the froxel, so there is nothing between two places to be missed.
  let uvw = mlVolumePoint(cell, vparams.jitter, vparams.extent, vparams.slices);
  let z = mlVolumeDepth(uvw.z, vparams.slices, vparams.start, vparams.end);
  let pv = mlViewRay(uvw.x * params.size.x, uvw.y * params.size.y, params.size, params.projectX, params.projectY) * z;
  let p = (params.inverseView * vec4f(pv, 1.0)).xyz;
  let vdir = normalize(p - params.inverseView[3].xyz);
  froxelStep[0] = params.inverseView[0].xyz * (z * 2.0 * params.projectX / max(vparams.extent.x, 1.0));
  froxelStep[1] = params.inverseView[1].xyz * (z * 2.0 * params.projectY / max(vparams.extent.y, 1.0));
  let steep = length(pv) / max(z, 1e-4);
  froxelSlice = vec3f((z - volumeSliceDepth(u32(cell.z))) * steep, (volumeSliceDepth(u32(cell.z) + 1u) - z) * steep, length(froxelStep[0]) * ${FROXEL_SPREAD});
  ${mapped ? "mlVsmFootprintScale = params.size.y / max(vparams.extent.y, 1.0);" : ""}

  let n = min(u32(vparams.samples), ${MAX_SAMPLES}u);
  // The lights of the froxel's grid cell: every other light can't reach it, so it weighs 0 and needs no look.
  let gx = (hx + ${VOLUME_CELL - 1}u) / ${VOLUME_CELL}u;
  let gy = (hy + ${VOLUME_CELL - 1}u) / ${VOLUME_CELL}u;
  let cv = vec3u(cell) / ${VOLUME_CELL}u;
  let first = (cv.x + gx * (cv.y + gy * cv.z)) * ${CELL_WORDS}u;
  let count = volumeCells[first];
  let stride = mlVolumeStride(count, u32(vparams.candidates));
  var picks: array<vec4f, ${MAX_SAMPLES}>;
  for (var k = 0u; k < n; k = k + 1u) {
    picks[k] = mlReservoirStart(mlSampleNumber(mlHashNumber(i, 1u, 0u, frame), k, n));
  }
  // The light of every candidate, with nothing in its way, is summed; the picks are of those that cast shadows, and only
  // say how much of the sum is blocked. So where nothing blocks a light the froxel has no noise at all.
  var open = vec3f(0.0);
  var weight = 0.0;
  for (var j = min(u32(mlHashNumber(i, 2u, 0u, frame) * f32(stride)), stride - 1u); j < count; j = j + stride) {
    let index = volumeCells[first + 1u + j];
    let light = lights[index];
    let f = mlVolumeInScatter(light, p, vdir);
    // What of it lights the fog is the light's own share, which the ratio (of every light) has no part of.
    open = open + f.xyz * unpack2x16float(light.flags).y;
    weight = weight + f.w;
    if ((light.flags & ML_LIGHT_FLAG_CASTS_SHADOWS) != 0u) {
      for (var k = 0u; k < n; k = k + 1u) {
        picks[k] = mlReservoirStep(picks[k], f32(index), f.w);
      }
    }
  }

  var blocked = vec3f(0.0);
  var blockedWeight = 0.0;
  for (var k = 0u; k < n; k = k + 1u) {
    let r = picks[k];
    if (r.x <= 0.0 || r.z < 0.0) {
      continue;
    }
    let index = u32(r.z);
    let light = lights[index];
    let f = mlVolumeInScatter(light, p, vdir);
    let asked = froxelAsked;
    var goal = light.position;
    if (light.sourceRadius > 0.0) {
      goal = goal + mlSpherePoint(mlHashNumber(i, 3u, k, frame), mlHashNumber(i, 4u, k, frame)) * light.sourceRadius;
    }
    let visible = traceVisibility(index, (light.flags & ML_LIGHT_FLAG_VIRTUAL_MAP) != 0u, asked, mlShortenGoal(asked, goal, ${GOAL_SHORTEN}), 0.0).x;
    // f / p over the candidates, over the n picks
    let part = (1.0 - visible) * r.x / f32(n);
    blocked = blocked + f.xyz * (unpack2x16float(light.flags).y * part / max(f.w, 1e-20));
    blockedWeight = blockedWeight + part;
  }
  // (× the stride: each candidate stands for \`stride\` lights. A hue may be below 0 for a frame, where the pick's is not
  // the others'; its mean over the frames is right)
  let shadowed = (open - blocked) * f32(stride);
  let texel = mlVolumeTexel(cell.x, cell.y, cell.z, vparams.extent.x, vparams.extent.y, vparams.tilesAcross);
  textureStore(volumeOut, vec2i(texel), vec4f(shadowed, mlVolumeRatio(blockedWeight, weight)));
}
`;
  const bindings: GpuBinding[] = [
    { binding: 0, kind: "read" },
    { binding: 1, kind: "read" },
    { binding: 2, kind: "read" },
    { binding: 3, kind: "writeTexture" },
  ];
  for (const b of visibility.bindings) bindings.push({ binding: b.binding, kind: b.kind });
  bindings.push({ binding: COOKIE_BINDING, kind: "filterTexture" }, { binding: COOKIE_BINDING + 1, kind: "sampler" }, { binding: CELLS_BINDING, kind: "storage" });
  return { code, bindings };
}

/** The volume kernel of trace variant `variant` (`TRACE_VARIANT`: the same sources as the surfaces' trace). */
export function volumeKernel(variant: number): GpuKernelSpec {
  const { code, bindings } = volumeWgsl(traceSources(variant), (variant & TRACE_VARIANT.VIRTUAL_MAP) !== 0);
  return { label: "many lights volume", code, entryPoints: ["grid", "main"], bindings, workgroup: WORKGROUP };
}

/** Every variant's volume kernel, by variant: compiled with the module. */
export function volumeKernels(): GpuKernelSpec[] {
  const specs: GpuKernelSpec[] = [];
  for (let v = 0; v < TRACE_VARIANT.COUNT; v++) specs.push(volumeKernel(v));
  return specs;
}

/** What the volume reads: the view's params, the light table, the depth chain, the frame's maps (or null). */
export interface VolumeInputs {
  params: GpuBuffer;
  lights: GpuBuffer;
  chain: GpuBuffer;
  /** Bumped when one above is replaced. */
  version: number;
  virtualMaps: TraceVirtualMaps | null;
  /** The scene's distance field, or null (T31). */
  distanceField: TraceDistanceField | null;
  /** The cookie atlas (or a stand-in texel) and its sampler (ADR 0785 T22). */
  cookieAtlas: unknown;
  cookieSampler: unknown;
}

type Resource = { binding: number; buffer?: GpuBuffer; view?: unknown };

/** What `Volume.encode` hands out, updated in place. */
type MutableVolume = { -readonly [K in keyof ManyLightsVolume]: ManyLightsVolume[K] };

/** One view's froxel volume: its parameters, its texture (made, and made again larger, on demand) and its kernels. */
export class Volume {
  /** `MlVolumeParams`. */
  readonly params: GpuBuffer;
  /** The parameter words (`VOLUME_PARAMS`), filled by `paramWords`. */
  private readonly floats = new Float32Array(VOLUME_PARAMS.WORDS);
  private readonly kernels: GpuKernel[] = [];
  private readonly groups: unknown[] = [];
  private readonly boundVersion: number[] = [];
  private readonly boundMaps: number[] = [];
  private readonly boundField: number[] = [];
  private readonly boundTexture: number[] = [];
  private readonly dispatches = [
    { entry: "grid", items: 0 },
    { entry: "main", items: 0 },
  ];
  private readonly device: GpuDevice;
  /** The volume grid (`grid` writes it, `main` reads it), made again larger on demand. */
  private cells: GpuBuffer | null = null;
  private cellCapacity = 0;
  private cellsVersion = 0;
  private readonly boundCells: number[] = [];
  private texture: ManyLightsTexture | null = null;
  private width = 0;
  private height = 0;
  private bound: VolumeInputs | null = null;
  private variant = 0;
  private readonly list: Resource[] = [];
  readonly output: MutableVolume = { texture: null, columns: 0, rows: 0, slices: 0, tilesAcross: 1, tilesDown: 1, width: 0, height: 0, version: 0 };
  private readonly resources = (): Resource[] => {
    const b = this.bound!, l = this.list;
    l.length = 0;
    l.push({ binding: 0, buffer: b.params }, { binding: 1, buffer: b.lights }, { binding: 2, buffer: this.params }, { binding: 3, view: this.texture!.storage }, { binding: FIRST_SOURCE_BINDING, buffer: b.chain });
    const m = b.virtualMaps;
    let next = FIRST_SOURCE_BINDING + 1;
    if (this.variant & TRACE_VARIANT.VIRTUAL_MAP && m) {
      l.push(
        { binding: next, buffer: m.maps },
        { binding: next + 1, buffer: m.pageTable },
        { binding: next + 2, buffer: m.lists },
        { binding: next + 3, buffer: m.items },
        { binding: next + 4, view: m.staticPool },
        { binding: next + 5, view: m.compositePool },
        { binding: next + 6, buffer: m.params },
      );
      next += VIRTUAL_MAP_SOURCE.bindings.length;
    }
    if (this.variant & TRACE_VARIANT.DISTANCE_FIELD && b.distanceField) pushFieldResources(l, next, b.distanceField);
    l.push({ binding: COOKIE_BINDING, view: b.cookieAtlas }, { binding: COOKIE_BINDING + 1, view: b.cookieSampler }, { binding: CELLS_BINDING, buffer: this.cells! });
    return l;
  };

  constructor(
    device: GpuDevice,
    private readonly makeTexture: (width: number, height: number, label: string) => ManyLightsTexture,
    private readonly retire: (texture: ManyLightsTexture) => void,
  ) {
    this.device = device;
    this.params = device.createBuffer({ size: VOLUME_PARAMS.WORDS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights volume params" });
    for (let v = 0; v < TRACE_VARIANT.COUNT; v++) {
      this.kernels.push(new GpuKernel(device, volumeKernel(v)));
      this.groups.push(null);
      this.boundVersion.push(-1);
      this.boundMaps.push(-1);
      this.boundField.push(-1);
      this.boundTexture.push(-1);
      this.boundCells.push(-1);
    }
  }

  get ready(): Promise<string[]> {
    return Promise.all(this.kernels.map((k) => k.ready)).then((e) => e.flat());
  }

  /**
   * This frame's parameters for fog grid `grid` and `samples` picks a froxel (written into the kept words, which the
   * caller uploads): the sampling grid, its atlas, the frame's jitter (Halton 2, 3, 5 over 8 frames).
   */
  paramWords(grid: ManyLightsVolumeGrid, samples: number): Float32Array {
    const f = this.floats, h = volumeGrid(grid.columns, grid.rows, grid.slices);
    f[VOLUME_PARAMS.COLUMNS] = grid.columns;
    f[VOLUME_PARAMS.ROWS] = grid.rows;
    f[VOLUME_PARAMS.SLICES] = grid.slices;
    f[VOLUME_PARAMS.START] = grid.start;
    f[VOLUME_PARAMS.END] = grid.end;
    f[VOLUME_PARAMS.ANISOTROPY] = grid.anisotropy;
    f[VOLUME_PARAMS.SAMPLES] = samples;
    f[VOLUME_PARAMS.CANDIDATES] = VOLUME_CANDIDATES;
    f[VOLUME_PARAMS.HALF_X] = h.x;
    f[VOLUME_PARAMS.HALF_Y] = h.y;
    f[VOLUME_PARAMS.HALF_Z] = h.z;
    f[VOLUME_PARAMS.TILES_ACROSS] = h.tilesAcross;
    const step = grid.frame & 7;
    f[VOLUME_PARAMS.JITTER_X] = halton(step + 1, 2);
    f[VOLUME_PARAMS.JITTER_Y] = halton(step + 1, 3);
    f[VOLUME_PARAMS.JITTER_Z] = halton(step + 1, 5);
    f[VOLUME_PARAMS.FRAME] = grid.frame & 0xffffff;
    return f;
  }

  /** Records the volume for `grid` (after `paramWords` was uploaded) and returns it. */
  encode(encoder: GpuEncoder, inputs: VolumeInputs, grid: ManyLightsVolumeGrid): ManyLightsVolume {
    const h = volumeGrid(grid.columns, grid.rows, grid.slices);
    const o = this.output;
    if (!this.texture || h.width > this.width || h.height > this.height) {
      if (this.texture) this.retire(this.texture);
      this.width = Math.max(this.width, h.width);
      this.height = Math.max(this.height, h.height);
      this.texture = this.makeTexture(this.width, this.height, "many lights volume");
      o.texture = this.texture.sampled;
      o.version++;
    }
    o.columns = h.x;
    o.rows = h.y;
    o.slices = h.z;
    o.tilesAcross = h.tilesAcross;
    o.tilesDown = h.tilesDown;
    o.width = this.width;
    o.height = this.height;
    const cells = volumeCells(h.x, h.y, h.z);
    if (cells.count > this.cellCapacity) {
      this.cells?.destroy();
      this.cellCapacity = cells.count;
      this.cells = this.device.createBuffer({ size: cells.count * CELL_WORDS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights volume grid" });
      this.cellsVersion++;
    }
    const maps = inputs.virtualMaps, field = inputs.distanceField;
    const v = traceVariant(maps, field);
    const kernel = this.kernels[v]!;
    const mapsVersion = maps ? maps.version : -1;
    const fieldVersion = field ? field.version : -1;
    if (inputs.version !== this.boundVersion[v] || mapsVersion !== this.boundMaps[v] || fieldVersion !== this.boundField[v] || o.version !== this.boundTexture[v] || this.cellsVersion !== this.boundCells[v] || inputs !== this.bound || this.groups[v] === null) {
      this.boundVersion[v] = inputs.version;
      this.boundMaps[v] = mapsVersion;
      this.boundField[v] = fieldVersion;
      this.boundTexture[v] = o.version;
      this.boundCells[v] = this.cellsVersion;
      this.bound = inputs;
      this.variant = v;
      kernel.invalidate();
      this.groups[v] = kernel.group("volume", this.resources);
    }
    this.dispatches[0]!.items = cells.count * WORKGROUP; // a workgroup a cell
    this.dispatches[1]!.items = h.x * h.y * h.z;
    kernel.encode(encoder, this.groups[v], this.dispatches);
    return o;
  }

  dispose(): void {
    for (const k of this.kernels) k.dispose();
    this.params.destroy();
    this.cells?.destroy();
    this.cells = null;
    if (this.texture) this.texture.destroy();
    this.texture = null;
  }
}
