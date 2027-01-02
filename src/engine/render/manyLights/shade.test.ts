// ADR 0783 §5 (T15): the upsample's maths through the JavaScript twin of its KSL (which sample cells a pixel weighs, how
// much a neighbour agrees, the weighted pick and its frequencies, the shadow ratio); the kernel's WGSL against its
// bindings; its CPU side on a recording device.
import { describe, expect, it } from "vitest";
import { fakeGpu } from "./fakeGpu.testSupport";
import { HALF_MAX, Shade, SHADE_KERNEL, UPSAMPLE, type ShadeInputs } from "./shade";

type F = (...a: (number | boolean | number[])[]) => unknown;
const js = UPSAMPLE.js();
const cells = js.fn("mlUpsampleCells") as F as (pixel: number[]) => number[];
const agreement = js.fn("mlAgreement") as F as (d: number, od: number, n: number[], on: number[]) => number;
const upsamplePick = js.fn("mlUpsamplePick") as F as (w: number[], u: number) => number;
const ratio = js.fn("mlShadowRatio") as F as (s: number, u: number) => number;

describe("the upsample (stride 2)", () => {
  it("weighs the 4 nearest sample cells bilinearly", () => {
    // Pixel 4 is the left pixel of cell 2: its centre is a quarter cell left of cell 2's centre.
    expect(cells([4, 4])).toEqual([1, 1, 0.75, 0.75]);
    expect(cells([5, 5])).toEqual([2, 2, 0.25, 0.25]);
  });
  it("agrees fully on the same plane, and not at all across a depth step or a crease", () => {
    expect(agreement(10, 10, [0, 0, -1], [0, 0, -1])).toBe(1);
    expect(agreement(10, 10.6, [0, 0, -1], [0, 0, -1])).toBe(0);
    expect(agreement(10, 10.2, [0, 0, -1], [0, 0, -1])).toBeCloseTo(0.6, 3);
    expect(agreement(10, 10, [0, 0, -1], [1, 0, 0])).toBe(0);
    expect(agreement(10, 0, [0, 0, -1], [0, 0, -1])).toBe(0);
  });
  it("picks a cell as often as its weight, and none when nothing agrees", () => {
    const w = [0.1, 0.4, 0, 0.5];
    const n = 1000;
    const seen = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) seen[upsamplePick(w, (i + 0.5) / n)]!++;
    expect(seen.map((c) => c / n)).toEqual([0.1, 0.4, 0, 0.5]);
    expect(upsamplePick([0, 0, 0, 0], 0.5)).toBe(-1);
  });
  it("takes the shadow ratio as shadowed over unshadowed luminance, 1 where nothing lights", () => {
    expect(ratio(1, 4)).toBe(0.25);
    expect(ratio(0, 0)).toBe(1);
  });
});

describe("the shade kernel", () => {
  it("reads the samples, writes the raw lighting as half floats clamped to their range", () => {
    expect(SHADE_KERNEL.code).toContain("@group(0) @binding(2) var<storage, read> samples: array<MlSample>;");
    expect(SHADE_KERNEL.code).toContain("@group(0) @binding(3) var<storage, read_write> raw: array<vec4u>;");
    expect(SHADE_KERNEL.code).toContain(`vec3f(${HALF_MAX}.0)`);
    expect(SHADE_KERNEL.code).toContain("(smp.light & ML_SAMPLE_BLOCKED) == 0u");
  });
  it("records one dispatch over the viewport, nothing made on a steady frame", () => {
    const gpu = fakeGpu();
    const shade = new Shade(gpu.device);
    const b = (label: string) => ({ label, destroy() {} });
    const inputs: ShadeInputs = { params: b("p"), lights: b("l"), samples: b("s"), raw: b("r"), depth: {}, normals: {}, reflectivity: {}, ltc: b("ltc"), cookieAtlas: { atlas: 1 }, cookieSampler: {}, version: 3 };
    shade.encode(gpu.encoder(), inputs, 1707, 960);
    const made = gpu.made.length;
    const enc = gpu.encoder();
    shade.encode(enc, inputs, 1707, 960);
    expect(gpu.made.length).toBe(made);
    expect(enc.log).toEqual(["begin", "pipeline main", "group", `dispatch ${Math.ceil(1707 / 8) * Math.ceil(960 / 8)} 1`, "end"]);
    expect(gpu.groups.at(-1)!.entries.map((e) => e.binding)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});
