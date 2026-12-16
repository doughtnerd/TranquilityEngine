/**
 * The trace library (ADR 0784 §3): WGSL functions that read the global distance field, with the bind-group entries
 * they need declared by a layout a caller appends to its own group. It replaces the stub of 0783's
 * `manyLights/visibility.ts` (0783's T31). Renderer-neutral, no Babylon. Internal: not public API.
 *
 * Contract written by the M6 lead before wave 1. Until wave 2 (T17) every function answers "unknown" or "no hit", so a
 * caller can be built and run against it now: 0783's rays count as lit, GI rays read the sky.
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
import { FIELD_CLIPMAPS } from "./layout";

/** Bindings the library takes: the clipmap textures, the sampler, the uniform block. */
export const FIELD_TRACE_BINDING_COUNT = FIELD_CLIPMAPS + 2;

/** Where each resource sits, relative to the caller's first binding. */
export const FIELD_TRACE_BINDINGS = {
  /** Clipmap `k`'s texture (`texture_3d<f32>`, `r8unorm`, filterable) is at `first + CLIPMAPS + k`. */
  CLIPMAPS: 0,
  /** The linear sampler (clamp to edge; the toroidal wrap is done by the address maths). */
  SAMPLER: FIELD_CLIPMAPS,
  /** `FieldUniforms` (`layout.ts`). */
  UNIFORMS: FIELD_CLIPMAPS + 1,
} as const;

/** GPUShaderStage bits, for `visibility`. */
export const SHADER_STAGE = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } as const;

/** The bind-group layout entries of the library's bindings from `first`, visible to `visibility` (GPUShaderStage bits). */
export function fieldTraceLayoutEntries(first: number, visibility: number): unknown[] {
  const entries: unknown[] = [];
  for (let k = 0; k < FIELD_CLIPMAPS; k++) entries.push({ binding: first + FIELD_TRACE_BINDINGS.CLIPMAPS + k, visibility, texture: { sampleType: "float", viewDimension: "3d" } });
  entries.push({ binding: first + FIELD_TRACE_BINDINGS.SAMPLER, visibility, sampler: { type: "filtering" } });
  entries.push({ binding: first + FIELD_TRACE_BINDINGS.UNIFORMS, visibility, buffer: { type: "uniform" } });
  return entries;
}

/** The library's declarations at `@group(group)`, from `@binding(first)`, and its functions (stubs until wave 2). */
export function fieldTraceWgsl(group: number, first: number): string {
  const textures = Array.from({ length: FIELD_CLIPMAPS }, (_, k) => `@group(${group}) @binding(${first + FIELD_TRACE_BINDINGS.CLIPMAPS + k}) var fieldClipmap${k}: texture_3d<f32>;`);
  return `${textures.join("\n")}
@group(${group}) @binding(${first + FIELD_TRACE_BINDINGS.SAMPLER}) var fieldSampler: sampler;
@group(${group}) @binding(${first + FIELD_TRACE_BINDINGS.UNIFORMS}) var<uniform> fieldUniforms: FieldUniforms;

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

fn fieldDistance(p: vec3f) -> f32 {
  return FIELD_FAR;
}

fn fieldVoxelSize(p: vec3f) -> f32 {
  return fieldUniforms.clipmaps[0].voxel;
}

fn fieldNormal(p: vec3f) -> vec3f {
  return vec3f(0.0, 1.0, 0.0);
}

fn traceDistanceField(origin: vec3f, toPoint: vec3f, coneTan: f32) -> FieldVisibility {
  return FieldVisibility(0.0, false);
}

fn traceFieldHit(origin: vec3f, dir: vec3f, maxT: f32, expand: f32) -> FieldHit {
  return FieldHit(maxT, false, 0u);
}
`;
}
