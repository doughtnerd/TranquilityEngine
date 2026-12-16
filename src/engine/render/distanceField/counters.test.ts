// ADR 0784 §11: the field's counters read back from the GPU a few frames late (`GpuReadback` over a fake device
// whose buffers hold bytes and map once asked), with the field's CPU counts beside them.
import { describe, expect, it } from "vitest";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { FieldCounterReadback } from "./counters";
import { FIELD_COUNTERS } from "./layout";

interface FakeBuffer extends GpuBuffer {
  readonly bytes: Uint8Array;
}

function fakeGpu() {
  const device = {
    createBuffer: ({ size }: { size: number }) => {
      const bytes = new Uint8Array(size);
      const b = { bytes, destroy: () => {}, mapAsync: async () => {}, getMappedRange: () => bytes.slice().buffer, unmap: () => {} };
      return b as unknown as FakeBuffer;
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
  const buffer = (words: number) => {
    const b = device.createBuffer({ size: words * 4, usage: 0 }) as FakeBuffer;
    return { b, words: new Uint32Array(b.bytes.buffer) };
  };
  return { device, commands, submit, buffer };
}

describe("the field's counters", () => {
  it("read zeros until the first readback, then the GPU's words, with the mean steps a ray", async () => {
    const gpu = fakeGpu();
    const r = new FieldCounterReadback(gpu.device);
    expect(r.counters.bricksMerged).toBe(0);
    const { b, words } = gpu.buffer(FIELD_COUNTERS.WORDS);
    words[FIELD_COUNTERS.BRICKS_MERGED] = 120;
    words[FIELD_COUNTERS.BRICKS_STASHED] = 7;
    words[FIELD_COUNTERS.BRICKS_RESTORED] = 3;
    words[FIELD_COUNTERS.BRICKS_PENDING] = 40;
    words[FIELD_COUNTERS.PAIRS_TESTED] = 900;
    words[FIELD_COUNTERS.PAIRS_KEPT] = 300;
    words[FIELD_COUNTERS.RAYS_SHADOW] = 1000;
    words[FIELD_COUNTERS.RAYS_RADIANCE] = 600;
    words[FIELD_COUNTERS.RAY_STEPS] = 32000;
    words[FIELD_COUNTERS.RAYS_UNKNOWN] = 5;
    words[FIELD_COUNTERS.RAYS_MISSED] = 400;
    r.request(gpu.commands, b);
    expect(r.counters.bricksMerged).toBe(0); // not before the submit
    await gpu.submit();
    expect(r.counters).toMatchObject({ bricksMerged: 120, bricksStashed: 7, bricksRestored: 3, bricksPending: 40, pairsTested: 900, pairsKept: 300, raysShadow: 1000, raysRadiance: 600, raysUnknown: 5, raysMissed: 400, meanSteps: 20 });
  });

  it("keep the CPU's counts beside them, in the same object", async () => {
    const gpu = fakeGpu();
    const r = new FieldCounterReadback(gpu.device);
    const before = r.counters;
    r.setCpu({ instances: 50, instancesWithoutField: 2, atlasBytes: 1 << 20, meshesAtMip: 3, meshesDropped: 1 });
    const { b } = gpu.buffer(FIELD_COUNTERS.WORDS);
    r.request(gpu.commands, b);
    await gpu.submit();
    expect(r.counters).toBe(before);
    expect(r.counters).toMatchObject({ instances: 50, instancesWithoutField: 2, atlasBytes: 1 << 20, meshesAtMip: 3, meshesDropped: 1, meanSteps: 0 });
  });
});
