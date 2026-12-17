/**
 * Crowd culling and binning (ADR 0786 §4.5 step 2; wave 2, T18): per agent a frustum, distance and depth-pyramid test,
 * then its bin (archetype, LOD slot, material variant: `rules.ts`), counted; one workgroup's prefix sum turns the counts
 * into each bin's first slot and its `drawIndexedIndirect` instance count and first instance (`indirect-first-instance`,
 * as 0781); a scatter writes each drawn agent's index into its bin's run of the visible list. Every agent's
 * `CrowdAgentView` (render-space position and radius; 0 for one not in the world) is written for other passes (§4.6).
 *
 * Kernels (raw WebGPU, `gpuKernels/webgpu.ts`):
 * - `CROWD_CULL_KERNEL`: `clear` (bins' counts to 0), `main` (the test, the agent's bin into `agentBin`, counted), and
 *   `scatter`, at `WORKGROUP` invocations.
 * - `CROWD_PREFIX_KERNEL`: the prefix sum in one workgroup of `PREFIX_WORKGROUP` (a Hillis–Steele scan over chunks of
 *   bins, as 0781's `BIN_PREFIX_KERNEL`); it zeroes each bin's count again, which the scatter uses as its cursor, so
 *   after the scatter the counts are the bins' agents again.
 * The decisions are `CROWD_RULES` (KSL, tested as JavaScript); this module holds the plumbing.
 *
 * As built (T18): the count, prefix and scatter are crowd-local until 0781's binning kernels move into `gpuKernels/`
 * (the binning move, deferred); occlusion is one phase, against last frame's pyramid through last frame's view, with
 * the agent's box at this frame's position (an agent moves centimetres a frame; 0781's late phase is not repeated).
 * Indexed draws' `indexCount`, `firstIndex` and `baseVertex` are the host's (the mesh of the bin), written once.
 *
 * Renderer-neutral, no Babylon. Internal: not public API.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { GpuKernel, type GpuBuffer, type GpuDevice, type GpuDispatch, type GpuKernelSpec, type GpuResource } from "../gpuKernels/webgpu";
import { wgslStruct, type GpuRecord } from "../gpuKernels/wgslRecords";
import { levelStart, PYRAMID_HEIGHT, PYRAMID_LEVELS, PYRAMID_WIDTH } from "../visibility/pyramid";
import { crowdWgsl } from "./layout";
import { CROWD_NO_BIN, CROWD_RULES } from "./rules";

/** Invocations a workgroup, but the prefix sum's. */
export const WORKGROUP = 64;
/** The prefix sum's one workgroup. */
export const PREFIX_WORKGROUP = 256;
/** Frustum planes the parameters hold. */
export const CROWD_PLANES = 6;

/** `CULL_PARAMS.FLAGS` bits. */
export const CULL_FLAGS = {
  /** Test agents against the depth pyramid (the view has one from last frame). */
  OCCLUSION: 1,
} as const;

/**
 * The culling parameters (a uniform), render space:
 * - `clip`: the view's view-projection; `pyramidClip`: the one last frame's pyramid was drawn with.
 * - `planes`: `CROWD_PLANES` frustum planes (`ax + by + cz + d >= 0` inside); unused ones `(0, 0, 0, 1)`.
 * - `eye`: the camera (xyz) and the near distance (w).
 * - `agents`, `bins`: counts; `variants`: material variants a bin map row has; `flags`: `CULL_FLAGS`.
 * - `lod1`: tier 1's LOD1 distance (15 m); `maxDistance`: the draw distance (0: none).
 * - `radius`, `height`: an agent's bounds around its feet (a capsule's radius and height).
 */
export const CULL_PARAMS: GpuRecord = {
  name: "CrowdCullParams",
  words: 68,
  fields: [
    { name: "clip", word: 0, type: "mat4x4f" },
    { name: "pyramidClip", word: 16, type: "mat4x4f" },
    { name: "planes", word: 32, type: `array<vec4f, ${CROWD_PLANES}>` },
    { name: "eye", word: 56, type: "vec4f" },
    { name: "agents", word: 60, type: "u32" },
    { name: "bins", word: 61, type: "u32" },
    { name: "variants", word: 62, type: "u32" },
    { name: "flags", word: 63, type: "u32" },
    { name: "lod1", word: 64, type: "f32" },
    { name: "maxDistance", word: 65, type: "f32" },
    { name: "radius", word: 66, type: "f32" },
    { name: "height", word: 67, type: "f32" },
  ],
};
export const CULL_PARAM_WORDS = { WORDS: 68, CLIP: 0, PYRAMID_CLIP: 16, PLANES: 32, EYE: 56, AGENTS: 60, BINS: 61, VARIANTS: 62, FLAGS: 63, LOD1: 64, MAX_DISTANCE: 65, RADIUS: 66, HEIGHT: 67 } as const;

const PRELUDE = `
const WORKGROUP: u32 = ${WORKGROUP}u;
const CROWD_NO_BIN: u32 = 0x${CROWD_NO_BIN.toString(16)}u;
const CROWD_PLANES: u32 = ${CROWD_PLANES}u;
const CULL_OCCLUSION: u32 = ${CULL_FLAGS.OCCLUSION}u;

fn itemOf(id: vec3u, grid: vec3u) -> u32 {
  return id.x + id.y * grid.x * WORKGROUP;
}
`;

const BINDINGS = `
@group(0) @binding(0) var<uniform> params: CrowdCullParams;
@group(0) @binding(1) var<storage, read> agents: array<CrowdAgent>;
@group(0) @binding(2) var<storage, read> binMap: array<u32>;
@group(0) @binding(3) var<storage, read_write> bins: array<CrowdBinAtomic>;
@group(0) @binding(4) var<storage, read_write> args: array<CrowdDrawArgsAtomic>;
@group(0) @binding(5) var<storage, read_write> visible: array<u32>;
@group(0) @binding(6) var<storage, read_write> views: array<CrowdAgentView>;
@group(0) @binding(7) var<storage, read_write> agentBin: array<u32>;
@group(0) @binding(8) var<storage, read> pyramid: array<f32>;
`;

const CULL_BODY = `
const PYRAMID_START = array<u32, ${PYRAMID_LEVELS}>(${Array.from({ length: PYRAMID_LEVELS }, (_, l) => `${levelStart(l)}u`).join(", ")});

/** The box [lo, hi] is behind last frame's depth everywhere it covers (0781's \`occluded\`, one phase). */
fn occluded(lo: vec3f, hi: vec3f) -> bool {
  let clip = params.pyramidClip;
  let near = params.eye.w;
  var least = vec2f(2.0);
  var most = vec2f(-2.0);
  var nearest = 1e30;
  for (var c = 0u; c < 8u; c++) {
    let corner = select(lo, hi, vec3<bool>((c & 1u) != 0u, (c & 2u) != 0u, (c & 4u) != 0u));
    let p = clip * vec4f(corner, 1.0);
    if (p.w <= near) { return false; }
    let at = p.xy / p.w;
    least = min(least, at);
    most = max(most, at);
    nearest = min(nearest, p.w);
  }
  if (any(least < vec2f(-1.0)) || any(most > vec2f(1.0))) { return false; }
  let size = vec2f(${PYRAMID_WIDTH}.0, ${PYRAMID_HEIGHT}.0);
  let start = (least * 0.5 + 0.5) * size;
  let end = (most * 0.5 + 0.5) * size;
  let level = u32(crowdPyramidLevel(max(end.x - start.x, end.y - start.y)));
  let last = max(vec2u(${PYRAMID_WIDTH}u, ${PYRAMID_HEIGHT}u) >> vec2u(level), vec2u(1u)) - 1u;
  let p0 = min(vec2u(start) >> vec2u(level), last);
  let p1 = min(vec2u(end) >> vec2u(level), last);
  let row = last.x + 1u;
  let first = PYRAMID_START[level];
  var far = 0.0;
  for (var y = p0.y; y <= p1.y; y++) {
    for (var x = p0.x; x <= p1.x; x++) { far = max(far, pyramid[first + y * row + x]); }
  }
  return crowdBehind(nearest, far);
}

/** Agent \`i\`'s bin this frame, or \`CROWD_NO_BIN\`. */
fn binOf(i: u32) -> u32 {
  let a = agents[i];
  if ((crowdFlags(a) & CROWD_FLAG_HIDDEN) != 0u) { return CROWD_NO_BIN; }
  let r = params.radius;
  let centre = a.position + vec3f(0.0, params.height * 0.5, 0.0);
  let bound = max(r, params.height * 0.5);
  for (var p = 0u; p < CROWD_PLANES; p++) {
    if (crowdOutside(params.planes[p], centre, bound)) { return CROWD_NO_BIN; }
  }
  if (crowdTooFar(centre, params.eye.xyz, params.maxDistance)) { return CROWD_NO_BIN; }
  let slot = crowdLodSlot(crowdTier(a), distance(centre, params.eye.xyz), params.lod1);
  if (slot < 0) { return CROWD_NO_BIN; }
  if ((params.flags & CULL_OCCLUSION) != 0u && occluded(a.position - vec3f(r, 0.0, r), a.position + vec3f(r, params.height, r))) { return CROWD_NO_BIN; }
  let entry = crowdBinEntry(crowdArchetype(a), slot, crowdVariant(a), params.variants);
  if (entry >= arrayLength(&binMap)) { return CROWD_NO_BIN; }
  let bin = binMap[entry];
  return select(CROWD_NO_BIN, bin, bin < params.bins);
}

@compute @workgroup_size(${WORKGROUP})
fn clear(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let b = itemOf(id, grid);
  if (b >= params.bins) { return; }
  atomicStore(&bins[b].count, 0u);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= params.agents) { return; }
  let bin = binOf(i);
  agentBin[i] = bin;
  let hidden = (crowdFlags(agents[i]) & CROWD_FLAG_HIDDEN) != 0u;
  views[i] = CrowdAgentView(agents[i].position, select(params.radius, 0.0, hidden));
  if (bin != CROWD_NO_BIN) { atomicAdd(&bins[bin].count, 1u); }
}

@compute @workgroup_size(${WORKGROUP})
fn scatter(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= params.agents) { return; }
  let bin = agentBin[i];
  if (bin == CROWD_NO_BIN) { return; }
  visible[bins[bin].first + atomicAdd(&bins[bin].count, 1u)] = i;
}
`;

const PREFIX_BINDINGS = `
@group(0) @binding(0) var<uniform> params: CrowdCullParams;
@group(0) @binding(1) var<storage, read_write> bins: array<CrowdBinAtomic>;
@group(0) @binding(2) var<storage, read_write> args: array<CrowdDrawArgsAtomic>;
`;

const PREFIX_BODY = `
const LANES: u32 = ${PREFIX_WORKGROUP}u;
var<workgroup> sums: array<u32, ${PREFIX_WORKGROUP}>;

@compute @workgroup_size(${PREFIX_WORKGROUP})
fn main(@builtin(local_invocation_index) t: u32) {
  let n = params.bins;
  let chunk = (n + LANES - 1u) / LANES;
  let lo = min(t * chunk, n);
  let hi = min(lo + chunk, n);
  var total = 0u;
  for (var b = lo; b < hi; b++) { total += atomicLoad(&bins[b].count); }
  sums[t] = total;
  workgroupBarrier();
  for (var d = 1u; d < LANES; d <<= 1u) {
    var add = 0u;
    if (t >= d) { add = sums[t - d]; }
    workgroupBarrier();
    sums[t] += add;
    workgroupBarrier();
  }
  var start = sums[t] - total;
  for (var b = lo; b < hi; b++) {
    let count = atomicLoad(&bins[b].count);
    bins[b].first = start;
    atomicStore(&bins[b].count, 0u);
    let a = bins[b].args;
    atomicStore(&args[a].instanceCount, count);
    args[a].firstInstance = start;
    start += count;
  }
}
`;

const head = (): string => [crowdWgsl(), wgslStruct(CULL_PARAMS, { space: "uniform" }), CROWD_RULES.text("wgsl"), PRELUDE].join("\n\n");

/** Culling (`main`), `clear` and `scatter`. */
export const CROWD_CULL_KERNEL: GpuKernelSpec = {
  label: "mycoCrowdCull",
  code: [head(), BINDINGS, CULL_BODY].join("\n\n"),
  entryPoints: ["main", "clear", "scatter"],
  bindings: [
    { binding: 0, kind: "uniform" },
    { binding: 1, kind: "read" },
    { binding: 2, kind: "read" },
    { binding: 3, kind: "storage" },
    { binding: 4, kind: "storage" },
    { binding: 5, kind: "storage" },
    { binding: 6, kind: "storage" },
    { binding: 7, kind: "storage" },
    { binding: 8, kind: "read" },
  ],
  workgroup: WORKGROUP,
};

/** The prefix sum over the bins. */
export const CROWD_PREFIX_KERNEL: GpuKernelSpec = {
  label: "mycoCrowdBinPrefix",
  code: [head(), PREFIX_BINDINGS, PREFIX_BODY].join("\n\n"),
  entryPoints: ["main"],
  bindings: [
    { binding: 0, kind: "uniform" },
    { binding: 1, kind: "storage" },
    { binding: 2, kind: "storage" },
  ],
  workgroup: PREFIX_WORKGROUP,
};

/** The buffers culling binds (the host's: it sizes them for its agents and bins). */
export interface CrowdCullingBuffers {
  /** `CULL_PARAMS` (uniform, at least `CULL_PARAMS.words × 4` bytes). */
  readonly params: GpuBuffer;
  /** `AGENT` rows. */
  readonly agents: GpuBuffer;
  /** u32 per (archetype, LOD slot, variant) (`crowdBinEntry`): a bin, or `CROWD_NO_BIN`. */
  readonly binMap: GpuBuffer;
  /** `BIN` records (their archetype, tier, LOD, material, winding and `args` written by the host). */
  readonly bins: GpuBuffer;
  /** `DRAW_ARGS` records (`indexCount`, `firstIndex`, `baseVertex` written by the host). */
  readonly args: GpuBuffer;
  /** u32 per agent: the visible list, bin by bin. */
  readonly visible: GpuBuffer;
  /** `AGENT_VIEW` per agent. */
  readonly views: GpuBuffer;
  /** u32 per agent: its bin this frame (the palette pass skips agents with none). */
  readonly agentBin: GpuBuffer;
  /** Last frame's depth pyramid (`visibility/pyramid.ts`; any buffer when occlusion is off). */
  readonly pyramid: GpuBuffer;
}

/** A view for `CrowdCulling.prepare`, render space. */
export interface CrowdCullView {
  /** View-projection, column-major (16). */
  readonly clip: ArrayLike<number>;
  /** Last frame's view-projection the pyramid was drawn with (16), or null: no occlusion test. */
  readonly pyramidClip: ArrayLike<number> | null;
  /** Up to `CROWD_PLANES` planes, 4 numbers each. */
  readonly planes: ArrayLike<number>;
  readonly eye: readonly [number, number, number];
  readonly near: number;
}

/** What `CrowdCulling.prepare` takes besides the view. */
export interface CrowdCullCounts {
  readonly agents: number;
  readonly bins: number;
  readonly variants: number;
  readonly lod1: number;
  readonly maxDistance: number;
  readonly radius: number;
  readonly height: number;
}

/** The culling host: writes the parameters and records the four steps. Allocates nothing a frame. */
export class CrowdCulling {
  private readonly cull: GpuKernel;
  private readonly prefix: GpuKernel;
  private readonly cullGroup: unknown;
  private readonly prefixGroup: unknown;
  private readonly bytes = new ArrayBuffer(CULL_PARAMS.words * 4);
  private readonly f32 = new Float32Array(this.bytes);
  private readonly u32 = new Uint32Array(this.bytes);
  private readonly before: GpuDispatch[] = [
    { entry: "clear", items: 0 },
    { entry: "main", items: 0 },
  ];
  private readonly sum: GpuDispatch[] = [{ entry: "main", items: PREFIX_WORKGROUP }];
  private readonly after: GpuDispatch[] = [{ entry: "scatter", items: 0 }];

  constructor(
    private readonly device: GpuDevice,
    private readonly buffers: CrowdCullingBuffers,
  ) {
    this.cull = new GpuKernel(device, CROWD_CULL_KERNEL);
    this.prefix = new GpuKernel(device, CROWD_PREFIX_KERNEL);
    const b = buffers;
    const all: GpuResource[] = [b.params, b.agents, b.binMap, b.bins, b.args, b.visible, b.views, b.agentBin, b.pyramid].map((buffer, binding) => ({ binding, buffer }));
    this.cullGroup = this.cull.group("crowd", () => all);
    this.prefixGroup = this.prefix.group("crowd", () => [
      { binding: 0, buffer: b.params },
      { binding: 1, buffer: b.bins },
      { binding: 2, buffer: b.args },
    ]);
  }

  /** Shader compile errors of both kernels. */
  get ready(): Promise<string[]> {
    return Promise.all([this.cull.ready, this.prefix.ready]).then(([a, b]) => [...a, ...b]);
  }

  /** Writes this frame's parameters (`queue.writeBuffer`: before the work recorded for this frame's submit). */
  prepare(view: CrowdCullView, counts: CrowdCullCounts): void {
    const f = this.f32, u = this.u32, W = CULL_PARAM_WORDS;
    for (let i = 0; i < 16; i++) f[W.CLIP + i] = view.clip[i]!;
    for (let i = 0; i < 16; i++) f[W.PYRAMID_CLIP + i] = view.pyramidClip ? view.pyramidClip[i]! : 0;
    const given = Math.min(view.planes.length, CROWD_PLANES * 4);
    for (let i = 0; i < CROWD_PLANES * 4; i++) f[W.PLANES + i] = i < given ? view.planes[i]! : i % 4 === 3 ? 1 : 0;
    f[W.EYE] = view.eye[0];
    f[W.EYE + 1] = view.eye[1];
    f[W.EYE + 2] = view.eye[2];
    f[W.EYE + 3] = view.near;
    u[W.AGENTS] = counts.agents;
    u[W.BINS] = counts.bins;
    u[W.VARIANTS] = counts.variants;
    u[W.FLAGS] = view.pyramidClip ? CULL_FLAGS.OCCLUSION : 0;
    f[W.LOD1] = counts.lod1;
    f[W.MAX_DISTANCE] = counts.maxDistance;
    f[W.RADIUS] = counts.radius;
    f[W.HEIGHT] = counts.height;
    this.device.queue.writeBuffer(this.buffers.params, 0, this.bytes);
    this.before[0]!.items = counts.bins;
    this.before[1]!.items = counts.agents;
    this.after[0]!.items = counts.agents;
  }

  /** Records clear and count, the prefix sum, then the scatter (three compute passes, in order). */
  encode(encoder: Pick<GpuEncoder, "beginComputePass">): void {
    this.cull.encode(encoder, this.cullGroup, this.before);
    this.prefix.encode(encoder, this.prefixGroup, this.sum);
    this.cull.encode(encoder, this.cullGroup, this.after);
  }

  dispose(): void {
    this.cull.dispose();
    this.prefix.dispose();
  }
}
