/**
 * Sampling (ADR 0783 §3, T13): each sample pixel picks the view's `samples` lights by weighted reservoir sampling over
 * its tile's visible list (reprojected, `guiding.ts`) and every N-th light of its grid cell, merged with the unlisted
 * reservoir clamped to 20 % (50 % after a cut), and writes each pick and its weight `1 / (p × samples)` (`SAMPLE`). Raw
 * WebGPU on `render/gpuKernels/`; the maths are KSL (`samplingMath.ts`, `guiding.ts`, `lightEval.ts`), the surface
 * reconstruction is `MlSurface` below. Internal.
 *
 * **One thread per sample pixel** (`sampleWidth × sampleHeight`): with stride 2 the pixel of its 2 × 2 cell this frame
 * (`mlSampleOrigin`), with 1 the pixel itself. Its surface is rebuilt from the geometry pass (view depth, view normal,
 * reflectivity: specular colour and glossiness) in view space, where the lights are moved by `PARAMS.VIEW`. A light's
 * importance is its grey unshadowed luminance there (`mlPunctualTerms`, diffuse plus specular at the surface's Fresnel)
 * times the pre-exposure, against the threshold (`mlImportance`). The listed lights are weighed first; the cell's list,
 * walked from a random start every `mlGridStride`-th light, skips listed ones (both lists ascend, so one merge walk), so
 * every light is in exactly one reservoir and the estimator stays unbiased whatever the list holds. Each of the
 * `samples` keeps its own two reservoirs, all fed in the one walk (their numbers stratified, `mlSampleNumber`; the
 * second reservoir's from `mlHashNumber`); the merge reuses the listed reservoir's warped number.
 *
 * Points, spots without an IES profile and area lights are weighed (IES rows weigh 0: `ies != ML_NONE` is skipped). An
 * area light (T23) weighs its diffuse form factor (`mlAreaTerms` with the identity), and a picked one then picks a cell of
 * its shape, steered by the 2 × 2 bitmask its tile's list kept (`mlAreaCellPick`), packed in the sample
 * (`SAMPLE_PACKED.CELL`), its weight × ¼ / p(cell) (`lightEval.ts`); trace and shade rebuild the point from it.
 *
 * **Bindings** (group 0): params, lights, cells, pool, lists (read), blue-noise ranks (read), samples (`MlSample`,
 * read-write), counters (`MlCountersAtomic`), the depth, normal and reflectivity textures, and the cookie atlas and its
 * sampler (ADR 0785 T20: a light with a cookie weighs its last level at the surface's direction, `cookieWeight`). Storage
 * buffers: 8, the WebGPU minimum; the atlas adds a texture and a sampler, no buffer.
 *
 * References: Narkowicz and Costa, "MegaLights", SIGGRAPH 2025 Advances, p. 14–24; Efraimidis and Spirakis 2006;
 * Ogaki 2021 (warping). Ideas only.
 */
import { GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { ManyLightsTier } from "../lights/manyLightRules";
import { shaderSource } from "../shaderSource/shaderSource";
import { CHAIN_MATH } from "./depthChain";
import { GRID_MATH } from "./gridMath";
import { GUIDING } from "./guiding";
import { manyLightsWgsl } from "./layout";
import { LIGHT_COOKIES, LIGHT_EVAL } from "./lightEval";
import { BLUE_NOISE } from "./noise";
import { SAMPLING_MATH } from "./samplingMath";

/** The most samples a sample pixel picks in any tier (the kernels' reservoir arrays). */
export const MAX_SAMPLES = 4;

/**
 * KSL shared by sampling, tracing and shading: which pixel a sample pixel is this frame, and the surface terms read from
 * the geometry pass (roughness from glossiness; Babylon's `fresnelGrazingReflectance`, `pbrHelperFunctions`).
 */
export const SAMPLE_PIXELS = shaderSource(
  SAMPLING_MATH,
  GUIDING,
  /* KSL */ `
FN(KV2, mlSampleOrigin, KU cx, KU cy, KU frame, KU stride) {
  if (stride <= 1u) {
    return KV2(KF(cx), KF(cy));
  }
  VAR(KU, i) = mlSamplePixel(cx, cy, frame);
  return KV2(KF(cx * 2u + (i % 2u)), KF(cy * 2u + (i / 2u)));
}

FN(KF, mlRoughness, KF glossiness) {
  return clamp(1.0 - glossiness, 0.0, 1.0);
}

FN(KF, mlReflectance90, KV3 f0) {
  return clamp(max(f0.x, max(f0.y, f0.z)) * 25.0, 0.0, 1.0);
}
`,
);

/**
 * WGSL: the pixel of a dispatch's item: a group of 64 is 8 × 8 pixels, and not 64 in a row, so that it reads the same
 * texels and can share what it read. An item may be past the side or the last row (`tiledItems`).
 */
const TILED_WGSL = /* wgsl */ `
fn mlTiled(item: u32, side: u32) -> vec2u {
  let across = (side + 7u) / 8u;
  let tile = item / 64u;
  return vec2u(tile % across, tile / across) * 8u + vec2u(item % 8u, item % 64u / 8u);
}
`;

/** The items of a dispatch over `width × height` pixels in groups of 8 × 8 (`mlTiled`). */
export function tiledItems(width: number, height: number): number {
  return Math.ceil(width / 8) * Math.ceil(height / 8) * 64;
}

/** The KSL every surface kernel includes once (sampling, trace, shade, denoise). */
export function manyLightsMathWgsl(): string {
  return [manyLightsWgsl(), GRID_MATH.text("wgsl"), CHAIN_MATH.text("wgsl"), SAMPLE_PIXELS.text("wgsl"), BLUE_NOISE.text("wgsl"), LIGHT_EVAL.text("wgsl"), TILED_WGSL].join("\n");
}

/**
 * WGSL: a pixel's surface in view space from the geometry pass. Needs `params` (`MlParams`) and the textures
 * `depthTex`, `normalTex`, `reflectivityTex` declared by the kernel.
 */
export const SURFACE_WGSL = /* wgsl */ `
struct MlSurface {
  position: vec3f,
  normal: vec3f,
  view: vec3f,
  f0: vec3f,
  roughness: f32,
  f90: f32,
  depth: f32,
  sky: bool,
}

fn mlSurfaceAt(px: vec2u) -> MlSurface {
  var s: MlSurface;
  let d = textureLoad(depthTex, vec2i(px) + params.origin, 0).r;
  s.depth = d;
  s.sky = mlIsSky(d, params.far) || px.x >= u32(params.size.x) || px.y >= u32(params.size.y);
  if (s.sky) {
    return s;
  }
  s.position = mlPixelPosition(vec2f(px), params.jitter, d, params.size, params.projectX, params.projectY);
  let n = textureLoad(normalTex, vec2i(px) + params.origin, 0).xyz;
  s.normal = n / max(length(n), 1e-6);
  s.view = -normalize(s.position);
  let r = textureLoad(reflectivityTex, vec2i(px) + params.origin, 0);
  s.f0 = r.rgb;
  s.roughness = mlRoughness(r.a);
  s.f90 = mlReflectance90(r.rgb);
  return s;
}

/** A light in view space: KV4(position, inverse squared range) and KV4(direction, 0). */
fn mlLightPosition(light: MlLight) -> vec3f {
  return (params.view * vec4f(light.position, 1.0)).xyz;
}

fn mlLightDirection(light: MlLight) -> vec3f {
  return normalize((params.view * vec4f(light.direction, 0.0)).xyz);
}

/** The light's unshadowed terms at the surface (\`mlPunctualTerms\`). */
fn mlLightTerms(light: MlLight, s: MlSurface) -> vec4f {
  let range = max(light.range, 1e-4);
  return mlPunctualTerms(s.position, s.normal, s.view, s.roughness, mlLightPosition(light), 1.0 / (range * range), mlLightDirection(light), light.coneScale, light.coneOffset, -1.0);
}

/** Whether the pass shades \`light\` (points, spots without an IES profile and area lights, T23). */
fn mlShadable(light: MlLight) -> bool {
  return light.ies == ML_NONE;
}

/** An area light's shape (\`LIGHT_FLAGS.SHAPE_*\`: rectangle 0, disc 1, tube 2). */
fn mlAreaShapeOf(light: MlLight) -> f32 {
  return f32((light.flags >> ML_LIGHT_FLAG_SHAPE_SHIFT) & ML_LIGHT_FLAG_SHAPE_MASK);
}

/** An area light's (diffuse, specular) form factors at the surface, let down to 0 at its range as a point light is, from
 *  its centre; \`minv\` the LTC matrix (\`mlAreaTerms\`, view space). */
fn mlAreaLightTerms(light: MlLight, s: MlSurface, minv: mat3x3f) -> vec2f {
  let hx = (params.view * vec4f(light.axisX, 0.0)).xyz;
  let hy = (params.view * vec4f(light.axisY, 0.0)).xyz;
  let centre = mlLightPosition(light);
  let way = centre - s.position;
  let window = mlRangeWindow(dot(way, way), 1.0 / (light.range * light.range));
  return window * mlAreaTerms(mlAreaShapeOf(light), minv, s.position, s.normal, s.view, centre, hx, hy);
}
`;

/**
 * WGSL: a light's cookie (ADR 0785 §2.4, T20, T22; `lightEval.ts`' `LIGHT_COOKIES`, included before it). Needs
 * `cookieAtlas` (`texture_2d<f32>`) and `cookieSampler` declared by the kernel. `mlLightCookie` takes the light's origin
 * and axes in the space `p`, `dpx` and `dpy` are in (the kernels' view space, the volume's world): white without a
 * cookie; a spot's or point light's cookie at the footprint's level (`coarse`: at its last level); an area light's mean
 * (the shade pass reads a rectangle's per lobe itself, `mlAreaCookieAt`).
 */
export const COOKIE_WGSL = /* wgsl */ `
fn mlCookieAtlasSize() -> vec2f {
  return vec2f(textureDimensions(cookieAtlas));
}

fn mlCookieRead(l: vec4f, word: u32) -> vec3f {
  return mycoCookieValue(textureSampleLevel(cookieAtlas, cookieSampler, mlCookieWhole(l, word, mlCookieAtlasSize()), l.z)) * l.w;
}

fn mlLightCookie(light: MlLight, origin: vec3f, right: vec3f, up: vec3f, forward: vec3f, p: vec3f, dpx: vec3f, dpy: vec3f, coarse: bool) -> vec3f {
  if (light.cookie == ML_NONE) {
    return vec3f(1.0);
  }
  var kind = 4.0;
  var tanHalf = 1.0;
  if (light.kind == ML_LIGHT_POINT) {
    kind = 2.0;
  }
  if (light.kind == ML_LIGHT_SPOT) {
    kind = 1.0;
    tanHalf = mlSpotTanHalf(light.coneScale, light.coneOffset);
  }
  var l = mlCookieLookupAt(light.cookie, mlCookieAtlasSize(), kind, origin, right, up, forward, tanHalf, p, dpx, dpy);
  if (coarse) {
    l = mlCookieCoarse(l, light.cookie);
  }
  return mlCookieRead(l, light.cookie);
}
`;

/** The cookie atlas's bindings in a kernel (ADR 0785 T20): the texture and its sampler. */
export function cookieBindingsWgsl(texture: number, sampler: number): string {
  return `@group(0) @binding(${texture}) var cookieAtlas: texture_2d<f32>;\n@group(0) @binding(${sampler}) var cookieSampler: sampler;\n`;
}

const WORKGROUP = 64;

const SAMPLING_WGSL = /* wgsl */ `
${manyLightsMathWgsl()}
${LIGHT_COOKIES.text("wgsl")}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> lights: array<MlLight>;
@group(0) @binding(2) var<storage, read> cells: array<MlCell>;
@group(0) @binding(3) var<storage, read> pool: array<u32>;
@group(0) @binding(4) var<storage, read> visibleLists: array<MlList>;
@group(0) @binding(5) var<storage, read> noiseRanks: array<u32>;
@group(0) @binding(6) var<storage, read_write> samples: array<MlSample>;
@group(0) @binding(7) var<storage, read_write> counters: MlCountersAtomic;
@group(0) @binding(8) var depthTex: texture_2d<f32>;
@group(0) @binding(9) var normalTex: texture_2d<f32>;
@group(0) @binding(10) var reflectivityTex: texture_2d<f32>;
${cookieBindingsWgsl(11, 12)}
const ML_MAX_SAMPLES = ${MAX_SAMPLES}u;

${SURFACE_WGSL}
${COOKIE_WGSL}

/**
 * The light's cookie at the surface for its weight (ADR 0785 §2.4, T20): its last level, 4 texels across, at the
 * surface's direction (an area light's mean): dark parts of a cookie draw few samples.
 */
fn cookieWeight(light: MlLight, s: MlSurface) -> f32 {
  if (light.cookie == ML_NONE) {
    return 1.0;
  }
  let right = (params.view * vec4f(light.axisX, 0.0)).xyz;
  let up = (params.view * vec4f(light.axisY, 0.0)).xyz;
  return mlLuminance(mlLightCookie(light, mlLightPosition(light), right, up, mlLightDirection(light), s.position, vec3f(0.0), vec3f(0.0), true));
}

/** The light's importance at the surface: its grey unshadowed luminance, pre-exposed, against the threshold. */
fn importanceOf(light: MlLight, s: MlSurface) -> f32 {
  if (!mlShadable(light)) {
    return 0.0;
  }
  if (light.kind == ML_LIGHT_AREA) {
    // The diffuse form factor (the identity's LTC); specular weighed as that times the surface's reflectance (no LTC
    // table here: the weight only steers the pick, the estimate stays unbiased).
    let ff = mlAreaLightTerms(light, s, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)).x;
    return mlImportance(mlLuminance(light.color) * ff * (1.0 + max(s.f0.x, max(s.f0.y, s.f0.z))) * cookieWeight(light, s) * params.exposure, params.threshold);
  }
  let t = mlLightTerms(light, s);
  let f = mlFresnel(t.z, max(s.f0.x, max(s.f0.y, s.f0.z)), s.f90);
  return mlImportance(mlLuminance(light.color) * (t.x + t.y * f) * cookieWeight(light, s) * params.exposure, params.threshold);
}

/**
 * An area light's cell for sample \`k\` (T23): steered by the 2 × 2 bitmask of the tile's visible list when the light is
 * on it, uniform otherwise. Returns (cell, probability).
 */
fn areaCell(index: u32, listTile: u32, listCount: u32, px: vec2u, k: u32) -> vec2f {
  var mask = 0u;
  for (var e = 0u; e < listCount; e = e + 1u) {
    let entry = visibleLists[listTile].entries[e];
    if ((entry & ML_LIST_INDEX_MASK) == index) {
      mask = (entry >> ML_LIST_AREA_SHIFT) & ML_LIST_AREA_MASK;
    }
  }
  return mlAreaCellPick(mask, mlHashNumber(px.x, px.y, k + 48u, params.frame));
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let sw = params.sampleWidth;
  let sh = params.sampleHeight;
  let cell = mlTiled(i, sw);
  if (cell.x >= sw || cell.y >= sh) {
    return;
  }
  let n = min(params.samples, ML_MAX_SAMPLES);
  let px = vec2u(mlSampleOrigin(cell.x, cell.y, params.frame, params.sampleStride));
  let s = mlSurfaceAt(px);
  if (s.sky) {
    for (var k = 0u; k < n; k = k + 1u) {
      samples[mlSampleIndex(cell.x, cell.y, k, sw, sh)] = MlSample(ML_NONE, 0.0);
    }
    return;
  }

  // Where this surface was last frame, and the list there.
  let world = params.inverseView * vec4f(s.position, 1.0);
  let previous = mlPreviousPixel(params.previousClip * world, params.previousSize);
  let cut = mlGuideCut((params.flags & ML_VIEW_CUT) != 0u, previous);
  var listCount = 0u;
  var listTile = 0u;
  if (cut < 0.5) {
    let ltx = params.listTilesX;
    let lty = (u32(params.previousSize.y) + ML_LIST_TILE - 1u) / ML_LIST_TILE;
    listTile = mlListTile(previous.xy, mlHashNumber(px.x, px.y, 7u, params.frame), ltx, lty);
    listCount = min(visibleLists[listTile].count, min(params.listLights, ML_LIST_CAPACITY));
  }

  let noise = mlNoiseNumber(noiseRanks[mlNoiseIndex(px.x, px.y)], params.frame);
  var listed: array<vec4f, ${MAX_SAMPLES}>;
  var unlisted: array<vec4f, ${MAX_SAMPLES}>;
  for (var k = 0u; k < n; k = k + 1u) {
    listed[k] = mlReservoirStart(mlSampleNumber(noise, k, n));
    unlisted[k] = mlReservoirStart(mlSampleNumber(mlHashNumber(px.x, px.y, k, params.frame), k, n));
  }

  for (var e = 0u; e < listCount; e = e + 1u) {
    let index = visibleLists[listTile].entries[e] & ML_LIST_INDEX_MASK;
    if (index < params.lightCount) {
      let w = importanceOf(lights[index], s);
      for (var k = 0u; k < n; k = k + 1u) {
        listed[k] = mlReservoirStep(listed[k], f32(index), w);
      }
    }
  }

  let tileXY = px / ML_GRID_TILE;
  let slice = mlDepthSlice(s.depth, params.near, params.far);
  let c = cells[(slice * params.tilesY + tileXY.y) * params.tilesX + tileXY.x];
  let stride = mlGridStride(c.count, params.gridLights, cut);
  var m = 0u;
  for (var j = min(u32(mlHashNumber(px.x, px.y, 5u, params.frame) * f32(stride)), stride - 1u); j < c.count; j = j + stride) {
    let index = pool[c.offset + j];
    loop {
      if (m >= listCount) {
        break;
      }
      if ((visibleLists[listTile].entries[m] & ML_LIST_INDEX_MASK) >= index) {
        break;
      }
      m = m + 1u;
    }
    if (m < listCount && (visibleLists[listTile].entries[m] & ML_LIST_INDEX_MASK) == index) {
      continue;
    }
    let w = mlCandidateWeight(importanceOf(lights[index], s), stride);
    for (var k = 0u; k < n; k = k + 1u) {
      unlisted[k] = mlReservoirStep(unlisted[k], f32(index), w);
    }
  }

  var picked = 0u;
  for (var k = 0u; k < n; k = k + 1u) {
    let l = listed[k];
    let u = unlisted[k];
    let scale = mlUnlistedScale(l.x, u.x, cut);
    let total = l.x + scale * u.x;
    var out = MlSample(ML_NONE, 0.0);
    if (total > 0.0) {
      if (mlPickListed(l.x, scale * u.x, l.y)) {
        out = MlSample(u32(l.z) | ML_SAMPLE_LISTED, mlSampleWeight(mlProbability(l.w, 1.0, scale, total), n));
      } else {
        out = MlSample(u32(u.z), mlSampleWeight(mlProbability(u.w / f32(stride), 0.0, scale, total), n));
      }
      let index = out.light & ML_SAMPLE_INDEX_MASK;
      if (lights[index].kind == ML_LIGHT_AREA) {
        // A cell of the shape, its weight × ¼ / p(cell): the samples estimate the shape's visible share by area.
        let a = areaCell(index, listTile, listCount, px, k);
        out = MlSample(out.light | (u32(a.x) << ML_SAMPLE_CELL_SHIFT), out.weight * (0.25 / a.y));
      }
      picked = picked + 1u;
    }
    samples[mlSampleIndex(cell.x, cell.y, k, sw, sh)] = out;
  }
  if (picked > 0u) {
    atomicAdd(&counters.samples, picked);
  }
}
`;

/** The sampling kernel. */
export const SAMPLING_KERNEL: GpuKernelSpec = {
  label: "many lights sampling",
  code: SAMPLING_WGSL,
  entryPoints: ["main"],
  bindings: [
    ...Array.from({ length: 11 }, (_, binding) => ({ binding, kind: binding >= 8 ? ("texture" as const) : binding === 6 || binding === 7 ? ("storage" as const) : ("read" as const) })),
    { binding: 11, kind: "filterTexture" },
    { binding: 12, kind: "sampler" },
  ],
  workgroup: WORKGROUP,
};

/** A view's sample grid: sample pixels across and down (`PARAMS.SAMPLE_WIDTH`, `SAMPLE_HEIGHT`). */
export function sampleGrid(width: number, height: number, tier: Pick<ManyLightsTier, "sampleStride">): { width: number; height: number } {
  return { width: Math.max(1, Math.ceil(width / tier.sampleStride)), height: Math.max(1, Math.ceil(height / tier.sampleStride)) };
}

/** What sampling reads and writes, with a `version` that changes when one is replaced. */
export interface SamplingInputs {
  params: GpuBuffer;
  lights: GpuBuffer;
  cells: GpuBuffer;
  pool: GpuBuffer;
  lists: GpuBuffer;
  noise: GpuBuffer;
  samples: GpuBuffer;
  counters: GpuBuffer;
  depth: unknown;
  normals: unknown;
  reflectivity: unknown;
  /** The cookie atlas (or a stand-in texel) and its sampler (ADR 0785 T20). */
  cookieAtlas: unknown;
  cookieSampler: unknown;
  version: number;
}

/** One view's sampling pass. */
export class Sampling {
  private readonly kernel: GpuKernel;
  private readonly dispatches = [{ entry: "main", items: 0 }];
  private boundVersion = -1;
  private group: unknown = null;
  private bound: SamplingInputs | null = null;
  private readonly resources = (): { binding: number; buffer?: GpuBuffer; view?: unknown }[] => {
    const b = this.bound!;
    return [b.params, b.lights, b.cells, b.pool, b.lists, b.noise, b.samples, b.counters, b.depth, b.normals, b.reflectivity, b.cookieAtlas, b.cookieSampler].map((r, binding) => (binding >= 8 ? { binding, view: r } : { binding, buffer: r as GpuBuffer }));
  };

  constructor(device: GpuDevice) {
    this.kernel = new GpuKernel(device, SAMPLING_KERNEL);
  }

  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /** Record sampling over `sampleWidth × sampleHeight` sample pixels (the params' `SAMPLE_WIDTH`, `SAMPLE_HEIGHT`). */
  encode(encoder: GpuEncoder, inputs: SamplingInputs, sampleWidth: number, sampleHeight: number): void {
    if (inputs.version !== this.boundVersion || this.group === null) {
      this.boundVersion = inputs.version;
      this.bound = inputs;
      this.kernel.invalidate();
      this.group = this.kernel.group("sampling", this.resources);
    }
    this.dispatches[0]!.items = tiledItems(sampleWidth, sampleHeight);
    this.kernel.encode(encoder, this.group, this.dispatches);
  }

  dispose(): void {
    this.kernel.dispose();
  }
}
