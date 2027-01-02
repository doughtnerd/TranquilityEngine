// ADR 0783 §4 (T14, D35/D43): the screen march, run as the JavaScript twin of the KSL the trace kernel compiles, over a
// depth chain built with the chain's own KSL; then the kernel's WGSL (the contract filled, the sources' bindings) and its
// CPU side on a recording device.
import { describe, expect, it } from "vitest";
import { MANY_LIGHTS_TIERS } from "../lights/manyLightRules";
import { CHAIN_LEVELS, CHAIN_MATH, chainSize } from "./depthChain";
import { fakeGpu } from "./fakeGpu.testSupport";
import { DISTANCE_FIELD_SOURCE } from "./sdfSource";
import { GOAL_SHORTEN, MARCH, SCREEN_MARCH, SCREEN_SOURCE, THICKNESS_FAR, THICKNESS_NEAR, Trace, traceKernel, traceSources, TRACE_VARIANT, WAVE2_SOURCES, type TraceInputs } from "./trace";
import { fieldVisibilitySource } from "../distanceField/traceShader";
import { bindGroupLayoutEntries } from "../gpuKernels/webgpu";

type F = (...a: (number | boolean | number[])[]) => unknown;
const chainJs = CHAIN_MATH.js();
const offset = chainJs.fn("mlChainOffset") as F as (level: number, w: number, h: number) => number;
const seed = chainJs.fn("mlChainSeed") as F as (depth: number, inside: boolean, far: number) => number[];
const reduce = chainJs.fn("mlChainReduce") as F as (a: number[], b: number[], c: number[], d: number[]) => number[];
const js = SCREEN_MARCH.js();
const start = js.fn("mlMarchStart") as F as (d: number[]) => number[];
const texelOf = js.fn("mlMarchTexel") as F as (p0: number[], d: number[], s: number, level: number) => number[];
const step = js.fn("mlMarchStep") as F as (state: number[], texel: number[], p0: number[], d: number[], iz0: number, iz1: number, size: number[], maxLevel: number, thicknessFar: number) => number[];
const going = js.fn("mlMarchGoing") as F as (status: number) => boolean;
const spherePoint = js.fn("mlSpherePoint") as F as (u1: number, u2: number) => number[];
const shorten = js.fn("mlShortenGoal") as F as (o: number[], g: number[], by: number) => number[];

const W = 256;
const H = 128;
const FAR = 1000;

/** A depth image (`fill` everywhere, then `boxes` of [x0, x1, y0, y1, depth]) and its chain, as the kernels build it. */
function scene(fill: number, boxes: number[][] = []): { chain: number[][]; w0: number; h0: number } {
  const depth = new Float32Array(W * H).fill(fill);
  for (const [x0, x1, y0, y1, z] of boxes) for (let y = y0!; y < y1!; y++) for (let x = x0!; x < x1!; x++) depth[y * W + x] = z!;
  const size = chainSize(W, H);
  const chain: number[][] = new Array(size.texels);
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) chain[y * size.width + x] = seed(x < W && y < H ? depth[y * W + x]! : 0, x < W && y < H, FAR);
  for (let k = 1; k < CHAIN_LEVELS; k++) {
    const w = size.width >> k;
    const pw = size.width >> (k - 1);
    const below = offset(k - 1, size.width, size.height);
    for (let y = 0; y < size.height >> k; y++) {
      for (let x = 0; x < w; x++) {
        const a = below + 2 * y * pw + 2 * x;
        chain[offset(k, size.width, size.height) + y * w + x] = reduce(chain[a]!, chain[a + 1]!, chain[a + pw]!, chain[a + pw + 1]!);
      }
    }
  }
  return { chain, w0: size.width, h0: size.height };
}

/** The kernel's loop (`traceScreen`), in JavaScript over the KSL steps: the final state. */
function march(s: ReturnType<typeof scene>, p0: number[], p1: number[], z0: number, z1: number, steps: number, thicknessFar = THICKNESS_FAR): number[] {
  const d = [p1[0]! - p0[0]!, p1[1]! - p0[1]!];
  let state = start(d);
  for (let i = 0; i < steps; i++) {
    const level = state[1]!;
    const t = texelOf(p0, d, state[0]!, level);
    const lw = s.w0 >> level;
    const inside = t[0]! >= 0 && t[1]! >= 0 && t[0]! < lw && t[1]! < s.h0 >> level;
    const texel = inside ? s.chain[offset(level, s.w0, s.h0) + t[1]! * lw + t[0]!]! : [3e38, 0];
    state = step(state, texel, p0, d, 1 / z0, 1 / z1, [W, H], CHAIN_LEVELS - 1, thicknessFar);
    if (!going(state[2]!)) break;
  }
  return state;
}

describe("the hierarchical screen march (D35)", () => {
  const steps = MANY_LIGHTS_TIERS.medium.screenSteps;
  it("finds a long clear ray clear in few steps, climbing the chain", () => {
    const s = scene(20);
    const end = march(s, [10.5, 64.5], [240.5, 70.5], 5, 6, steps);
    expect(end[2]).toBe(MARCH.CLEAR);
    // 230 pixels: a linear march of one step a pixel would need 230.
    expect(end[3]).toBeLessThanOrEqual(steps);
    expect(end[3]).toBeLessThan(20);
  });
  it("is blocked by a surface the ray passes just behind", () => {
    // At x = 110 the ray (5 → 6 m in 1/z) is at ≈ 5.42 m; the box sits at 5.4 m, thinner than the 5–25 cm assumed.
    const s = scene(20, [[100, 120, 0, H, 5.4]]);
    expect(march(s, [10.5, 64.5], [240.5, 64.5], 5, 6, 24)[2]).toBe(MARCH.BLOCKED);
  });
  it("assumes thin surfaces all along when the distance field is there to answer behind them (T31)", () => {
    // 10–13 cm in front of the ray where it crosses: within the 5→25 cm grown thickness, past the field's 5 cm.
    const s = scene(20, [[100, 120, 0, H, 5.25]]);
    expect(march(s, [10.5, 64.5], [240.5, 64.5], 5, 6, 24, THICKNESS_FAR)[2]).toBe(MARCH.BLOCKED);
    expect(march(s, [10.5, 64.5], [240.5, 64.5], 5, 6, 24, THICKNESS_NEAR)[2]).toBe(MARCH.UNKNOWN);
  });
  it("can't say what stands behind a surface far in front of the ray: unknown at the goal, for the maps to answer (K131)", () => {
    // A ball between a floor and its lamp, both on the screen: the ray runs behind the ball's visible half, or through it.
    const s = scene(20, [[100, 120, 0, H, 3]]);
    expect(march(s, [10.5, 64.5], [240.5, 64.5], 5, 6, 24)[2]).toBe(MARCH.UNKNOWN);
    // Passed a whole coarse texel at a time, as a wide surface is, and with the goal itself behind it.
    const wide = scene(20, [[64, 192, 0, H, 3]]);
    expect(march(wide, [10.5, 64.5], [240.5, 64.5], 5, 6, 24)[2]).toBe(MARCH.UNKNOWN);
    expect(march(wide, [10.5, 64.5], [150.5, 64.5], 5, 6, 24)[2]).toBe(MARCH.UNKNOWN);
  });
  it("still finds what blocks the ray past a surface it went behind", () => {
    const s = scene(20, [[60, 70, 0, H, 3], [130, 150, 0, H, 5.5]]);
    expect(march(s, [10.5, 64.5], [240.5, 64.5], 5, 6, 64)[2]).toBe(MARCH.BLOCKED);
  });
  it("answers unknown when the ray leaves the screen", () => {
    const s = scene(20);
    expect(march(s, [10.5, 64.5], [400.5, 64.5], 5, 6, 64)[2]).toBe(MARCH.UNKNOWN);
    expect(march(s, [10.5, 64.5], [10.5, -50], 5, 6, 64)[2]).toBe(MARCH.UNKNOWN);
  });
  it("is still marching (unknown to the kernel) when its steps run out", () => {
    const s = scene(20, [[60, 62, 0, H, 5.2], [130, 132, 0, H, 5.5]]);
    expect(going(march(s, [10.5, 64.5], [240.5, 64.5], 5, 6, 3)[2]!)).toBe(true);
  });
  it("crosses sky as clear: the chain holds the far plane as empty", () => {
    const s = scene(FAR);
    expect(march(s, [10.5, 10.5], [200.5, 100.5], 50, 900, steps)[2]).toBe(MARCH.CLEAR);
  });
  it("finds an occluder a tile and a half wide within medium's 16 steps (low's 12 leave this one unknown: lit)", () => {
    const s = scene(20, [[90, 140, 40, 90, 5.4]]);
    expect(march(s, [10.5, 64.5], [240.5, 64.5], 5, 6, MANY_LIGHTS_TIERS.medium.screenSteps)[2]).toBe(MARCH.BLOCKED);
    expect(march(s, [10.5, 64.5], [240.5, 64.5], 5, 6, MANY_LIGHTS_TIERS.low.screenSteps)[2]).toBe(MARCH.MARCHING);
  });
});

describe("the ray's ends", () => {
  it("picks points on the unit sphere", () => {
    for (const [u1, u2] of [
      [0.1, 0.2],
      [0.5, 0.9],
      [0.99, 0.01],
    ]) {
      const p = spherePoint(u1!, u2!);
      expect(Math.hypot(p[0]!, p[1]!, p[2]!)).toBeCloseTo(1, 6);
    }
    expect(spherePoint(0, 0)[2]).toBeCloseTo(1, 6);
    expect(spherePoint(1, 0)[2]).toBeCloseTo(-1, 6);
  });
  it("stops short of the light, and halfway on a very short ray", () => {
    const g = shorten([0, 0, 0], [0, 0, 10], GOAL_SHORTEN);
    expect(g[2]).toBeCloseTo(10 - GOAL_SHORTEN, 6);
    expect(shorten([0, 0, 0], [0, 0, 0.06], GOAL_SHORTEN)[2]).toBeCloseTo(0.03, 6);
  });
});

describe("the trace's distance-field variant (T31)", () => {
  const b = (label: string) => ({ label, destroy() {} });
  const field = (version: number) => ({ clipmaps: [{ k: 0 }, { k: 1 }, { k: 2 }, { k: 3 }], uniforms: b("field uniforms"), counters: b("field counters"), version });
  const maps = { maps: b("maps"), pageTable: b("table"), lists: b("lists"), items: b("items"), staticPool: {}, compositePool: {}, params: b("vsm params"), version: 1 };

  it("traces the field behind the screen and the maps, its bindings after theirs, and the screen thin with it", () => {
    expect(traceSources(TRACE_VARIANT.DISTANCE_FIELD).distanceField).toBe(DISTANCE_FIELD_SOURCE);
    expect(traceSources(TRACE_VARIANT.VIRTUAL_MAP).distanceField.bindings).toEqual([]);
    const k = traceKernel(traceSources(TRACE_VARIANT.VIRTUAL_MAP | TRACE_VARIANT.DISTANCE_FIELD));
    expect(k.code).toContain("fieldMarchShadow(origin, goal, coneTan, FIELD_SHADOW_EXPAND)");
    expect(k.code).toContain("traceDistanceField(fieldFrom, goal, coneTan)");
    expect(k.code).toContain("let thicknessFar = select(ML_THICKNESS_FAR, ML_THICKNESS_NEAR, distanceFieldVoxel(origin) > 0.0);");
    expect(k.bindings.slice(14).map((b) => `${b.binding} ${b.kind}`)).toEqual(["14 texture3d", "15 texture3d", "16 texture3d", "17 texture3d", "18 uniform", "19 storage"]);
  });

  it("binds the scene's field when given, after the maps when both are, and rebinds only when it changes", () => {
    const gpu = fakeGpu();
    const trace = new Trace(gpu.device);
    const f = field(1);
    const inputs: TraceInputs = { params: b("params"), lights: b("lights"), samples: b("samples"), counters: b("counters"), depth: {}, normals: {}, chain: b("chain"), version: 1, virtualMaps: null, distanceField: f };
    trace.encode(gpu.encoder(), inputs, 64, 64);
    let entries = gpu.groups.at(-1)!.entries;
    expect(entries.map((e) => e.binding)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(entries[7]!.resource).toEqual({ k: 0 });
    expect(entries[12]!.resource).toEqual({ buffer: f.counters });
    inputs.virtualMaps = maps;
    trace.encode(gpu.encoder(), inputs, 64, 64);
    entries = gpu.groups.at(-1)!.entries;
    expect(entries.map((e) => e.binding)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(entries[14]!.resource).toEqual({ k: 0 });
    const made = gpu.made.length;
    trace.encode(gpu.encoder(), inputs, 64, 64);
    expect(gpu.made.slice(made)).toEqual([]);
    inputs.distanceField = field(2);
    trace.encode(gpu.encoder(), inputs, 64, 64);
    expect(gpu.made.slice(made)).toEqual(["createBindGroup"]);
  });
});

describe("the trace kernel", () => {
  it("fills the contract's traceScreen with the march over the depth chain, the next sources still stubs", () => {
    const k = traceKernel();
    expect(k.code).toContain("fn traceScreen(origin: vec3f, goal: vec3f) -> MlTrace");
    expect(k.code).toContain("var<storage, read> screenChain: array<vec2f>");
    expect(k.code).toContain("fn traceVirtualShadow(light: u32, origin: vec3f, goal: vec3f) -> MlTrace {\n  return MlTrace(0.0, false);");
    expect(k.code).toContain("fn traceDistanceField(origin: vec3f, goal: vec3f, coneTan: f32) -> MlTrace {\n  return MlTrace(0.0, false);");
    expect(k.code).toContain("for (var i = 0u; i < params.screenSteps;");
    expect(SCREEN_SOURCE.bindings).toEqual([{ offset: 0, kind: "read" }]);
    expect(k.bindings).toEqual([
      { binding: 0, kind: "read" },
      { binding: 1, kind: "read" },
      { binding: 2, kind: "storage" },
      { binding: 3, kind: "storage" },
      { binding: 4, kind: "texture" },
      { binding: 5, kind: "texture" },
      { binding: 6, kind: "read" },
    ]);
  });
  it("takes the distance field as its third source: 3D textures, the uniform block and the counters in its layout", () => {
    const k = traceKernel({ ...WAVE2_SOURCES, distanceField: fieldVisibilitySource() });
    expect(k.code).toContain("fieldMarchShadow(origin, goal, coneTan, FIELD_SHADOW_EXPAND)");
    const field = k.bindings.slice(7);
    expect(field.map((b) => b.binding)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(bindGroupLayoutEntries(field)).toEqual([
      ...[7, 8, 9, 10].map((binding) => ({ binding, visibility: 4, texture: { sampleType: "unfilterable-float", viewDimension: "3d" } })),
      { binding: 11, visibility: 4, buffer: { type: "uniform" } },
      { binding: 12, visibility: 4, buffer: { type: "storage" } },
    ]);
  });

  it("records one dispatch over the sample pixels and makes nothing on a steady frame", () => {
    const gpu = fakeGpu();
    const trace = new Trace(gpu.device);
    const b = (label: string) => ({ label, destroy() {} });
    const inputs: TraceInputs = { params: b("params"), lights: b("lights"), samples: b("samples"), counters: b("counters"), depth: {}, normals: {}, chain: b("chain"), version: 1, virtualMaps: null, distanceField: null };
    trace.encode(gpu.encoder(), inputs, 854, 480);
    const made = gpu.made.length;
    const enc = gpu.encoder();
    trace.encode(enc, inputs, 854, 480);
    expect(gpu.made.length).toBe(made);
    expect(enc.log).toEqual(["begin", "pipeline main", "group", `dispatch ${Math.ceil(854 / 8) * Math.ceil(480 / 8)} 1`, "end"]);
    expect(gpu.groups.at(-1)!.entries.map((e) => e.binding)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    trace.encode(gpu.encoder(), { ...inputs, version: 2 }, 854, 480);
    expect(gpu.made.slice(made)).toEqual(["createBindGroup"]);
  });
});
