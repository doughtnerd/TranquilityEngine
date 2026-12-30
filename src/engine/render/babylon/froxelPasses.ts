/**
 * Volumetric fog's froxel passes on Babylon (ADR 0675): each pass's effect (entry function, uniforms, samplers) over the
 * neutral KSL (`render/fog/froxelShaders.ts`, `froxelMedia.ts`), and the media pass's language glue (the sun's shadow
 * taps, the probe volumes' 3D reads). `volumetricFog.ts` registers and runs them.
 *
 * The media pass's medium comes from fog graphs (ADR 0676): the Fog's graph and up to `FOG_GRAPH_MAX` fog-volume
 * graphs. `mediaPass(code)` builds the pass for one set of them; equal keys are the same shader.
 */
import { FOG_MEDIA_UNIFORMS } from "../fog/analyticFog";
import { FROXEL_ATLAS, FROXEL_LOOKUP_UNIFORMS } from "../fog/froxelLookup";
import { froxelMediaSource, GRAPH_UNIFORMS, VOLUMETRIC_COOKIES, VOLUMETRIC_PROBE_SAMPLERS, type FogMediaCode } from "../fog/froxelMedia";
import { FROXEL_CELLS_SOURCE, FROXEL_SCAN_SOURCE, FROXEL_TEMPORAL_SOURCE, froxelApplySource, VOLUMETRIC_GPU_SAMPLERS } from "../fog/froxelShaders";
import { type ShaderSource } from "../shaderSource/shaderSource";
import { VSM_RECEIVER_DECLARATIONS, VSM_RECEIVER_FUNCTIONS } from "../vsm/receiver";
import { VIEWPORT_SCALE_KSL, VIEWPORT_SCALE_UNIFORMS } from "./viewportScale";

const SHADOW_GLSL = `
#ifdef VOL_SUN_CSM
uniform highp sampler2DArrayShadow volShadow;
float mycoVolShadowTap(vec3 uvz, float layer) { return texture(volShadow, vec4(uvz.xy, layer, uvz.z)); }
#else
#ifdef VOL_SUN_MAP
uniform highp sampler2DShadow volShadow;
float mycoVolShadowTap(vec3 uvz, float layer) { return texture(volShadow, uvz); }
#endif
#endif
`;

/**
 * The froxel's sun visibility through the virtual shadow maps (no normal: a point in the medium; no darkness: VSM
 * shadows are full, as the lit materials'), at the level of the froxel's width at `p` (ADR 0812): its column's share of
 * the view across at its depth, `2w / (P00 · columns)`, the width marking requested the froxel's pages at
 * (`vsm/rules.ts`'s `vsmFroxelFootprint`). A froxel whose page isn't there (not drawn yet, or never marked: marking
 * stops at the column's furthest surface, and this pass has no depth test) reads the level above, then the coarse
 * level's pages, always resident (`mycoVsmSunOrCoarse`): the levels between hold no pages of the froxels', and walking
 * them cost every froxel behind a wall about ten levels' reads a frame.
 * `mycoVolVsm` is (1, 0, the sun's level bias, the coarse level), so the lookup's footprint is that width.
 */
const VOLUMETRIC_VSM_SUN = /* wgsl */ `fn mycoVolSunShadow(p: vec3f) -> f32 {
  let forward = vec3f(uniforms.mycoVolInvView[0].z, uniforms.mycoVolInvView[1].z, uniforms.mycoVolInvView[2].z);
  let w = uniforms.mycoVolProj2.z * dot(p - mycoFroxelEye(), forward) + uniforms.mycoVolProj2.w;
  let width = 2.0 * abs(w) / max(abs(uniforms.mycoVolProj.x) * uniforms.mycoVolGrid.x, 1e-6);
  return mycoVsmSunOrCoarse(p, width, i32(uniforms.mycoVolVsm.w), vec4f(uniforms.mycoVolVsm.xyz, 0.0), uniforms.mycoVolVsmPools);
}`;

const SHADOW_WGSL = `
#ifdef VOL_SUN_CSM
var volShadowSampler: sampler_comparison;
var volShadow: texture_depth_2d_array;
fn mycoVolShadowTap(uvz: vec3f, layer: f32) -> f32 { return textureSampleCompareLevel(volShadow, volShadowSampler, uvz.xy, i32(layer), uvz.z); }
#else
#ifdef VOL_SUN_MAP
var volShadowSampler: sampler_comparison;
var volShadow: texture_depth_2d;
fn mycoVolShadowTap(uvz: vec3f, layer: f32) -> f32 { return textureSampleCompareLevel(volShadow, volShadowSampler, uvz.xy, uvz.z); }
#endif
#endif
#ifdef VOL_SUN_VSM
${VSM_RECEIVER_DECLARATIONS}${VSM_RECEIVER_FUNCTIONS}
${VOLUMETRIC_VSM_SUN}
#endif
`;

/** Slot i's probe volume texel at `uvw` (ADR 0728): a texture is named, not indexed, so one branch per slot. */
const probeTapBody = (tap: (i: number) => string): string =>
  VOLUMETRIC_PROBE_SAMPLERS.map((_, i) => `  if (i == ${i}) { return ${tap(i)}; }\n`).join("");

const PROBE_GLSL = `
#ifdef VOL_PROBE_TAP
${VOLUMETRIC_PROBE_SAMPLERS.map((s) => `uniform highp sampler3D ${s};\n`).join("")}vec4 mycoVolProbeTap(int i, vec3 uvw) {
${probeTapBody((i) => `textureLod(${VOLUMETRIC_PROBE_SAMPLERS[i]}, uvw, 0.0)`)}  return vec4(0.0);
}
#endif
`;

const PROBE_WGSL = `
#ifdef VOL_PROBE_TAP
${VOLUMETRIC_PROBE_SAMPLERS.map((s) => `var ${s}Sampler: sampler;\nvar ${s}: texture_3d<f32>;\n`).join("")}fn mycoVolProbeTap(i: i32, uvw: vec3f) -> vec4f {
${probeTapBody((i) => `textureSampleLevel(${VOLUMETRIC_PROBE_SAMPLERS[i]}, ${VOLUMETRIC_PROBE_SAMPLERS[i]}Sampler, uvw, 0.0)`)}  return vec4f(0.0);
}
#endif
`;

/** One froxel pass's shader: its name, KSL source, entry function, glue, uniforms and samplers. */
export interface PassShader {
  name: string;
  source: ShaderSource;
  entry: string;
  glsl?: string;
  wgsl?: string;
  uniforms: readonly string[];
  samplers: readonly string[];
  /** Defines the pass always compiles with (its glue's switches). */
  defines?: string;
}

const CAMERA_UNIFORMS = [...FROXEL_LOOKUP_UNIFORMS, "mycoVolInvView"];

/** The froxel passes' shaders around the media pass (which `mediaPass` builds for a set of fog graphs). */
export const VOLUMETRIC_PASSES: Readonly<Record<"cells" | "temporal" | "scan" | "apply", PassShader>> = {
  cells: {
    name: "mycoVolCells",
    source: FROXEL_CELLS_SOURCE,
    entry: "mycoVolCellsAt",
    uniforms: [...FROXEL_LOOKUP_UNIFORMS, "mycoVolGpuInfo"],
    samplers: VOLUMETRIC_GPU_SAMPLERS,
  },
  temporal: {
    name: "mycoVolTemporal",
    source: FROXEL_TEMPORAL_SOURCE,
    entry: "mycoVolTemporalAt",
    uniforms: [...CAMERA_UNIFORMS, "mycoVolPrevInfo", "mycoVolPrevGrid", "mycoVolPrevView", "mycoVolPrevProj", "mycoVolPrevProj2"],
    samplers: ["mycoVolCurrent", "mycoVolHistory"],
  },
  scan: {
    name: "mycoVolScan",
    source: FROXEL_SCAN_SOURCE,
    entry: "mycoVolScanAt",
    uniforms: [...CAMERA_UNIFORMS, "mycoVolScan"],
    samplers: ["mycoVolScanIn"],
  },
  apply: {
    name: "mycoVolApply",
    source: froxelApplySource(VIEWPORT_SCALE_KSL),
    entry: "mycoVolApplyAt",
    uniforms: [...CAMERA_UNIFORMS, ...FOG_MEDIA_UNIFORMS, "mycoVolApply", ...VIEWPORT_SCALE_UNIFORMS],
    samplers: ["mycoVolColor", "mycoVolDepth", FROXEL_ATLAS],
  },
};

/**
 * Pass 1, media and lighting, for one set of fog graphs (ADR 0676): the graphs' code before the pass, called for the Fog
 * and each fog volume holding the froxel; named after the set's key, so each set registers its own shader.
 */
export function mediaPass(code: FogMediaCode): PassShader {
  if (code.volumes.length === 0) throw new Error("mediaPass: a set of fog graphs needs at least one fog-volume graph");
  return {
    name: `mycoVolMedia_${code.key}`,
    source: froxelMediaSource(code),
    entry: "mycoVolMediaAt",
    glsl: SHADOW_GLSL + PROBE_GLSL,
    wgsl: SHADOW_WGSL + PROBE_WGSL,
    uniforms: [...CAMERA_UNIFORMS, ...GRAPH_UNIFORMS, ...code.uniforms, "mycoVolSampling", "mycoVolJitter", "mycoVolAlbedo", "mycoVolAmbient", "mycoVolProbeInfo", "mycoVolProbes", "mycoVolCloudMap", "mycoVolCloudSun", "mycoVolSun", "mycoVolSunDir", "mycoVolCascades", "mycoVolShadowInfo", "mycoVolVsm", "mycoVolVsmPools", "mycoVolLightInfo", "mycoVolLights", "mycoVolManyLights", "mycoVolManyLightsAtlas", "mycoVolGpuInfo", VOLUMETRIC_COOKIES],
    // At most 13 textures with the sun's shadow map (WebGPU allows 16 a stage): spheres, tiles, 4 GPU systems and their cells, 4 probe
    // volumes, the cloud shadow map, the shadow map; or 14 with the virtual shadow maps' two pools in its place
    // (`VOL_SUN_VSM`, read with textureLoad: no sampler). One more: the cookie atlas (`VOLUMETRIC_COOKIE_ATLAS`, added by
    // the effect without `VOL_MANY_LIGHTS`) or the many-lights volume (with it), so 15 at most.
    samplers: ["mycoVolSpheres", "mycoVolTiles", ...VOLUMETRIC_GPU_SAMPLERS, "mycoVolGpuCells", ...VOLUMETRIC_PROBE_SAMPLERS, "mycoVolCloud"],
    defines: "#define VOL_PROBE_TAP\n",
  };
}
