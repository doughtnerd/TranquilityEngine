// ADR 0370 "Rendering" (T16): skinning on the GPU kernel executor's backends (`render/skinning/skinRuns.ts`) against a
// recording WebGPU device and WebGL2 context (no GPU headless), the CPU backend's output, the bounds library, and the
// Babylon skinned-mesh backend on NullEngine (the CPU executor; the GPU paths are checked on screen by the e2e capture).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { BUFFER, type GpuDevice } from "../render/gpuKernels/webgpu";
import { FeedbackSkinRuns, JsSkinRuns, WebGpuSkinRuns } from "../render/skinning/skinRuns";
import { identityPalette, SKIN_STRIDE } from "../render/skinning/skinKernel";
import { morphedBox, morphReach, restBox, skinnedBox, transformBox, type Box6 } from "../render/skinning/skinBounds";
import type { SkinGeometry } from "../render/skinning/skinData";
import { BabylonSkinnedMeshes, skinExecutorFor } from "../render/babylon/skinnedMeshes";
import type { ModelMesh } from "../scene/models";

/** A two-vertex mesh, each vertex on its own joint; one morph target moving vertex 0 up. */
const GEOMETRY: SkinGeometry = {
  positions: new Float32Array([1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1]),
  tangents: null,
  skin: { influences: 4, joints: [0, 0, 0, 0, 1, 0, 0, 0], weights: [1, 0, 0, 0, 1, 0, 0, 0] },
  morphTargets: [{ name: "up", positions: new Float32Array([0, 2, 0, 0, 0, 0]), normals: null }],
};

/** Joint 0 at rest, joint 1 moved by +10 on x. */
const PALETTE = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0]);

interface Buf {
  size: number;
  usage: number;
  label?: string;
  destroyed: boolean;
}

function recordingDevice() {
  const rec = { copies: [] as { from: unknown; to: unknown; bytes: number }[], workgroups: [] as number[], buffers: [] as Buf[], writes: [] as { buffer: unknown; offset: number; bytes: number; data: unknown }[], dispatches: 0, submits: 0, passes: 0, pipelines: 0, setPipelines: 0, groups: [] as { binding: number; resource: unknown }[][] };
  const device = {
    createBuffer: (d: { size: number; usage: number; label?: string }) => {
      const b = { ...d, destroyed: false, destroy: () => (b.destroyed = true) };
      rec.buffers.push(b);
      return b;
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: () => (rec.pipelines++, {}),
    createBindGroup: (d: { entries: { binding: number; resource: unknown }[] }) => (rec.groups.push(d.entries), {}),
    createCommandEncoder: () => ({
      copyBufferToBuffer: (from: unknown, _a: number, to: unknown, _b: number, bytes: number) => rec.copies.push({ from, to, bytes }),
      beginComputePass: () => (rec.passes++, { setPipeline: () => rec.setPipelines++, setBindGroup: () => {}, dispatchWorkgroups: (x: number, y = 1) => (rec.dispatches++, rec.workgroups.push(x * y)), end: () => {} }),
      finish: () => ({}),
    }),
    queue: {
      writeBuffer: (buffer: unknown, offset: number, data: unknown, at = 0, size?: number) =>
        rec.writes.push({ buffer, offset, bytes: size ?? 0, data: data instanceof ArrayBuffer ? new Float32Array(data.slice(at, at + (size ?? data.byteLength))) : data }),
      submit: () => rec.submits++,
    },
  };
  return { device: device as unknown as GpuDevice, rec };
}

function recordingGl() {
  const calls: [string, unknown[]][] = [];
  const values: Record<string, unknown> = { getShaderParameter: true, getProgramParameter: true };
  const gl = new Proxy(
    {},
    {
      get(_t, name: string) {
        if (/^[A-Z0-9_]+$/.test(name)) return name.length;
        if (name === "isContextLost") return () => false;
        if (name === "getUniformLocation") return (_p: unknown, n: string) => ({ uniform: n });
        return (...args: unknown[]) => {
          calls.push([name, args]);
          return name in values ? values[name] : { object: name, n: calls.length };
        };
      },
    },
  ) as WebGL2RenderingContext;
  return { gl, calls, named: (n: string) => calls.filter(([c]) => c === n).map(([, a]) => a) };
}

/** The u32s of a recorded write. */
const u32 = (w: { data: unknown }) => Array.from(new Uint32Array((w.data as Float32Array).buffer));

describe("skinning on WebGPU (recording device)", () => {
  it("skins every run of a frame in one dispatch: shared tables, one output buffer, every palette uploaded once", () => {
    const { device, rec } = recordingDevice();
    const runs = new WebGpuSkinRuns(device);
    const hero = runs.palette("hero");
    const villain = runs.palette("villain");
    const a = runs.run(GEOMETRY);
    const b = runs.run(GEOMETRY);
    const c = runs.run(GEOMETRY);
    const out = rec.buffers.filter((x) => x.label === "skin output 4");
    expect(out).toHaveLength(1); // one output buffer for the three
    expect(out[0].usage & (BUFFER.VERTEX | BUFFER.STORAGE)).toBe(BUFFER.VERTEX | BUFFER.STORAGE);
    expect([a, b, c].map((r) => r.output.buffer)).toEqual([out[0], out[0], out[0]]);
    expect([a, b, c].map((r) => r.output.byteOffset)).toEqual([1, 3, 5].map((v) => v * SKIN_STRIDE)); // vertex 0 never handed out
    const verts = rec.buffers.find((x) => x.label === "skin verts 4")!;
    expect(rec.writes.filter((w) => w.buffer === verts)).toHaveLength(1); // one geometry, one copy of its tables
    expect(rec.pipelines).toBe(1);
    a.setPalette(hero);
    b.setPalette(hero);
    c.setPalette(villain);
    const writes = rec.writes.length;
    hero.upload(PALETTE);
    villain.upload(identityPalette(3));
    expect(rec.writes.length - writes).toBe(0); // written before the next pass, not at once
    a.dispatch();
    b.dispatch();
    c.dispatch();
    c.dispatch(); // queued once
    expect(rec.dispatches).toBe(0); // queued until the flush
    runs.flush();
    const table = rec.buffers.find((x) => x.label === "skin palettes" && !x.destroyed)!;
    expect(rec.writes.filter((w) => w.buffer === table)).toEqual([expect.objectContaining({ offset: 0, bytes: 5 * 48 })]); // both palettes, one write
    expect([rec.submits, rec.passes, rec.dispatches]).toEqual([1, 1, 1]);
    const work = rec.buffers.find((x) => x.label === "skin work")!;
    expect(u32(rec.writes.filter((w) => w.buffer === work).at(-1)!)).toEqual([3, 0, 0, 1, 0, 2, 0]); // a workgroup per run: its runs row, its first vertex
    expect(rec.groups[0][2].resource).toEqual({ buffer: table }); // binding 2: bones, the shared table
    // The villain's run reads from joint 2 of the table: its params say so.
    const params = rec.buffers.find((x) => x.label === "skin params 4")!;
    expect(rec.writes.filter((w) => w.buffer === params && (w.data as Float32Array)[2] === 2)).toHaveLength(1);
    // A flush without dispatches submits nothing; an unchanged frame uploads nothing.
    runs.flush();
    expect(rec.submits).toBe(1);
    a.dispatch();
    runs.flush();
    expect(rec.writes.filter((w) => w.buffer === table)).toHaveLength(1);
    expect(rec.submits).toBe(2);
    expect(rec.groups).toHaveLength(1); // the bind group kept
    // A skeleton that outgrows the table regrows it; the kernel rebinds it.
    const big = runs.palette("big");
    big.upload(identityPalette(80));
    a.dispatch();
    runs.flush();
    expect(table.destroyed).toBe(true);
    const grown = rec.buffers.find((x) => x.label === "skin palettes" && !x.destroyed)!;
    expect(rec.writes.filter((w) => w.buffer === grown)).toEqual([expect.objectContaining({ offset: 0, bytes: 85 * 48 })]); // written whole
    expect(rec.groups).toHaveLength(2);
    expect(rec.groups[1][2].resource).toEqual({ buffer: grown });
    // Morph weights rewrite the run's params only.
    const before = rec.writes.length;
    a.setMorphWeights([0.5]);
    expect(rec.writes.slice(before)).toEqual([expect.objectContaining({ buffer: params })]);
    for (const x of [a, b, c]) x.dispose();
    for (const p of [hero, villain, big]) p.dispose();
    runs.dispose();
    expect(rec.buffers.every((x) => x.destroyed)).toBe(true);
  });

  it("gives a mesh a workgroup per 64 vertices, skips a run disposed before the flush, and reuses its ranges", () => {
    const { device, rec } = recordingDevice();
    const runs = new WebGpuSkinRuns(device);
    const pal = runs.palette("p");
    pal.upload(identityPalette(2));
    const n = 130;
    const big: SkinGeometry = { positions: new Float32Array(n * 3), normals: null, tangents: null, skin: null, morphTargets: [] };
    const a = runs.run(big);
    const b = runs.run(GEOMETRY);
    a.setPalette(pal);
    b.setPalette(pal);
    a.dispatch();
    b.dispatch();
    runs.flush();
    const work = rec.buffers.find((x) => x.label === "skin work")!;
    expect(u32(rec.writes.filter((w) => w.buffer === work).at(-1)!)).toEqual([4, 0, 0, 0, 64, 0, 128, 1, 0]);
    expect(rec.workgroups).toEqual([4]);
    a.dispatch();
    b.dispatch();
    b.dispose();
    runs.flush();
    expect(u32(rec.writes.filter((w) => w.buffer === work).at(-1)!)).toEqual([3, 0, 0, 0, 64, 0, 128]);
    const c = runs.run(GEOMETRY);
    expect(c.output.byteOffset).toBe((1 + n) * SKIN_STRIDE); // b's freed range
  });

  it("grows a shared table by copying it on the GPU, and rebinds it", () => {
    const { device, rec } = recordingDevice();
    const runs = new WebGpuSkinRuns(device);
    const pal = runs.palette("p");
    pal.upload(identityPalette(2));
    const first = runs.run(GEOMETRY);
    first.setPalette(pal);
    first.dispatch();
    runs.flush();
    const verts = rec.buffers.find((x) => x.label === "skin verts 4")!;
    // Distinct geometries of 2 vertices (10 rows each) outgrow its first 64 rows.
    for (let i = 0; i < 7; i++) runs.run({ ...GEOMETRY, positions: new Float32Array(6) });
    expect(verts.destroyed).toBe(true);
    const grown = rec.buffers.find((x) => x.label === "skin verts 4" && !x.destroyed)!;
    expect(rec.copies).toEqual([{ from: verts, to: grown, bytes: verts.size }]);
    first.dispatch();
    runs.flush();
    expect(rec.groups.at(-1)![0].resource).toEqual({ buffer: grown });
  });

  it("makes its output buffers through the renderer's factory", () => {
    const { device } = recordingDevice();
    const made: [number, string][] = [];
    const runs = new WebGpuSkinRuns(device, (size, label) => {
      made.push([size, label]);
      return { destroy: () => {} };
    });
    runs.run(GEOMETRY);
    runs.run(GEOMETRY);
    expect(made).toEqual([[65536 * SKIN_STRIDE, "skin output 4"]]);
  });

  it("doesn't dispatch without a palette", () => {
    const { device, rec } = recordingDevice();
    const runs = new WebGpuSkinRuns(device);
    runs.run(GEOMETRY).dispatch();
    runs.flush();
    expect(rec.dispatches).toBe(0);
  });
});

describe("skinning on WebGL2 (transform feedback, recording context)", () => {
  it("captures into a vertex buffer at stride 48, every palette in one texture, passes sharing their state", () => {
    const { gl, calls, named } = recordingGl();
    const runs = new FeedbackSkinRuns(gl);
    const hero = runs.palette("hero");
    const villain = runs.palette("villain");
    const eight = { ...GEOMETRY, skin: { influences: 8 as const, joints: new Array(16).fill(0), weights: [1, ...new Array(15).fill(0)] } };
    const a = runs.run(eight);
    const b = runs.run(eight);
    expect(named("transformFeedbackVaryings")).toHaveLength(1); // one program for every run of the spec
    expect(named("transformFeedbackVaryings")[0][1]).toEqual(["kout0", "kout1", "kout2"]);
    expect(named("bufferData")).toContainEqual([gl.ARRAY_BUFFER, 2 * SKIN_STRIDE, gl.DYNAMIC_COPY]);
    expect(named("shaderSource").some(([, src]) => String(src).includes("const int SKIN_INFLUENCES = 8;"))).toBe(true);
    a.setPalette(hero);
    b.setPalette(villain);
    hero.upload(PALETTE);
    villain.upload(PALETTE);
    expect(named("texSubImage2D").filter(([, , , , w]) => w === 1024)).toHaveLength(0); // uploaded before the next pass
    calls.length = 0;
    a.dispatch();
    b.dispatch();
    // The table: 1024 texels wide (three per joint), both palettes in one upload of its first row.
    expect(named("texStorage2D")[0].slice(3)).toEqual([1024, 3]);
    const uploads = named("texSubImage2D");
    expect(uploads[0]).toEqual([gl.TEXTURE_2D, 0, 0, 0, 1024, 1, gl.RGBA, gl.FLOAT, expect.any(Float32Array)]);
    // The only other upload: b's params table, now reading from joint 2 (the villain's range).
    expect(uploads).toHaveLength(2);
    expect(Array.from(uploads[1][8] as Float32Array).slice(0, 3)).toEqual([2, 1, 2]);
    expect(named("drawArrays")).toEqual([
      [gl.POINTS, 0, 2],
      [gl.POINTS, 0, 2],
    ]);
    expect(named("useProgram")).toHaveLength(1);
    expect(named("enable")).toEqual([[gl.RASTERIZER_DISCARD]]);
    expect(named("uniform1i").filter(([u]) => (u as { uniform: string }).uniform === "kin_bones_w")).toEqual([[{ uniform: "kin_bones_w" }, 1024]]); // set once
    expect(named("bindBufferBase").map((x) => x[2])).toEqual([a.output, b.output]);
    calls.length = 0;
    runs.flush(); // restores what the passes changed
    expect(named("disable")).toEqual([[gl.RASTERIZER_DISCARD]]);
    expect(named("bindBufferBase")).toEqual([[gl.TRANSFORM_FEEDBACK_BUFFER, 0, null]]);
    expect(named("bindVertexArray")).toEqual([[null]]);
    calls.length = 0;
    runs.flush(); // nothing ran since
    expect(calls).toHaveLength(0);
    a.dispose();
    b.dispose();
    hero.dispose();
    villain.dispose();
    runs.dispose();
    expect(named("deleteProgram")).toHaveLength(1);
  });
});

describe("skinning on the CPU", () => {
  it("skins, morphs and re-skins only when dispatched", () => {
    const runs = new JsSkinRuns();
    const palette = runs.palette("p");
    const run = runs.run(GEOMETRY);
    run.setPalette(palette);
    palette.upload(PALETTE);
    run.dispatch();
    expect(Array.from(run.output.subarray(0, 4))).toEqual([1, 0, 0, 1]);
    expect(Array.from(run.output.subarray(12, 16))).toEqual([10, 1, 0, 1]);
    run.setMorphWeights([1]);
    expect(run.output[1]).toBe(0); // not yet dispatched
    run.dispatch();
    expect(Array.from(run.output.subarray(0, 3))).toEqual([1, 2, 0]);
  });
});

describe("skinned bounds", () => {
  it("unites the used joints' transformed (morphed) rest boxes", () => {
    const rest = restBox(GEOMETRY);
    expect(rest).toEqual([0, 0, 0, 1, 1, 0]);
    const reach = morphReach(GEOMETRY);
    expect(Array.from(reach)).toEqual([0, 2, 0]);
    expect(morphedBox(rest, reach, [0.5])).toEqual([0, -1, 0, 1, 2, 0]);
    expect(skinnedBox(rest, PALETTE, [0, 1])).toEqual([0, 0, 0, 11, 1, 0]);
    expect(skinnedBox(rest, PALETTE, [1])).toEqual([10, 0, 0, 11, 1, 0]); // only the joints the mesh uses
    expect(skinnedBox(rest, PALETTE, [])).toEqual(rest); // no skin: the rest box
  });

  it("writes the boxes into the given ones", () => {
    const rest = restBox(GEOMETRY);
    const reach = morphReach(GEOMETRY);
    const morphed: Box6 = [0, 0, 0, 0, 0, 0];
    const bounds: Box6 = [0, 0, 0, 0, 0, 0];
    expect(morphedBox(rest, reach, [0.5], morphed)).toBe(morphed);
    expect(morphed).toEqual([0, -1, 0, 1, 2, 0]);
    expect(skinnedBox(morphed, PALETTE, [1], bounds)).toBe(bounds);
    expect(bounds).toEqual([10, -1, 0, 11, 2, 0]);
    expect(skinnedBox(rest, PALETTE, [], bounds)).toEqual(rest);
    expect(transformBox([0, 0, 0, 1, 2, 3], [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1], 0, bounds)).toBe(bounds);
    expect(bounds).toEqual([3, 0, 0, 5, 1, 3]);
    expect(rest).toEqual([0, 0, 0, 1, 1, 0]); // inputs untouched
  });

  it("transforms a box by a column-major world matrix", () => {
    const m = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1]; // 90° about z, then +5 on x
    expect(transformBox([0, 0, 0, 1, 2, 3], m)).toEqual([3, 0, 0, 5, 1, 3]);
  });
});

describe("Babylon skinned meshes (NullEngine: the CPU executor)", () => {
  const model = {
    name: "body",
    materials: [],
    surfaces: [],
    data: { positions: GEOMETRY.positions, normals: GEOMETRY.normals, uvs: new Float32Array(4), indices: new Uint32Array([0, 1, 0]), groups: [] },
  } as unknown as ModelMesh;

  it("draws the kernel's output as the mesh's positions and normals, with caller bounds, materials and shadows", () => {
    const scene = new Scene(new NullEngine());
    expect(skinExecutorFor(scene.getEngine())).toBe("js");
    const requests: unknown[] = [];
    const material = { name: "m" };
    const draws = new BabylonSkinnedMeshes({ scene, materials: { slotMaterials: (req) => (requests.push(req), () => material as never) } });
    expect(draws.executor).toBe("js");
    const palette = draws.palette("p");
    const draw = draws.create({ model, geometry: GEOMETRY }, "hero:body");
    const mesh: Mesh = draw.mesh;
    expect(scene.meshes).toContain(mesh);
    expect(mesh.getVertexBuffer(VertexBuffer.PositionKind)?.byteStride).toBe(48);
    expect(mesh.getVertexBuffer(VertexBuffer.NormalKind)?.byteOffset).toBe(16);
    expect(mesh.getVertexBuffer(VertexBuffer.TangentKind)).toBeFalsy(); // the geometry has no tangents
    expect(mesh.getTotalIndices()).toBe(3);
    draw.setPalette(palette);
    palette.upload(PALETTE);
    draw.dispatch();
    draws.endDispatches();
    expect(Array.from(mesh.getVerticesData(VertexBuffer.PositionKind)!)).toEqual([1, 0, 0, 10, 1, 0]);
    expect(Array.from(mesh.getVerticesData(VertexBuffer.NormalKind)!)).toEqual([0, 0, 1, 0, 0, 1]);
    draw.setBounds([0, 0, 0, 11, 1, 0]);
    draw.setWorldMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 5, 0, 1], 0);
    const box = mesh.getBoundingInfo().boundingBox;
    expect([box.maximumWorld.x, box.maximumWorld.y]).toEqual([11, 6]);
    draw.setMaterials({ mesh: "asset:hero.glb", material: "", materials: [] });
    draw.setMaterials({ mesh: "asset:hero.glb", material: "", materials: [] }); // unchanged: not resolved again
    expect(requests).toHaveLength(1);
    expect(mesh.material).toBe(material);
    draw.setShadows(true, false);
    expect(mesh.receiveShadows).toBe(false);
    draw.setEnabled(false);
    expect(mesh.isEnabled()).toBe(false);
    draw.dispose();
    expect(scene.meshes).not.toContain(mesh);
    draws.dispose();
  });
});
