/**
 * The virtual-map source and the sample-driven page requests (ADR 0783 §4b, T20): a sample whose light has a virtual
 * shadow map (0782's local maps) is answered by the light's pages when the screen trace doesn't know, and the pages its
 * pick will read are requested by the sample itself, in place of 0782 §2's "every pixel in the light's range". Renderer-
 * neutral, raw WebGPU, no Babylon. Internal.
 *
 * **The source** (`VIRTUAL_MAP_SOURCE`, filling the contract's `traceVirtualShadow`): one ray from the sample's origin
 * to its point on the light, marched in `VSM_TRACE_STEPS` steps through the light's map (a point light's face from each
 * step's direction, `vsmLocalMap`) at the receiver's mip (its footprint at its distance, `vsmLocalMip`, the tier's
 * `localLodBias` and pool pressure as marking's) or the first coarser mip with a page; the steps spaced geometrically
 * from two texels out (`mlVsmReach`, the projection's SMRT spacing, `vsmRayStep`) and jittered by the goal, which
 * the sample picked anew this frame. A step behind the stored depth blocks the ray (`vsmRayBlocked`). This is 0782's
 * SMRT with the ray count set by the samples: the penumbra comes from the sampled point (§4b). The answer is *unknown*
 * where the receiver lies outside the map (beyond its range, outside a spot's square, nearer the light than its near
 * plane) or no mip has a page under it, so the distance field (or *lit*) decides there. Pages are read from the
 * composite pool where this view composed them (checked against the compose list, as the projection does), else the
 * static pool.
 *
 * **Requests** (`VsmRequests`, a kernel after sampling): one invocation a sample pixel; each sample whose light has a
 * map sets the request bit of the page under its ray's origin at the receiver's mip (marking's rule, `markLocal` of
 * `vsm/marking.ts`) in the core's request mask (`VsmBuffers.requests`, the port 0782 wave 4 left for this) and counts
 * it (`PAGES_REQUESTED`). It must run after the core's `markView` and before its `encodeView` for the view; the trace
 * after the raster drew the pages (`create.ts` orders them through `ManyLightsVirtualMaps.drawPages`).
 *
 * The rules (`ML_VSM_RULES`, KSL) are tested as JavaScript (`vsmSource.test.ts`); the WGSL is validated with naga.
 *
 * References: ADR 0782 §2, §5 (marking, SMRT); Unreal Engine's VSM and MegaLights documentation (a per-light Shadow
 * Method of Virtual Shadow Map, pages marked by the sampling pass; Narkowicz and Costa, SIGGRAPH 2025, p. 49). Unreal's
 * source was not read.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBinding, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { shaderSource } from "../shaderSource/shaderSource";
import { vsmWgsl } from "../vsm/layout";
import { LOCAL_MIPS, PAGE_TEXELS } from "../vsm/pageMath";
import { VSM_RULES } from "../vsm/rules";
import { manyLightsMathWgsl, MAX_SAMPLES, tiledItems } from "./sampling";
import type { VisibilitySource } from "./visibility";

/** Steps a virtual-map ray takes (§9's budget: "4 steps"). To tune on a GPU. */
export const VSM_TRACE_STEPS = 4;

/** The source's parameter block (`MlVsmParams`), words. */
export const VSM_TRACE_PARAMS = { WORDS: 4, STATIC_COLUMNS: 0, COMPOSITE_COLUMNS: 1, LOCAL_BIAS: 2, STEPS: 3 } as const;

/**
 * The source's rules (KSL), in the order the march takes them:
 * - `mlVsmInMap(clip)`: a point's clip position lies in the map (in front of the near plane, inside the square, short of
 *   the far plane, which is the light's range);
 * - `mlVsmReach(distance, texel)`: the march's first and last step from the receiver (two texels of the receiver's
 *   mip, the goal's distance), x ≥ y when the goal is nearer than two texels (the ray is clear);
 * - `mlVsmJitter(goal)`: the steps' jitter in 0…1 from the sampled point (it moves every frame);
 * - `mlVsmKind(mlKind)`: a many-lights light type as the core's map kind (`MAP_KIND`: spot 1, point 2).
 */
export const ML_VSM_RULES = shaderSource(/* KSL */ `
FN(KB, mlVsmInMap, KV4 clip) {
  if (clip.w <= 0.0) {
    return false;
  }
  VAR(KV3, ndc) = KV3(clip.x, clip.y, clip.z) / clip.w;
  return abs(ndc.x) <= 1.0 && abs(ndc.y) <= 1.0 && ndc.z >= 0.0 && ndc.z <= 1.0;
}

FN(KV2, mlVsmReach, KF distance, KF texel) {
  return KV2(2.0 * texel, distance);
}

FN(KF, mlVsmJitter, KV3 goal) {
  return fract(sin(dot(goal, KV3(12.9898, 78.233, 37.719))) * 43758.5453);
}

FN(KI, mlVsmKind, KU mlKind) {
  return select(1, 2, mlKind == 0u);
}
`);

/** The parameter block's struct (a uniform, so that the longest of the kernels that trace binds ten storage buffers and no more; one per view). */
const PARAMS_STRUCT = /* wgsl */ `
struct MlVsmParams {
  staticColumns: u32,
  compositeColumns: u32,
  localBias: f32,
  steps: u32,
}
`;

/** WGSL both kernels share: the core's records and rules, and this file's rules. Needs nothing bound. */
function sharedWgsl(): string {
  return [vsmWgsl(), VSM_RULES.text("wgsl"), ML_VSM_RULES.text("wgsl"), PARAMS_STRUCT].join("\n\n");
}

/**
 * The receiver's footprint in metres at world point `p` (the trace kernel's pixel footprint: view depth × 2 tan(fovY/2)
 * / height), times `mlVsmFootprintScale` (1; the froxel volume sets it to a froxel's height in pixels, T27, so its rays
 * read the coarse mips). Needs the including kernel's `params` (`MlParams`).
 */
const FOOTPRINT_WGSL = /* wgsl */ `
var<private> mlVsmFootprintScale: f32 = 1.0;

fn mlVsmFootprint(p: vec3f) -> f32 {
  let z = max((params.view * vec4f(p, 1.0)).z, 0.0);
  return z * 2.0 * abs(params.projectY) / max(params.size.y, 1.0) * mlVsmFootprintScale;
}
`;

/**
 * The virtual-map source (`traceVirtualShadow`): binds, from its first binding, the core's maps, page table, lists and
 * items (read), the static and composite pools (depth textures) and its parameter block. Reads the including kernel's
 * `params` (`MlParams`) and `lights` (`MlLight`, whose `virtualMap` is the light's first map row).
 */
export const VIRTUAL_MAP_SOURCE: VisibilitySource = {
  name: "virtualMap",
  bindings: [
    { offset: 0, kind: "read" },
    { offset: 1, kind: "read" },
    { offset: 2, kind: "read" },
    { offset: 3, kind: "read" },
    { offset: 4, kind: "depthTexture" },
    { offset: 5, kind: "depthTexture" },
    { offset: 6, kind: "uniform" },
  ],
  wgsl: (group, first) => /* wgsl */ `
${sharedWgsl()}

@group(${group}) @binding(${first}) var<storage, read> vsmMaps: array<VsmMap>;
@group(${group}) @binding(${first + 1}) var<storage, read> vsmPageTable: array<VsmPageEntry>;
@group(${group}) @binding(${first + 2}) var<storage, read> vsmLists: array<VsmList>;
@group(${group}) @binding(${first + 3}) var<storage, read> vsmItems: array<VsmItem>;
@group(${group}) @binding(${first + 4}) var vsmStaticPool: texture_depth_2d;
@group(${group}) @binding(${first + 5}) var vsmCompositePool: texture_depth_2d;
@group(${group}) @binding(${first + 6}) var<uniform> vsmTrace: MlVsmParams;

${FOOTPRINT_WGSL}

/** What \`mlVsmStored\` says where no mip has a page: behind every depth a map holds, so it blocks nothing. */
const ML_VSM_NOTHING: f32 = 2.0;

/**
 * The stored depth under clip-space point \`clip\` of map \`m\` at \`mip\` or the first coarser mip with an allocated, valid
 * page, else \`ML_VSM_NOTHING\`.
 */
fn mlVsmStored(m: u32, mip: i32, clip: vec4f) -> f32 {
  let ndc = clip.xy / clip.w;
  var stored = ML_VSM_NOTHING;
  for (var k = mip; k < ${LOCAL_MIPS}; k = k + 1) {
    let pages = vsmMipPages(k);
    let x = vsmNdcPage(ndc.x, pages);
    let y = vsmNdcPage(ndc.y, pages);
    let entry = vsmMaps[m].table + u32(vsmLocalEntry(k, x, y));
    let word = vsmPageTable[entry].staticPage;
    if ((word & (VSM_ALLOCATED | VSM_VALID)) == (VSM_ALLOCATED | VSM_VALID)) {
      let uv = (ndc * 0.5 + 0.5) * f32(pages) - vec2f(f32(x), f32(y));
      let texel = clamp(vec2i(floor(vec2f(uv.x, 1.0 - uv.y) * ${PAGE_TEXELS}.0)), vec2i(0), vec2i(${PAGE_TEXELS - 1}));
      let c = vsmPageTable[entry].composite;
      let composite = c != VSM_NO_PAGE && c < vsmLists[VSM_LIST_COMPOSE].count && vsmItems[vsmLists[VSM_LIST_COMPOSE].first + c].entry == entry;
      if (composite) {
        let origin = vec2i(i32(c % vsmTrace.compositeColumns), i32(c / vsmTrace.compositeColumns)) * ${PAGE_TEXELS};
        stored = textureLoad(vsmCompositePool, origin + texel, 0);
      } else {
        let page = word & VSM_PAGE_MASK;
        let origin = vec2i(i32(page % vsmTrace.staticColumns), i32(page / vsmTrace.staticColumns)) * ${PAGE_TEXELS};
        stored = textureLoad(vsmStaticPool, origin + texel, 0);
      }
      break;
    }
  }
  return stored;
}

fn traceVirtualShadow(light: u32, origin: vec3f, goal: vec3f) -> MlTrace {
  let row = lights[light];
  if (row.virtualMap == ML_NONE) {
    return MlTrace(0.0, false);
  }
  let kind = mlVsmKind(row.kind);
  let first = i32(row.virtualMap);
  let m0 = u32(vsmLocalMap(first, kind, origin - row.position));
  let clip0 = vsmMaps[m0].toLight * vec4f(origin, 1.0);
  if (!mlVsmInMap(clip0)) {
    return MlTrace(0.0, false);
  }
  let mip = vsmLocalMip(mlVsmFootprint(origin), clip0.w, vsmMaps[m0].texel, vsmTrace.localBias);
  if (mlVsmStored(m0, mip, clip0) >= ML_VSM_NOTHING) {
    return MlTrace(0.0, false);
  }
  let toGoal = goal - origin;
  let distance = length(toGoal);
  let reach = mlVsmReach(distance, vsmLocalTexel(vsmMaps[m0].texel, clip0.w, mip));
  if (reach.x >= reach.y) {
    return MlTrace(0.0, true);
  }
  let dir = toGoal / distance;
  let jitter = mlVsmJitter(goal);
  let steps = max(vsmTrace.steps, 1u);
  var blocked = 0.0;
  // Every step is taken, the blocked ray's too: on Direct3D 12 with an AMD RDNA 3 card, a ray that left this loop as soon
  // as it was blocked came out clear (K133). The steps are few.
  for (var s = 0u; s < steps; s = s + 1u) {
    let w = origin + dir * vsmRayStep(s, steps, jitter, reach.x, reach.y);
    let m = u32(vsmLocalMap(first, kind, w - row.position));
    let clip = vsmMaps[m].toLight * vec4f(w, 1.0);
    if (mlVsmInMap(clip)) {
      blocked = max(blocked, select(0.0, 1.0, vsmRayBlocked(clip.z / clip.w, mlVsmStored(m, mip, clip))));
    }
  }
  return MlTrace(blocked, true);
}
`,
};

const WORKGROUP = 64;

/** The request kernel's bindings. */
const REQUEST_BINDINGS: GpuBinding[] = [
  { binding: 0, kind: "read" }, // params (MlParams)
  { binding: 1, kind: "read" }, // lights
  { binding: 2, kind: "read" }, // samples
  { binding: 3, kind: "storage" }, // counters
  { binding: 4, kind: "texture" }, // depth
  { binding: 5, kind: "texture" }, // normals
  { binding: 6, kind: "read" }, // the core's maps
  { binding: 7, kind: "storage" }, // the core's request mask
  { binding: 8, kind: "uniform" }, // MlVsmParams
];

/** The request kernel (see the head of this file). */
export const VSM_REQUEST_KERNEL: GpuKernelSpec = {
  label: "many lights vsm requests",
  entryPoints: ["main"],
  workgroup: WORKGROUP,
  bindings: REQUEST_BINDINGS,
  code: /* wgsl */ `
${manyLightsMathWgsl()}

${sharedWgsl()}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> lights: array<MlLight>;
@group(0) @binding(2) var<storage, read> samples: array<MlSample>;
@group(0) @binding(3) var<storage, read_write> counters: MlCountersAtomic;
@group(0) @binding(4) var depthTex: texture_2d<f32>;
@group(0) @binding(5) var normalTex: texture_2d<f32>;
@group(0) @binding(6) var<storage, read> vsmMaps: array<VsmMap>;
@group(0) @binding(7) var<storage, read_write> requests: array<atomic<u32>>;
@group(0) @binding(8) var<uniform> vsmTrace: MlVsmParams;

${FOOTPRINT_WGSL}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let sw = params.sampleWidth;
  let sh = params.sampleHeight;
  let cell = mlTiled(i, sw);
  if (cell.x >= sw || cell.y >= sh) {
    return;
  }
  let px = vec2u(mlSampleOrigin(cell.x, cell.y, params.frame, params.sampleStride));
  let d = textureLoad(depthTex, vec2i(px) + params.origin, 0).r;
  if (mlIsSky(d, params.far)) {
    return;
  }
  // The trace's ray origin (\`trace.ts\`): the surface moved off along its normal by 1.5 pixel footprints.
  let position = mlPixelPosition(vec2f(px), params.jitter, d, params.size, params.projectX, params.projectY);
  let nv = textureLoad(normalTex, vec2i(px) + params.origin, 0).xyz;
  let normal = nv / max(length(nv), 1e-6);
  let footprint = d * 2.0 * abs(params.projectY) / params.size.y;
  let origin = (params.inverseView * vec4f(position + normal * (1.5 * footprint), 1.0)).xyz;
  let n = min(params.samples, ${MAX_SAMPLES}u);
  for (var k = 0u; k < n; k = k + 1u) {
    let s = samples[mlSampleIndex(cell.x, cell.y, k, sw, sh)];
    if (s.light == ML_NONE) {
      continue;
    }
    let row = lights[s.light & ML_SAMPLE_INDEX_MASK];
    if ((row.flags & ML_LIGHT_FLAG_CASTS_SHADOWS) == 0u || row.virtualMap == ML_NONE) {
      continue;
    }
    let m = u32(vsmLocalMap(i32(row.virtualMap), mlVsmKind(row.kind), origin - row.position));
    let clip = vsmMaps[m].toLight * vec4f(origin, 1.0);
    if (!mlVsmInMap(clip)) {
      continue;
    }
    let mip = vsmLocalMip(mlVsmFootprint(origin), clip.w, vsmMaps[m].texel, vsmTrace.localBias);
    let pages = vsmMipPages(mip);
    let ndc = clip.xy / clip.w;
    let e = vsmMaps[m].table + u32(vsmLocalEntry(mip, vsmNdcPage(ndc.x, pages), vsmNdcPage(ndc.y, pages)));
    atomicOr(&requests[e >> 5u], 1u << (e & 31u));
    atomicAdd(&counters.pagesRequested, 1u);
  }
}
`,
};

/**
 * The core's resources a view's virtual-map work binds, and the frame's settings (`ManyLightsVirtualMaps` without its
 * `drawPages`): the source's and the request kernel's inputs.
 */
export interface VsmSourceResources {
  readonly maps: GpuBuffer;
  readonly pageTable: GpuBuffer;
  readonly lists: GpuBuffer;
  readonly items: GpuBuffer;
  readonly requests: GpuBuffer;
  readonly staticPool: unknown;
  readonly compositePool: unknown;
  readonly staticColumns: number;
  readonly compositeColumns: number;
  readonly localBias: number;
  readonly version: number;
}

/** What the request kernel reads besides the core's. */
export interface VsmRequestInputs {
  params: GpuBuffer;
  lights: GpuBuffer;
  samples: GpuBuffer;
  counters: GpuBuffer;
  depth: unknown;
  normals: unknown;
  version: number;
}

/**
 * One view's virtual-map work: its parameter block (`MlVsmParams`, written each frame from the core's resources) and
 * the request dispatch. The trace binds `params` (`VIRTUAL_MAP_SOURCE`'s last binding).
 */
export class VsmRequests {
  /** `MlVsmParams`: bound by the request kernel and the trace's virtual-map source. */
  readonly params: GpuBuffer;
  private readonly kernel: GpuKernel;
  private readonly words = new Uint32Array(VSM_TRACE_PARAMS.WORDS);
  private readonly floats = new Float32Array(this.words.buffer);
  private readonly dispatches = [{ entry: "main", items: 0 }];
  private group: unknown = null;
  private boundInputs = -1;
  private boundMaps = -1;
  private inputs: VsmRequestInputs | null = null;
  private maps: VsmSourceResources | null = null;
  private readonly resources = (): { binding: number; buffer?: GpuBuffer; view?: unknown }[] => {
    const i = this.inputs!, m = this.maps!;
    return [
      { binding: 0, buffer: i.params },
      { binding: 1, buffer: i.lights },
      { binding: 2, buffer: i.samples },
      { binding: 3, buffer: i.counters },
      { binding: 4, view: i.depth },
      { binding: 5, view: i.normals },
      { binding: 6, buffer: m.maps },
      { binding: 7, buffer: m.requests },
      { binding: 8, buffer: this.params },
    ];
  };

  constructor(device: GpuDevice) {
    this.kernel = new GpuKernel(device, VSM_REQUEST_KERNEL);
    this.params = device.createBuffer({ size: VSM_TRACE_PARAMS.WORDS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST, label: "many lights vsm params" });
  }

  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /** The frame's parameter words from `maps` (`commands.write` them before the encoder runs). */
  paramWords(maps: VsmSourceResources): Uint32Array {
    const w = this.words;
    w[VSM_TRACE_PARAMS.STATIC_COLUMNS] = Math.max(1, maps.staticColumns);
    w[VSM_TRACE_PARAMS.COMPOSITE_COLUMNS] = Math.max(1, maps.compositeColumns);
    this.floats[VSM_TRACE_PARAMS.LOCAL_BIAS] = maps.localBias;
    w[VSM_TRACE_PARAMS.STEPS] = VSM_TRACE_STEPS;
    return w;
  }

  /** Records the request dispatch over the `sampleWidth × sampleHeight` sample pixels. */
  encode(encoder: GpuEncoder, inputs: VsmRequestInputs, maps: VsmSourceResources, sampleWidth: number, sampleHeight: number): void {
    if (inputs.version !== this.boundInputs || maps.version !== this.boundMaps || maps !== this.maps || this.group === null) {
      this.boundInputs = inputs.version;
      this.boundMaps = maps.version;
      this.inputs = inputs;
      this.maps = maps;
      this.kernel.invalidate();
      this.group = this.kernel.group("requests", this.resources);
    }
    this.dispatches[0]!.items = tiledItems(sampleWidth, sampleHeight);
    this.kernel.encode(encoder, this.group, this.dispatches);
  }

  dispose(): void {
    this.kernel.dispose();
    this.params.destroy();
  }
}
