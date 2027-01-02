// ADR 0784 §4–§5 (wave 3) on a recording device (the kernels run only in a browser; their WGSL is naga-validated):
// what `createGlobalIllumination` makes, which passes a frame records and with which bindings, that a steady frame
// records only the relight share, the probes and the publish with nothing made, that only changed material rows
// upload, and that the probe volumes follow the eye.
import { describe, expect, it, vi } from "vitest";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { DistanceField, DistanceFieldMerge } from "../distanceField/index";
import { FIELD_CLIPMAPS } from "../distanceField/layout";
import { createGlobalIllumination, type GiDevice } from "./create";
import { giRules } from "./giRules";
import type { GiFrame } from "./index";
import { GI_MATERIAL } from "./layout";
import { GiLightTable, GI_LIGHT_KIND } from "./lights";
import { GiMaterialTable } from "./materials";
import { GI_BINDINGS, GI_ENTRY, GI_ENTRY_BINDINGS, GI_PARAMS } from "./worldKernels";
import type { GiDebugMode } from "./debugKernel";
import type { GiRules } from "./giRules";
import type { GiView, GiViewTexture } from "./index";
import { GI_BILATERAL_FRAMES } from "./bilateral";
import { GI_VIEW_ENTRY_BINDINGS, type GiViewEntry } from "./viewKernels";
import { GI_VIEW, GI_VIEW_BINDINGS, GI_VIEW_FLAGS, GI_VIEW_GROUP } from "./viewLayout";

const buffer = (label: string) => ({ label, destroy() {} }) as unknown as GpuBuffer;

/** `scope`: the device reports errors in scopes, as a GPUDevice does; `error` is what the scope around GI's making holds. */
function fakeDevice(scope?: { error: string | null }) {
  const made = { calls: [] as string[], groups: [] as { label: string; entries: { binding: number; resource: unknown }[] }[], writes: [] as { label: string; offset: number }[], pipelines: [] as { entryPoint: string; layout: unknown }[], params: new Float32Array(0), view: new Uint32Array(0) };
  const device: GiDevice = {
    createBuffer(d) {
      made.calls.push("createBuffer");
      return buffer(d.label!);
    },
    createTexture(d: { label: string }) {
      made.calls.push("createTexture");
      return { label: d.label, createView: (v: unknown) => ({ texture: d.label, view: v }) };
    },
    createSampler(d: unknown) {
      made.calls.push("createSampler");
      return d;
    },
    createShaderModule(d) {
      made.calls.push("createShaderModule");
      return { code: d.code };
    },
    createComputePipeline(d: { label: string; layout: unknown; compute: { entryPoint: string } }) {
      made.calls.push("createComputePipeline");
      made.pipelines.push({ entryPoint: d.compute.entryPoint, layout: d.layout });
      return { label: d.label, getBindGroupLayout: (g: number) => `${d.compute.entryPoint}:${g}` };
    },
    createBindGroup(d: { label: string; entries: { binding: number; resource: unknown }[] }) {
      made.calls.push("createBindGroup");
      made.groups.push(d);
      return d.label;
    },
    createCommandEncoder() {
      throw new Error("GI records into the caller's encoder");
    },
    queue: {
      writeBuffer(b, offset, data) {
        const label = (b as unknown as { label: string }).label;
        made.writes.push({ label, offset });
        if (label === "gi.params" && ArrayBuffer.isView(data)) made.params = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        // Camera 0's view uniform (`GI_VIEW`), as last written.
        if (label === "gi.view0" && ArrayBuffer.isView(data)) made.view = Uint32Array.from(new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4));
      },
      submit() {},
    },
  };
  if (scope) {
    let open = 0;
    device.pushErrorScope = (filter) => {
      made.calls.push(`pushErrorScope ${filter}`);
      open++;
    };
    device.popErrorScope = async () => {
      if (--open < 0) throw new Error("no scope to pop");
      return scope.error === null ? null : { message: scope.error };
    };
  }
  return { device, made };
}

function fakeField() {
  const merge: { -readonly [K in keyof DistanceFieldMerge]: DistanceFieldMerge[K] } = {
    frame: -1,
    latest: 0,
    bricks: buffer("distanceField.bricks"),
    clipmapFirst: new Uint32Array(FIELD_CLIPMAPS),
    clipmapBricks: new Uint32Array(FIELD_CLIPMAPS),
    pairs: buffer("distanceField.pairs"),
    origins: new Int32Array(FIELD_CLIPMAPS * 3).fill(-96),
    voxels: new Float32Array(FIELD_CLIPMAPS),
    instances: buffer("distanceField.instances"),
    entries: buffer("distanceField.entries"),
    heightmaps: buffer("distanceField.heightmaps"),
    heights: buffer("distanceField.heights"),
    atlasPages: Array.from({ length: 8 }, (_, p) => `page${p}`),
    sampler: "atlasSampler",
    version: 0,
  };
  const field = {
    bindings: { clipmaps: ["c0", "c1", "c2", "c3"], sampler: "fieldSampler", uniforms: buffer("distanceField.uniforms"), counters: buffer("distanceField.counters"), version: 0 },
    merge,
  } as unknown as DistanceField;
  /** The field's frame: `bricks` merged in clipmap 0 (0: none). */
  const step = (bricks: number) => {
    merge.latest++;
    merge.clipmapBricks[0] = bricks;
    if (bricks > 0) merge.frame = merge.latest;
  };
  return { field, merge, step };
}

function encoder() {
  const log: string[] = [];
  const bound: Record<string, unknown[]> = {};
  let current = "";
  const e: GpuEncoder = {
    beginComputePass() {
      return {
        setPipeline: (p: { label: string }) => {
          current = p.label;
          bound[current] = [];
          log.push(p.label);
        },
        setBindGroup: (g: number, group: unknown) => void (bound[current]![g] = group),
        dispatchWorkgroups: (x: number) => log.push(`dispatch ${x}`),
        end: () => {},
      };
    },
    copyBufferToBuffer: (source: GpuBuffer) => void log.push(`copy ${(source as unknown as { label: string }).label}`),
    copyBufferToTexture: () => {},
    clearBuffer: (b: GpuBuffer) => void log.push(`clear ${(b as unknown as { label: string }).label}`),
    finish: () => ({}),
  };
  return { e, log, bound };
}

const frame = (eye: number[], cut = false): GiFrame => ({ eye, cut, sunDirection: [0, 1, 0], sunIrradiance: [3, 3, 3], sunConeTan: 0.01, preExposure: 1, sky: null });
const rules = giRules("medium", "off", { webgpu: true, manyLights: false, indirectLighting: "auto" });

/** `textured`: its view textures are GPU textures the outputs can be copied into (`GiViewTexture.gpu`). */
function running(tier: GiRules = rules, textured = false, scope?: { error: string | null }, world = fakeField()) {
  const { device, made } = fakeDevice(scope);
  const { field, merge, step } = world;
  const asked = { remerges: 0 };
  const volumes: number[][] = [];
  const textures: string[] = [];
  const viewTexture = (w: number, h: number, label: string): GiViewTexture => {
    textures.push(`${label} ${w}x${h}`);
    return { view: `${label}.view`, handle: `${label}.handle`, gpu: textured ? { label } : undefined, destroy: () => void textures.push(`destroy ${label}`) };
  };
  const gi = createGlobalIllumination(device, { rules: tier, field, remergeField: () => void asked.remerges++, viewTexture, volumeTexture: (k, w, h, d) => (volumes.push([k, w, h, d]), { gpu: { createView: (v: unknown) => ({ volume: k, v }) }, handle: `volume${k}` }) })!;
  const materials = new GiMaterialTable(4);
  const lights = new GiLightTable();
  gi.setMaterials(materials);
  gi.setLights(lights);
  return { gi, made, merge, step, materials, lights, volumes, textures, asked };
}

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** A camera's view (a kept object, as the task's). */
const cameraView = (o: { id?: number; width?: number; height?: number; debug?: GiDebugMode | null; reset?: boolean } = {}): GiView & { reset: boolean; debug: GiDebugMode | null } => ({
  id: o.id ?? 0,
  width: o.width ?? 320,
  height: o.height ?? 180,
  clip: identity,
  previousClip: identity,
  eye: [0, 1, 0],
  depth: "depth",
  normals: "normals",
  velocity: "velocity",
  reflectivity: "reflectivity",
  sceneColorHistory: "colorHistory",
  sceneColorMips: 4,
  sceneColorExposure: 1,
  reset: o.reset ?? false,
  view: identity,
  inverseView: identity,
  near: 0.1,
  far: 1000,
  projectX: 1,
  projectY: 0.5625,
  jitterX: 0,
  jitterY: 0,
  debug: o.debug ?? null,
  reference: false,
});

describe("createGlobalIllumination (ADR 0784 §4–§5, wave 3)", () => {
  it("is null without world lighting, and makes one module with a pipeline per entry point, laid out automatically", () => {
    const { device } = fakeDevice();
    const off = giRules("off", "off", { webgpu: true, manyLights: false, indirectLighting: "auto" });
    expect(createGlobalIllumination(device, { rules: off, field: fakeField().field, remergeField() {} })).toBeNull();
    const { made, volumes } = running();
    // The world's module, and (the tier gathers) the views'.
    expect(made.calls.filter((c) => c === "createShaderModule")).toHaveLength(2);
    expect(made.pipelines.slice(0, GI_ENTRY.length).map((p) => [p.entryPoint, p.layout])).toEqual(GI_ENTRY.map((e) => [e, "auto"]));
    // A probe-volume texture a clipmap: 3 × 32 × 16 × 32 (0687's packed layout).
    expect(volumes).toEqual([0, 1, 2, 3].map((k) => [k, 96, 16, 32]));
  });

  it("records the light grid, the merged bricks' surfaces, the relight share, the probes and the publish, each with its own bindings", () => {
    const { gi, made, step, lights } = running();
    lights.begin();
    lights.add(GI_LIGHT_KIND.POINT, 0, 2, 0, 0, -1, 0, 5, 5, 5, 8, 0, 0, true);
    lights.end();
    step(10);
    const { e, log } = encoder();
    gi.encodeFrame(e, frame([0, 1, 0], true));
    expect(log.filter((l) => !l.startsWith("clear "))).toEqual(["gi.lightGrid", "dispatch 256", "gi.voxelSurface", "dispatch 10", "gi.voxelLight", expect.stringMatching(/^dispatch \d+$/), "gi.probeTrace", "dispatch 2048", "gi.probePublish", "dispatch 1024"]);
    for (const entry of GI_ENTRY) {
      const group = made.groups.find((g) => g.label === `gi.${entry}`)!;
      expect(group.entries.map((x) => x.binding)).toEqual([...GI_ENTRY_BINDINGS[entry].group0]);
      expect(group.entries.every((x) => x.resource !== undefined && x.resource !== null)).toBe(true);
      expect(made.groups.some((g) => g.label === `gi.${entry}.field`)).toBe(GI_ENTRY_BINDINGS[entry].traces);
    }
  });

  it("binds the cookie atlas to voxel lighting and hands it the sun's cookie row, none without an atlas (ADR 0785 §2.4, T23)", () => {
    const { gi, made, step } = running();
    step(10);
    const sunCookie = Array.from({ length: 20 }, (_, k) => (k === 7 ? 3 : k / 10)); // a directional row
    const voxelLightGroup = () => made.groups.filter((g) => g.label === "gi.voxelLight").at(-1)!;
    const atlasBound = () => voxelLightGroup().entries.find((x) => x.binding === GI_BINDINGS.COOKIE_ATLAS)!.resource;
    const sunRow = () => Array.from(made.params.subarray(GI_PARAMS.SUN_COOKIE, GI_PARAMS.SUN_COOKIE + 20));
    gi.encodeFrame(encoder().e, { ...frame([0, 1, 0], true), sunCookie, cookieAtlas: null });
    expect(atlasBound()).toEqual({ texture: "gi.noCookies", view: undefined }); // the stand-in
    expect(sunRow()[7]).toBe(0); // no atlas: no cookie
    gi.encodeFrame(encoder().e, { ...frame([0, 1, 0]), sunCookie, cookieAtlas: "atlas.view" });
    expect(atlasBound()).toBe("atlas.view");
    expect(sunRow()).toEqual(sunCookie.map((v) => Math.fround(v)));
    expect(voxelLightGroup().entries.find((x) => x.binding === GI_BINDINGS.COOKIE_SAMPLER)!.resource).toMatchObject({ mipmapFilter: "linear" });
    const groups = made.groups.length;
    gi.encodeFrame(encoder().e, { ...frame([0, 1, 0]), sunCookie: null, cookieAtlas: "atlas.view" });
    expect(made.groups.length).toBe(groups); // the same atlas: no new groups
    expect(sunRow()[7]).toBe(0);
  });

  it("makes nothing on a steady frame, and records no grid or surface pass when nothing changed", () => {
    const { gi, made, step } = running();
    step(10);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    const calls = made.calls.length;
    for (let f = 0; f < 5; f++) {
      step(0);
      const { e, log } = encoder();
      gi.encodeFrame(e, frame([0.01, 1, 0]));
      expect(log.filter((l) => l.startsWith("gi."))).toEqual(["gi.voxelLight", "gi.probeTrace", "gi.probePublish"]);
    }
    expect(made.calls.length).toBe(calls);
  });

  it("uploads only the material rows that changed", () => {
    const { gi, made, step, materials } = running();
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    made.writes.length = 0;
    materials.set(2, [1, 0, 0], 1, [0, 0, 0]);
    step(0);
    gi.encodeFrame(encoder().e, frame([0, 1, 0]));
    expect(made.writes.filter((w) => w.label === "gi.materials")).toEqual([{ label: "gi.materials", offset: 2 * GI_MATERIAL.WORDS * 4 }]);
  });

  it("publishes the world-probe clipmaps as probe volumes around the eye, moved when they scroll", () => {
    const { gi, step } = running();
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    const source = gi.probeVolumes;
    expect(source.kind).toBe("dynamic");
    expect(source.volumes.map((v) => v.texture)).toEqual(["volume0", "volume1", "volume2", "volume3"]);
    const v0 = source.volumes[0]!;
    expect(Math.abs(v0.box.center[0]!)).toBeLessThan(v0.box.size[0]! / 8);
    const version = source.version;
    step(0);
    gi.encodeFrame(encoder().e, frame([0, 1, 0]));
    expect(source.version).toBe(version);
    step(0);
    gi.encodeFrame(encoder().e, frame([40, 1, 0]));
    expect(source.version).toBeGreaterThan(version);
    expect(v0.box.center[0]).toBeGreaterThan(30);
  });
});

// What light leaves a wall is kept per voxel face, and a face's surface is only found when the field merges its brick:
// bricks merged while no GI was there to see them stay black at every ray's hit, until something moves near them.
describe("a field whose bricks were merged before GI saw them", () => {
  const encode = (gi: ReturnType<typeof running>["gi"]) => gi.encodeFrame(encoder().e, frame([0, 1, 0]));

  it("is asked to merge them all again when GI is made over it (a setting remade GI, the field stayed)", () => {
    const world = fakeField();
    const first = running(rules, false, undefined, world);
    world.step(100);
    encode(first.gi);
    for (let f = 0; f < 3; f++) world.step(0), encode(first.gi);
    expect(first.asked.remerges).toBe(0); // it saw every brick since the field's first
    first.gi.dispose();
    const second = running(rules, false, undefined, world);
    expect(second.asked.remerges).toBe(1);
    for (let f = 0; f < 5; f++) world.step(f === 0 ? 100 : 0), encode(second.gi);
    expect(second.asked.remerges).toBe(1);
  });

  it("is asked again after frames GI didn't record in which it merged bricks, and not after frames in which it merged none", () => {
    const { gi, step, asked } = running();
    step(100);
    encode(gi);
    for (let f = 0; f < 4; f++) step(0);
    encode(gi);
    expect(asked.remerges).toBe(0);
    step(7); // not recorded
    step(0);
    encode(gi);
    expect(asked.remerges).toBe(1);
    step(7); // not recorded, and the next frame's merge hides it
    step(3);
    encode(gi);
    expect(asked.remerges).toBe(2);
    step(100);
    encode(gi);
    step(0);
    encode(gi);
    expect(asked.remerges).toBe(2);
  });
});

describe("createGlobalIllumination on a device that reports errors (render core proof, ticket 2)", () => {
  const high = giRules("high", "high", { webgpu: true, manyLights: false, indirectLighting: "auto" });
  const low = giRules("low", "off", { webgpu: true, manyLights: false, indirectLighting: "auto" });
  /** What a frame and a view of it record: the passes' names. */
  const recorded = (gi: ReturnType<typeof running>["gi"], view = cameraView()) => {
    const { e, log } = encoder();
    gi.encodeFrame(e, frame([0, 1, 0], true));
    gi.encodeView(e, view);
    return log.filter((l) => l.startsWith("gi."));
  };

  it("records every pass from the first frame (a frame skipped would miss the bricks the field merged in it), and goes on when its pipelines compiled", async () => {
    const { gi, made, step } = running(high, false, { error: null });
    expect(made.calls.filter((c) => c.startsWith("pushErrorScope"))).toEqual(["pushErrorScope validation"]);
    step(1);
    expect(recorded(gi)).toContain("gi.voxelSurface");
    expect(await gi.compiled).toEqual([]);
    expect(gi.failed).toBe(false);
    step(1);
    const passes = recorded(gi);
    expect(passes).toContain("gi.probeTrace");
    expect(passes).toContain("gi.reflectionTrace");
  });

  it("records nothing, in the frame or a view, once a pipeline failed to compile, and says why in `compiled`", async () => {
    const { gi, step } = running(high, false, { error: 'FXC compile failed with error: E_FAIL. - While initializing [ComputePipeline "gi.reflectionTrace"]' });
    expect(await gi.compiled).toEqual(['FXC compile failed with error: E_FAIL. - While initializing [ComputePipeline "gi.reflectionTrace"]']);
    expect(gi.failed).toBe(true);
    for (let f = 0; f < 3; f++) {
      step(1);
      expect(recorded(gi)).toEqual([]);
    }
    expect(gi.outputs(0)).toBeNull();
  });

  it("holds a debug view's module, made later at low, to the same: nothing recorded when it failed", async () => {
    const scope = { error: null as string | null };
    const { gi, step } = running(low, false, scope);
    await gi.compiled;
    step(1);
    scope.error = "FXC compile failed with error: E_FAIL.";
    const view = cameraView({ debug: "giScene" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    recorded(gi, view);
    await vi.waitFor(() => expect(gi.failed).toBe(true));
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual(["[myco] global illumination views: FXC compile failed with error: E_FAIL."]);
    warn.mockRestore();
    step(1);
    expect(recorded(gi, view).filter((l) => l.startsWith("gi.giDebug"))).toEqual([]);
    expect(gi.debugImage(0)).toBeNull();
  });

  it("is as before on a device without error scopes: recorded from the first frame", () => {
    const { gi, step } = running(high);
    step(1);
    expect(recorded(gi)).toContain("gi.probeTrace");
    expect(gi.failed).toBe(false);
  });
});

describe("createGlobalIllumination's views (ADR 0784 §6–§7, §11, waves 4–5)", () => {
  const tiers = {
    medium: giRules("medium", "off", { webgpu: true, manyLights: false, indirectLighting: "auto" }),
    mediumReflections: giRules("medium", "medium", { webgpu: true, manyLights: false, indirectLighting: "auto" }),
    high: giRules("high", "high", { webgpu: true, manyLights: false, indirectLighting: "auto" }),
    low: giRules("low", "off", { webgpu: true, manyLights: false, indirectLighting: "auto" }),
  };
  const viewEntries = (log: string[]) => log.filter((l) => l.startsWith("gi.") && !GI_ENTRY.includes(l.slice(3) as never));

  it("gathers a view at medium: probes placed, traced, filtered, integrated and filtered in time, each with its world, field and view groups", () => {
    const { gi, made, step } = running(tiers.medium);
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    expect(gi.outputs(0)).toBeNull();
    const { e, log, bound } = encoder();
    gi.encodeView(e, cameraView());
    // A view's first frame: its history is new, so the diffuse's bilateral runs too (ADR 0821 gap 14).
    expect(viewEntries(log)).toEqual(["gi.screenProbePlace", "gi.screenProbeTrace", "gi.screenProbeFilterFirst", "gi.screenProbeFilterAgain", "gi.screenProbeFilter", "gi.gatherIntegrate", "gi.gatherHistory", "gi.diffuseBilateral"]);
    // 320 x 180: 20 x 12 grid probes (16 px cells), 8 x 8 workgroups of cells and pixels.
    expect(log[log.indexOf("gi.screenProbePlace") + 1]).toBe("dispatch 3");
    expect(log[log.indexOf("gi.screenProbeTrace") + 1]).toBe("dispatch 240");
    expect(log[log.indexOf("gi.gatherIntegrate") + 1]).toBe("dispatch 40");
    for (const entry of ["screenProbePlace", "screenProbeTrace", "screenProbeFilterFirst", "screenProbeFilterAgain", "screenProbeFilter", "gatherIntegrate", "gatherHistory", "diffuseBilateral"] as GiViewEntry[]) {
      const spec = GI_VIEW_ENTRY_BINDINGS[entry];
      const group = made.groups.find((g) => g.label === `gi.${entry}.view`)!;
      expect(group.entries.map((x) => x.binding)).toEqual([...spec.view]);
      expect(group.entries.every((x) => x.resource !== undefined && x.resource !== null)).toBe(true);
      const world = made.groups.find((g) => g.label === `gi.${entry}.world`)!;
      expect(world.entries.map((x) => x.binding)).toEqual([...spec.group0]);
      expect(world.entries.every((x) => x.resource !== undefined && x.resource !== null)).toBe(true);
      expect(made.groups.find((g) => g.label === `gi.${entry}.field`)!.entries.length > 0).toBe(spec.traces);
      expect(bound[`gi.${entry}`]).toHaveLength(GI_VIEW_GROUP + 1);
    }
    expect(gi.outputs(0)).not.toBeNull();
  });

  it("adds adaptive probes at high, and traced reflections when they're on", () => {
    for (const [tier, expected] of [
      [tiers.high, ["gi.screenProbePlace", "gi.screenProbeAdaptive", "gi.screenProbeTrace", "gi.screenProbeFilterFirst", "gi.screenProbeFilterAgain", "gi.screenProbeFilter", "gi.gatherIntegrate", "gi.reflectionTrace", "gi.reflectionResolve", "gi.gatherHistory", "gi.diffuseBilateral", "gi.reflectionBilateral"]],
      [tiers.mediumReflections, ["gi.screenProbePlace", "gi.screenProbeTrace", "gi.screenProbeFilterFirst", "gi.screenProbeFilterAgain", "gi.screenProbeFilter", "gi.gatherIntegrate", "gi.reflectionTrace", "gi.reflectionResolve", "gi.gatherHistory", "gi.diffuseBilateral", "gi.reflectionBilateral"]],
    ] as const) {
      const { gi, step } = running(tier);
      step(1);
      gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
      const { e, log } = encoder();
      gi.encodeView(e, cameraView());
      expect(viewEntries(log)).toEqual(expected);
      // High: 240 grid probes and up to 120 adaptive ones are traced.
      if (tier === tiers.high) expect(log[log.indexOf("gi.screenProbeTrace") + 1]).toBe("dispatch 360");
    }
  });

  it("hands out this frame's outputs, the other pair the next frame (each is the next frame's history), once the history is no longer new", () => {
    const { gi, step, textures } = running(tiers.medium);
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    gi.encodeView(encoder().e, cameraView());
    expect(textures.filter((t) => !t.startsWith("destroy")).sort()).toEqual(["gi.diffuse00 320x180", "gi.diffuse10 320x180", "gi.diffuseOut0 320x180", "gi.gatherDiffuse0 320x180", "gi.gatherSpecular0 320x180", "gi.specular00 320x180", "gi.specular10 320x180", "gi.specularOut0 320x180", "gi.state00 320x180", "gi.state10 320x180"]);
    // While the history is new the diffuse is the bilateral's result, one texture (ADR 0821 gap 14).
    expect(gi.outputs(0)!.diffuse).toBe("gi.diffuseOut0.handle");
    for (let f = 2; f < GI_BILATERAL_FRAMES; f++) {
      gi.encodeFrame(encoder().e, frame([0, 1, 0]));
      gi.encodeView(encoder().e, cameraView());
      expect(gi.outputs(0)!.diffuse).toBe("gi.diffuseOut0.handle");
    }
    gi.encodeFrame(encoder().e, frame([0, 1, 0]));
    gi.encodeView(encoder().e, cameraView());
    const first = { ...gi.outputs(0)! };
    gi.encodeFrame(encoder().e, frame([0, 1, 0]));
    gi.encodeView(encoder().e, cameraView());
    const second = gi.outputs(0)!;
    expect(second.diffuse).not.toBe(first.diffuse);
    expect(second.specular).not.toBe(first.specular);
    expect(second.version).toBeGreaterThan(first.version);
    expect([first.diffuse, second.diffuse].sort()).toEqual(["gi.diffuse00.handle", "gi.diffuse10.handle"]);
  });

  it("hands out the same output textures every frame where it can copy into them, this frame's outputs copied in", () => {
    const { gi, step } = running(tiers.medium, true);
    step(1);
    const copies: string[] = [];
    const copying = () => {
      const c = encoder();
      c.e.copyTextureToTexture = (from: unknown, into: unknown) => void copies.push(`${(from as { texture: { label: string } }).texture.label} > ${(into as { texture: { label: string } }).texture.label}`);
      return c.e;
    };
    gi.encodeFrame(copying(), frame([0, 1, 0], true));
    gi.encodeView(copying(), cameraView());
    const first = { ...gi.outputs(0)! };
    gi.encodeFrame(copying(), frame([0, 1, 0]));
    gi.encodeView(copying(), cameraView());
    const second = { ...gi.outputs(0)! };
    // Materials bind one texture each from frame to frame (a texture that changed each frame rebuilt their bind groups).
    expect([first.diffuse, first.specular]).toEqual(["gi.diffuseOut0.handle", "gi.specularOut0.handle"]);
    expect([second.diffuse, second.specular]).toEqual([first.diffuse, first.specular]);
    expect(second.version).toBeGreaterThan(first.version);
    // Each frame's history pair, in turn, is what was copied in; the diffuse's only once its history is no longer new
    // (until then the bilateral writes the texture, ADR 0821 gap 14).
    expect(copies).toEqual(["gi.specular10 > gi.specularOut0", "gi.specular00 > gi.specularOut0"]);
    for (let f = 3; f < GI_BILATERAL_FRAMES; f++) {
      gi.encodeFrame(copying(), frame([0, 1, 0]));
      gi.encodeView(copying(), cameraView());
    }
    copies.length = 0;
    const parity = (GI_BILATERAL_FRAMES - 1) & 1; // the last new frame's: a frame's parity is its number's
    for (let f = 0; f < 2; f++) {
      gi.encodeFrame(copying(), frame([0, 1, 0]));
      gi.encodeView(copying(), cameraView());
      expect([gi.outputs(0)!.diffuse, gi.outputs(0)!.specular]).toEqual([first.diffuse, first.specular]);
    }
    const pair = (p: number) => [`gi.diffuse${p}0 > gi.diffuseOut0`, `gi.specular${p}0 > gi.specularOut0`];
    expect(copies).toEqual([...pair(parity ^ 1), ...pair(parity)]);
  });

  it("hands out the bilateral's result as the specular while reflections are traced, filtering this frame's history output (T45)", () => {
    const { gi, made, step, textures } = running(tiers.mediumReflections);
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    gi.encodeView(encoder().e, cameraView());
    expect(textures.filter((t) => t.startsWith("gi.filtered"))).toEqual(["gi.filtered0 320x180"]);
    const first = { ...gi.outputs(0)! };
    gi.encodeFrame(encoder().e, frame([0, 1, 0]));
    gi.encodeView(encoder().e, cameraView());
    const second = gi.outputs(0)!;
    expect([first.specular, second.specular]).toEqual(["gi.filtered0.handle", "gi.filtered0.handle"]);
    // Per parity, the bilateral reads the specular the history pass writes that frame, and writes the filtered texture.
    const of = (entry: string) => made.groups.filter((g) => g.label === `gi.${entry}.view`).map((g) => new Map(g.entries.map((x) => [x.binding, x.resource])));
    const history = of("gatherHistory"), bilateral = of("reflectionBilateral");
    expect(bilateral).toHaveLength(2);
    for (let parity = 0; parity < 2; parity++) {
      expect(bilateral[parity]!.get(GI_VIEW_BINDINGS.SPECULAR_CURRENT)).toBe(history[parity]!.get(GI_VIEW_BINDINGS.SPECULAR_OUT));
      expect(bilateral[parity]!.get(GI_VIEW_BINDINGS.FILTERED_OUT)).toBe("gi.filtered0.view");
    }
  });

  describe("the diffuse's bilateral while a history is new (ADR 0821 gap 14)", () => {
    /** A view drawn frame after frame on a device whose textures copy: per frame, what was recorded and handed out. */
    const drawing = (tier: GiRules = tiers.medium) => {
      const { gi, made, step, textures } = running(tier, true);
      step(1);
      gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
      const draw = (v: GiView) => {
        const { e, log } = encoder();
        const copies: string[] = [];
        e.copyTextureToTexture = (from: unknown, into: unknown) => void copies.push(`${(from as { texture: { label: string } }).texture.label} > ${(into as { texture: { label: string } }).texture.label}`);
        gi.encodeFrame(e, frame([0, 1, 0]));
        gi.encodeView(e, v);
        const entries = viewEntries(log);
        const at = log.indexOf("gi.diffuseBilateral");
        return { entries, filtered: at >= 0, dispatch: at >= 0 ? log[at + 1] : null, copied: copies.some((c) => c.endsWith("> gi.diffuseOut0")), diffuse: gi.outputs(0)!.diffuse, specular: gi.outputs(0)!.specular, version: gi.outputs(0)!.version };
      };
      return { gi, made, textures, draw };
    };
    /** Frames drawn until the bilateral is no longer recorded (at most 32). */
    const filteredFrames = (draw: (v: GiView) => { filtered: boolean }, first: GiView, rest: GiView): number => {
      let n = 0;
      for (let v = first; n < 32 && draw(v).filtered; v = rest) n++;
      return n;
    };

    it("is recorded on the frames after a reset, after the temporal filter, and not at all on a settled frame", () => {
      const { made, draw } = drawing();
      const v = cameraView();
      // Frames 1 to GI_BILATERAL_FRAMES - 1 of a history: the frames a pixel that kept its history takes any of it.
      for (let f = 1; f < GI_BILATERAL_FRAMES; f++) {
        const drawn = draw(v);
        expect(drawn.entries.slice(-2)).toEqual(["gi.gatherHistory", "gi.diffuseBilateral"]);
        expect(drawn.dispatch).toBe("dispatch 40"); // every pixel: 320 px in 8 x 8 workgroups
        expect(drawn.copied).toBe(false); // the bilateral writes the output: nothing is copied over it
      }
      // Settled: no dispatch (not one with nothing to do), and the temporal filter's output is copied as it was.
      for (let f = 0; f < 8; f++) {
        const drawn = draw(v);
        expect(drawn.entries).toEqual(["gi.screenProbePlace", "gi.screenProbeTrace", "gi.screenProbeFilterFirst", "gi.screenProbeFilterAgain", "gi.screenProbeFilter", "gi.gatherIntegrate", "gi.gatherHistory"]);
        expect(drawn.copied).toBe(true);
      }
      // Per parity it reads the diffuse the temporal filter wrote that frame, and how long it has seen the surface (the
      // state), and writes the texture the materials read; the histories themselves are never written by it.
      const of = (entry: string) => made.groups.filter((g) => g.label === `gi.${entry}.view`).map((g) => new Map(g.entries.map((x) => [x.binding, x.resource])));
      const history = of("gatherHistory"), bilateral = of("diffuseBilateral");
      expect(bilateral).toHaveLength(2);
      for (let parity = 0; parity < 2; parity++) {
        expect(bilateral[parity]!.get(GI_VIEW_BINDINGS.DIFFUSE_CURRENT)).toBe(history[parity]!.get(GI_VIEW_BINDINGS.DIFFUSE_OUT));
        expect(bilateral[parity]!.get(GI_VIEW_BINDINGS.STATE_CURRENT)).toBe(history[parity]!.get(GI_VIEW_BINDINGS.STATE_OUT));
        expect(history[parity]!.get(GI_VIEW_BINDINGS.HISTORY_STATE)).toBe(history[parity ^ 1]!.get(GI_VIEW_BINDINGS.STATE_OUT));
        expect(bilateral[parity]!.get(GI_VIEW_BINDINGS.DIFFUSE_FILTERED_OUT)).toBe("gi.diffuseOut0.view");
        expect([history[parity]!.get(GI_VIEW_BINDINGS.HISTORY_DIFFUSE), history[parity]!.get(GI_VIEW_BINDINGS.DIFFUSE_OUT)]).not.toContain("gi.diffuseOut0.view");
      }
    });

    it("hands out the same textures through new and settled frames, a new version each frame", () => {
      const { draw } = drawing();
      const v = cameraView();
      const first = draw(v);
      expect([first.diffuse, first.specular]).toEqual(["gi.diffuseOut0.handle", "gi.specularOut0.handle"]);
      let version = first.version;
      for (let f = 0; f < GI_BILATERAL_FRAMES + 4; f++) {
        const drawn = draw(v);
        expect([drawn.diffuse, drawn.specular]).toEqual([first.diffuse, first.specular]);
        expect(drawn.version).toBeGreaterThan(version);
        version = drawn.version;
      }
    });

    it("starts again at a cut and at a resize, from the frame of the latest one", () => {
      const { textures, draw } = drawing();
      const v = cameraView(), cut = cameraView({ reset: true });
      const young = GI_BILATERAL_FRAMES - 1;
      expect(filteredFrames(draw, v, v)).toBe(young); // the view's first frames
      expect(draw(v).filtered).toBe(false);
      expect(filteredFrames(draw, cut, v)).toBe(young); // a camera cut
      expect(draw(v).filtered).toBe(false);
      // A cut one frame into another's: the count starts over.
      expect(draw(cut).filtered).toBe(true);
      expect(filteredFrames(draw, cut, v)).toBe(young);
      // A resize: new textures, a new history.
      const wide = cameraView({ width: 640, height: 360 });
      const resized = draw(wide);
      expect(textures.at(-1)).toMatch(/640x360$/);
      expect([resized.filtered, resized.dispatch, resized.diffuse]).toEqual([true, "dispatch 80", "gi.diffuseOut0.handle"]);
      expect(filteredFrames(draw, wide, wide)).toBe(young - 1);
      expect(draw(wide).copied).toBe(true);
    });

    it("runs with traced reflections too, before their bilateral, and never in reference mode (its filters are off)", () => {
      const reflections = drawing(tiers.mediumReflections);
      const v = cameraView();
      expect(reflections.draw(v).entries.slice(-3)).toEqual(["gi.gatherHistory", "gi.diffuseBilateral", "gi.reflectionBilateral"]);
      for (let f = 2; f < GI_BILATERAL_FRAMES; f++) reflections.draw(v);
      // The reflections' own bilateral still runs every frame: it also answers a noisy neighbourhood, and writes the
      // one texture the view's specular is.
      expect(reflections.draw(v).entries.slice(-2)).toEqual(["gi.gatherHistory", "gi.reflectionBilateral"]);
      const reference = drawing();
      const exact = { ...cameraView(), reference: true };
      for (let f = 0; f < GI_BILATERAL_FRAMES + 2; f++) {
        const drawn = reference.draw(exact);
        expect(drawn.filtered).toBe(false);
        expect(drawn.copied).toBe(true);
      }
    });
  });

  it("makes nothing on a steady frame of a view, and its buffers and textures again only when it's resized", () => {
    const { gi, made, step, textures } = running(tiers.high);
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    const v = cameraView();
    gi.encodeView(encoder().e, v);
    gi.encodeFrame(encoder().e, frame([0, 1, 0]));
    gi.encodeView(encoder().e, v);
    const calls = made.calls.length, made0 = textures.length;
    // One encoder and one frame, kept: what the loop allocates is GI's.
    const pass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
    const quiet: GpuEncoder = { beginComputePass: () => pass, copyBufferToBuffer() {}, copyBufferToTexture() {}, clearBuffer() {}, finish: () => null };
    const kept = frame([0, 1, 0]);
    made.writes.push = () => 0; // the fake device's own log
    const steady = () => {
      for (let i = 0; i < 200; i++) {
        step(0);
        gi.encodeFrame(quiet, kept);
        gi.encodeView(quiet, v);
      }
    };
    steady();
    expect(made.calls.length).toBe(calls);
    expect(textures.length).toBe(made0);
    const gc = globalThis as { gc?: () => void };
    if (gc.gc) {
      // The heap check needs --expose-gc: 2000 steady encodes of the view after a warm-up stay under 384 KB, about
      // 250 KB of which is the test runner's own, so an object of 64 bytes a frame would fail it.
      const views = () => {
        for (let i = 0; i < 2000; i++) gi.encodeView(quiet, v);
      };
      views();
      gc.gc();
      const before = process.memoryUsage().heapUsed;
      views();
      expect(process.memoryUsage().heapUsed - before).toBeLessThan(384 * 1024);
    }
    gi.encodeView(encoder().e, cameraView({ width: 640, height: 360 }));
    expect(textures.filter((t) => t.startsWith("destroy")).length).toBeGreaterThan(0);
    expect(textures.at(-1)).toMatch(/640x360$/);
  });

  it("traces no screen steps on a frame whose history starts again (a first frame, a cut, a resize): last frame's colour isn't this view's", () => {
    const { gi, made, step } = running(tiers.medium);
    step(1);
    const drawn = (v: ReturnType<typeof cameraView>) => {
      gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
      gi.encodeView(encoder().e, v);
      return { reset: (made.view[GI_VIEW.FLAGS]! & GI_VIEW_FLAGS.RESET) !== 0, screenSteps: made.view[GI_VIEW.SCREEN_STEPS] };
    };
    const steps = tiers.medium.gather!.screenSteps;
    expect(steps).toBeGreaterThan(0);
    expect(drawn(cameraView())).toEqual({ reset: true, screenSteps: 0 }); // the view's first frame
    expect(drawn(cameraView())).toEqual({ reset: false, screenSteps: steps });
    expect(drawn(cameraView({ reset: true }))).toEqual({ reset: true, screenSteps: 0 }); // a camera cut
    expect(drawn(cameraView())).toEqual({ reset: false, screenSteps: steps });
    expect(drawn(cameraView({ width: 640, height: 360 }))).toEqual({ reset: true, screenSteps: 0 }); // other textures
    expect(drawn(cameraView({ width: 640, height: 360 }))).toEqual({ reset: false, screenSteps: steps });
    // And as before without a colour history at all.
    expect(drawn({ ...cameraView({ width: 640, height: 360 }), sceneColorHistory: null })).toEqual({ reset: false, screenSteps: 0 });
  });

  it("at low draws only the world's debug views (giScene, giWorldProbes), into a debug image, and gathers nothing", () => {
    const { gi, step } = running(tiers.low);
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    const quiet = encoder();
    gi.encodeView(quiet.e, cameraView());
    expect(viewEntries(quiet.log)).toEqual([]);
    expect(gi.outputs(0)).toBeNull();
    const shown = encoder();
    gi.encodeView(shown.e, cameraView({ debug: "giScene" }));
    expect(viewEntries(shown.log)).toEqual(["gi.giDebugWorld"]);
    expect(gi.debugImage(0)?.handle).toBe("gi.debug0.handle");
    gi.encodeView(encoder().e, cameraView({ debug: null }));
    expect(gi.debugImage(0)).toBeNull();
  });

  it("draws the gather's debug views after the gather, and frees a removed view's textures", () => {
    const { gi, step, textures } = running(tiers.mediumReflections);
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    for (const mode of ["giScreenProbes", "giTrace", "giDiffuse", "giSpecular", "giHistory", "giReflectionRays"] as const) {
      const { e, log } = encoder();
      gi.encodeView(e, cameraView({ debug: mode }));
      expect(viewEntries(log).at(-1)).toBe("gi.giDebugView");
      expect(viewEntries(log).at(-2)).toBe("gi.reflectionBilateral");
    }
    gi.removeView(0);
    expect(gi.outputs(0)).toBeNull();
    expect(textures.filter((t) => t.startsWith("destroy gi.diffuse00"))).toHaveLength(1);
  });

  it("copies last frame's counters (world and views) before clearing them for this frame", () => {
    const { gi, step } = running(tiers.medium);
    step(1);
    const { e, log } = encoder();
    const commands = { record: (work: (enc: GpuEncoder) => void) => work(e), write: () => {}, submitted: () => {} };
    gi.encodeFrame(e, { ...frame([0, 1, 0], true), readCounters: true, commands });
    expect(log.indexOf("copy gi.counters")).toBeGreaterThanOrEqual(0);
    expect(log.indexOf("copy gi.counters")).toBeLessThan(log.indexOf("clear gi.counters"));
  });
});
