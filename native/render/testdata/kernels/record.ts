// What the engine's four GPU modules make and run, seen by a device that only writes down what it is asked for: the
// first half of the kernels' generator (`generate.ts`; CM4, seam S4). `recordAll` builds each module by its real
// constructors for every quality, runs a few frames of it with one camera at two sizes, and gives back each
// pipeline (its text, its entry point, its layout), each dispatch with the resource at every binding, and each
// buffer and texture made. Nothing here copies a table of the modules, so a kernel, a binding or a size that
// changes there changes the output.
import { FieldInstanceTable } from "../../../../src/engine/render/distanceField/instances";
import { INSTANCE_SOURCE, NONE } from "../../../../src/engine/render/distanceField/layout";
import { createDistanceField } from "../../../../src/engine/render/distanceField/merge";
import { createGlobalIllumination } from "../../../../src/engine/render/gi/create";
import { giRules } from "../../../../src/engine/render/gi/giRules";
import { ColorHistory } from "../../../../src/engine/render/gi/colorHistory";
import { GiLightTable } from "../../../../src/engine/render/gi/lights";
import { GiMaterialTable } from "../../../../src/engine/render/gi/materials";
import { GI_VIEW_ENTRY_BINDINGS } from "../../../../src/engine/render/gi/viewKernels";
import { GI_ENTRY_BINDINGS } from "../../../../src/engine/render/gi/worldKernels";
import { MANY_LIGHTS_TIERS } from "../../../../src/engine/render/lights/manyLightRules";
import { VIRTUAL_SHADOW_TIERS } from "../../../../src/engine/render/lights/virtualShadowRules";
import { createManyLights } from "../../../../src/engine/render/manyLights/create";
import { VsmClusterPairs } from "../../../../src/engine/render/vsm/clusterPairs";
import { createVirtualShadows } from "../../../../src/engine/render/vsm/index";
import { VsmProjection } from "../../../../src/engine/render/vsm/project";
import { VsmRaster } from "../../../../src/engine/render/vsm/raster";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** A buffer or a texture a module made, or one the core gives it (`external`). */
export interface Resource {
  readonly kind: "buffer" | "texture" | "sampler";
  readonly label: string;
  readonly external: boolean;
  /** A buffer's bytes, a texture's size. */
  readonly size: any;
  readonly descriptor: any;
}

/** One binding of a dispatch: the resource, the part of it, and the dynamic offset. */
export interface Bound {
  readonly group: number;
  readonly binding: number;
  readonly resource: Resource;
  readonly offset: number;
  readonly size: number;
  readonly dynamic: number;
  /** A texture view's descriptor. */
  readonly view: any;
}

export interface Pipeline {
  readonly label: string;
  readonly entry: string;
  readonly code: string;
  /** Each group's layout entries, or `null` for a layout the browser derives from the text. */
  readonly layout: readonly (readonly any[])[] | null;
  /** A render pipeline's fragment entry point, or `null` (a compute pipeline, a draw of depth alone). */
  readonly fragment: string | null;
  readonly render: boolean;
}

export interface Dispatched {
  readonly pipeline: Pipeline;
  readonly bound: readonly Bound[];
  /** The groups, or the buffer that holds them and where. */
  readonly groups: readonly [number, number, number] | null;
  readonly indirect: { readonly buffer: Resource; readonly offset: number } | null;
  /** Which frame of the recording and which of the frame's compute passes. */
  readonly frame: number;
  readonly pass: number;
}

export interface Write {
  readonly buffer: Resource;
  readonly offset: number;
  readonly bytes: Uint8Array;
  /** The frame it was written in; `MAKING`: by the module's constructor, so what the buffer starts with. */
  readonly frame: number;
}

export type ModuleName = "vsm" | "field" | "lights" | "gi";

/** One module of one quality at one camera size. */
export interface Recording {
  readonly module: ModuleName;
  readonly quality: string;
  /** What the texts depend on besides the quality: `maps`, `field`. */
  readonly options: readonly string[];
  readonly width: number;
  readonly height: number;
  readonly pipelines: Pipeline[];
  readonly resources: Resource[];
  readonly dispatches: Dispatched[];
  readonly writes: Write[];
}

/** The frames recorded of each: enough for every clipmap, probe set and ping-pong half to have had its turn. */
const FRAMES = 14;

/** `Write.frame` while the constructors run; -1 while the recording sets the module up. */
export const MAKING = -2;

function bytesOf(data: any, dataOffset = 0, size?: number): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(dataOffset, size === undefined ? undefined : dataOffset + size));
  const element = data instanceof DataView ? 1 : data.BYTES_PER_ELEMENT;
  const start = data.byteOffset + dataOffset * element;
  const length = size === undefined ? data.byteLength - dataOffset * element : size * element;
  return new Uint8Array(data.buffer.slice(start, start + length));
}

function recorder(module: ModuleName, quality: string, width: number, height: number, options: readonly string[] = []) {
  const recording: Recording = { module, quality, options, width, height, pipelines: [], resources: [], dispatches: [], writes: [] };
  let frame = MAKING;
  let pass = 0;
  const made = (kind: Resource["kind"], descriptor: any, external: boolean): any => {
    const size = kind === "buffer" ? descriptor.size : descriptor.size;
    const resource = { kind, label: descriptor.label ?? "", external, size, descriptor, destroy() {}, createView: (view?: any) => ({ resource, view: view ?? null }) };
    if (!external) recording.resources.push(resource);
    return resource;
  };
  const device: any = {
    features: new Set(["texture-formats-tier1", "clip-distances", "rg11b10ufloat-renderable"]),
    limits: {},
    createBuffer: (d: any) => made("buffer", d, false),
    createTexture: (d: any) => made("texture", d, false),
    createSampler: (d: any) => ({ kind: "sampler", label: d?.label ?? "", external: false, size: 0, descriptor: d ?? {} }),
    createShaderModule: (d: any) => ({ code: d.code, getCompilationInfo: () => Promise.resolve({ messages: [] }) }),
    createBindGroupLayout: (d: any) => d,
    createPipelineLayout: (d: any) => d,
    createComputePipeline(d: any) {
      const layout = d.layout === "auto" ? null : d.layout.bindGroupLayouts.map((l: any) => l.entries);
      const pipeline: any = { label: d.label, entry: d.compute.entryPoint, code: d.compute.module.code, layout, fragment: null, render: false, getBindGroupLayout: (g: number) => ({ derived: g }) };
      recording.pipelines.push(pipeline);
      return pipeline;
    },
    createRenderPipeline(d: any) {
      const pipeline: any = { label: d.label, entry: d.vertex.entryPoint, code: d.vertex.module.code, layout: d.layout.bindGroupLayouts.map((l: any) => l.entries), fragment: d.fragment?.entryPoint ?? null, render: true };
      recording.pipelines.push(pipeline);
      return pipeline;
    },
    createRenderBundleEncoder() {
      let pipeline: any;
      let groups: any[] = [];
      const drawn = (buffer: any, offset: number) => recording.dispatches.push({ pipeline, bound: bound(groups.slice(0, pipeline.layout.length)), groups: null, indirect: { buffer, offset }, frame, pass });
      return {
        setPipeline: (p: any) => (pipeline = p),
        setBindGroup: (g: number, group: any, offsets: any = []) => (groups[g] = { group, offsets: Array.from(offsets) }),
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndirect: drawn,
        drawIndexedIndirect: drawn,
        finish: () => (groups = []),
      };
    },
    createBindGroup: (d: any) => d,
    queue: {
      writeBuffer: (buffer: any, offset: number, data: any, dataOffset?: number, size?: number) => recording.writes.push({ buffer, offset, bytes: bytesOf(data, dataOffset, size), frame }),
      writeTexture() {},
      submit() {},
    },
  };
  const bound = (groups: any[]): Bound[] =>
    groups.flatMap((g, group) => {
      if (!g) return [];
      // dynamic offsets go to the layout's dynamic bindings in binding order
      const dynamic: number[] = (g.group.layout.entries ?? []).filter((e: any) => e.buffer?.hasDynamicOffset).map((e: any) => e.binding).sort((a: number, b: number) => a - b);
      return g.group.entries.map((e: any): Bound => {
        const r = e.resource;
        const at = dynamic.indexOf(e.binding);
        const resource = r.buffer ?? r.resource ?? r;
        return { group, binding: e.binding, resource, offset: r.offset ?? 0, size: r.size ?? 0, dynamic: at < 0 ? -1 : (g.offsets[at] ?? 0), view: r.resource ? r.view : null };
      });
    });
  const encoder: any = {
    beginComputePass() {
      pass++;
      let pipeline: any;
      const groups: any[] = [];
      const ran = (x: [number, number, number] | null, indirect: any) => recording.dispatches.push({ pipeline, bound: bound(groups), groups: x, indirect, frame, pass });
      return {
        setPipeline: (p: any) => (pipeline = p),
        setBindGroup(g: number, group: any, offsets: any = [], start = 0, length = offsets.length) {
          groups[g] = { group, offsets: Array.from(offsets).slice(start, start + length) };
        },
        dispatchWorkgroups: (x: number, y = 1, z = 1) => ran([x, y, z], null),
        dispatchWorkgroupsIndirect: (buffer: any, offset: number) => ran(null, { buffer, offset }),
        end() {},
      };
    },
    beginRenderPass: () => ({ executeBundles() {}, setViewport() {}, setBindGroup() {}, setPipeline() {}, draw() {}, drawIndirect() {}, end() {} }),
    copyBufferToBuffer() {},
    copyBufferToTexture() {},
    copyTextureToTexture() {},
    clearBuffer() {},
    finish: () => ({}),
  };
  const commands: any = {
    record: (work: (encoder: any) => void) => work(encoder),
    write: (buffer: any, offset: number, data: any) => recording.writes.push({ buffer, offset, bytes: bytesOf(data), frame }),
    submitted() {},
  };
  const outside = (label: string, kind: "buffer" | "texture" = "texture", descriptor: any = {}) => made(kind, { size: 16, ...descriptor, label }, true);
  return { recording, device, encoder, commands, view: (label: string, descriptor?: any) => outside(label, "texture", descriptor).createView(), buffer: (label: string) => outside(label, "buffer"), made: () => void (frame = -1), next: () => void frame++ };
}

/** `value`, which a module had room for or a device for here. */
function there<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`the recording device was refused ${what}`);
  return value;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** The virtual shadow maps' tables as the engine makes them (`babylon/virtualShadowTask.ts`), four cameras. */
const CAPACITIES = { localLights: 16, casters: 65536, dirty: 4096, bins: 1024, views: 4, tiles: 65536 };
const FROXELS = { columns: 160, rows: 90, slices: 64, start: 0.1, end: 100 };

function recordShadows(quality: keyof typeof VIRTUAL_SHADOW_TIERS, width: number, height: number): Recording {
  const { recording, device, encoder, commands, view, buffer, made, next } = recorder("vsm", quality, width, height);
  const tier = VIRTUAL_SHADOW_TIERS[quality]!;
  const shadows = createVirtualShadows(device, commands, { tier, capacities: CAPACITIES });
  const raster = new VsmRaster(device, shadows, { tier, bins: CAPACITIES.bins, clipDistances: false });
  const projection = new VsmProjection(device, shadows, raster, { tier, views: CAPACITIES.views });
  const pairs = new VsmClusterPairs(device, shadows, raster, { capacity: tier.pairs, views: CAPACITIES.views } as any);
  made();
  const clusters: any = { version: 1 };
  for (const name of ["pool", "clusters", "instances", "visible", "args"]) clusters[name] = buffer(`clusters ${name}`);
  pairs.attach(clusters);
  const mesh = buffer("mesh");
  const bin = there(shadows.addBin({ indexCount: 3, firstIndex: 0, baseVertex: 0 }), "a bin");
  const stream = (stride: number, format: string) => ({ buffer: mesh, stride, offset: 0, format });
  for (const kind of ["opaque", "cutout", "heightfield"]) {
    const alpha = { view: view("material alpha"), sampler: device.createSampler({ label: "material alpha", magFilter: "linear", minFilter: "linear" }), channel: 3, cutoff: 0.5, transform: [1, 1, 0, 0] };
    const field = kind === "heightfield" ? { view: view("terrain heights"), size: [1, 1, 1, 1], toField: IDENTITY } : undefined;
    raster.setBin(kind === "opaque" ? bin : there(shadows.addBin({ indexCount: 3, firstIndex: 0, baseVertex: 0 }), "a bin"), { pool: "composite", kind, position: stream(12, "float32x3"), index: { buffer: mesh, format: "uint32" }, uv: stream(8, "float32x2"), alpha, field } as any);
  }
  shadows.addView();
  const row = { world: IDENTITY, boxMin: [0, 0, 0], boxMax: [1, 1, 1], bin, casts: true, cutout: false, mover: false, mirrored: false, hidden: false, geometry: 0, material: 0, version: 0 };
  const caster = there(shadows.addCaster(), "a caster");
  const camera: any = {
    depth: view("view depth"), depthWidth: width, depthHeight: height, viewport: [0, 0, width, height], toWorld: IDENTITY, rayX: [1, 0, 0, 0], rayY: [1, 0, 0, 0], eye: [0, 0, 0],
    footprint: 0.001, footprintBase: 0, far: 1000, minSize: 0, slots: [], slotCount: 0, froxels: { ...FROXELS, distribution: 32 },
  };
  projection.mask(0, width, height);
  for (let frame = 0; frame < FRAMES; frame++) {
    next();
    // a caster that moves, so the invalidation has a box to look at
    shadows.setCaster(caster, { ...row, boxMax: [1, 1 + frame, 1], version: frame } as any);
    shadows.setMaps({ sun: { direction: [0.3, -0.9, 0.1], bounds: [-10, -10, -10, 10, 10, 10], invalidate: false }, locals: [], localCount: 0, shadowDistance: 200, centre: [0, 0, 0] } as any);
    shadows.encodeFrame(encoder);
    shadows.markView(encoder, 0 as any, camera);
    shadows.encodeView(encoder, 0 as any);
    pairs.encode(encoder, 0 as any, { still: 0, moving: 16 } as any);
    raster.encode(encoder);
    projection.encode(encoder, 0 as any, camera, { normalBias: 0.02, filter: "pcss", softness: 0.5, frame } as any);
  }
  return recording;
}

type Quality = "low" | "medium" | "high";
const QUALITIES: readonly Quality[] = ["low", "medium", "high"];

const fieldRules = (quality: Quality) => giRules(quality, quality === "low" ? "off" : quality, { webgpu: true, manyLights: true, indirectLighting: "auto" } as any);

function fieldOf(device: any, quality: Quality) {
  const f = fieldRules(quality).field as any;
  const field = createDistanceField(device, { fieldSize: f.fieldSize, steps: f.steps, bricksPerFrame: f.bricksPerFrame, stashBricks: f.stashBricks, atlasPages: f.atlasBytes / 256 ** 3, instances: f.instances, meshFields: f.meshFields });
  const table = new FieldInstanceTable(64);
  table.add(IDENTITY, { source: (INSTANCE_SOURCE.BOX << INSTANCE_SOURCE.KIND_SHIFT) >>> 0, localBox: [-1, -1, -1, 1, 1, 1], coverage: 1, flags: 0, material: NONE });
  field.setInstances(table);
  return field;
}

/** Lets the promises that say a pipeline compiled settle: some kernels run only then. */
const settle = () => new Promise<void>((done) => setTimeout(done, 0));

async function recordField(quality: Quality, width: number, height: number): Promise<Recording> {
  const { recording, device, encoder, made, next } = recorder("field", quality, width, height);
  const field = fieldOf(device, quality);
  made();
  await settle();
  for (let frame = 0; frame < FRAMES; frame++) {
    next();
    field.encodeFrame(encoder, { eye: [frame * 0.01, 0, 0], cut: frame === 0, readCounters: false } as any);
  }
  return recording;
}

async function recordIllumination(quality: Quality, width: number, height: number): Promise<Recording> {
  const { recording, device, encoder, view, made, next } = recorder("gi", quality, width, height);
  const rules = fieldRules(quality);
  // the field's own objects are the field module's: made by a recorder of their own, they are external here
  const other = recorder("field", quality, width, height);
  const field = fieldOf(other.device, quality);
  const texture = (w: number, h: number, label: string): any => {
    const gpu = device.createTexture({ label, size: [w, h], format: "rgba16float" });
    return { view: gpu.createView(), handle: gpu, gpu, destroy() {} };
  };
  const volume = (at: number, w: number, h: number, d: number): any => {
    const gpu = device.createTexture({ label: `gi.volume${at}`, size: [w, h, d], dimension: "3d", format: "rgba16float" });
    return { gpu, handle: {} };
  };
  const gi = there(createGlobalIllumination(device, { rules, field, viewTexture: texture, volumeTexture: volume } as any), "global illumination");
  made();
  const lights = new GiLightTable();
  lights.begin();
  (lights as any).add(0, 0, 2, 0, 0, -1, 0, 5, 5, 5, 8, 0, 0, true);
  lights.end();
  gi.setLights(lights);
  gi.setMaterials(new GiMaterialTable(64));
  const camera = { id: 0, width, height, clip: IDENTITY, previousClip: IDENTITY, eye: [0, 1, 0], view: IDENTITY, inverseView: IDENTITY, near: 0.1, far: 1000, projectX: 1, projectY: 0.5625, jitterX: 0, jitterY: 0, debug: null, reference: false };
  const history = new ColorHistory(device);
  const [colour, sky, cookies] = [view("scene colour"), view("sky", { dimension: "cube" }), view("cookies")];
  const targets = { depth: view("view depth"), normals: view("view normals"), velocity: view("view velocity"), reflectivity: view("view reflectivity"), sceneColorExposure: 1 };
  await settle();
  for (let frame = 0; frame < FRAMES; frame++) {
    next();
    field.encodeFrame(other.encoder, { eye: [frame * 0.01, 0, 0], cut: frame === 0, readCounters: false } as any);
    gi.encodeFrame(encoder, { eye: [0, 1, 0], cut: frame === 0, sunDirection: [0, 1, 0], sunIrradiance: [3, 3, 3], sunConeTan: 0.01, preExposure: 1, sky, cookieAtlas: cookies } as any);
    gi.encodeView(encoder, { ...camera, ...targets, sceneColorHistory: history.view ?? view("scene colour history"), sceneColorMips: history.mips, reset: frame === 0 } as any);
    history.encode(encoder, colour, width, height, width, height);
  }
  return recording;
}

function recordLights(quality: keyof typeof MANY_LIGHTS_TIERS, width: number, height: number, maps: boolean, traced: boolean): Recording {
  const { recording, device, encoder, commands, view, buffer, made, next } = recorder("lights", quality, width, height, [...(maps ? ["maps"] : []), ...(traced ? ["field"] : [])]);
  const lights = createManyLights(device, commands, { quality, maxWidth: width, maxHeight: height, views: 1, rg11b10: true } as any);
  const id = lights.addView()!;
  made();
  lights.setCookieAtlas(view("cookies"));
  const virtual: any = { staticPool: view("vsm static pool"), compositePool: view("vsm composite pool"), staticColumns: 16, compositeColumns: 8, localBias: 0, version: 1, drawPages() {} };
  for (const [key, name] of [["maps", "maps"], ["pageTable", "page table"], ["lists", "lists"], ["items", "items"], ["requests", "requests"]]) virtual[key!] = buffer(`vsm ${name}`);
  const field = traced ? fieldOf(recorder("field", "medium", width, height).device, "medium").bindings : null;
  const light = { type: "point", position: [0, 1, 5], direction: [0, 0, 1], axisX: [1, 0, 0], axisY: [0, 1, 0], areaShape: "rectangle", width: 1, height: 1, range: 8, color: [10, 9, 8], spotAngle: 60, spotSoftness: 0.2, iesRow: -1, castShadows: true, sourceRadius: 0.1, shadowSoftness: 0.3, virtualMap: 0 };
  const targets = { depth: view("view depth"), normals: view("view normals"), reflectivity: view("view reflectivity"), velocity: view("view velocity") };
  for (let frame = 0; frame < FRAMES; frame++) {
    next();
    lights.setLights([light] as any, 1);
    lights.setView(id, { view: IDENTITY, inverseView: IDENTITY, previousClip: IDENTITY, width, height, near: 0.1, far: 500, projectX: 1.2, projectY: 0.7, jitterX: 0, jitterY: 0, exposure: 1, cut: frame === 0 } as any);
    lights.encodeView(encoder, id, { ...targets, version: 1, virtualMaps: maps ? virtual : null, distanceField: field } as any);
    lights.encodeVolume(encoder, id, { ...FROXELS, anisotropy: 0.2, frame } as any);
  }
  return recording;
}

/** Every module of every quality for a camera of each of `sizes`; many lights with and without maps and a field. */
export async function recordAll(sizes: readonly (readonly [number, number])[]): Promise<Recording[]> {
  const all: Recording[] = [];
  for (const [width, height] of sizes) {
    for (const quality of Object.keys(VIRTUAL_SHADOW_TIERS)) all.push(recordShadows(quality as any, width, height));
    for (const quality of QUALITIES) all.push(await recordField(quality, width, height));
    for (const quality of Object.keys(MANY_LIGHTS_TIERS)) {
      for (const maps of [false, true]) for (const traced of [false, true]) all.push(recordLights(quality as any, width, height, maps, traced));
    }
    for (const quality of QUALITIES) all.push(await recordIllumination(quality, width, height));
  }
  return all;
}

/** Global illumination's own tables of what each entry point binds, by pipeline label (its layouts are derived). */
export const DERIVED: ReadonlyMap<string, readonly (readonly number[] | "all")[]> = new Map([
  ...Object.entries(GI_ENTRY_BINDINGS).map(([entry, b]: [string, any]): [string, any] => [entry, [b.group0, b.traces ? "all" : [], []]]),
  ...Object.entries(GI_VIEW_ENTRY_BINDINGS).map(([entry, b]: [string, any]): [string, any] => [entry, [b.group0, b.traces ? "all" : [], b.view]]),
]);
