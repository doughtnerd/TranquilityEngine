/**
 * The visibility contract (ADR 0783 §4, §8): the three tracers a sample's ray asks in order, each as a WGSL function that
 * answers *blocked* (0–1, soft) and whether it *knows*. The first source that knows decides; a ray none knows is lit (so
 * no pixel is worse than without the pass, as contact shadows, ADR 0688). Renderer-neutral, no Babylon. Internal.
 *
 * - `traceScreen(origin, goal)` (T14, wave 2): the hierarchical march through the depth chain (D35). Built in `trace.ts`
 *   (`SCREEN_SOURCE`, with `WAVE2_SOURCES`: it needs the chain's march, which imports this file); `SCREEN_STUB` below stays
 *   for kernels and tests without the chain.
 * - `traceVirtualShadow(light, origin, goal)` (T20, wave 3): the light's virtual shadow map pages (0782).
 * - `traceDistanceField(origin, goal, coneTan)` (T31, wave 5, `sdfSource.ts`): M6's global distance field, a sphere
 *   trace whose blocked value is the cone approximation (smallest `distance / travelled`, Unreal's distance field
 *   shadows). `distanceFieldVoxel(position)` is the field's voxel size there (0 outside it or without a field): where
 *   it is above 0 the screen trace is short (`mlScreenReach`: 0.2 m or the first two voxels, §4a), *clear* from it
 *   means only "clear so far", and the field traces from where it stopped to the goal. The map still traces the whole
 *   ray.
 *
 * A source is a `VisibilitySource`: its WGSL (the function and its own bindings, declared at the group and first binding
 * the kernel gives it) and its bind-group layout entries, which the kernel appends to its own group. Until each is built
 * its stub answers unknown and binds nothing. `traceVisibility` is the order, `ML_VISIBILITY_FUNCTIONS` (KSL) the rule
 * that combines the answers, testable in JavaScript.
 *
 * **What a source may assume** (wave 2 must check, gate G0's integration halves didn't run): world-space `origin` and
 * `goal`; `origin` already offset off the surface by the caller (the pixel's footprint along the geometric normal);
 * `goal` the sampled point on the light; the march need not go past `goal`.
 */
import { shaderSource } from "../shaderSource/shaderSource";

/** One bind-group layout entry a source appends (WebGPU's, compute visibility). */
export interface VisibilityBinding {
  /** Offset from the first binding the kernel gives the source. */
  readonly offset: number;
  /**
   * `read`/`storage` a read-only/read-write storage buffer, `texture` a 2D and `texture3d` a 3D unfilterable float
   * texture, `uniform` a uniform buffer.
   */
  readonly kind: "read" | "storage" | "texture" | "texture3d" | "depthTexture" | "uniform";
}

/** A tracer behind the contract. */
export interface VisibilitySource {
  readonly name: "screen" | "virtualMap" | "distanceField";
  /** Its bindings, in order (none for a stub). */
  readonly bindings: readonly VisibilityBinding[];
  /** Its WGSL: its bindings declared at `@group(group) @binding(firstBinding + offset)`, then its functions. */
  wgsl(group: number, firstBinding: number): string;
}

/** The answer of every tracer (WGSL `MlTrace`): `blocked` 0 (clear) to 1 (blocked), meaningful when `known`. */
const TRACE_STRUCT = `struct MlTrace {
  blocked: f32,
  known: bool,
}`;

/** A screen tracer that knows nothing (the real one is `trace.ts`'s `SCREEN_SOURCE`). */
export const SCREEN_STUB: VisibilitySource = {
  name: "screen",
  bindings: [],
  wgsl: () => `fn traceScreen(origin: vec3f, goal: vec3f) -> MlTrace {
  return MlTrace(0.0, false);
}`,
};

/** The virtual shadow map tracer until T20 builds it: it knows nothing. */
export const VIRTUAL_MAP_STUB: VisibilitySource = {
  name: "virtualMap",
  bindings: [],
  wgsl: () => `fn traceVirtualShadow(light: u32, origin: vec3f, goal: vec3f) -> MlTrace {
  return MlTrace(0.0, false);
}`,
};

/** M6's distance field until T31 builds it: no field, so every ray is unknown and the voxel size is 0. */
export const DISTANCE_FIELD_STUB: VisibilitySource = {
  name: "distanceField",
  bindings: [],
  wgsl: () => `fn traceDistanceField(origin: vec3f, goal: vec3f, coneTan: f32) -> MlTrace {
  return MlTrace(0.0, false);
}

fn distanceFieldVoxel(position: vec3f) -> f32 {
  return 0.0;
}`,
};

/** The three sources a kernel traces through. */
export interface VisibilitySources {
  readonly screen: VisibilitySource;
  readonly virtualMap: VisibilitySource;
  readonly distanceField: VisibilitySource;
}

/** Every stub: what the module traces through before waves 2, 3 and 5. */
export const STUB_SOURCES: VisibilitySources = { screen: SCREEN_STUB, virtualMap: VIRTUAL_MAP_STUB, distanceField: DISTANCE_FIELD_STUB };

/** With the field present, the screen trace's length: this many metres or `SCREEN_REACH_VOXELS` of its voxels (§4a). */
export const SCREEN_REACH = 0.2;
export const SCREEN_REACH_VOXELS = 2;

/**
 * The combining rule in KSL (`mlVisibility`): given each source's answer in order (screen, map, field) as `known`
 * (1 or 0) and `blocked`, the visibility of the ray (1 lit … 0 blocked) and which source decided (`SAMPLE_SOURCE` of
 * `layout.ts`: 1 screen, 2 map, 3 field, 4 none knew). Returns `KV2(visibility, source)`. A source the light doesn't
 * have (no map) answers unknown. `mlScreenReach(len, voxel)`: how far along a ray of `len` metres the screen traces
 * where the field's voxel is `voxel` (0: no field there, the whole ray).
 */
export const ML_VISIBILITY_FUNCTIONS = shaderSource(/* KSL */ `
FN(KF, mlScreenReach, KF len, KF voxel) {
  if (voxel <= 0.0) {
    return len;
  }
  return min(len, max(${SCREEN_REACH}, ${SCREEN_REACH_VOXELS}.0 * voxel));
}
FN(KV2, mlVisibility, KF screenKnown, KF screenBlocked, KF mapKnown, KF mapBlocked, KF fieldKnown, KF fieldBlocked) {
  if (screenKnown > 0.5) {
    return KV2(1.0 - clamp(screenBlocked, 0.0, 1.0), 1.0);
  }
  if (mapKnown > 0.5) {
    return KV2(1.0 - clamp(mapBlocked, 0.0, 1.0), 2.0);
  }
  if (fieldKnown > 0.5) {
    return KV2(1.0 - clamp(fieldBlocked, 0.0, 1.0), 3.0);
  }
  return KV2(1.0, 4.0);
}
`);

/**
 * The WGSL a tracing kernel includes: `MlTrace`, each source's bindings and functions (screen's from `firstBinding`, the
 * map's and field's after it, in that order), the combining rule, and `traceVisibility(light, hasMap, origin, goal,
 * coneTan) -> vec2f` (visibility, source) asking them in order. Returns the text and the bindings, with their absolute
 * binding numbers, for the kernel's layout.
 */
export function visibilityWgsl(sources: VisibilitySources, group: number, firstBinding: number): { code: string; bindings: { binding: number; kind: VisibilityBinding["kind"] }[] } {
  const bindings: { binding: number; kind: VisibilityBinding["kind"] }[] = [];
  const parts: string[] = [TRACE_STRUCT];
  let next = firstBinding;
  for (const source of [sources.screen, sources.virtualMap, sources.distanceField]) {
    parts.push(source.wgsl(group, next));
    for (const b of source.bindings) bindings.push({ binding: next + b.offset, kind: b.kind });
    next += source.bindings.reduce((n, b) => Math.max(n, b.offset + 1), 0);
  }
  parts.push(ML_VISIBILITY_FUNCTIONS.text("wgsl"));
  parts.push(`fn traceVisibility(light: u32, hasMap: bool, origin: vec3f, goal: vec3f, coneTan: f32) -> vec2f {
  let len = distance(origin, goal);
  let reach = mlScreenReach(len, distanceFieldVoxel(origin));
  let shortened = reach < len;
  var screenGoal = goal;
  var fieldFrom = origin;
  if (shortened) {
    screenGoal = origin + (goal - origin) * (reach / max(len, 1e-6));
    fieldFrom = screenGoal;
  }
  var screen = traceScreen(origin, screenGoal);
  if (shortened && screen.known && screen.blocked < 0.5) {
    screen.known = false;
  }
  var map = MlTrace(0.0, false);
  if (!screen.known && hasMap) {
    map = traceVirtualShadow(light, origin, goal);
  }
  var field = MlTrace(0.0, false);
  if (!screen.known && !map.known) {
    field = traceDistanceField(fieldFrom, goal, coneTan);
  }
  return mlVisibility(select(0.0, 1.0, screen.known), screen.blocked, select(0.0, 1.0, map.known), map.blocked, select(0.0, 1.0, field.known), field.blocked);
}`);
  return { code: parts.join("\n\n"), bindings };
}
