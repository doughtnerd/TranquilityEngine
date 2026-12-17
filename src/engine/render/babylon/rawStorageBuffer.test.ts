/**
 * A raw GPU buffer bound by Babylon draws as a storage buffer (`rawStorageBuffer.ts`): Babylon's bind-group builder
 * (`WebGPUCacheBindGroups`, which every WebGPU draw goes through) binds it whole. The virtual shadow receivers' buffers
 * used to bind 0 bytes: every lit draw's bind group was invalid and the scene view showed only the fog colour.
 */
import { describe, expect, it } from "vitest";
import { WebGPUCacheBindGroups } from "@babylonjs/core/Engines/WebGPU/webgpuCacheBindGroups.js";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import { rawStorageBuffer } from "./rawStorageBuffer";

/** A GPU buffer of `size` bytes, as the device makes them. */
function gpuBuffer(size: number): GpuBuffer & { size: number } {
  return { size, destroy: () => {} };
}

interface BufferEntry {
  binding: number;
  resource: { buffer?: unknown; size?: number };
}

/** The entries Babylon's bind-group builder gives the device for a draw binding `buffer` as storage buffer `name`. */
function boundEntries(name: string, buffer: ReturnType<typeof rawStorageBuffer>): BufferEntry[] {
  const made: BufferEntry[][] = [];
  const device = { createBindGroup: (d: { entries: BufferEntry[] }) => (made.push(d.entries.map((e) => ({ binding: e.binding, resource: { ...e.resource } }))), d) };
  const cache = new WebGPUCacheBindGroups(device as never, {} as never, { dbgSanityChecks: false } as never);
  cache.disabled = true;
  const pipeline = {
    shaderProcessingContext: {
      bufferNames: [name],
      samplerNames: [],
      textureNames: [],
      bindGroupLayoutEntries: [[{ binding: 0, buffer: { type: "read-only-storage" } }]],
      bindGroupEntries: [[{ binding: 0, resource: {} }]],
      bindGroupLayoutEntryInfo: [[{ name }]],
    },
    bindGroupLayouts: { 0: [{}] },
  };
  const draw = { buffers: { [name]: buffer.getBuffer() }, isDirty: () => true, resetIsDirty: () => {} };
  const material = { textureState: 0, samplers: {}, textures: {}, isDirty: false, updateId: 0 };
  cache.getBindGroups(pipeline as never, draw as never, material as never);
  return made[0]!;
}

describe("rawStorageBuffer", () => {
  it("is bound whole by Babylon's draws: its size, not 0", () => {
    const buffer = gpuBuffer(4096);
    const [entry] = boundEntries("vsmPageTable", rawStorageBuffer(buffer));
    expect(entry!.resource.buffer).toBe(buffer);
    expect(entry!.resource.size).toBe(4096);
  });

  it("binds each buffer at its own size", () => {
    expect(boundEntries("a", rawStorageBuffer(gpuBuffer(16)))[0]!.resource.size).toBe(16);
    expect(boundEntries("b", rawStorageBuffer(gpuBuffer(1 << 20)))[0]!.resource.size).toBe(1 << 20);
  });

  it("refuses a buffer without a size (it would bind 0 bytes)", () => {
    expect(() => rawStorageBuffer({ destroy: () => {} })).toThrow(/size/);
  });

  it("is never released by Babylon: its owner destroys it", () => {
    let destroyed = 0;
    const data = rawStorageBuffer({ size: 64, destroy: () => void destroyed++ } as GpuBuffer).getBuffer();
    expect(data.references).toBe(Infinity);
    expect(destroyed).toBe(0);
  });
});
