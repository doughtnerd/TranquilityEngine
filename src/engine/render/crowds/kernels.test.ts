// ADR 0786 §4.5 (T18): the crowd culling and palette hosts on a recording device: the kernels' modules, bindings and
// entry points, the parameters each frame writes, the dispatches in order with their sizes, and no allocation a frame.
// (The WGSL itself is validated by naga; the decisions are `rules.test.ts`'.)
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { CROWD_CULL_KERNEL, CROWD_PLANES, CROWD_PREFIX_KERNEL, CULL_FLAGS, CULL_PARAM_WORDS, CULL_PARAMS, CrowdCulling, PREFIX_WORKGROUP, WORKGROUP } from "./culling";
import { CROWD_PALETTE_KERNEL, CrowdPalettes, PALETTE_WORKGROUP } from "./palette";

interface Recorded {
  readonly modules: string[];
  readonly groups: { entries: { binding: number; resource: { buffer: { label: string } } }[] }[];
  readonly writes: { label: string; bytes: Uint8Array }[];
  readonly passes: { pipeline: string; x: number; y: number }[];
}

/** A device that records modules, bind groups, buffer writes and the dispatches of recorded passes. */
function recordingDevice(): { device: GpuDevice; log: Recorded; encoder: { beginComputePass(): unknown } } {
  const log: Recorded = { modules: [], groups: [], writes: [], passes: [] };
  const device = {
    createBuffer: ({ label }: { label: string }) => ({ label, destroy: () => {} }),
    createShaderModule: ({ label }: { label: string }) => (log.modules.push(label), {}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: ({ label }: { label: string }) => ({ label }),
    createBindGroup: (g: Recorded["groups"][number]) => (log.groups.push(g), g),
    createCommandEncoder: () => ({}),
    queue: {
      writeBuffer: (b: { label: string }, _offset: number, data: ArrayBuffer | ArrayBufferView) => {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        log.writes.push({ label: b.label, bytes: bytes.slice() });
      },
      submit: () => {},
    },
  } as unknown as GpuDevice;
  let pipeline = "";
  const pass = {
    setPipeline: (p: { label: string }) => void (pipeline = p.label),
    setBindGroup: () => {},
    dispatchWorkgroups: (x: number, y = 1) => void log.passes.push({ pipeline, x, y }),
    end: () => {},
  };
  return { device, log, encoder: { beginComputePass: () => pass } };
}

const buffer = (label: string): GpuBuffer => ({ label, destroy: () => {} }) as unknown as GpuBuffer;

const CULL_BUFFERS = ["params", "agents", "binMap", "bins", "args", "visible", "views", "agentBin", "pyramid"] as const;
const PALETTE_BUFFERS = ["params", "agents", "rowAgents", "clips", "baked", "agentBin", "palettes"] as const;

const view = {
  clip: Array.from({ length: 16 }, (_, i) => i),
  pyramidClip: Array.from({ length: 16 }, (_, i) => 100 + i),
  planes: [1, 0, 0, 5, 0, 1, 0, 6],
  eye: [1, 2, 3] as [number, number, number],
  near: 0.1,
};
const counts = { agents: 5000, bins: 40, variants: 4, lod1: 15, maxDistance: 250, radius: 0.4, height: 1.8 };

describe("crowd culling (ADR 0786 §4.5 step 2, T18)", () => {
  it("binds its buffers in order to the cull kernel and the prefix kernel", () => {
    const { device, log } = recordingDevice();
    new CrowdCulling(device, Object.fromEntries(CULL_BUFFERS.map((n) => [n, buffer(n)])) as never);
    expect(log.modules).toEqual(["mycoCrowdCull", "mycoCrowdBinPrefix"]);
    expect(log.groups[0]!.entries.map((e) => [e.binding, e.resource.buffer.label])).toEqual(CULL_BUFFERS.map((n, i) => [i, n]));
    expect(log.groups[1]!.entries.map((e) => e.resource.buffer.label)).toEqual(["params", "bins", "args"]);
    expect(CROWD_CULL_KERNEL.bindings.filter((b) => b.kind !== "uniform")).toHaveLength(8); // WebGPU's guaranteed storage buffers
    for (const [entry] of [["main"], ["clear"], ["scatter"]]) expect(CROWD_CULL_KERNEL.code).toContain(`fn ${entry}(`);
    expect(CROWD_PREFIX_KERNEL.workgroup).toBe(PREFIX_WORKGROUP);
  });

  it("writes the view and counts, then clears and counts, sums in one workgroup, and scatters", () => {
    const { device, log, encoder } = recordingDevice();
    const culling = new CrowdCulling(device, Object.fromEntries(CULL_BUFFERS.map((n) => [n, buffer(n)])) as never);
    culling.prepare(view, counts);
    expect(log.writes).toHaveLength(1);
    expect(log.writes[0]!.label).toBe("params");
    const bytes = log.writes[0]!.bytes;
    expect(bytes.byteLength).toBe(CULL_PARAMS.words * 4);
    const f = new Float32Array(bytes.buffer), u = new Uint32Array(bytes.buffer), W = CULL_PARAM_WORDS;
    expect(Array.from(f.subarray(W.CLIP, W.CLIP + 16))).toEqual(view.clip);
    expect(f[W.PYRAMID_CLIP + 3]).toBe(103);
    expect(Array.from(f.subarray(W.PLANES, W.PLANES + 12))).toEqual([1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 0, 1]); // unused planes pass everything
    expect(f.subarray(W.PLANES, W.PLANES + CROWD_PLANES * 4).length).toBe(24);
    expect([f[W.EYE], f[W.EYE + 1], f[W.EYE + 2], f[W.EYE + 3]!]).toEqual([1, 2, 3, Math.fround(0.1)]);
    expect([u[W.AGENTS], u[W.BINS], u[W.VARIANTS], u[W.FLAGS]]).toEqual([5000, 40, 4, CULL_FLAGS.OCCLUSION]);
    expect([f[W.LOD1], f[W.MAX_DISTANCE], f[W.RADIUS], f[W.HEIGHT]]).toEqual([15, 250, Math.fround(0.4), Math.fround(1.8)]);
    culling.encode(encoder);
    const groups = (n: number, wg: number) => Math.ceil(n / wg);
    expect(log.passes).toEqual([
      { pipeline: "mycoCrowdCull clear", x: groups(40, WORKGROUP), y: 1 },
      { pipeline: "mycoCrowdCull", x: groups(5000, WORKGROUP), y: 1 },
      { pipeline: "mycoCrowdBinPrefix", x: 1, y: 1 },
      { pipeline: "mycoCrowdCull scatter", x: groups(5000, WORKGROUP), y: 1 },
    ]);
    // No pyramid: no occlusion test.
    culling.prepare({ ...view, pyramidClip: null }, counts);
    expect(new Uint32Array(log.writes[1]!.bytes.buffer)[W.FLAGS]).toBe(0);
    // A casters pass (T25): only agents marked to cast are binned, the decision compiled into the kernel.
    culling.prepare({ ...view, pyramidClip: null, casters: true }, counts);
    expect(new Uint32Array(log.writes[2]!.bytes.buffer)[W.FLAGS]).toBe(CULL_FLAGS.CASTERS);
    expect(CROWD_CULL_KERNEL.code).toMatch(/crowdSkipsPass\(crowdFlags\(a\), select\(0u, 1u, \(params.flags & CULL_CASTERS\) != 0u\)\)/);
  });

  it("allocates nothing in a steady frame", async () => {
    const { device } = recordingDevice();
    const quiet = { ...device, queue: { writeBuffer: () => {}, submit: () => {} } } as unknown as GpuDevice;
    const culling = new CrowdCulling(quiet, Object.fromEntries(CULL_BUFFERS.map((n) => [n, buffer(n)])) as never);
    const pass = { setPipeline: () => {}, setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {} };
    const quietEncoder = { beginComputePass: () => pass };
    const run = (): void => {
      for (let i = 0; i < 200; i++) {
        culling.prepare(view, counts);
        culling.encode(quietEncoder);
      }
    };
    for (let i = 0; i < 10; i++) run();
    const runs: number[] = [];
    for (let k = 0; k < 5; k++) runs.push((await allocationsIn(/crowds\/culling\.ts/, run)).reduce((n, [, b]) => n + b, 0));
    expect(Math.min(...runs)).toBe(0);
  });
});

describe("the crowd palette pass (ADR 0786 §4.5 step 1, T18)", () => {
  it("binds its buffers, writes rows, stride, frame and capacity, and dispatches a bone a palette row", () => {
    const { device, log, encoder } = recordingDevice();
    const palettes = new CrowdPalettes(device, Object.fromEntries(PALETTE_BUFFERS.map((n) => [n, buffer(n)])) as never, 1000, 60);
    expect(log.modules).toEqual(["mycoCrowdPalette"]);
    expect(log.groups[0]!.entries.map((e) => [e.binding, e.resource.buffer.label])).toEqual(PALETTE_BUFFERS.map((n, i) => [i, n]));
    expect(palettes.paletteBytes).toBe(2 * 1000 * 60 * 48);
    palettes.prepare(300, 7);
    expect(Array.from(new Uint32Array(log.writes[0]!.bytes.buffer))).toEqual([300, 60, 7, 1000]);
    palettes.encode(encoder);
    expect(log.passes).toEqual([{ pipeline: "mycoCrowdPalette", x: Math.ceil((300 * 60) / PALETTE_WORKGROUP), y: 1 }]);
    // More rows than a half holds are capped.
    palettes.prepare(5000, 8);
    expect(new Uint32Array(log.writes[1]!.bytes.buffer)[0]).toBe(1000);
    expect(CROWD_PALETTE_KERNEL.bindings.filter((b) => b.kind === "storage")).toHaveLength(1);
  });

  it("allocates nothing in a steady frame", async () => {
    const { device } = recordingDevice();
    const quiet = { ...device, queue: { writeBuffer: () => {}, submit: () => {} } } as unknown as GpuDevice;
    const palettes = new CrowdPalettes(quiet, Object.fromEntries(PALETTE_BUFFERS.map((n) => [n, buffer(n)])) as never, 1000, 60);
    const pass = { setPipeline: () => {}, setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {} };
    const enc = { beginComputePass: () => pass };
    let frame = 0;
    const run = (): void => {
      for (let i = 0; i < 200; i++) {
        palettes.prepare(300, frame++);
        palettes.encode(enc);
      }
    };
    for (let i = 0; i < 10; i++) run();
    const runs: number[] = [];
    for (let k = 0; k < 5; k++) runs.push((await allocationsIn(/crowds\/palette\.ts/, run)).reduce((n, [, b]) => n + b, 0));
    expect(Math.min(...runs)).toBe(0);
  });
});
