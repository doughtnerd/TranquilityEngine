// ADR 0783 §2–§3 (D37): the light grid's CPU side on a recording device (the kernels only run in a browser; their cell
// maths are tested in gridMath.test.ts). The grid's sizes, the pool at every tier, the pass it records (counters
// cleared, the coarse pass, the four slabs nearest first, the lists), its bindings against the kernel's declarations,
// and nothing made on the device in a steady frame.
import { describe, expect, it } from "vitest";
import { MANY_LIGHTS_TIERS } from "../lights/manyLightRules";
import { fakeGpu } from "./fakeGpu.testSupport";
import { CELL, COARSE_CAPACITY, COUNTERS, GRID_SLICES, LIST } from "./layout";
import { gridPoolCapacity, gridSize, LIGHT_GRID_KERNEL, LightGrid, MAX_CELL_LIGHTS, type LightGridInputs } from "./lightGrid";

function inputs(version = 1, tag = ""): LightGridInputs {
  const b = (label: string) => ({ label: label + tag, destroy() {} });
  return { params: b("params"), lights: b("lights"), chain: b("chain"), samples: b("samples"), version };
}

describe("the grid's size", () => {
  it("at the spike's 1707 × 960 (D37)", () => {
    expect(gridSize(1707, 960)).toEqual({ tilesX: 54, tilesY: 30, coarseX: 7, coarseY: 4, cells: 54 * 30 * GRID_SLICES, coarseCells: 7 * 4 * 4, listTilesX: 214, listTilesY: 120 });
  });
  it("is never empty", () => {
    expect(gridSize(1, 1)).toMatchObject({ tilesX: 1, tilesY: 1, coarseX: 1, coarseY: 1, cells: GRID_SLICES, coarseCells: 4 });
  });
  it("gives the pool the tier's indices a cell, at every tier", () => {
    const cells = gridSize(1707, 960).cells;
    for (const tier of Object.values(MANY_LIGHTS_TIERS)) expect(gridPoolCapacity(cells, tier)).toBe(cells * tier.poolPerCell);
    // Medium at 960p: 51,840 cells × 24 = 1.24 M indices (5 MB), past the spike's 848 k for 1,000 lights.
    expect(gridPoolCapacity(cells, MANY_LIGHTS_TIERS.medium)).toBeGreaterThan(848_064);
  });
  it("holds every tier's cell cap in the kernel's workgroup list", () => {
    for (const tier of Object.values(MANY_LIGHTS_TIERS)) expect(tier.cellLights).toBeLessThanOrEqual(MAX_CELL_LIGHTS);
    expect(LIGHT_GRID_KERNEL.code).toContain(`var<workgroup> kept: array<u32, ${MAX_CELL_LIGHTS}>`);
  });
});

describe("LightGrid on a device", () => {
  it("makes its buffers for its largest viewport, at every tier", () => {
    for (const tier of Object.values(MANY_LIGHTS_TIERS)) {
      const gpu = fakeGpu();
      const grid = new LightGrid(gpu.device, 1920, 1080, tier);
      const g = gridSize(1920, 1080);
      expect(grid.poolCapacity).toBe(g.cells * tier.poolPerCell);
      const size = (label: string) => gpu.buffers.find((b) => b.label === `many lights ${label}`)!.size;
      expect(size("pool")).toBe(grid.poolCapacity * 4);
      expect(size("cells")).toBe(g.cells * CELL.WORDS * 4);
      expect(size("coarse lists")).toBe(g.coarseCells * COARSE_CAPACITY * 4);
      expect(size("lists")).toBe(g.listTilesX * g.listTilesY * LIST.WORDS * 4);
      expect(size("counters")).toBe(COUNTERS.WORDS * 4);
    }
  });
  it("refuses a cap past the kernel's list, and a viewport past its largest", () => {
    const gpu = fakeGpu();
    expect(() => new LightGrid(gpu.device, 64, 64, { cellLights: MAX_CELL_LIGHTS + 1, poolPerCell: 8 })).toThrow(/passes/);
    const grid = new LightGrid(gpu.device, 64, 64, MANY_LIGHTS_TIERS.low);
    expect(() => grid.encode(gpu.encoder(), inputs(), 65, 64)).toThrow(/passes/);
  });
  it("clears the counters, then records coarse, the slabs nearest first and the lists in one pass", () => {
    const gpu = fakeGpu();
    const grid = new LightGrid(gpu.device, 1920, 1080, MANY_LIGHTS_TIERS.medium);
    const enc = gpu.encoder();
    grid.encode(enc, inputs(), 1707, 960);
    expect(enc.log[0]).toBe("clear many lights counters");
    expect(enc.log.filter((l) => l.startsWith("pipeline"))).toEqual(["pipeline coarse", "pipeline grid0", "pipeline grid1", "pipeline grid2", "pipeline grid3", "pipeline lists"]);
    const g = gridSize(1707, 960);
    const groups = enc.log.filter((l) => l.startsWith("dispatch")).map((l) => l.split(" ").slice(1).map(Number) as [number, number]);
    const wanted = [g.coarseCells, ...Array(4).fill((g.cells / GRID_SLICES) * 8), g.listTilesX * g.listTilesY];
    groups.forEach(([x, y], i) => {
      expect(x * y).toBeGreaterThanOrEqual(wanted[i]!);
      expect(x * y - wanted[i]!).toBeLessThan(x);
    });
    expect(enc.log.filter((l) => l === "begin")).toHaveLength(1);
  });
  it("binds what each binding of the kernel declares", () => {
    const gpu = fakeGpu();
    const grid = new LightGrid(gpu.device, 640, 480, MANY_LIGHTS_TIERS.high);
    grid.encode(gpu.encoder(), inputs(), 640, 480);
    const entries = gpu.groups[0]!.entries.map((e) => (e.resource as { buffer: { label: string } }).buffer.label);
    expect(entries).toEqual(["params", "lights", "many lights coarse counts", "many lights coarse lists", "many lights cells", "many lights pool", "many lights counters", "chain", "samples", "many lights lists"]);
    const declared = [...LIGHT_GRID_KERNEL.code.matchAll(/@binding\((\d+)\) var<storage, (read|read_write)>/g)].map((m) => [Number(m[1]), m[2] === "read" ? "read" : "storage"]);
    expect(declared).toEqual(LIGHT_GRID_KERNEL.bindings.map((b) => [b.binding, b.kind]));
  });
  it("makes nothing in a steady frame; a new input version makes one bind group", () => {
    const gpu = fakeGpu();
    const grid = new LightGrid(gpu.device, 1920, 1080, MANY_LIGHTS_TIERS.medium);
    const first = inputs(1);
    grid.encode(gpu.encoder(), first, 1707, 960);
    const made = gpu.made.length;
    for (let f = 0; f < 10; f++) grid.encode(gpu.encoder(), first, f % 2 ? 1707 : 1280, 960);
    expect(gpu.made.length).toBe(made);
    grid.encode(gpu.encoder(), inputs(2, " grown"), 1707, 960);
    expect(gpu.made.slice(made)).toEqual(["createBindGroup"]);
    expect((gpu.groups.at(-1)!.entries[1]!.resource as { buffer: { label: string } }).buffer.label).toBe("lights grown");
  });
  it("frees its buffers", () => {
    const gpu = fakeGpu();
    new LightGrid(gpu.device, 64, 64, MANY_LIGHTS_TIERS.low).dispose();
    expect(gpu.buffers.every((b) => b.destroyed)).toBe(true);
  });
});
