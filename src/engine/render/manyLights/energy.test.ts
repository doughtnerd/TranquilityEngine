// ADR 0783 §11: the lighting's energy, the turn gate's measure. Its rules run as the JavaScript twin of the KSL the
// kernel compiles; the kernel's bindings and its CPU side run on a recording device.
import { describe, expect, it } from "vitest";
import { bindGroupLayoutEntries } from "../gpuKernels/webgpu";
import { ENERGY_KERNEL, ENERGY_MAX, ENERGY_RULES, ENERGY_SCALE, energyBlocks, ManyLightsEnergy } from "./energy";
import { fakeGpu } from "./fakeGpu.testSupport";

const js = ENERGY_RULES.js();
const luminance = js.fn("mlEnergyLuminance") as (c: number[]) => number;
const word = js.fn("mlEnergyWord") as (total: number, n: number) => number;

describe("the lighting's energy (ADR 0783 §11)", () => {
  it("weighs colour by Rec. 709 luminance and gives a block its mean in fixed point, clamped", () => {
    expect(luminance([1, 1, 1])).toBeCloseTo(1, 6);
    expect(luminance([0, 1, 0])).toBeCloseTo(0.7152, 6);
    expect(luminance([-1, 0, 0])).toBe(0);
    expect(word(64 * 2.5, 64)).toBe(2.5 * ENERGY_SCALE);
    expect(word(10, 0)).toBe(10 * ENERGY_SCALE); // no pixel: no divide by zero
    expect(word(1e9, 64)).toBe(ENERGY_MAX * ENERGY_SCALE);
    // The clamp keeps a 4K view's sum within 32 bits.
    expect(energyBlocks(3840, 2160) * ENERGY_MAX * ENERGY_SCALE).toBeLessThan(2 ** 32);
    expect(energyBlocks(17, 8)).toBe(3);
  });

  it("reads both outputs as textures and adds one word a block to the counters", () => {
    expect(ENERGY_KERNEL.code).toContain("atomicAdd(&counters.energy, u32(mlEnergyWord(total, n)));");
    expect(ENERGY_KERNEL.code).toContain("textureLoad(diffuseTex, p, 0).rgb + textureLoad(specularTex, p, 0).rgb");
    expect(bindGroupLayoutEntries(ENERGY_KERNEL.bindings)).toEqual([
      { binding: 0, visibility: 4, buffer: { type: "read-only-storage" } },
      { binding: 1, visibility: 4, texture: { sampleType: "unfilterable-float" } },
      { binding: 2, visibility: 4, texture: { sampleType: "unfilterable-float" } },
      { binding: 3, visibility: 4, buffer: { type: "storage" } },
    ]);
  });

  it("dispatches a thread a block, and makes nothing on a steady frame", () => {
    const gpu = fakeGpu();
    const energy = new ManyLightsEnergy(gpu.device);
    const b = (label: string) => ({ label, destroy() {} });
    const inputs = { params: b("params"), diffuse: { t: "diffuse" }, specular: { t: "specular" }, counters: b("counters"), version: 0 };
    energy.encode(gpu.encoder(), inputs, 1920, 1080);
    const made = gpu.made.length;
    const enc = gpu.encoder();
    energy.encode(enc, inputs, 1920, 1080);
    expect(gpu.made.length).toBe(made);
    expect(enc.log).toEqual(["begin", "pipeline main", "group", `dispatch ${Math.ceil(energyBlocks(1920, 1080) / 64)} 1`, "end"]);
    expect(gpu.groups.at(-1)!.entries.map((e) => e.resource)).toEqual([{ buffer: inputs.params }, { t: "diffuse" }, { t: "specular" }, { buffer: inputs.counters }]);
  });
});
