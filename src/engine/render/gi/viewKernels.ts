/**
 * GI's view kernels (ADR 0784 §6–§7, §11; waves 4–5): one WGSL module, the world module (`worldKernels.ts`, whose
 * bindings and helpers they read: voxel lighting, world probes, the sky) followed by the view group's declarations and
 * each step's code, with one pipeline an entry point (`layout: "auto"` keeps only what an entry uses, so each stays
 * within the 8 storage buffers and 4 storage textures a stage may bind by default). Renderer-neutral, no Babylon.
 * Internal: not public API.
 *
 * A view's frame, in order (`create.ts`' `encodeView`): `screenProbePlace`, `screenProbeAdaptive` (adaptive only),
 * `screenProbeTrace`, the filter's three passes (`screenProbeFilterFirst`, `screenProbeFilterAgain`, `screenProbeFilter`), `gatherIntegrate`, `reflectionTrace` and `reflectionResolve` (traced
 * reflections only), `gatherHistory`, `diffuseBilateral` (only while the view's history is new, ADR 0821 gap 14),
 * `reflectionBilateral` (traced reflections only), and a debug view's entry while one is shown. At `low` only
 * `giDebugWorld` runs.
 */
import { GEOMETRY_FLAG_RULES } from "../geometryFlags";
import { GI_BINDINGS, giWorldKernelWgsl } from "./worldKernels";
import { BILATERAL_RULES, BILATERAL_WGSL, DIFFUSE_BILATERAL_WGSL } from "./bilateral";
import { GI_DEBUG_WGSL } from "./debugKernel";
import { GATHER_RULES, GATHER_WGSL } from "./gather";
import { GATHER_HISTORY_RULES, GATHER_HISTORY_WGSL } from "./gatherHistory";
import { PROBE_FILTER_RULES, PROBE_FILTER_WGSL } from "./probeFilter";
import { PROBE_RAY_RULES, PROBE_RAYS_WGSL } from "./probeRayMath";
import { PROBE_TRACE_RULES, PROBE_TRACE_WGSL, SCREEN_TRACE_WGSL, WORLD_PROBE_RADIANCE_WGSL } from "./probeTrace";
import { REFLECTION_BILATERAL_WGSL, REFLECTION_DENOISE_RULES, REFLECTION_DENOISE_WGSL } from "./reflectionDenoise";
import { REFLECTION_RAY_RULES } from "./reflectionRays";
import { REFLECTIONS_WGSL } from "./reflections";
import { SCREEN_PROBE_RULES, SCREEN_PROBES_WGSL } from "./screenProbes";
import { GI_VIEW_BINDINGS as V, GI_VIEW_GROUP, giViewWgsl } from "./viewLayout";

/** The view kernels' entry points, in the order a frame runs them. */
export const GI_VIEW_ENTRY = [
  "screenProbePlace",
  "screenProbeAdaptive",
  "screenProbeTrace",
  "screenProbeFilterFirst",
  "screenProbeFilterAgain",
  "screenProbeFilter",
  "gatherIntegrate",
  "reflectionTrace",
  "reflectionResolve",
  "gatherHistory",
  "diffuseBilateral",
  "reflectionBilateral",
  "giDebugWorld",
  "giDebugView",
] as const;
export type GiViewEntry = (typeof GI_VIEW_ENTRY)[number];

/** What each entry binds: group 0 (the world's), whether it traces the field (group 1), and group 2 (the view's). */
export interface GiViewEntryBindings {
  readonly group0: readonly number[];
  readonly traces: boolean;
  readonly view: readonly number[];
}

const W = GI_BINDINGS;
/** What a field-tracing entry reads of the world: lit voxels, materials' emission, world probes, the sky, the counters. */
const TRACING = [W.PARAMS, W.MATERIALS, W.SURFACE, W.RADIANCE, W.PROBES, W.COUNTERS, W.SKY, W.SKY_SAMPLER, W.STAMPS];

export const GI_VIEW_ENTRY_BINDINGS: Readonly<Record<GiViewEntry, GiViewEntryBindings>> = {
  screenProbePlace: { group0: [], traces: false, view: [V.VIEW, V.RECORDS, V.ADAPTIVE, V.DEPTH, V.NORMALS] },
  screenProbeAdaptive: { group0: [], traces: false, view: [V.VIEW, V.RECORDS, V.ADAPTIVE, V.DEPTH, V.NORMALS] },
  screenProbeTrace: { group0: TRACING, traces: true, view: [V.VIEW, V.RECORDS, V.PROBE_MAPS, V.DEPTH, V.SCENE_COLOR] },
  screenProbeFilterFirst: { group0: [], traces: false, view: [V.VIEW, V.RECORDS, V.PROBE_MAPS] },
  screenProbeFilterAgain: { group0: [], traces: false, view: [V.VIEW, V.RECORDS, V.PROBE_MAPS] },
  screenProbeFilter: { group0: [W.SOLID_ANGLES], traces: false, view: [V.VIEW, V.RECORDS, V.PROBE_MAPS] },
  gatherIntegrate: {
    group0: [W.PARAMS, W.PROBES, W.STAMPS],
    traces: false,
    view: [V.VIEW, V.RECORDS, V.PROBE_MAPS, V.ADAPTIVE_READ, V.DEPTH, V.NORMALS, V.REFLECTIVITY, V.GATHER_DIFFUSE_OUT, V.GATHER_SPECULAR_OUT],
  },
  reflectionTrace: { group0: TRACING, traces: true, view: [V.VIEW, V.DEPTH, V.NORMALS, V.REFLECTIVITY, V.SCENE_COLOR, V.REFLECTION_OUT, V.REFLECTION_RAY_OUT] },
  reflectionResolve: { group0: [], traces: false, view: [V.VIEW, V.DEPTH, V.NORMALS, V.REFLECTIVITY, V.GATHER_SPECULAR, V.REFLECTION, V.REFLECTION_RAY, V.RESOLVED_OUT] },
  gatherHistory: {
    group0: [W.COUNTERS],
    traces: false,
    view: [V.VIEW, V.DEPTH, V.NORMALS, V.VELOCITY, V.GATHER_DIFFUSE, V.GATHER_SPECULAR, V.HISTORY_DIFFUSE, V.HISTORY_SPECULAR, V.HISTORY_STATE, V.DIFFUSE_OUT, V.SPECULAR_OUT, V.STATE_OUT, V.RESOLVED],
  },
  diffuseBilateral: { group0: [], traces: false, view: [V.VIEW, V.DEPTH, V.NORMALS, V.STATE_CURRENT, V.DIFFUSE_CURRENT, V.DIFFUSE_FILTERED_OUT] },
  reflectionBilateral: { group0: [], traces: false, view: [V.VIEW, V.DEPTH, V.NORMALS, V.REFLECTIVITY, V.SPECULAR_CURRENT, V.FILTERED_OUT] },
  giDebugWorld: { group0: [W.PARAMS, W.MATERIALS, W.SURFACE, W.RADIANCE, W.PROBES, W.SKY, W.SKY_SAMPLER, W.STAMPS], traces: true, view: [V.VIEW, V.DEBUG_OUT] },
  giDebugView: {
    group0: [],
    traces: false,
    view: [V.VIEW, V.RECORDS, V.PROBE_MAPS, V.ADAPTIVE_READ, V.DEPTH, V.NORMALS, V.REFLECTIVITY, V.HISTORY_DIFFUSE, V.HISTORY_SPECULAR, V.REFLECTION, V.DEBUG_OUT],
  },
};

const g = GI_VIEW_GROUP;
const DECLARATIONS = /* wgsl */ `
@group(${g}) @binding(${V.VIEW}) var<uniform> view: GiViewParams;
@group(${g}) @binding(${V.RECORDS}) var<storage, read_write> records: array<u32>;
@group(${g}) @binding(${V.PROBE_MAPS}) var<storage, read_write> probeMaps: array<u32>;
@group(${g}) @binding(${V.ADAPTIVE}) var<storage, read_write> adaptiveCount: array<atomic<u32>>;
@group(${g}) @binding(${V.ADAPTIVE_READ}) var<storage, read> adaptiveRead: array<u32>;
@group(${g}) @binding(${V.DEPTH}) var depthTex: texture_2d<f32>;
@group(${g}) @binding(${V.NORMALS}) var normalTex: texture_2d<f32>;
@group(${g}) @binding(${V.VELOCITY}) var velocityTex: texture_2d<f32>;
@group(${g}) @binding(${V.REFLECTIVITY}) var reflectivityTex: texture_2d<f32>;
@group(${g}) @binding(${V.SCENE_COLOR}) var sceneColorTex: texture_2d<f32>;
@group(${g}) @binding(${V.GATHER_DIFFUSE_OUT}) var gatherDiffuseOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.GATHER_SPECULAR_OUT}) var gatherSpecularOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.GATHER_DIFFUSE}) var gatherDiffuseTex: texture_2d<f32>;
@group(${g}) @binding(${V.GATHER_SPECULAR}) var gatherSpecularTex: texture_2d<f32>;
@group(${g}) @binding(${V.HISTORY_DIFFUSE}) var historyDiffuseTex: texture_2d<f32>;
@group(${g}) @binding(${V.HISTORY_SPECULAR}) var historySpecularTex: texture_2d<f32>;
@group(${g}) @binding(${V.DIFFUSE_OUT}) var diffuseOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.SPECULAR_OUT}) var specularOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.REFLECTION_OUT}) var reflectionOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.REFLECTION}) var reflectionTex: texture_2d<f32>;
@group(${g}) @binding(${V.RESOLVED_OUT}) var resolvedOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.RESOLVED}) var resolvedTex: texture_2d<f32>;
@group(${g}) @binding(${V.DEBUG_OUT}) var debugOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.REFLECTION_RAY_OUT}) var reflectionRayOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.REFLECTION_RAY}) var reflectionRayTex: texture_2d<f32>;
@group(${g}) @binding(${V.SPECULAR_CURRENT}) var specularCurrentTex: texture_2d<f32>;
@group(${g}) @binding(${V.FILTERED_OUT}) var filteredOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.DIFFUSE_CURRENT}) var diffuseCurrentTex: texture_2d<f32>;
@group(${g}) @binding(${V.DIFFUSE_FILTERED_OUT}) var diffuseFilteredOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.HISTORY_STATE}) var historyStateTex: texture_2d<f32>;
@group(${g}) @binding(${V.STATE_OUT}) var stateOut: texture_storage_2d<rgba16float, write>;
@group(${g}) @binding(${V.STATE_CURRENT}) var stateCurrentTex: texture_2d<f32>;
`;

let code: string | null = null;

/** The module (entry points `GI_VIEW_ENTRY`, and the world module's, unused here). */
export function giViewKernelWgsl(): string {
  code ??= [
    giWorldKernelWgsl(),
    giViewWgsl(),
    DECLARATIONS,
    SCREEN_PROBE_RULES.text("wgsl"),
    PROBE_RAY_RULES.text("wgsl"),
    PROBE_TRACE_RULES.text("wgsl"),
    PROBE_FILTER_RULES.text("wgsl"),
    GATHER_RULES.text("wgsl"),
    GATHER_HISTORY_RULES.text("wgsl"),
    GEOMETRY_FLAG_RULES.text("wgsl"),
    REFLECTION_RAY_RULES.text("wgsl"),
    REFLECTION_DENOISE_RULES.text("wgsl"),
    BILATERAL_RULES.text("wgsl"),
    SCREEN_PROBES_WGSL,
    WORLD_PROBE_RADIANCE_WGSL,
    SCREEN_TRACE_WGSL,
    PROBE_RAYS_WGSL,
    PROBE_TRACE_WGSL,
    PROBE_FILTER_WGSL,
    GATHER_WGSL,
    REFLECTIONS_WGSL,
    REFLECTION_DENOISE_WGSL,
    GATHER_HISTORY_WGSL,
    BILATERAL_WGSL,
    DIFFUSE_BILATERAL_WGSL,
    REFLECTION_BILATERAL_WGSL,
    GI_DEBUG_WGSL,
  ].join("\n\n");
  return code;
}
