// ADR 0783 §10: a view's many-lights counters read back a few frames late (`GpuReadback` over a fake device whose
// buffers hold bytes and map once asked), into one object updated in place: the pool's stored indices (capped at its
// capacity), the cell and ray counts, the mean visible-list length, and the CPU's light count.
import { describe, expect, it } from "vitest";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { ManyLightsCounterReadback } from "./counters";
import { ENERGY_SCALE } from "./energy";
import { COUNTERS } from "./layout";

interface FakeBuffer extends GpuBuffer {
  readonly bytes: Uint8Array;
  destroyed: boolean;
}

function fakeGpu() {
  const made: FakeBuffer[] = [];
  const device = {
    createBuffer: ({ size }: { size: number }) => {
      const bytes = new Uint8Array(size);
      const b: FakeBuffer = { bytes, destroyed: false, destroy: () => void (b.destroyed = true), mapAsync: async () => {}, getMappedRange: () => bytes.slice().buffer, unmap: () => {} };
      made.push(b);
      return b;
    },
  } as unknown as GpuDevice;
  const encoder = {
    copyBufferToBuffer: (source: FakeBuffer, so: number, target: FakeBuffer, to: number, size: number) => target.bytes.set(source.bytes.subarray(so, so + size), to),
  } as unknown as GpuEncoder;
  const waiting: (() => void)[] = [];
  const commands: GpuCommands = { record: (work) => work(encoder), write: () => {}, submitted: (done) => void waiting.push(done) };
  const submit = async () => {
    for (const done of waiting.splice(0)) done();
    await new Promise((r) => setTimeout(r, 0));
  };
  const source = device.createBuffer({ size: COUNTERS.WORDS * 4, usage: 0 }) as FakeBuffer;
  const words = new Uint32Array(source.bytes.buffer);
  const set = (values: Partial<Record<keyof typeof COUNTERS, number>>) => {
    for (const [k, v] of Object.entries(values)) words[COUNTERS[k as keyof typeof COUNTERS] as number] = v;
  };
  return { device, made, commands, submit, source, set };
}

describe("many-lights counters (ADR 0783 §10)", () => {
  it("are zeros until a copy is submitted and mapped, then the view's words, in the same object", async () => {
    const gpu = fakeGpu();
    const readback = new ManyLightsCounterReadback(gpu.device, 1000);
    const counters = readback.counters;
    gpu.set({ GRID_INDICES: 400, CAPPED_CELLS: 3, POOL_OVERFLOW_CELLS: 1, SKIPPED_CELLS: 50, SAMPLES: 9, RAYS_SCREEN_BLOCKED: 2, RAYS_SCREEN_CLEAR: 5, RAYS_VIRTUAL_MAP: 6, RAYS_DISTANCE_FIELD: 7, RAYS_UNKNOWN: 8, RAYS_DUPLICATE: 10, PAGES_REQUESTED: 11, LIST_ENTRIES: 30, LIST_TILES: 12, HISTORY_RESETS: 13 });
    readback.request(gpu.commands, gpu.source);
    expect(counters.gridIndices).toBe(0);
    await gpu.submit();
    expect(readback.counters).toBe(counters);
    expect(counters).toEqual({
      lights: 0,
      gridIndices: 400,
      cappedCells: 3,
      poolOverflowCells: 1,
      skippedCells: 50,
      samples: 9,
      raysScreenBlocked: 2,
      raysScreenClear: 5,
      raysVirtualMap: 6,
      raysDistanceField: 7,
      raysUnknown: 8,
      raysDuplicate: 10,
      pagesRequested: 11,
      meanListLength: 2.5,
      historyResets: 13,
      referenceFrames: 0,
      energy: 0,
      late: 1,
    });
    // Reference mode's frames are the CPU's (T24), kept through a readback.
    readback.setReferenceFrames(17);
    readback.request(gpu.commands, gpu.source);
    await gpu.submit();
    expect(counters.referenceFrames).toBe(17);
  });
  it("give the lighting's mean luminance over the blocks the frame measured, and how many frames late they are (§11)", async () => {
    const gpu = fakeGpu();
    const readback = new ManyLightsCounterReadback(gpu.device, 10);
    // Frame 0 measures 100 blocks; its words are copied at frame 1, which measures none.
    readback.request(gpu.commands, gpu.source, 100);
    gpu.set({ ENERGY: 100 * 2.5 * ENERGY_SCALE });
    readback.request(gpu.commands, gpu.source, 0);
    await gpu.submit();
    expect(readback.counters.energy).toBeCloseTo(2.5);
    expect(readback.counters.late).toBe(1);
    // Two more frames encode before the next copy arrives: the same counters are three frames old.
    readback.request(gpu.commands, gpu.source, 0);
    readback.request(gpu.commands, gpu.source, 0);
    expect(readback.counters.late).toBe(3);
    await gpu.submit();
    // That copy was of frame 2, which measured nothing: no energy.
    expect(readback.counters.energy).toBe(0);
    expect(readback.counters.late).toBe(1);
  });
  it("count what the pool stored: past its capacity, the capacity", async () => {
    const gpu = fakeGpu();
    const readback = new ManyLightsCounterReadback(gpu.device, 1000);
    gpu.set({ GRID_INDICES: 1500 });
    readback.request(gpu.commands, gpu.source);
    await gpu.submit();
    expect(readback.counters.gridIndices).toBe(1000);
  });
  it("give no mean list length when no tile was listed, and the CPU's light count", async () => {
    const gpu = fakeGpu();
    const readback = new ManyLightsCounterReadback(gpu.device, 10);
    readback.setLights(520);
    readback.request(gpu.commands, gpu.source);
    await gpu.submit();
    expect(readback.counters.meanListLength).toBe(0);
    expect(readback.counters.lights).toBe(520);
  });
  it("skip a frame while every staging buffer is still mapping, and free them", async () => {
    const gpu = fakeGpu();
    const readback = new ManyLightsCounterReadback(gpu.device, 10);
    gpu.set({ SAMPLES: 1 });
    for (let f = 0; f < 4; f++) readback.request(gpu.commands, gpu.source);
    gpu.set({ SAMPLES: 2 });
    await gpu.submit();
    expect(readback.counters.samples).toBe(1);
    readback.request(gpu.commands, gpu.source);
    await gpu.submit();
    expect(readback.counters.samples).toBe(2);
    readback.dispose();
    expect(gpu.made.filter((b) => b !== gpu.source).every((b) => b.destroyed)).toBe(true);
  });
});
