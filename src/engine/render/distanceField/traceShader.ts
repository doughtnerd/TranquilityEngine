/**
 * The trace library (ADR 0784 §3): WGSL functions that read the global distance field, with the bind-group entries
 * they need declared by a layout a caller appends to its own group. Renderer-neutral, no Babylon. Internal: not public
 * API.
 *
 * The march is `traceMath.ts`' KSL (`FIELD_TRACE_KSL`), the one the JavaScript tests run; this file gives it its WGSL
 * primitives, in two forms:
 * - **filtered** (`fieldTraceWgsl`): the clipmaps through a linear sampler with `repeat` addressing (the toroidal wrap
 *   is the sampler's: world voxel v sits at texel v mod size, `clipmapMath.ts`), one `textureSampleLevel` a read;
 * - **loaded** (`fieldTraceLoadWgsl`): eight `textureLoad`s a read, filtered by hand, for callers whose bind groups
 *   take no sampler (0783's visibility sources, `fieldVisibilitySource`).
 * Both read the same bytes the same way: `sampleRepeatTrilinear` (`traceMath.ts`) is the filter in JavaScript.
 *
 * Use: put `distanceFieldWgsl()` (`layout.ts`) first in the module, then `fieldTraceWgsl(group, first)`; bind
 * `DistanceField.bindings` at `first … first + FIELD_TRACE_BINDING_COUNT − 1` of `group`, with the layout entries
 * `fieldTraceLayoutEntries(first, visibility)` appended to the caller's bind group layout.
 *
 * ```wgsl
 * // Distance to the nearest surface in metres at a world point, from the finest valid clipmap; large outside the field.
 * fn fieldDistance(p: vec3f) -> f32
 * // The voxel size of the clipmap fieldDistance reads at p (0783 §4a: its screen trace covers the first two voxels).
 * fn fieldVoxelSize(p: vec3f) -> f32
 * // The surface normal near p, from 6 taps.
 * fn fieldNormal(p: vec3f) -> vec3f
 * // A shadow ray from `origin` to `toPoint` (0783 §8). `blocked` is 0..1; `known` false where the ray left the field
 * // or crossed bricks not yet valid.
 * fn traceDistanceField(origin: vec3f, toPoint: vec3f, coneTan: f32) -> FieldVisibility
 * // A radiance ray: `t` the hit distance; `hit` false when it left the field (read the sky) or ran out of steps.
 * fn traceFieldHit(origin: vec3f, dir: vec3f, maxT: f32, expand: f32) -> FieldHit
 * ```
 *
 * The ADR writes the shadow ray's second parameter as `target`, a name WGSL reserves (ground rule 12); it is `toPoint`.
 */
import { distanceFieldWgsl, FIELD_CLIPMAPS } from "./layout";
import { FIELD_TRACE_KSL } from "./traceMath";

/** Bindings the filtered library takes: the clipmap textures, the sampler, the uniform block, the counters. */
export const FIELD_TRACE_BINDING_COUNT = FIELD_CLIPMAPS + 3;

/** Where each resource sits, relative to the caller's first binding. */
export const FIELD_TRACE_BINDINGS = {
  /** Clipmap `k`'s texture (`texture_3d<f32>`, `r8unorm`, filterable) is at `first + CLIPMAPS + k`. */
  CLIPMAPS: 0,
  /** The linear sampler, `repeat` addressing (the toroidal wrap), nearest between mips (the level read is explicit). */
  SAMPLER: FIELD_CLIPMAPS,
  /** `FieldUniforms` (`layout.ts`). */
  UNIFORMS: FIELD_CLIPMAPS + 1,
  /** `FieldCounters` (`layout.ts`), read-write storage: rays add to it while `countRays` is set. */
  COUNTERS: FIELD_CLIPMAPS + 2,
} as const;

/** Bindings the loaded library takes: the clipmap textures, the uniform block (no sampler), the counters. */
export const FIELD_TRACE_LOAD_BINDINGS = { CLIPMAPS: 0, UNIFORMS: FIELD_CLIPMAPS, COUNTERS: FIELD_CLIPMAPS + 1, COUNT: FIELD_CLIPMAPS + 2 } as const;

/** The sampler the filtered library reads with (a `GPUSamplerDescriptor`). */
export const FIELD_SAMPLER_DESCRIPTOR = {
  label: "distanceField.sampler",
  addressModeU: "repeat",
  addressModeV: "repeat",
  addressModeW: "repeat",
  magFilter: "linear",
  minFilter: "linear",
  mipmapFilter: "nearest",
} as const;

/** GPUShaderStage bits, for `visibility`. */
export const SHADER_STAGE = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } as const;

/** Voxels a shadow ray grows surfaces by (from zero at its origin, back to zero at its goal): keeps sub-voxel walls. */
export const FIELD_SHADOW_EXPAND = 0.5;

/**
 * Voxels a radiance ray grows surfaces by, from zero at its origin (ADR 0784 §3's bias, Lumen p. 49–51). Without it a
 * surface no thicker than a voxel can read just above zero at every sample (the stored byte rounds up at a voxel
 * boundary) and rays pass through it: a floor or a wall drawn as a plane or quad then bounces no light.
 */
export const FIELD_RAY_EXPAND = 0.5;

/**
 * The bind-group layout entries of the filtered library's bindings from `first`, visible to `visibility` (fragment or
 * compute: the counters are writable storage, which vertex shaders can't take).
 */
export function fieldTraceLayoutEntries(first: number, visibility: number): unknown[] {
  const entries: unknown[] = [];
  for (let k = 0; k < FIELD_CLIPMAPS; k++) entries.push({ binding: first + FIELD_TRACE_BINDINGS.CLIPMAPS + k, visibility, texture: { sampleType: "float", viewDimension: "3d" } });
  entries.push({ binding: first + FIELD_TRACE_BINDINGS.SAMPLER, visibility, sampler: { type: "filtering" } });
  entries.push({ binding: first + FIELD_TRACE_BINDINGS.UNIFORMS, visibility, buffer: { type: "uniform" } });
  entries.push({ binding: first + FIELD_TRACE_BINDINGS.COUNTERS, visibility, buffer: { type: "storage" } });
  return entries;
}

/** The bind-group layout entries of the loaded library's bindings from `first` (unfilterable reads are enough). */
export function fieldTraceLoadLayoutEntries(first: number, visibility: number): unknown[] {
  const entries: unknown[] = [];
  for (let k = 0; k < FIELD_CLIPMAPS; k++) entries.push({ binding: first + FIELD_TRACE_LOAD_BINDINGS.CLIPMAPS + k, visibility, texture: { sampleType: "unfilterable-float", viewDimension: "3d" } });
  entries.push({ binding: first + FIELD_TRACE_LOAD_BINDINGS.UNIFORMS, visibility, buffer: { type: "uniform" } });
  entries.push({ binding: first + FIELD_TRACE_LOAD_BINDINGS.COUNTERS, visibility, buffer: { type: "storage" } });
  return entries;
}

const textureDeclarations = (group: number, first: number): string =>
  Array.from({ length: FIELD_CLIPMAPS }, (_, k) => `@group(${group}) @binding(${first + k}) var fieldClipmap${k}: texture_3d<f32>;`).join("\n");

/** One texel's read of clipmap k, by `read` (a WGSL expression of `tex`), switched over the clipmaps. */
const switchClipmaps = (read: (tex: string) => string): string =>
  `switch k {\n${Array.from({ length: FIELD_CLIPMAPS }, (_, k) => `    ${k === FIELD_CLIPMAPS - 1 ? "default" : `case ${k}u`}: { v = ${read(`fieldClipmap${k}`)}; }`).join("\n")}\n  }`;

/** The primitives both forms share (the uniforms' reads, and the stored value back to metres). */
const COMMON_PRIMITIVES = /* wgsl */ `
fn fieldCount() -> u32 {
  return min(fieldUniforms.globals.clipmapCount, FIELD_CLIPMAPS);
}

fn fieldStepCap() -> u32 {
  return fieldUniforms.globals.steps;
}

fn fieldCoarseFrom() -> f32 {
  return fieldUniforms.globals.coarseDistance;
}

fn fieldVoxelOf(k: u32) -> f32 {
  return fieldUniforms.clipmaps[k].voxel;
}

// Clipmap k is valid and its valid box holds p with margin voxels to spare.
fn fieldHolds(k: u32, p: vec3f, margin: f32) -> bool {
  let c = fieldUniforms.clipmaps[k];
  let m = vec3f(margin * c.voxel);
  return (c.flags & FIELD_CLIPMAP_VALID) != 0u && all(p >= c.validMin + m) && all(p <= c.validMax - m);
}

// A stored value (0..1) back to metres at a level whose voxel is voxel metres (mergeRules' fieldDecode).
fn fieldMetres(value: f32, voxel: f32) -> f32 {
  return (value * 2.0 - 1.0) * FIELD_BAND_VOXELS * voxel;
}

// A shadow ray's answer (fieldMarchShadow's: blocked, known, steps, how) into the counters, while they're read.
fn fieldCountShadow(r: vec4f) {
  if (fieldUniforms.globals.countRays == 0u) {
    return;
  }
  atomicAdd(&fieldCounters.raysShadow, 1u);
  atomicAdd(&fieldCounters.raySteps, u32(r.z));
  if (r.y < 0.5) {
    atomicAdd(&fieldCounters.raysUnknown, 1u);
  }
}

// A radiance ray's answer (fieldMarchHit's: t, hit, steps, how; how 1 left the field) into the counters.
fn fieldCountHit(r: vec4f) {
  if (fieldUniforms.globals.countRays == 0u) {
    return;
  }
  atomicAdd(&fieldCounters.raysRadiance, 1u);
  atomicAdd(&fieldCounters.raySteps, u32(r.z));
  if (r.w > 0.5 && r.w < 1.5) {
    atomicAdd(&fieldCounters.raysUnknown, 1u);
  }
  if (r.y < 0.5) {
    atomicAdd(&fieldCounters.raysMissed, 1u);
  }
}
`;

/** The filtered read: one sample through the repeat sampler. */
const SAMPLED_PRIMITIVE = /* wgsl */ `
fn fieldSampleOf(k: u32, level: u32, p: vec3f) -> f32 {
  let c = fieldUniforms.clipmaps[k];
  let uvw = p * (c.invVoxel / f32(c.size));
  let lod = f32(level);
  var v = 0.0;
  ${switchClipmaps((tex) => `textureSampleLevel(${tex}, fieldSampler, uvw, lod).x`)}
  return fieldMetres(v, c.voxel * f32(1u << level));
}
`;

/** The loaded read: the eight texels around p (each axis wrapped), filtered by hand. */
const LOADED_PRIMITIVE = /* wgsl */ `
fn fieldTexel(k: u32, level: u32, texel: vec3i) -> f32 {
  let n = vec3i(i32(fieldUniforms.clipmaps[k].size >> level));
  let at = ((texel % n) + n) % n;
  let lod = i32(level);
  var v = 0.0;
  ${switchClipmaps((tex) => `textureLoad(${tex}, at, lod).x`)}
  return v;
}

fn fieldSampleOf(k: u32, level: u32, p: vec3f) -> f32 {
  let voxel = fieldUniforms.clipmaps[k].voxel * f32(1u << level);
  let f = p / voxel - vec3f(0.5);
  let base = floor(f);
  let w = f - base;
  let i = vec3i(base);
  let x00 = mix(fieldTexel(k, level, i), fieldTexel(k, level, i + vec3i(1, 0, 0)), w.x);
  let x10 = mix(fieldTexel(k, level, i + vec3i(0, 1, 0)), fieldTexel(k, level, i + vec3i(1, 1, 0)), w.x);
  let x01 = mix(fieldTexel(k, level, i + vec3i(0, 0, 1)), fieldTexel(k, level, i + vec3i(1, 0, 1)), w.x);
  let x11 = mix(fieldTexel(k, level, i + vec3i(0, 1, 1)), fieldTexel(k, level, i + vec3i(1, 1, 1)), w.x);
  return fieldMetres(mix(mix(x00, x10, w.y), mix(x01, x11, w.y), w.z), voxel);
}
`;

let march: string | null = null;
/** The march (`FIELD_TRACE_KSL`) as WGSL, translated once. */
const marchWgsl = (): string => (march ??= FIELD_TRACE_KSL.text("wgsl"));

/** The ADR's names over the march. */
const PUBLIC_FUNCTIONS = /* wgsl */ `
const FIELD_SHADOW_EXPAND: f32 = ${FIELD_SHADOW_EXPAND.toFixed(2)};
const FIELD_RAY_EXPAND: f32 = ${FIELD_RAY_EXPAND.toFixed(2)};

fn fieldDistance(p: vec3f) -> f32 {
  return fieldDistanceAt(p);
}

fn fieldVoxelSize(p: vec3f) -> f32 {
  return fieldVoxelAt(p);
}

fn fieldNormal(p: vec3f) -> vec3f {
  return fieldNormalAt(p);
}
`;

const FIELD_RESULTS = /* wgsl */ `
struct FieldVisibility {
  blocked: f32,
  known: bool,
}

struct FieldHit {
  t: f32,
  hit: bool,
  steps: u32,
}

/** A distance far larger than any clipmap: "no surface near". */
const FIELD_FAR: f32 = 1.0e9;

fn traceDistanceField(origin: vec3f, toPoint: vec3f, coneTan: f32) -> FieldVisibility {
  let r = fieldMarchShadow(origin, toPoint, coneTan, FIELD_SHADOW_EXPAND);
  fieldCountShadow(r);
  return FieldVisibility(r.x, r.y > 0.5);
}

fn traceFieldHit(origin: vec3f, dir: vec3f, maxT: f32, expand: f32) -> FieldHit {
  let r = fieldMarchHit(origin, dir, maxT, expand);
  fieldCountHit(r);
  return FieldHit(r.x, r.y > 0.5, u32(r.z));
}
`;

/**
 * The filtered library's declarations at `@group(group)`, from `@binding(first)`, and its functions. Needs
 * `distanceFieldWgsl()` before it.
 */
export function fieldTraceWgsl(group: number, first: number): string {
  return `${textureDeclarations(group, first + FIELD_TRACE_BINDINGS.CLIPMAPS)}
@group(${group}) @binding(${first + FIELD_TRACE_BINDINGS.SAMPLER}) var fieldSampler: sampler;
@group(${group}) @binding(${first + FIELD_TRACE_BINDINGS.UNIFORMS}) var<uniform> fieldUniforms: FieldUniforms;
@group(${group}) @binding(${first + FIELD_TRACE_BINDINGS.COUNTERS}) var<storage, read_write> fieldCounters: FieldCountersAtomic;
${COMMON_PRIMITIVES}${SAMPLED_PRIMITIVE}${marchWgsl()}${PUBLIC_FUNCTIONS}${FIELD_RESULTS}`;
}

/**
 * The loaded library's declarations at `@group(group)`, from `@binding(first)` (`FIELD_TRACE_LOAD_BINDINGS`), and its
 * functions but the two answers' structs (`fieldDistance`, `fieldVoxelSize`, `fieldNormal`, `fieldMarchShadow`,
 * `fieldMarchHit`). Needs `distanceFieldWgsl()` before it.
 */
export function fieldTraceLoadWgsl(group: number, first: number): string {
  return `${textureDeclarations(group, first + FIELD_TRACE_LOAD_BINDINGS.CLIPMAPS)}
@group(${group}) @binding(${first + FIELD_TRACE_LOAD_BINDINGS.UNIFORMS}) var<uniform> fieldUniforms: FieldUniforms;
@group(${group}) @binding(${first + FIELD_TRACE_LOAD_BINDINGS.COUNTERS}) var<storage, read_write> fieldCounters: FieldCountersAtomic;
${COMMON_PRIMITIVES}${LOADED_PRIMITIVE}${marchWgsl()}${PUBLIC_FUNCTIONS}`;
}

/** A binding of `fieldVisibilitySource`: a 3D texture read with `textureLoad`, the uniform block, or the counters. */
export interface FieldVisibilityBinding {
  readonly offset: number;
  readonly kind: "texture3d" | "uniform" | "storage";
}

/**
 * The field as 0783's third visibility source (`manyLights/visibility.ts`' `VisibilitySource`, structurally: this
 * folder imports nothing from `manyLights`): `traceDistanceField(origin, goal, coneTan) -> MlTrace` and
 * `distanceFieldVoxel(position) -> f32`, over the loaded library. Its WGSL starts with `distanceFieldWgsl()`, so the
 * kernel need include nothing else; `MlTrace` is the kernel's.
 *
 * Bind `DistanceField.bindings.clipmaps[0 … 3]` (`texture3d`), its `uniforms` (`uniform`) and its `counters`
 * (`storage`, read-write: the source's rays count as shadow rays) at the offsets.
 */
export function fieldVisibilitySource(): {
  readonly name: "distanceField";
  readonly bindings: readonly FieldVisibilityBinding[];
  wgsl(group: number, firstBinding: number): string;
} {
  const bindings: FieldVisibilityBinding[] = [];
  for (let k = 0; k < FIELD_CLIPMAPS; k++) bindings.push({ offset: FIELD_TRACE_LOAD_BINDINGS.CLIPMAPS + k, kind: "texture3d" });
  bindings.push({ offset: FIELD_TRACE_LOAD_BINDINGS.UNIFORMS, kind: "uniform" });
  bindings.push({ offset: FIELD_TRACE_LOAD_BINDINGS.COUNTERS, kind: "storage" });
  return {
    name: "distanceField",
    bindings,
    wgsl: (group, firstBinding) => `${distanceFieldWgsl()}
${fieldTraceLoadWgsl(group, firstBinding)}
fn traceDistanceField(origin: vec3f, goal: vec3f, coneTan: f32) -> MlTrace {
  let r = fieldMarchShadow(origin, goal, coneTan, FIELD_SHADOW_EXPAND);
  fieldCountShadow(r);
  return MlTrace(r.x, r.y > 0.5);
}

fn distanceFieldVoxel(position: vec3f) -> f32 {
  return fieldVoxelAt(position);
}
`,
  };
}
