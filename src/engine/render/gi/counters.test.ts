// ADR 0784 §11: GI's counters read back from the GPU a few frames late (`GpuReadback` over a fake device).
import { describe, expect, it } from "vitest";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { GiCounterReadback } from "./counters";
import { GI_COUNTERS } from "./layout";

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

describe("GI's counters", () => {
  it("read each word into its field", async () => {
    const gpu = fakeGpu();
    const r = new GiCounterReadback(gpu.device);
    const { b, words } = gpu.buffer(GI_COUNTERS.WORDS);
    for (let k = 0; k < GI_COUNTERS.WORDS; k++) words[k] = 10 + k;
    r.request(gpu.commands, b);
    await gpu.submit();
    expect(r.counters).toEqual({ facesLit: 10, probesTraced: 11, probesMoved: 12, probesInvalid: 13, raysScreen: 14, raysField: 15, raysWorldProbe: 16, raysSky: 17, reflectionRays: 18, historyResets: 19, screenProbes: 20, adaptiveProbes: 21, facesSkipped: 22, probesSkipped: 23 });
  });
});
