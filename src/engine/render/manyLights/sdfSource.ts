/**
 * The distance field as the rays' third source (ADR 0783 §4c, §8, T31): M6's global distance field (ADR 0784) behind
 * the visibility contract (`visibility.ts`'s `traceDistanceField` and `distanceFieldVoxel`), the loaded form of its
 * trace library (`distanceField/traceShader.ts`'s `fieldVisibilitySource`: `textureLoad`s, no sampler). Its rays count
 * in the field's own counters as shadow rays.
 *
 * With the field present the screen trace is short (`visibility.ts`'s `mlScreenReach`: 0.2 m or two of the field's
 * voxels, thickness 0.05 m) and the field traces on from where it stopped; without one (no field this frame, or the
 * receiver outside it) the screen trace runs the whole ray as before. Renderer-neutral, no Babylon. Internal.
 */
import { fieldVisibilitySource } from "../distanceField/traceShader";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { VisibilitySource } from "./visibility";

/** The field's source: its 4 clipmaps (`texture3d`), its uniform block and its counters, in that order. */
export const DISTANCE_FIELD_SOURCE: VisibilitySource = fieldVisibilitySource();

/** The field's resources the source binds (`distanceField/index.ts`'s `DistanceFieldBindings`, structurally). */
export interface TraceDistanceField {
  /** The clipmaps' 3D texture views, finest first. */
  readonly clipmaps: readonly unknown[];
  readonly uniforms: GpuBuffer;
  readonly counters: GpuBuffer;
  /** Bumped whenever a resource above is replaced. */
  readonly version: number;
}

type Resource = { binding: number; buffer?: GpuBuffer; view?: unknown };

/** Appends the field's resources to a kernel's list from binding `first`, in the source's order. */
export function pushFieldResources(list: Resource[], first: number, field: TraceDistanceField): void {
  const c = field.clipmaps;
  for (let k = 0; k < c.length; k++) list.push({ binding: first + k, view: c[k] });
  list.push({ binding: first + c.length, buffer: field.uniforms }, { binding: first + c.length + 1, buffer: field.counters });
}
