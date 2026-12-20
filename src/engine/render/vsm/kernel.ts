/**
 * What every VSM kernel shares (ADR 0782 §2–§4): the bindings by name, the kernel spec, the WGSL helpers that touch
 * bindings (request bits, list reservations), and the pipelines made from specs. Each kernel module (`marking.ts`,
 * `manage.ts`, `invalidate.ts`, `cull.ts`) holds its own WGSL entry points, which call the KSL rules of `rules.ts` (the
 * tests run them as JavaScript), and gets `vsmWgsl()` and `VSM_RULES` (`rules.ts`, the page math and every rule) first. Internal: not public API.
 *
 * **Bindings.** Group 0 binding 0 is `params` (a uniform with a dynamic offset: one 512-byte slot a view, then the
 * frame's), then the kernel's buffers in the order it lists them; group 1 binding 0 is the view's depth texture, for the
 * marking only. No kernel binds more than 8 storage buffers (WebGPU's guaranteed `maxStorageBuffersPerShaderStage`).
 * Read-write bindings use the records' `…Atomic` forms.
 *
 * References: `render/clusters/kernels/shared.ts` (the same shape, ADR 0781).
 */
import type { GpuDevice } from "../gpuKernels/webgpu";
import { LOCAL_ENTRIES, PAGES, SUN_ENTRIES } from "./pageMath";
import { VSM_RULES } from "./rules";
import { PARAMS, RECORDS, vsmWgsl } from "./layout";

/** Invocations a workgroup, in every 1D kernel. */
export const WORKGROUP = 64;
/** Invocations of a single-workgroup prefix sum. */
export const PREFIX_WORKGROUP = 256;

/** The buffers kernels bind, by name (`VsmBuffers` and the core's own). */
export type VsmResource =
  | "params"
  | "pageTable"
  | "maps"
  | "lights"
  | "requests"
  | "physical"
  | "lists"
  | "dispatch"
  | "items"
  | "pages"
  | "buckets"
  | "casters"
  | "dirty"
  | "bins"
  | "flatPairs"
  | "pairs"
  | "drawArgs"
  | "quadArgs"
  | "counters"
  | "tileMasks"
  | "mapWork"
  | "moverIds";

/** Each resource's element: a record of `layout.ts`, or a plain `u32` (atomic where `atomic` and read-write). */
const ELEMENT: Record<Exclude<VsmResource, "params">, { type: string; atomic?: boolean }> = {
  pageTable: { type: "VsmPageEntry" },
  maps: { type: "VsmMap" },
  lights: { type: "VsmLight" },
  requests: { type: "u32", atomic: true },
  physical: { type: "VsmPhysical" },
  lists: { type: "VsmList" },
  /** The lists' headers again, for their dispatch arguments: an indirect dispatch can't read a buffer it also binds read-write. */
  dispatch: { type: "VsmList" },
  items: { type: "VsmItem" },
  pages: { type: "u32" },
  buckets: { type: "VsmBucket" },
  casters: { type: "VsmCaster" },
  dirty: { type: "VsmDirty" },
  bins: { type: "VsmBin" },
  flatPairs: { type: "VsmPair" },
  pairs: { type: "VsmPair" },
  drawArgs: { type: "VsmDrawArgs" },
  quadArgs: { type: "VsmQuadArgs" },
  counters: { type: "VsmCounters" },
  tileMasks: { type: "u32" },
  mapWork: { type: "u32", atomic: true },
  moverIds: { type: "u32" },
};

const hasAtomics = new Set(RECORDS.filter((r) => r.fields.some((f) => f.atomic)).map((r) => r.name));

/** One group-0 binding of a kernel. */
export interface VsmBinding {
  readonly name: VsmResource;
  readonly binding: number;
  readonly kind: "uniform" | "read" | "storage";
}

/** A kernel: one WGSL module with one entry point (`main`). */
export interface VsmKernelSpec {
  readonly label: string;
  readonly code: string;
  /** Group-0 bindings, `params` first. */
  readonly bindings: readonly VsmBinding[];
  /** Whether it binds a depth texture at group 1 binding 0 (the marking). */
  readonly depth: boolean;
}

function declaration(b: VsmBinding): string {
  const at = `@group(0) @binding(${b.binding})`;
  if (b.kind === "uniform") return `${at} var<uniform> params: VsmParams;`;
  const e = ELEMENT[b.name as Exclude<VsmResource, "params">];
  const write = b.kind === "storage";
  const type = e.type === "u32" ? (write && e.atomic ? "atomic<u32>" : "u32") : write && hasAtomics.has(e.type) ? `${e.type}Atomic` : e.type;
  return `${at} var<storage, ${write ? "read_write" : "read"}> ${b.name}: array<${type}>;`;
}

/** WGSL every kernel has after its bindings. */
const PRELUDE = `
const WORKGROUP: u32 = ${WORKGROUP}u;

/** The item an invocation takes in a dispatch of (x, y) workgroups (\`gpuKernels/layout.ts\`'s \`dispatchGroups\`). */
fn itemOf(id: vec3u, grid: vec3u) -> u32 {
  return id.x + id.y * grid.x * WORKGROUP;
}
`;

/** Sets request bit `e` (a global page-table entry). Needs `requests` read-write. */
export const REQUEST_WGSL = `
fn vsmRequest(e: u32) {
  atomicOr(&requests[e >> 5u], 1u << (e & 31u));
}
`;

/**
 * Room for one item in list `l`: its index in the list's buffer, or `VSM_NONE` when the list is full (counted in its
 * `dropped`). Needs `lists` read-write.
 */
export const RESERVE_WGSL = `
fn vsmReserve(l: u32) -> u32 {
  let at = atomicAdd(&lists[l].count, 1u);
  if (at >= lists[l].capacity) {
    atomicAdd(&lists[l].dropped, 1u);
    return VSM_NONE;
  }
  return lists[l].first + at;
}
`;

/** A map's page-table entries. Needs `maps`. */
export const MAP_ENTRIES_WGSL = `
fn vsmMapEntries(m: u32) -> u32 {
  return select(${SUN_ENTRIES}u, ${LOCAL_ENTRIES}u, maps[m].kind != VSM_MAP_SUN);
}
`;

/**
 * Where a world box lies in map `m`: light-space metres (min x, min y, max x, max y) for a sun level; for a local map
 * the ndc rectangle of its part in front of the light, within range and inside the frustum, clamped to the map, or the
 * empty (1, 1, −1, −1) (`pageMath.ts`'s `vsmLocalBounds`, wave 4). Needs `maps`.
 */
export const BOX_BOUNDS_WGSL = `
fn vsmBoxBounds(m: u32, lo: vec3f, hi: vec3f) -> vec4f {
  let t = maps[m].toLight;
  if (maps[m].kind != VSM_MAP_SUN) { return vsmLocalBounds(t[0], t[1], t[2], t[3], lo, hi); }
  var b = vec4f(1e30, 1e30, -1e30, -1e30);
  for (var c = 0u; c < 8u; c++) {
    let corner = select(lo, hi, vec3<bool>((c & 1u) != 0u, (c & 2u) != 0u, (c & 4u) != 0u));
    let p = t * vec4f(corner, 1.0);
    b = vec4f(min(b.xy, p.xy), max(b.zw, p.xy));
  }
  return b;
}

/** Entry \`i\` of map \`m\`'s table as a rectangle in \`vsmBoxBounds\`'s units. */
fn vsmPageRect(m: u32, i: u32) -> vec4f {
  if (maps[m].kind == VSM_MAP_SUN) {
    let pw = vsmLevelPageWidth(i32(maps[m].level));
    let x = f32(vsmSlotPage(i32(i & ${PAGES - 1}u), maps[m].originX));
    let y = f32(vsmSlotPage(i32(i >> ${Math.log2(PAGES)}u), maps[m].originY));
    return vec4f(x * pw, y * pw, (x + 1.0) * pw, (y + 1.0) * pw);
  }
  let mip = vsmEntryMip(i32(i));
  let pages = vsmMipPages(mip);
  let local = i32(i) - vsmMipStart(mip);
  let step = 2.0 / f32(pages);
  let x = f32(local % pages) * step - 1.0;
  let y = f32(local / pages) * step - 1.0;
  return vec4f(x, y, x + step, y + step);
}
`;

/**
 * A kernel: `vsmWgsl()`, `VSM_RULES`, the prelude, its bindings (`params` at binding 0, then `group0` in order), the
 * depth texture at group 1 when `depth`, the helpers it uses (WGSL or KSL rules already in WGSL), then `body`.
 */
export function vsmKernel(label: string, group0: readonly (readonly [Exclude<VsmResource, "params">, "read" | "storage"])[], helpers: readonly string[], body: string, depth = false): VsmKernelSpec {
  const bindings: VsmBinding[] = [{ name: "params", binding: 0, kind: "uniform" }, ...group0.map(([name, kind], i): VsmBinding => ({ name, binding: i + 1, kind }))];
  const storage = bindings.length - 1;
  if (storage > 8) throw new Error(`vsm kernel ${label}: ${storage} storage buffers, more than WebGPU guarantees (8)`);
  const lines = [vsmWgsl(), VSM_RULES.text("wgsl"), PRELUDE, ...bindings.map(declaration)];
  if (depth) lines.push("@group(1) @binding(0) var depth: texture_2d<f32>;");
  return { label, code: [...lines, ...helpers, body].join("\n\n"), bindings, depth };
}

/** GPUShaderStage.COMPUTE. */
const COMPUTE = 0x4;

/** A kernel made on a device: its pipeline, group-0 layout, and the group-0 bind group bound now. */
export interface VsmPipeline {
  readonly spec: VsmKernelSpec;
  readonly pipeline: unknown;
  readonly layout: unknown;
  group: unknown;
}

/**
 * Makes `spec`'s module, layouts and pipeline on `device`; `depthLayout` is the shared group-1 layout of kernels that
 * read the depth. Compile errors go to `errors`.
 */
export function makePipeline(device: GpuDevice, spec: VsmKernelSpec, depthLayout: unknown, errors: Promise<string[]>[]): VsmPipeline {
  const module = device.createShaderModule({ code: spec.code, label: spec.label });
  if (typeof module.getCompilationInfo === "function") {
    errors.push(module.getCompilationInfo().then((info: { messages: { type: string; message: string; lineNum: number }[] }) => info.messages.filter((m) => m.type === "error").map((m) => `${spec.label} ${m.lineNum}: ${m.message}`)));
  }
  const layout = device.createBindGroupLayout!({
    entries: spec.bindings.map((b) => ({ binding: b.binding, visibility: COMPUTE, buffer: b.kind === "uniform" ? { type: "uniform", hasDynamicOffset: true, minBindingSize: PARAMS.SLOT_BYTES } : { type: b.kind === "read" ? "read-only-storage" : "storage" } })),
  });
  const pipelineLayout = device.createPipelineLayout!({ bindGroupLayouts: spec.depth ? [layout, depthLayout] : [layout] });
  const pipeline = device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint: "main" }, label: spec.label });
  return { spec, pipeline, layout, group: null };
}
