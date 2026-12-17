// ADR 0784 §6 (T39): the opaque colour kept for the next frame's screen traces. The copy and its mips are recorded each
// frame over the view's corner of the camera's allocated size; a steady frame makes and writes nothing.
import { describe, expect, it } from "vitest";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import { COLOR_HISTORY_MIPS, ColorHistory } from "./colorHistory";
import type { GiDevice } from "./create";

function fake() {
  const calls: string[] = [];
  const writes: Uint32Array[] = [];
  const groups: { label: string; entries: { binding: number; resource: unknown }[] }[] = [];
  const textures: { size: number[]; mipLevelCount: number; format: string }[] = [];
  const device = {
    createBuffer: (d: { label: string }) => (calls.push("createBuffer"), { label: d.label, destroy() {} }) as unknown as GpuBuffer,
    createTexture(d: { size: number[]; mipLevelCount: number; format: string }) {
      calls.push("createTexture");
      textures.push(d);
      return { createView: (v?: { baseMipLevel: number }) => `level${v?.baseMipLevel ?? "all"}`, destroy() {} };
    },
    createShaderModule: () => (calls.push("createShaderModule"), {}),
    createComputePipeline: (d: { compute: { entryPoint: string } }) => (calls.push("createComputePipeline"), { label: d.compute.entryPoint, getBindGroupLayout: () => d.compute.entryPoint }),
    createBindGroup: (d: { label: string; entries: { binding: number; resource: unknown }[] }) => (calls.push("createBindGroup"), groups.push(d), d.label),
    createSampler: () => ({}),
    createCommandEncoder: () => {
      throw new Error("records into the caller's encoder");
    },
    queue: {
      writeBuffer(_b: unknown, _o: number, data: ArrayBuffer, offset: number, size: number) {
        calls.push("writeBuffer");
        writes.push(new Uint32Array(data.slice(offset, offset + size)));
      },
      submit() {},
    },
  } as unknown as GiDevice;
  const log: string[] = [];
  const encoder = {
    beginComputePass: () => ({
      setPipeline: (p: { label: string }) => log.push(p.label),
      setBindGroup: (_g: number, group: string) => log.push(`group ${group}`),
      dispatchWorkgroups: (x: number, y: number) => log.push(`dispatch ${x}x${y}`),
      end: () => log.push("end"),
    }),
  } as unknown as GpuEncoder;
  return { device, calls, writes, groups, textures, log, encoder };
}

describe("ColorHistory (ADR 0784 T39)", () => {
  it("copies the view's corner and fills its mips, each from the level above", () => {
    const f = fake();
    const h = new ColorHistory(f.device);
    expect(h.view).toBeNull();
    h.encode(f.encoder, "frame0", 100, 60, 128, 64);
    expect(f.textures).toEqual([expect.objectContaining({ size: [128, 64, 1], format: "rgba16float", mipLevelCount: COLOR_HISTORY_MIPS + 1 })]);
    expect(h.mips).toBe(COLOR_HISTORY_MIPS);
    expect(h.view).toBe("levelall");
    // Level 0 from the frame's image, then level k from level k - 1, over the view's size halved (rounded up).
    expect(f.log).toEqual([
      "colorCopy", "group gi.colorHistory0", "dispatch 13x8",
      "colorDown",
      "group gi.colorHistory1", "dispatch 7x4",
      "group gi.colorHistory2", "dispatch 4x2",
      "group gi.colorHistory3", "dispatch 2x1",
      "group gi.colorHistory4", "dispatch 1x1",
      "group gi.colorHistory5", "dispatch 1x1",
      "end",
    ]);
    const byLabel = (l: string) => f.groups.find((g) => g.label === l)!.entries.map((e) => e.resource);
    expect(byLabel("gi.colorHistory0").slice(0, 2)).toEqual(["frame0", "level0"]);
    expect(byLabel("gi.colorHistory3").slice(0, 2)).toEqual(["level2", "level3"]);
    // Each level's size and its source's: 100×60, 50×30, 25×15, 13×8, 7×4, 4×2.
    const sizes = f.writes[0]!;
    const at = (k: number) => Array.from(sizes.subarray(k * 64, k * 64 + 4));
    expect(at(0)).toEqual([100, 60, 100, 60]);
    expect(at(1)).toEqual([50, 30, 100, 60]);
    expect(at(3)).toEqual([13, 8, 25, 15]);
    expect(at(5)).toEqual([4, 2, 7, 4]);
  });

  it("makes and writes nothing on a steady frame; a new image or size remakes only what depends on it", () => {
    const f = fake();
    const h = new ColorHistory(f.device);
    h.encode(f.encoder, "frame0", 100, 60, 128, 64);
    const made = f.calls.length;
    for (let i = 0; i < 3; i++) h.encode(f.encoder, "frame0", 100, 60, 128, 64);
    expect(f.calls.length).toBe(made);
    h.encode(f.encoder, "frame1", 100, 60, 128, 64); // the graph rebuilt: a new image
    expect(f.calls.slice(made)).toEqual(["createBindGroup"]);
    h.encode(f.encoder, "frame1", 90, 50, 128, 64); // a dynamic resolution's smaller corner
    expect(f.calls.slice(made + 1)).toEqual(["writeBuffer"]);
    h.encode(f.encoder, "frame1", 90, 50, 256, 128); // a larger camera
    expect(f.calls.slice(made + 2)).toContain("createTexture");
    // No image (the copy wasn't made this frame): nothing recorded.
    f.log.length = 0;
    h.encode(f.encoder, null, 90, 50, 256, 128);
    expect(f.log).toEqual([]);
  });

  it("keeps fewer mips for a small target", () => {
    const f = fake();
    const h = new ColorHistory(f.device);
    h.encode(f.encoder, "frame0", 4, 4, 4, 4);
    expect(h.mips).toBe(2);
    expect(f.textures[0]!.mipLevelCount).toBe(3);
  });
});
