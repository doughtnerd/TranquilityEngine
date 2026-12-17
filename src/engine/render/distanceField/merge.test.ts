// ADR 0784 §2 on a recording device (the kernel itself runs only in a browser; its WGSL is validated with naga): what
// `createDistanceField` makes, what a frame uploads and dispatches, that a steady frame makes and dispatches nothing,
// that counters are read only when asked, and that a device without r8unorm storage gets an empty field.
import { describe, expect, it } from "vitest";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { MeshField } from "../../models/distanceField/format";
import { FieldInstanceTable } from "./instances";
import { BRICK_VOXELS, FIELD_CLIPMAPS, FIELD_GLOBALS, FIELD_UNIFORMS, INSTANCE_SOURCE, NONE } from "./layout";
import { createDistanceField, FIELD_FEATURE, fieldBytes, type FieldDevice } from "./merge";
import { MERGE_BINDINGS } from "./mergeKernel";

interface Made {
  calls: string[];
  textures: { label: string; size: number[]; usage: number; mipLevelCount?: number }[];
  textureWrites: { origin: unknown; size: unknown }[];
  bufferWrites: { label: string; offset: number; words: number }[];
  /** Each write of the uniform block's words. */
  uniforms: Uint32Array[];
  groups: { entries: { binding: number; resource: unknown }[] }[];
}

function fakeDevice(features: string[] = [FIELD_FEATURE]): { device: FieldDevice; made: Made } {
  const made: Made = { calls: [], textures: [], textureWrites: [], bufferWrites: [], uniforms: [], groups: [] };
  const device: FieldDevice = {
    features: new Set(features),
    createBuffer(d) {
      made.calls.push("createBuffer");
      return { label: d.label, size: d.size, destroy() {} } as GpuBuffer;
    },
    createTexture(d) {
      made.calls.push("createTexture");
      made.textures.push(d);
      return { label: d.label, createView: (v: unknown) => ({ texture: d.label, view: v }), destroy() {} };
    },
    createSampler(d) {
      made.calls.push("createSampler");
      return d;
    },
    createShaderModule(d) {
      made.calls.push("createShaderModule");
      return { code: d.code };
    },
    createBindGroupLayout(d) {
      made.calls.push("createBindGroupLayout");
      return d;
    },
    createPipelineLayout(d) {
      made.calls.push("createPipelineLayout");
      return d;
    },
    createComputePipeline(d) {
      made.calls.push("createComputePipeline");
      return d;
    },
    createBindGroup(d) {
      made.calls.push("createBindGroup");
      made.groups.push(d);
      return d;
    },
    createCommandEncoder() {
      throw new Error("the field records into the caller's encoder");
    },
    queue: {
      writeBuffer(b, offset, data, _dataOffset, size) {
        const label = (b as unknown as { label: string }).label;
        made.bufferWrites.push({ label, offset, words: size ?? (data as Uint32Array).length });
        if (label === "distanceField.uniforms") made.uniforms.push(new Uint32Array((data as Uint32Array).buffer.slice(0)));
      },
      writeTexture(destination, _data, _layout, size) {
        made.textureWrites.push({ origin: (destination as { origin: unknown }).origin, size });
      },
      submit() {},
    },
  };
  return { device, made };
}

function encoder() {
  const log: string[] = [];
  const e: GpuEncoder = {
    beginComputePass() {
      log.push("begin");
      return {
        setPipeline: () => log.push("pipeline"),
        setBindGroup: (_: number, __: unknown, offsets: number[]) => log.push(`group ${offsets[0]}`),
        dispatchWorkgroups: (x: number) => log.push(`dispatch ${x}`),
        end: () => log.push("end"),
      };
    },
    copyBufferToBuffer: () => void log.push("copy"),
    copyBufferToTexture: () => void log.push("copyToTexture"),
    clearBuffer: (b) => void log.push(`clear ${(b as unknown as { label: string }).label}`),
    finish: () => ({}),
  };
  return { e, log };
}

const options = (fieldSize: 128 | 192 | 256) => ({ fieldSize, atlasPages: 4, bricksPerFrame: (FIELD_CLIPMAPS * (fieldSize / BRICK_VOXELS) ** 3) / 2, stashBricks: 8192, instances: 65536, meshFields: 64, steps: 64 });
const BOX = INSTANCE_SOURCE.BOX << INSTANCE_SOURCE.KIND_SHIFT;
const UNIT = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];
const at = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

describe("createDistanceField (ADR 0784 §2, D36)", () => {
  for (const size of [128, 192, 256] as const) {
    it(`makes 4 clipmaps of ${size}³ with 3 mips each, written with storage writes, and binds them for the trace library`, () => {
      const { device, made } = fakeDevice();
      const field = createDistanceField(device, options(size));
      const clipmaps = made.textures.filter((t) => t.label.startsWith("distanceField.clipmap"));
      expect(clipmaps).toHaveLength(FIELD_CLIPMAPS);
      for (const t of clipmaps) {
        expect(t.size).toEqual([size, size, size]);
        expect(t.mipLevelCount).toBe(3);
        expect(t.usage & 0x08).toBe(0x08); // STORAGE_BINDING
      }
      expect(field.bindings.clipmaps).toHaveLength(FIELD_CLIPMAPS);
      expect((field.bindings.counters as unknown as { label: string }).label).toBe("distanceField.counters");
      expect(field.fieldSize).toBe(size);
      // No atlas page until a mesh field needs one.
      expect(made.textures.filter((t) => t.label.startsWith("distanceField.atlas"))).toHaveLength(0);
    });
  }

  it("holds 32 MB of clipmaps at 192³ (High) and 77 MB at 256³ (Ultra)", () => {
    expect(fieldBytes(128)).toBe(4 * (128 ** 3 + 64 ** 3 + 32 ** 3)); // 9.6 MB
    expect(fieldBytes(192)).toBe(32_292_864);
    expect(fieldBytes(256)).toBe(76_546_048);
  });

  it("builds nothing on a device without r8unorm storage textures, and says why", async () => {
    const { device, made } = fakeDevice([]);
    const field = createDistanceField(device, options(128));
    expect(await field.compiled).toEqual([expect.stringContaining(FIELD_FEATURE)]);
    expect(made.calls).not.toContain("createComputePipeline");
    const table = new FieldInstanceTable();
    field.setInstances(table);
    const { e, log } = encoder();
    field.encodeFrame(e, { eye: [0, 0, 0], cut: true });
    expect(log).toEqual([]);
    expect(made.textures.filter((t) => t.label.startsWith("distanceField.clipmap")).every((t) => (t.usage & 0x08) === 0)).toBe(true);
  });
});

describe("a frame of the field", () => {
  function running(size: 128 | 192 = 128) {
    const { device, made } = fakeDevice();
    const field = createDistanceField(device, options(size));
    const table = new FieldInstanceTable();
    field.setInstances(table);
    return { field, table, made };
  }

  it("dispatches a workgroup a brick, one dispatch a clipmap with work at its params slot", () => {
    const { field, table } = running();
    table.add(at(1, 1, 1), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    const { e, log } = encoder();
    field.encodeFrame(e, { eye: [0, 1, 0], cut: true });
    expect(log).toEqual(["clear distanceField.counters", "begin", "pipeline", "group 0", "dispatch 4096", "group 256", "dispatch 4096", "end"]);
    const second = encoder();
    field.encodeFrame(second.e, { eye: [0, 1, 0], cut: false });
    expect(second.log).toEqual(["clear distanceField.counters", "begin", "pipeline", "group 512", "dispatch 4096", "group 768", "dispatch 4096", "end"]);
  });

  it("binds each clipmap's three mips as the storage outputs of its own bind group", () => {
    const { field, table, made } = running();
    const { e } = encoder();
    field.encodeFrame(e, { eye: [0, 0, 0], cut: true });
    expect(made.groups).toHaveLength(FIELD_CLIPMAPS);
    made.groups.forEach((g, k) => {
      const out = g.entries.filter((x) => x.binding >= MERGE_BINDINGS.OUT).map((x) => x.resource as { texture: string; view: { baseMipLevel: number } });
      expect(out.map((v) => [v.texture, v.view.baseMipLevel])).toEqual([0, 1, 2].map((m) => [`distanceField.clipmap${k}`, m]));
    });
    void table;
  });

  it("makes nothing, writes only the uniform block and dispatches nothing on a steady frame", () => {
    const { field, table, made } = running();
    table.add(at(1, 1, 1), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: true });
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: false });
    const calls = made.calls.length;
    made.bufferWrites.length = 0;
    for (let f = 0; f < 10; f++) {
      const { e, log } = encoder();
      field.encodeFrame(e, { eye: [0.2, 1, 0.1], cut: false });
      expect(log).toEqual([]);
    }
    expect(made.calls.length).toBe(calls);
    expect(new Set(made.bufferWrites.map((w) => w.label))).toEqual(new Set(["distanceField.uniforms"]));
  });

  it("tells a pass that follows its bricks (GI's voxel surface, T22) which frame merged which bricks, and where", () => {
    const { field, table } = running();
    table.add(at(1, 1, 1), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    const merge = field.merge;
    expect(merge.frame).not.toBe(merge.latest);
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: true });
    expect(merge.frame).toBe(merge.latest);
    expect([...merge.clipmapBricks]).toEqual([4096, 4096, 0, 0]);
    expect((merge.bricks as unknown as { label: string }).label).toBe("distanceField.bricks");
    expect((merge.instances as unknown as { label: string }).label).toBe("distanceField.instances");
    expect(merge.voxels[1]).toBeCloseTo(merge.voxels[0]! * 2);
    expect(merge.origins[0]! * merge.voxels[0]!).toBeLessThan(0); // the clipmap is around the eye
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: false });
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: false });
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: false });
    expect(merge.frame).not.toBe(merge.latest); // a steady frame merged nothing
    expect(field.merge).toBe(merge);
  });

  it("uploads only the instance rows that changed", () => {
    const { field, table, made } = running();
    const rows = [0, 1, 2].map((i) => table.add(at(i, 1, 1), { source: BOX, localBox: UNIT, coverage: 1, flags: 0, material: NONE }));
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: true });
    made.bufferWrites.length = 0;
    table.setMatrix(rows[1]!, at(1.5, 1, 1));
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: false });
    const instanceWrites = made.bufferWrites.filter((w) => w.label === "distanceField.instances");
    expect(instanceWrites).toEqual([{ label: "distanceField.instances", offset: rows[1]! * 96, words: 24 }]);
  });

  it("reads the counters back only when asked, after the frame's submit", () => {
    const { field, table } = running();
    void table;
    const quiet = encoder();
    field.encodeFrame(quiet.e, { eye: [0, 0, 0], cut: true });
    expect(quiet.log).not.toContain("copy");
    const after: (() => void)[] = [];
    const asked = encoder();
    field.encodeFrame(asked.e, { eye: [0, 0, 0], cut: false, readCounters: true, afterSubmit: (done) => after.push(done) });
    // The copy of last frame's counters comes before they are cleared for this one.
    expect(asked.log.slice(0, 2)).toEqual(["copy", "clear distanceField.counters"]);
    expect(after).toHaveLength(1);
    // Without a submit hook there is nothing to map after: no copy.
    const blind = encoder();
    field.encodeFrame(blind.e, { eye: [0, 0, 0], cut: false, readCounters: true });
    expect(blind.log).not.toContain("copy");
  });

  it("has the trace library count its rays only while the counters are read, and clears what it counted", () => {
    const { field, made } = running();
    const countRays = () => made.uniforms.at(-1)![FIELD_UNIFORMS.GLOBALS + FIELD_GLOBALS.COUNT_RAYS];
    field.encodeFrame(encoder().e, { eye: [0, 0, 0], cut: true });
    field.encodeFrame(encoder().e, { eye: [0, 0, 0], cut: false });
    expect(countRays()).toBe(0);
    const read = { eye: [0, 0, 0], cut: false, readCounters: true, afterSubmit: () => {} };
    field.encodeFrame(encoder().e, read);
    expect(countRays()).toBe(1);
    // The frame after the last counted one clears its rays, though it has no work and reads nothing.
    const after = encoder();
    field.encodeFrame(after.e, { eye: [0, 0, 0], cut: false });
    expect(countRays()).toBe(0);
    expect(after.log).toEqual(["clear distanceField.counters"]);
    const steady = encoder();
    field.encodeFrame(steady.e, { eye: [0, 0, 0], cut: false });
    expect(steady.log).toEqual([]);
  });

  it("uploads a mesh field into an atlas page when an instance of it comes into the field, and re-merges its bricks", () => {
    const { field, table, made } = running();
    const mesh: MeshField = { dims: [8, 8, 8], mipDims: [4, 4, 4], min: [-0.5, -0.5, -0.5], voxel: 0.125, flags: 0, triangles: 12, voxels: new Uint8Array(512), mip: new Uint8Array(64) };
    field.setMeshField(3, mesh);
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: true });
    field.encodeFrame(encoder().e, { eye: [0, 1, 0], cut: false });
    expect(made.textureWrites).toHaveLength(0);
    table.add(at(1, 1, 1), { source: (INSTANCE_SOURCE.MESH << INSTANCE_SOURCE.KIND_SHIFT) | 3, localBox: UNIT, coverage: 1, flags: 0, material: NONE });
    const { e, log } = encoder();
    field.encodeFrame(e, { eye: [0, 1, 0], cut: false });
    expect(made.textures.filter((t) => t.label.startsWith("distanceField.atlas"))).toHaveLength(1);
    expect(made.textureWrites.map((w) => w.size)).toEqual([
      { width: 8, height: 8, depthOrArrayLayers: 8 },
      { width: 4, height: 4, depthOrArrayLayers: 4 },
    ]);
    expect(made.bufferWrites.some((w) => w.label === "distanceField.entries" && w.offset === 3 * 64)).toBe(true);
    expect(log.filter((l) => l.startsWith("dispatch")).length).toBeGreaterThan(0);
    // A new page means new bind groups.
    expect(made.groups.length).toBe(2 * FIELD_CLIPMAPS);
  });
});
