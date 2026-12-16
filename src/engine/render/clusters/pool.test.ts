// ADR 0781 §3: the geometry pool, driven through `ClusterPool` with a fake device and fake recorded commands that keep
// each buffer's bytes, so what a page's upload and a growth's copy leave in the pool is read back as the GPU would.
import { describe, expect, it } from "vitest";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { ClusterPool } from "./pool";

class FakeBuffer implements GpuBuffer {
  readonly bytes: Uint8Array;
  destroyed = false;
  constructor(
    readonly size: number,
    readonly label: string,
  ) {
    this.bytes = new Uint8Array(size);
  }
  destroy(): void {
    this.destroyed = true;
  }
  get words(): Uint32Array {
    return new Uint32Array(this.bytes.buffer);
  }
}

interface Op {
  readonly op: "write" | "copy";
  readonly target: FakeBuffer;
  readonly offset: number;
  readonly size: number;
  readonly source?: FakeBuffer;
}

function fakeGpu() {
  const buffers: FakeBuffer[] = [];
  const log: Op[] = [];
  const pending: (() => void)[] = [];
  const device = {
    createBuffer: (d: { size: number; label?: string }) => {
      const b = new FakeBuffer(d.size, d.label ?? "");
      buffers.push(b);
      return b;
    },
    queue: {
      writeBuffer: () => {
        throw new Error("the pool writes through its commands");
      },
      submit: () => {},
    },
  } as unknown as GpuDevice;
  const encoder = {
    copyBufferToBuffer(source: FakeBuffer, sourceOffset: number, target: FakeBuffer, targetOffset: number, size: number) {
      if (source.destroyed || target.destroyed) throw new Error("copy with a destroyed buffer");
      target.bytes.set(source.bytes.subarray(sourceOffset, sourceOffset + size), targetOffset);
      log.push({ op: "copy", source, target, offset: targetOffset, size });
    },
  } as unknown as GpuEncoder;
  const commands: GpuCommands = {
    record: (work) => work(encoder),
    write: (buffer, offset, view) => {
      const target = buffer as FakeBuffer;
      if (target.destroyed) throw new Error("write to a destroyed buffer");
      target.bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), offset);
      log.push({ op: "write", target, offset, size: view.byteLength });
    },
    submitted: (done) => {
      pending.push(done);
    },
  };
  return { device, commands, buffers, log, submit: () => pending.splice(0).forEach((d) => d()) };
}

/** A page of `words` words, each its word index plus `seed`. */
function page(words: number, seed: number): Uint8Array {
  const w = new Uint32Array(words);
  for (let i = 0; i < words; i++) w[i] = seed + i;
  return new Uint8Array(w.buffer);
}

const KB = 1024;

describe("ClusterPool", () => {
  it("places pages in word ranges and uploads their bytes there", () => {
    const gpu = fakeGpu();
    const pool = new ClusterPool(gpu.device, 1024 * KB);
    const a = pool.addPage(page(10, 1000), gpu.commands)!;
    const b = pool.addPage(page(6, 5000), gpu.commands)!;
    expect(a).toEqual({ word: 0, words: 10 });
    expect(b).toEqual({ word: 10, words: 6 });
    expect(pool.usedBytes).toBe(64);
    expect(pool.capacityBytes).toBe(1024 * KB);
    const words = (pool.buffer as FakeBuffer).words;
    expect(words[0]).toBe(1000);
    expect(words[9]).toBe(1009);
    expect(words[10]).toBe(5000);
    expect(words[15]).toBe(5005);
    expect(gpu.log).toEqual([
      { op: "write", target: pool.buffer, offset: 0, size: 40 },
      { op: "write", target: pool.buffer, offset: 40, size: 24 },
    ]);
  });

  it("grows toward its capacity, copying the old contents first and destroying the old buffer once submitted", () => {
    const gpu = fakeGpu();
    const pool = new ClusterPool(gpu.device, 1024 * KB);
    const first = pool.buffer as FakeBuffer;
    expect(pool.version).toBe(0);
    pool.addPage(page(10 * KB, 7), gpu.commands); // 40 KB
    expect(pool.buffer).toBe(first);
    gpu.log.length = 0;
    const big = pool.addPage(page(100 * KB, 900_000), gpu.commands)!; // 400 KB: past whatever it started with
    const grown = pool.buffer as FakeBuffer;
    expect(grown).not.toBe(first);
    expect(pool.version).toBe(1);
    expect(grown.size).toBeGreaterThanOrEqual(440 * KB);
    expect(grown.size).toBeLessThanOrEqual(1024 * KB);
    // The copy of everything the old buffer held comes before the new page's write.
    expect(gpu.log[0]).toEqual({ op: "copy", source: first, target: grown, offset: 0, size: first.size });
    expect(gpu.log[1]).toEqual({ op: "write", target: grown, offset: big.word * 4, size: 400 * KB });
    expect(first.destroyed).toBe(false);
    gpu.submit();
    expect(first.destroyed).toBe(true);
    const words = grown.words;
    expect(words[0]).toBe(7);
    expect(words[10 * KB - 1]).toBe(7 + 10 * KB - 1);
    expect(words[big.word]).toBe(900_000);
    expect(words[big.word + 100 * KB - 1]).toBe(900_000 + 100 * KB - 1);
  });

  it("never grows past its capacity, and refuses a page that doesn't fit without changing anything", () => {
    const gpu = fakeGpu();
    const pool = new ClusterPool(gpu.device, 256);
    expect(pool.addPage(page(40, 1), gpu.commands)).toEqual({ word: 0, words: 40 });
    const version = pool.version;
    const buffer = pool.buffer;
    gpu.log.length = 0;
    expect(pool.addPage(page(25, 2), gpu.commands)).toBeNull();
    expect(gpu.log).toEqual([]);
    expect(pool.usedBytes).toBe(160);
    expect(pool.version).toBe(version);
    expect(pool.buffer).toBe(buffer);
    expect((pool.buffer as FakeBuffer).size).toBeLessThanOrEqual(256);
    // What still fits goes in, up to the last byte.
    expect(pool.addPage(page(24, 3), gpu.commands)).toEqual({ word: 40, words: 24 });
    expect(pool.usedBytes).toBe(256);
    expect((pool.buffer as FakeBuffer).size).toBe(256);
    expect(pool.addPage(page(1, 4), gpu.commands)).toBeNull();
  });

  it("reuses a freed range", () => {
    const gpu = fakeGpu();
    const pool = new ClusterPool(gpu.device, 64 * KB);
    const a = pool.addPage(page(16, 1), gpu.commands)!;
    pool.addPage(page(16, 2), gpu.commands);
    pool.removePage(a);
    expect(pool.usedBytes).toBe(64);
    expect(pool.addPage(page(8, 3), gpu.commands)).toEqual({ word: 0, words: 8 });
    expect(pool.addPage(page(8, 4), gpu.commands)).toEqual({ word: 8, words: 8 });
    expect(pool.addPage(page(8, 5), gpu.commands)).toEqual({ word: 32, words: 8 });
    expect(pool.usedBytes).toBe(160);
  });

  it("makes its buffers with the factory it was given, and destroys the buffer once disposed work is submitted", () => {
    const gpu = fakeGpu();
    const labels: string[] = [];
    const pool = new ClusterPool(gpu.device, 1024 * KB, (size, label) => {
      labels.push(label);
      return new FakeBuffer(size, label);
    });
    pool.addPage(page(100 * KB, 0), gpu.commands);
    expect(labels.length).toBe(2); // the first buffer and the grown one
    expect(gpu.buffers).toEqual([]);
    const buffer = pool.buffer as FakeBuffer;
    pool.dispose(gpu.commands);
    expect(buffer.destroyed).toBe(false);
    gpu.submit();
    expect(buffer.destroyed).toBe(true);
  });
});
