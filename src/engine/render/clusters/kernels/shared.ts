/**
 * What every cluster culling kernel shares (ADR 0781 §4): the per-dispatch parameters, the work queues' places, the
 * bindings by name, and the WGSL tests (box against planes and size, the error in pixels, the pyramid). Each kernel is a
 * module of its own (`instances.ts`, `bvh.ts`, `clusters.ts`, `binning.ts`, `queues.ts`) that starts with
 * `clusterWgsl()` and indexes records by `layout.ts`'s word constants and structs. Internal: not public API.
 *
 * **Bindings.** Group 0 holds `params` (a uniform with a dynamic offset: one 256-byte slot per view and step, written
 * once) at binding 0, then the kernel's buffers in the order it lists them. Group 1 binding 0 holds the view's pyramid,
 * for the kernels that test occlusion, so one pyramid's bind group serves all of them. No kernel has more than 8 storage
 * buffers (WebGPU's guaranteed `maxStorageBuffersPerShaderStage`). Read-write bindings use the records' `…Atomic` forms.
 *
 * References: Bevy `crates/bevy_pbr/src/meshlet/cull_shared.wesl` (MIT/Apache-2.0, `79896718`): the error test
 * `:13-38` (here in internal-resolution pixels, `layout.ts`'s `VIEW`), the frustum test `:46-66` (here against the
 * view's planes, as `visibility/gpuCulling.ts`), the HZB test `:146-170` (here `gpuCulling.ts`'s `behind`, reading
 * `PYRAMID_KERNEL`'s layout of linear depth); meshoptimizer `demo/clusterlod.h:102-116` (the error projection).
 */
import { RECORDS, clusterWgsl } from "../layout";
import { levelStart, PYRAMID_HEIGHT, PYRAMID_LEVELS, PYRAMID_WIDTH } from "../../visibility/pyramid";

/** Invocations a workgroup, in every kernel but the prefix sum. */
export const WORKGROUP = 64;
/** Invocations of the prefix sum's single workgroup. */
export const PREFIX_WORKGROUP = 256;
/** Lanes a BVH node takes: one a slot (Bevy `cull_bvh.wesl:102`, 8 threads a node). */
export const NODE_LANES = 8;

/**
 * A view's queues (`QUEUE` headers, `QUEUES.PER_VIEW` a view, view `v`'s from header `v × PER_VIEW`, as `tables.ts`'s
 * `QUEUES_PER_VIEW`):
 * - `NODES_A`, `NODES_B`: the BVH queues, swapping each level; `CLUSTERS`: the clusters waiting to be tested.
 * - `LATE_INSTANCES`, `LATE_NODES`, `LATE_CLUSTERS`: what the early phase found behind last frame's depth and only that,
 *   tested again by the late phase against the pyramid rebuilt from the early draws (ADR 0781 §4, two-phase occlusion).
 *   The late phase's BVH starts from `LATE_NODES` (late instances push their roots there) and swaps A and B after; its
 *   leaves and its clusters use `LATE_CLUSTERS`.
 * - `VISIBLE`: the early phase's visible clusters before binning; `LATE_VISIBLE`: the late phase's, right after them in
 *   the same region (its first slot and room are set when the late phase starts); the merge makes `VISIBLE` cover both.
 *
 * Items of the first `ITEM_QUEUES` are in the items buffer, `queueItems` each; the visible lists' in the candidates
 * buffer, `visibleClusters` a view.
 */
export const QUEUES = { NODES_A: 0, NODES_B: 1, CLUSTERS: 2, LATE_INSTANCES: 3, LATE_NODES: 4, LATE_CLUSTERS: 5, VISIBLE: 6, LATE_VISIBLE: 7, PER_VIEW: 8, ITEM_QUEUES: 6 } as const;

/** The phase a dispatch runs in (`PARAMS.PHASE`): the early phase, the late phase, or the merge of both into one list. */
export const PHASES = { EARLY: 0, LATE: 1, MERGE: 2 } as const;

/**
 * The parameters of a dispatch (a `ClusterParams` uniform, `WORDS` words, one slot of `SLOT_BYTES` a view and step):
 * - `VIEW`: the view's row; `FIRST_QUEUE`: its first queue header; `FIRST_BIN`: its first bin and argument record.
 * - `READ`, `WRITE`: the queues (of `QUEUES`) the step drains and fills (`NONE`: none); `LANES`: invocations an item.
 * - `BINS`: bins a view; `PHASE`: `PHASES`.
 * - `MARKS`: the streaming marks' first word in the counters buffer (`layout.ts`'s `MARKS`), after every view's counters.
 */
export const PARAMS = { WORDS: 9, SLOT_BYTES: 256, VIEW: 0, FIRST_QUEUE: 1, READ: 2, WRITE: 3, LANES: 4, BINS: 5, FIRST_BIN: 6, PHASE: 7, MARKS: 8 } as const;
/**
 * The slots a view has, by step.
 * - Early phase: `NODES_A` (clear, instances, and the BVH levels that read queue A), `NODES_B` (levels that read B),
 *   `CLUSTERS` (the cluster pass), `VISIBLE` (binning).
 * - Late phase: `LATE_INSTANCES` (clear, the late instances), `LATE_FIRST` (its first BVH level, reading `LATE_NODES`),
 *   `LATE_NODES_A`, `LATE_NODES_B` (the levels after), `LATE_CLUSTERS` (the cluster pass), `LATE_VISIBLE` (binning).
 * - `MERGE`: the merge's clear and binning.
 */
export const SLOTS = { NODES_A: 0, NODES_B: 1, CLUSTERS: 2, VISIBLE: 3, LATE_INSTANCES: 4, LATE_FIRST: 5, LATE_NODES_A: 6, LATE_NODES_B: 7, LATE_CLUSTERS: 8, LATE_VISIBLE: 9, MERGE: 10, PER_VIEW: 11 } as const;

/** What a binding holds: the uniform parameters, a read-only or a read-write storage buffer. */
export type ClusterBindingKind = "uniform" | "read" | "storage";

/**
 * The buffers kernels bind, by name: the tables' (`ClusterTableBuffers`), the scene's own (per view: queues and their
 * dispatch arguments, items, candidates, the visible list, bins, arguments, counters; `params`), and the view's pyramid.
 */
export type ClusterResource =
  | "params"
  | "views"
  | "instances"
  | "meshes"
  | "nodes"
  | "groups"
  | "clusters"
  | "binMap"
  | "queues"
  | "dispatch"
  | "items"
  | "candidates"
  | "visible"
  | "bins"
  | "args"
  | "counters"
  | "pyramid";

/** Each resource's record (`layout.ts`'s struct name; `f32` for the pyramid). */
const RECORD_OF: Record<ClusterResource, string> = {
  params: "ClusterParams",
  views: "ClusterView",
  instances: "ClusterInstance",
  meshes: "ClusterMeshRecord",
  nodes: "ClusterNodeSlot",
  groups: "ClusterGroup",
  clusters: "Cluster",
  binMap: "ClusterBinMap",
  queues: "ClusterQueue",
  dispatch: "ClusterQueue",
  items: "ClusterWorkItem",
  candidates: "ClusterVisible",
  visible: "ClusterVisible",
  bins: "ClusterBin",
  args: "ClusterDrawArgs",
  counters: "ClusterCounters",
  pyramid: "f32",
};

/** One binding of a kernel: its group and number, what it holds and how. */
export interface ClusterBinding {
  readonly name: ClusterResource;
  readonly group: 0 | 1;
  readonly binding: number;
  readonly kind: ClusterBindingKind;
}

/** A culling kernel: one WGSL module with one entry point (`main`) over its own bindings. */
export interface ClusterKernelSpec {
  readonly label: string;
  readonly code: string;
  readonly workgroup: number;
  readonly bindings: readonly ClusterBinding[];
}

const hasAtomics = new Set(RECORDS.filter((r) => r.fields.some((f) => f.atomic)).map((r) => r.name));

function declaration(b: ClusterBinding): string {
  const at = `@group(${b.group}) @binding(${b.binding})`;
  if (b.kind === "uniform") return `${at} var<uniform> ${b.name}: ${RECORD_OF[b.name]};`;
  // The counters buffer is raw words: each view's \`ClusterCounters\` record (\`counterWord\`), then the streaming marks.
  if (b.name === "counters") return `${at} var<storage, ${b.kind === "read" ? "read" : "read_write"}> counters: array<${b.kind === "read" ? "u32" : "atomic<u32>"}>;`;
  const record = RECORD_OF[b.name];
  const element = b.kind === "storage" && hasAtomics.has(record) ? `${record}Atomic` : record;
  return `${at} var<storage, ${b.kind === "read" ? "read" : "read_write"}> ${b.name}: array<${element}>;`;
}

const PRELUDE = `
struct ClusterParams {
  view: u32,
  firstQueue: u32,
  read: u32,
  write: u32,
  lanes: u32,
  bins: u32,
  firstBin: u32,
  phase: u32,
  marks: u32,
}

const WORKGROUP: u32 = ${WORKGROUP}u;
const QUEUE_NODES_A: u32 = ${QUEUES.NODES_A}u;
const QUEUE_NODES_B: u32 = ${QUEUES.NODES_B}u;
const QUEUE_CLUSTERS: u32 = ${QUEUES.CLUSTERS}u;
const QUEUE_LATE_INSTANCES: u32 = ${QUEUES.LATE_INSTANCES}u;
const QUEUE_LATE_NODES: u32 = ${QUEUES.LATE_NODES}u;
const QUEUE_LATE_CLUSTERS: u32 = ${QUEUES.LATE_CLUSTERS}u;
const QUEUE_VISIBLE: u32 = ${QUEUES.VISIBLE}u;
const QUEUE_LATE_VISIBLE: u32 = ${QUEUES.LATE_VISIBLE}u;
const QUEUES_PER_VIEW: u32 = ${QUEUES.PER_VIEW}u;
const PHASE_EARLY: u32 = ${PHASES.EARLY}u;
const PHASE_LATE: u32 = ${PHASES.LATE}u;
const PHASE_MERGE: u32 = ${PHASES.MERGE}u;

/** The item an invocation takes in a dispatch of (x, y) workgroups (\`gpuKernels/layout.ts\`'s \`dispatchGroups\`). */
fn itemOf(id: vec3u, grid: vec3u) -> u32 {
  return id.x + id.y * grid.x * WORKGROUP;
}

/** The word of view \`v\`'s counter \`field\` (a \`CLUSTER_COUNTERS_…\` constant) in the raw counters buffer. */
fn counterWord(v: u32, field: u32) -> u32 {
  return v * CLUSTER_COUNTERS_WORDS + field;
}

/** This dispatch is of the late phase: it tests what the early one deferred, against this frame's depth. */
fn isLate() -> bool {
  return params.phase == PHASE_LATE;
}
`;

/**
 * A kernel: `clusterWgsl()`, the shared prelude, its bindings (`params` at group 0 binding 0, then `group0` in order;
 * the pyramid at group 1 binding 0 when `pyramid`), the helpers it uses, then `body`.
 */
export function clusterKernel(label: string, group0: readonly (readonly [ClusterResource, "read" | "storage"])[], pyramid: boolean, helpers: readonly string[], body: string, workgroup = WORKGROUP): ClusterKernelSpec {
  const bindings: ClusterBinding[] = [{ name: "params", group: 0, binding: 0, kind: "uniform" }, ...group0.map(([name, kind], i): ClusterBinding => ({ name, group: 0, binding: i + 1, kind }))];
  if (pyramid) bindings.push({ name: "pyramid", group: 1, binding: 0, kind: "read" });
  const code = [clusterWgsl(), PRELUDE, ...bindings.map(declaration), ...helpers, body].join("\n\n");
  return { label, code, workgroup, bindings };
}

/** A world box from a model box through `m` (centre and extent through the matrix, Arvo 1990). Needs nothing bound. */
export const BOX_WGSL = `
struct Box { lo: vec3f, hi: vec3f }

fn toWorld(m: mat4x4f, lo: vec3f, hi: vec3f) -> Box {
  let centre = (m * vec4f((lo + hi) * 0.5, 1.0)).xyz;
  let e = (hi - lo) * 0.5;
  let extent = abs(m[0].xyz) * e.x + abs(m[1].xyz) * e.y + abs(m[2].xyz) * e.z;
  return Box(centre - extent, centre + extent);
}
`;

/** `b` reaches inside every plane of view `v` (`gpuCulling.ts`'s \`reaches\`; Bevy \`cull_shared.wesl:46-66\`). Needs `views`. */
export const PLANES_WGSL = `
fn inPlanes(v: u32, b: Box) -> bool {
  let count = min(views[v].planeCount, CLUSTER_MAX_PLANES);
  for (var p = 0u; p < count; p++) {
    let plane = views[v].planes[p];
    // The box's corner furthest along the plane's normal.
    if (dot(plane.xyz, select(b.lo, b.hi, plane.xyz >= vec3f(0.0))) + plane.w + 0.001 < 0.0) { return false; }
  }
  return true;
}

/** Its half-diagonal is at least \`MIN_SIZE\` times its centre's distance from the eye (ADR 0710). */
fn bigEnough(v: u32, b: Box) -> bool {
  let least = views[v].minSize;
  if (least <= 0.0) { return true; }
  let half = (b.hi - b.lo) * 0.5;
  let away = b.lo + half - views[v].eye.xyz;
  return dot(half, half) >= least * least * dot(away, away);
}
`;

/**
 * The error in pixels and the test against the view's threshold (\`layout.ts\`'s \`VIEW\`: \`error × s / max(distance −
 * radius × s, NEAR) × PIXEL_SCALE\`; orthographic \`error × s × PIXEL_SCALE\`). Bevy \`cull_shared.wesl:13-38\`;
 * meshoptimizer \`clusterlod.h:102-105\`. Needs `views` and `instances`.
 */
export const ERROR_WGSL = `
fn errorPixels(v: u32, instance: u32, sphere: vec4f, error: f32) -> f32 {
  let s = instances[instance].errorScale;
  let pixels = error * s * views[v].pixelScale;
  if ((views[v].flags & CLUSTER_VIEW_ORTHOGRAPHIC) != 0u) { return pixels; }
  let centre = (instances[instance].world * vec4f(sphere.xyz, 1.0)).xyz;
  return pixels / max(distance(views[v].eye.xyz, centre) - sphere.w * s, views[v].near);
}

/** Under the threshold: something coarser is good enough (a node, a group), or this is fine enough (a cluster). */
fn imperceptible(v: u32, instance: u32, sphere: vec4f, error: f32) -> bool {
  return errorPixels(v, instance, sphere, error) < views[v].pixelError;
}
`;

/**
 * The pyramid test (\`gpuCulling.ts\`'s \`behind\`, without the growth by camera movement: ADR 0781 §4): \`b\` projected
 * with the matrix the pyramid was drawn with is behind the farthest depth everywhere it covers. Reads
 * \`PYRAMID_KERNEL\`'s layout (linear depth, \`visibility/pyramid.ts\`). Needs `params`, `views`, `instances` and `pyramid`.
 *
 * Two phases (Karis, Stubbe, Wihlidal, "Nanite: A Deep Dive", SIGGRAPH 2021, two-pass occlusion culling; Bevy
 * `visibility_buffer_raster_node.rs:106-200`): the early phase tests against last frame's pyramid, through last frame's
 * view (\`PYRAMID_CLIP\`) and each instance's last-frame matrix, which is how that depth saw it; the late phase against the
 * pyramid rebuilt from this frame's early draws, through this frame's view (\`CLIP\`) and matrices.
 */
export const OCCLUSION_WGSL = `
const PYRAMID_START = array<u32, ${PYRAMID_LEVELS}>(${Array.from({ length: PYRAMID_LEVELS }, (_, l) => `${levelStart(l)}u`).join(", ")});

/** Whether view \`v\` tests occlusion for an instance with \`flags\`. */
fn testsOcclusion(v: u32, flags: u32) -> bool {
  return (views[v].flags & CLUSTER_VIEW_OCCLUSION) != 0u && (flags & CLUSTER_INSTANCE_OCCLUDABLE) != 0u;
}

/** The model-to-world matrix the pyramid's depth saw \`instance\` with: last frame's early, this frame's late. */
fn seenWorld(instance: u32) -> mat4x4f {
  if (isLate()) { return instances[instance].world; }
  return instances[instance].previous;
}

fn occluded(v: u32, b: Box) -> bool {
  var clip = views[v].pyramidClip;
  if (isLate()) { clip = views[v].clip; }
  let near = views[v].near;
  var least = vec2f(2.0);
  var most = vec2f(-2.0);
  var nearest = 1e30;
  for (var c = 0u; c < 8u; c++) {
    let corner = select(b.lo, b.hi, vec3<bool>((c & 1u) != 0u, (c & 2u) != 0u, (c & 4u) != 0u));
    let p = clip * vec4f(corner, 1.0);
    if (p.w <= near) { return false; }
    let at = p.xy / p.w;
    least = min(least, at);
    most = max(most, at);
    nearest = min(nearest, p.w);
  }
  if (any(least < vec2f(-1.0)) || any(most > vec2f(1.0))) { return false; }
  // Clip space onto the whole pyramid: its finest level spans the texels the view was drawn into (\`PYRAMID_KERNEL\`), the
  // upscaler's sub-rectangle at any scale (ADR 0780 §2.1).
  let size = vec2f(${PYRAMID_WIDTH}.0, ${PYRAMID_HEIGHT}.0);
  let start = (least * 0.5 + 0.5) * size;
  let end = (most * 0.5 + 0.5) * size;
  let across = max(end.x - start.x, end.y - start.y);
  // The level where it covers two texels a side at most.
  let level = min(u32(ceil(log2(max(across, 1.0)))), ${PYRAMID_LEVELS - 1}u);
  let last = max(vec2u(${PYRAMID_WIDTH}u, ${PYRAMID_HEIGHT}u) >> vec2u(level), vec2u(1u)) - 1u;
  let p0 = min(vec2u(start) >> vec2u(level), last);
  let p1 = min(vec2u(end) >> vec2u(level), last);
  let row = last.x + 1u;
  let first = PYRAMID_START[level];
  var far = 0.0;
  for (var y = p0.y; y <= p1.y; y++) {
    for (var x = p0.x; x <= p1.x; x++) { far = max(far, pyramid[first + y * row + x]); }
  }
  // The depth is half floats: about a thousandth.
  return nearest > far * 1.002 + 0.05;
}
`;

/**
 * Room for \`n\` items in queue header \`h\`: the first item's index in its buffer and how many fit. What doesn't fit is
 * counted in the header's \`dropped\` (the caller counts it in \`COUNTERS\` too) and never written. Needs `queues`.
 */
export const RESERVE_WGSL = `
fn reserve(h: u32, n: u32) -> vec2u {
  let at = atomicAdd(&queues[h].count, n);
  let room = queues[h].capacity;
  let fit = select(0u, min(n, room - at), at < room);
  if (fit < n) { atomicAdd(&queues[h].dropped, n - fit); }
  return vec2u(queues[h].first + at, fit);
}
`;
