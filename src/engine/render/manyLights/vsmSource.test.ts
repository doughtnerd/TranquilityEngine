// ADR 0783 §4b (T20): the virtual-map source's rules as the JavaScript twins of the KSL the kernels compile, a march
// composed from them over a spot light's map (an analytic caster in place of the pool's pages), the trace variant's
// WGSL and bindings, and the request kernel's CPU side on a recording device.
import { describe, expect, it } from "vitest";
import { bindGroupLayoutEntries } from "../gpuKernels/webgpu";
import { LOCAL_NEAR, LOCAL_POSE, spotClip } from "../vsm/pageMath";
import { VSM_RULES } from "../vsm/rules";
import { fakeGpu } from "./fakeGpu.testSupport";
import { volumeKernel } from "./volume";
import { Trace, traceKernel, traceSources, TRACE_VARIANT, type TraceInputs } from "./trace";
import { ML_VSM_RULES, VIRTUAL_MAP_SOURCE, VsmRequests, VSM_REQUEST_KERNEL, VSM_TRACE_PARAMS, VSM_TRACE_STEPS, type VsmSourceResources } from "./vsmSource";

type F = (...a: (number | boolean | number[])[]) => unknown;
const ml = ML_VSM_RULES.js();
const inMap = ml.fn("mlVsmInMap") as F as (clip: number[]) => boolean;
const reach = ml.fn("mlVsmReach") as F as (distance: number, texel: number) => number[];
const jitterOf = ml.fn("mlVsmJitter") as F as (goal: number[]) => number;
const kindOf = ml.fn("mlVsmKind") as F as (kind: number) => number;
const vsm = VSM_RULES.js();
const rayStep = vsm.fn("vsmRayStep") as F as (k: number, steps: number, jitter: number, shortest: number, longest: number) => number;
const rayBlocked = vsm.fn("vsmRayBlocked") as F as (rayDepth: number, stored: number) => boolean;

/** A spot light 5 m up, pointing down, a 90° cone and `range` m. Its map's world to clip (column-major). */
function spot(range: number): { clip: Float32Array; position: number[] } {
  const pose = new Float64Array(LOCAL_POSE.WORDS);
  pose[LOCAL_POSE.Y] = 5;
  pose[LOCAL_POSE.DY] = -1;
  pose[LOCAL_POSE.ANGLE] = Math.PI / 2;
  pose[LOCAL_POSE.RANGE] = range;
  const clip = new Float32Array(16);
  spotClip(pose, LOCAL_NEAR, clip, 0);
  return { clip, position: [0, 5, 0] };
}

function toClip(m: Float32Array, p: number[]): number[] {
  const r = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) r[i] = m[i]! * p[0]! + m[4 + i]! * p[1]! + m[8 + i]! * p[2]! + m[12 + i]!;
  return r;
}

/**
 * The map's stored depth under a clip point: the nearer of a 2 × 2 m caster at y = 2 (x, z in −1…1) and the floor at
 * y = 0, along the light's ray through that point (what the raster would have drawn), as the point's ndc depth.
 */
function stored(light: { clip: Float32Array; position: number[] }, at: number[]): number {
  const d = [at[0]! - light.position[0]!, at[1]! - light.position[1]!, at[2]! - light.position[2]!];
  const hit = (y: number) => (d[1]! === 0 ? null : (y - light.position[1]!) / d[1]!);
  let t = hit(0)!;
  const tc = hit(2);
  if (tc !== null && tc > 0) {
    const x = light.position[0]! + d[0]! * tc, z = light.position[2]! + d[2]! * tc;
    if (Math.abs(x) <= 1 && Math.abs(z) <= 1) t = Math.min(t, tc);
  }
  const c = toClip(light.clip, [light.position[0]! + d[0]! * t, light.position[1]! + d[1]! * t, light.position[2]! + d[2]! * t]);
  return c[2]! / c[3]!;
}

/** `traceVirtualShadow`'s decisions over the analytic map: [blocked, known]. */
function march(light: { clip: Float32Array; position: number[] }, origin: number[], goal: number[], texel = 0.01): [number, boolean] {
  const c0 = toClip(light.clip, origin);
  if (!inMap(c0)) return [0, false];
  const dist = Math.hypot(goal[0]! - origin[0]!, goal[1]! - origin[1]!, goal[2]! - origin[2]!);
  const [shortest, longest] = reach(dist, texel) as [number, number];
  if (shortest >= longest) return [0, true];
  const dir = [0, 1, 2].map((i) => (goal[i]! - origin[i]!) / dist);
  const jitter = jitterOf(goal);
  for (let s = 0; s < VSM_TRACE_STEPS; s++) {
    const t = rayStep(s, VSM_TRACE_STEPS, jitter, shortest, longest);
    const w = [0, 1, 2].map((i) => origin[i]! + dir[i]! * t);
    const c = toClip(light.clip, w);
    if (!inMap(c)) continue;
    if (rayBlocked(c[2]! / c[3]!, stored(light, w))) return [1, true];
  }
  return [0, true];
}

describe("the virtual-map source's rules", () => {
  it("takes a point inside the map's square and depth range only", () => {
    const light = spot(20);
    expect(inMap(toClip(light.clip, [0, 0, 0]))).toBe(true);
    expect(inMap(toClip(light.clip, [4, 0.5, 0]))).toBe(true);
    expect(inMap(toClip(light.clip, [8, 0, 0]))).toBe(false); // outside the 90° square
    expect(inMap(toClip(light.clip, [0, 6, 0]))).toBe(false); // behind the light
    expect(inMap(toClip(light.clip, [0, 5 - LOCAL_NEAR / 2, 0]))).toBe(false); // nearer than its near plane
    expect(inMap(toClip(spot(4).clip, [0, 0, 0]))).toBe(false); // past its range
  });
  it("marches from two texels to the goal, and calls a goal nearer than that clear", () => {
    expect(reach(3, 0.01)).toEqual([0.02, 3]);
    const [a, b] = reach(0.015, 0.01) as [number, number];
    expect(a >= b).toBe(true);
  });
  it("jitters by the goal within 0…1, and maps the light types to the core's map kinds", () => {
    for (const g of [[0, 0, 0], [1.3, -2, 7.5], [100, 3, -40]]) {
      const j = jitterOf(g);
      expect(j).toBeGreaterThanOrEqual(0);
      expect(j).toBeLessThan(1);
    }
    expect(jitterOf([1, 2, 3])).not.toBe(jitterOf([1, 2, 3.01]));
    expect(kindOf(0)).toBe(2); // point → MAP_KIND.POINT
    expect(kindOf(1)).toBe(1); // spot → MAP_KIND.SPOT
  });
});

describe("a virtual-map ray", () => {
  const light = spot(20);
  const goal = [0, 4.95, 0];
  it("is blocked by a caster between the receiver and the light", () => {
    expect(march(light, [0, 0.02, 0], goal)).toEqual([1, true]);
    expect(march(light, [0.5, 0.02, -0.5], [0.1, 4.95, 0.1])).toEqual([1, true]);
  });
  it("is clear where nothing stands between them", () => {
    expect(march(light, [3, 0.02, 0], goal)).toEqual([0, true]);
    expect(march(light, [0, 2.05, 0], goal)).toEqual([0, true]); // on top of the caster
  });
  it("doesn't know outside the map, so the next source answers", () => {
    expect(march(light, [8, 0.02, 0], goal)[1]).toBe(false);
    expect(march(spot(4), [0, 0.02, 0], goal)[1]).toBe(false);
  });
});

describe("the trace's virtual-map variant", () => {
  it("fills traceVirtualShadow and binds the core's buffers, both pools as depth textures and the parameter block", () => {
    const k = traceKernel(traceSources(TRACE_VARIANT.VIRTUAL_MAP));
    expect(k.code).toContain("fn traceVirtualShadow(light: u32, origin: vec3f, goal: vec3f) -> MlTrace {\n  let row = lights[light];");
    expect(k.code).toContain("var vsmStaticPool: texture_depth_2d;");
    const own = k.bindings.slice(7);
    expect(own.map((b) => b.binding)).toEqual([7, 8, 9, 10, 11, 12, 13]);
    expect(bindGroupLayoutEntries(own)).toEqual([
      ...[7, 8, 9, 10].map((binding) => ({ binding, visibility: 4, buffer: { type: "read-only-storage" } })),
      { binding: 11, visibility: 4, texture: { sampleType: "depth" } },
      { binding: 12, visibility: 4, texture: { sampleType: "depth" } },
      { binding: 13, visibility: 4, buffer: { type: "uniform" } },
    ]);
    expect(VIRTUAL_MAP_SOURCE.bindings).toHaveLength(7);
    expect(traceKernel(traceSources(0)).code).toContain("fn traceVirtualShadow(light: u32, origin: vec3f, goal: vec3f) -> MlTrace {\n  return MlTrace(0.0, false);");
  });

  it("asks a device for ten storage buffers at most, with the distance field too", () => {
    const counted = [traceKernel(traceSources(TRACE_VARIANT.VIRTUAL_MAP | TRACE_VARIANT.DISTANCE_FIELD)), volumeKernel(TRACE_VARIANT.VIRTUAL_MAP | TRACE_VARIANT.DISTANCE_FIELD)];
    for (const k of counted) expect(k.bindings.filter((b) => b.kind === "read" || b.kind === "storage").length).toBeLessThanOrEqual(10);
  });

  it("binds the frame's maps when given and the stub kernel without, making nothing on a steady frame", () => {
    const gpu = fakeGpu();
    const trace = new Trace(gpu.device);
    const b = (label: string) => ({ label, destroy() {} });
    const maps = { maps: b("maps"), pageTable: b("table"), lists: b("lists"), items: b("items"), staticPool: { pool: "static" }, compositePool: { pool: "composite" }, params: b("vsm params"), version: 1 };
    const inputs: TraceInputs = { params: b("params"), lights: b("lights"), samples: b("samples"), counters: b("counters"), depth: {}, normals: {}, chain: b("chain"), version: 1, virtualMaps: maps, distanceField: null };
    trace.encode(gpu.encoder(), inputs, 64, 64);
    expect(gpu.groups.at(-1)!.entries.map((e) => e.binding)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(gpu.groups.at(-1)!.entries[11]!.resource).toEqual({ pool: "static" });
    inputs.virtualMaps = null;
    trace.encode(gpu.encoder(), inputs, 64, 64);
    expect(gpu.groups.at(-1)!.entries.map((e) => e.binding)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const made = gpu.made.length;
    for (const m of [maps, null, maps]) {
      inputs.virtualMaps = m;
      trace.encode(gpu.encoder(), inputs, 64, 64);
    }
    expect(gpu.made.slice(made)).toEqual([]);
    inputs.virtualMaps = { ...maps, version: 2 };
    trace.encode(gpu.encoder(), inputs, 64, 64);
    expect(gpu.made.slice(made)).toEqual(["createBindGroup"]);
  });
});

describe("the samples' page requests", () => {
  it("sets the core's request bits from each mapped sample's origin, and counts them", () => {
    expect(VSM_REQUEST_KERNEL.code).toContain("atomicOr(&requests[e >> 5u], 1u << (e & 31u));");
    expect(VSM_REQUEST_KERNEL.code).toContain("atomicAdd(&counters.pagesRequested, 1u);");
    expect(VSM_REQUEST_KERNEL.code).toContain("vsmLocalMip(mlVsmFootprint(origin), clip.w, vsmMaps[m].texel, vsmTrace.localBias)");
    expect(bindGroupLayoutEntries(VSM_REQUEST_KERNEL.bindings).map((e) => (e as { buffer?: { type: string } }).buffer?.type ?? "texture")).toEqual([
      "read-only-storage",
      "read-only-storage",
      "read-only-storage",
      "storage",
      "texture",
      "texture",
      "read-only-storage",
      "storage",
      "uniform",
    ]);
  });
  it("records one dispatch over the sample pixels, writes the frame's settings, and rebinds only for new resources", () => {
    const gpu = fakeGpu();
    const r = new VsmRequests(gpu.device);
    const b = (label: string) => ({ label, destroy() {} });
    const maps: VsmSourceResources = { maps: b("maps"), pageTable: b("table"), lists: b("lists"), items: b("items"), requests: b("requests"), staticPool: {}, compositePool: {}, staticColumns: 16, compositeColumns: 8, localBias: 1.5, version: 1 };
    const inputs = { params: b("params"), lights: b("lights"), samples: b("samples"), counters: b("counters"), depth: {}, normals: {}, version: 1 };
    const words = r.paramWords(maps);
    expect([words[VSM_TRACE_PARAMS.STATIC_COLUMNS], words[VSM_TRACE_PARAMS.COMPOSITE_COLUMNS], new Float32Array(words.buffer)[VSM_TRACE_PARAMS.LOCAL_BIAS], words[VSM_TRACE_PARAMS.STEPS]]).toEqual([16, 8, 1.5, VSM_TRACE_STEPS]);
    r.encode(gpu.encoder(), inputs, maps, 640, 360);
    expect(gpu.groups.at(-1)!.entries.find((e) => e.binding === 7)!.resource).toEqual({ buffer: maps.requests });
    const made = gpu.made.length;
    const enc = gpu.encoder();
    r.encode(enc, inputs, maps, 640, 360);
    expect(enc.log).toEqual(["begin", "pipeline main", "group", `dispatch ${Math.ceil((640 * 360) / 64)} 1`, "end"]);
    expect(gpu.made.slice(made)).toEqual([]);
    r.encode(gpu.encoder(), inputs, { ...maps, version: 2 }, 640, 360);
    expect(gpu.made.slice(made)).toEqual(["createBindGroup"]);
  });
});
