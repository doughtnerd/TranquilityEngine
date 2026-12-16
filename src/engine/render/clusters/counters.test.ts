// ADR 0781 §7: the cluster counters read back from the GPU a few frames late (`GpuReadback` over a fake device whose
// buffers hold bytes and map once asked), into each view's counters, then summed into a renderer's `ClusterStats`.
import { describe, expect, it } from "vitest";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { ClusterCounterReadback, ClusterStats, clusterStatsOf, gatherClusterStats } from "./counters";
import { COUNTERS } from "./layout";

/** A buffer whose bytes the fake encoder copies; mapping resolves at once, reading what it holds then. */
interface FakeBuffer extends GpuBuffer {
  readonly bytes: Uint8Array;
  maps: number;
  destroyed: boolean;
}

function fakeGpu() {
  const made: FakeBuffer[] = [];
  const device = {
    createBuffer: ({ size }: { size: number }) => {
      const bytes = new Uint8Array(size);
      const b: FakeBuffer = {
        bytes,
        maps: 0,
        destroyed: false,
        destroy: () => void (b.destroyed = true),
        mapAsync: async () => void b.maps++,
        getMappedRange: () => bytes.slice().buffer,
        unmap: () => {},
      };
      made.push(b);
      return b;
    },
  } as unknown as GpuDevice;
  const copies: number[] = [];
  const clears: [number, number][] = [];
  const encoder = {
    copyBufferToBuffer: (source: FakeBuffer, so: number, target: FakeBuffer, to: number, size: number) => {
      copies.push(size);
      target.bytes.set(source.bytes.subarray(so, so + size), to);
    },
    clearBuffer: (buffer: FakeBuffer, offset = 0, size = buffer.bytes.byteLength - offset) => {
      clears.push([offset, size]);
      buffer.bytes.fill(0, offset, offset + size);
    },
  } as unknown as GpuEncoder;
  const waiting: (() => void)[] = [];
  const commands: GpuCommands = {
    record: (work) => work(encoder),
    write: () => {},
    submitted: (done) => void waiting.push(done),
  };
  /** The frame's submit: what waited on it runs, and the maps it started settle. */
  const submit = async () => {
    for (const done of waiting.splice(0)) done();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { device, made, copies, clears, commands, submit };
}

/** A scene's counters buffer: per view, `COUNTERS.WORDS` words. */
function countersBuffer(gpu: ReturnType<typeof fakeGpu>, views: number): { buffer: FakeBuffer; set(view: number, values: Partial<Record<keyof typeof COUNTERS, number>>): void } {
  const buffer = gpu.device.createBuffer({ size: views * COUNTERS.WORDS * 4, usage: 0 }) as FakeBuffer;
  const words = new Uint32Array(buffer.bytes.buffer);
  return {
    buffer,
    set: (view, values) => {
      for (const [k, v] of Object.entries(values)) words[view * COUNTERS.WORDS + (COUNTERS[k as keyof typeof COUNTERS] as number)] = v;
    },
  };
}

describe("cluster counters, read back (ADR 0781 §7)", () => {
  it("are zeros until a copy is submitted and mapped, then each view's own words, in the same object", async () => {
    const gpu = fakeGpu();
    const src = countersBuffer(gpu, 2);
    const readback = new ClusterCounterReadback(gpu.device, 2);
    const c0 = readback.counters(0), c1 = readback.counters(1);
    expect(c0).toEqual({ visibleInstances: 0, visibleClusters: 0, triangles: 0, testedClusters: 0, droppedNodes: 0, droppedClusters: 0, droppedVisible: 0 });
    src.set(0, { VISIBLE_INSTANCES: 3, VISIBLE_CLUSTERS: 40, TRIANGLES: 4800, TESTED_CLUSTERS: 90, DROPPED_NODES: 1, DROPPED_CLUSTERS: 2, DROPPED_VISIBLE: 5 });
    src.set(1, { VISIBLE_INSTANCES: 2, VISIBLE_CLUSTERS: 7, TRIANGLES: 600 });
    readback.request(gpu.commands, src.buffer);
    expect(gpu.copies).toEqual([2 * COUNTERS.WORDS * 4]); // every view in one copy
    expect(c0.visibleClusters).toBe(0); // recorded, not yet submitted
    await gpu.submit();
    expect(readback.counters(0)).toBe(c0);
    expect(c0).toEqual({ visibleInstances: 3, visibleClusters: 40, triangles: 4800, testedClusters: 90, droppedNodes: 1, droppedClusters: 2, droppedVisible: 5 });
    expect(c1).toMatchObject({ visibleInstances: 2, visibleClusters: 7, triangles: 600, droppedVisible: 0 });
  });

  it("reads what the buffer held when copied, not what it holds later; a view reused starts at zero", async () => {
    const gpu = fakeGpu();
    const src = countersBuffer(gpu, 1);
    const readback = new ClusterCounterReadback(gpu.device, 1);
    src.set(0, { VISIBLE_CLUSTERS: 10 });
    readback.request(gpu.commands, src.buffer);
    src.set(0, { VISIBLE_CLUSTERS: 99 }); // this frame's culling, after the copy
    await gpu.submit();
    expect(readback.counters(0).visibleClusters).toBe(10);
    readback.reset(0);
    expect(readback.counters(0).visibleClusters).toBe(0);
  });

  it("skips a frame's copy while every staging buffer is still mapping, and copies again once one is free", async () => {
    const gpu = fakeGpu();
    const src = countersBuffer(gpu, 1);
    const readback = new ClusterCounterReadback(gpu.device, 1);
    for (let f = 0; f < 4; f++) readback.request(gpu.commands, src.buffer); // never submitted: three in flight, the fourth skipped
    expect(gpu.copies).toHaveLength(3);
    await gpu.submit();
    src.set(0, { TRIANGLES: 128 });
    readback.request(gpu.commands, src.buffer);
    expect(gpu.copies).toHaveLength(4);
    await gpu.submit();
    expect(readback.counters(0).triangles).toBe(128);
  });

  it("sum into a renderer's stats over the views it drew, replacing the last frame's", async () => {
    const gpu = fakeGpu();
    const src = countersBuffer(gpu, 3);
    const readback = new ClusterCounterReadback(gpu.device, 3);
    src.set(0, { VISIBLE_INSTANCES: 5, VISIBLE_CLUSTERS: 50, TRIANGLES: 6000 });
    src.set(1, { VISIBLE_INSTANCES: 4, VISIBLE_CLUSTERS: 20, TRIANGLES: 2000 });
    src.set(2, { VISIBLE_INSTANCES: 100, VISIBLE_CLUSTERS: 100, TRIANGLES: 100 }); // a view this frame didn't draw
    readback.request(gpu.commands, src.buffer);
    await gpu.submit();
    const owner = {};
    const stats = clusterStatsOf(owner);
    expect(clusterStatsOf(owner)).toBe(stats);
    expect(clusterStatsOf({})).not.toBe(stats);
    expect(stats).toMatchObject({ visibleInstances: 0, visibleClusters: 0, triangles: 0 });
    gatherClusterStats(readback, [0, 1], stats);
    expect(stats).toMatchObject({ visibleInstances: 9, visibleClusters: 70, triangles: 8000 });
    gatherClusterStats(readback, [1], stats);
    expect(stats).toMatchObject({ visibleInstances: 4, visibleClusters: 20, triangles: 2000 });
    gatherClusterStats(readback, [], stats);
    expect(stats).toMatchObject({ visibleInstances: 0, visibleClusters: 0, triangles: 0 });
    expect(new ClusterStats()).toMatchObject({ visibleInstances: 0, visibleClusters: 0, triangles: 0 });
  });

  it("destroys its staging buffers when disposed", () => {
    const gpu = fakeGpu();
    const readback = new ClusterCounterReadback(gpu.device, 1);
    readback.dispose();
    expect(gpu.made).toHaveLength(3);
    expect(gpu.made.every((b) => b.destroyed)).toBe(true);
  });

  it("read streaming's marks after the views' counters, clear them once copied and keep them when a copy is skipped", async () => {
    const gpu = fakeGpu();
    const views = 2, marks = 4;
    const buffer = gpu.device.createBuffer({ size: (views * COUNTERS.WORDS + marks) * 4, usage: 0 }) as FakeBuffer;
    const words = new Uint32Array(buffer.bytes.buffer);
    const readback = new ClusterCounterReadback(gpu.device, views, marks);
    expect([...readback.marks]).toEqual([0, 0, 0, 0]);
    words[views * COUNTERS.WORDS + 1] = 0b1010;
    words[views * COUNTERS.WORDS + 3] = 0x80000000;
    words[COUNTERS.TRIANGLES] = 7;
    readback.request(gpu.commands, buffer);
    expect(gpu.copies).toEqual([(views * COUNTERS.WORDS + marks) * 4]); // counters and marks in one copy
    expect(gpu.clears).toEqual([[views * COUNTERS.WORDS * 4, marks * 4]]); // the marks only, after the copy
    expect(words[COUNTERS.TRIANGLES]).toBe(7);
    expect(readback.marksRead).toBe(0);
    await gpu.submit();
    expect([...readback.marks]).toEqual([0, 0b1010, 0, 0x80000000]);
    expect(readback.marksRead).toBe(1);
    expect(readback.counters(0).triangles).toBe(7);
    // Every staging buffer busy: no copy, and the marks aren't cleared, so they wait for the next copy.
    words[views * COUNTERS.WORDS] = 1;
    readback.request(gpu.commands, buffer);
    readback.request(gpu.commands, buffer);
    readback.request(gpu.commands, buffer);
    words[views * COUNTERS.WORDS + 2] = 4;
    readback.request(gpu.commands, buffer);
    expect(gpu.copies).toHaveLength(4);
    expect(gpu.clears).toHaveLength(4);
    expect(words[views * COUNTERS.WORDS + 2]).toBe(4); // set after the last copy, kept
  });
});
