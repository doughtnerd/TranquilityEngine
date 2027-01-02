/**
 * `createGlobalIllumination` (ADR 0784 §4–§5, wave 3): GI's world lighting on a WebGPU device, the port's
 * implementation. A frame (`encodeFrame`, after the field's) uploads the changed material rows and the lights, plans
 * the clipmaps and the probe schedule (`worldSchedule.ts`), and records `worldKernels.ts`' passes: the light grid when
 * the lights or its place changed, the voxel surface of the bricks the field merged this frame, the frame's share of
 * voxel lighting, the scheduled world probes, and the probe volumes' publish. A view (`encodeView`, per camera before
 * its render pass) records the screen-probe gather and traced reflections (`viewPass.ts`, waves 4–5) and a debug view's
 * image. A voxel's surfaces are found as the field merges its brick and kept from then on, so GI sees every brick the
 * field merges, or asks for them all again (`GlobalIlluminationOptions.remergeField`): made over a field that has run,
 * or after frames it didn't record. The counters are copied at the start of the next frame's `encodeFrame`, before they are cleared, so they hold
 * a whole frame: the world's and every view's. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * GPU memory at the tiers' sizes (4 clipmaps): voxel surface and radiance `2 × 4 × 6 × N³ × 4` bytes (21 MB at 48³,
 * 50 MB at 64³), world probes `4 × probes × PROBE_WORDS × 4` bytes, 116 words a probe (12.8 MB at 24 × 12 × 24, 30.4 MB at
 * 32 × 16 × 32),
 * the probe volumes `4 × 3 × probes × 8` bytes.
 */
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { DistanceField } from "../distanceField/index";
import { FIELD_CLIPMAPS } from "../distanceField/layout";
import { fieldInstanceBindings } from "../distanceField/instanceDistance";
import { FIELD_TRACE_BINDINGS } from "../distanceField/traceShader";
import type { ProbeVolumeEntry, ProbeVolumeSource } from "../probeVolume/selection";
import { GiCounterReadback } from "./counters";
import type { GiCounters, GiFrame, GiLightSource, GiMaterialSource, GiOutputs, GiView, GiViewTexture, GlobalIllumination, GlobalIlluminationOptions } from "./index";
import { GI_ALL_READERS, GI_COUNTERS, GI_MATERIAL, GI_READER_VIEWS, PROBE_OCT_SIZE, VOXEL_FACES } from "./layout";
import { GI_LIGHT } from "./lights";
import { COOKIE_ROW_FLOATS } from "../lights/cookieRows";
import { octTexelSolidAngle } from "./octahedral";
import { GI_BINDINGS, GI_ENTRY, GI_ENTRY_BINDINGS, GI_PARAMS, GI_DISPATCH_X, GI_TRACE_GROUP, GI_WORKGROUP, giWorldKernelWgsl, PROBE_WORDS, type GiEntry } from "./worldKernels";
import { WorldSchedule } from "./worldSchedule";
import { GiViewPass, type GiWorldGroups } from "./viewPass";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The WebGPU calls GI makes beyond `GpuDevice`'s. */
export interface GiDevice extends GpuDevice {
  createTexture(d: any): any;
  createSampler(d: any): any;
  /** GPUDevice's error scopes, where the device has them (a recording device has none). */
  pushErrorScope?(filter: "validation"): void;
  popErrorScope?(): Promise<{ message: string } | null>;
}

/**
 * Opens a scope for what making pipelines reports, where the device has scopes; the returned call closes it, giving
 * the errors (`[]`: none, or no scopes). A backend's compiler can refuse a kernel that passes the WGSL checks
 * (Direct3D's FXC did, of the reflection trace), and a pipeline made so fails every command buffer that uses it.
 */
function pipelineErrors(device: GiDevice): () => Promise<string[]> {
  if (typeof device.pushErrorScope !== "function" || typeof device.popErrorScope !== "function") return () => Promise.resolve([]);
  device.pushErrorScope("validation");
  return () =>
    device.popErrorScope!().then(
      (error) => (error ? [error.message] : []),
      () => [],
    );
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The world light grid: cells per axis, around voxel clipmap 1, and lights a cell lists. To tune on a GPU. */
export const LIGHT_GRID = [32, 16, 32] as const;
export const CELL_LIGHTS = 32;
/** The blend weight of a probe's history (DDGI's hysteresis). To tune on a GPU. */
export const PROBE_HYSTERESIS = 0.9;
/** GPUTextureUsage flags. */
const TEXTURE = { TEXTURE_BINDING: 0x04 } as const;

class GpuGlobalIllumination implements GlobalIllumination {
  readonly compiled: Promise<string[]>;
  lost = false;
  failed = false;
  readonly probeVolumes: ProbeVolumeSource & { version: number };

  private readonly field: DistanceField;
  private readonly world: WorldSchedule;
  private readonly readback: GiCounterReadback;
  private readonly pipelines = new Map<GiEntry, any>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  private readonly groups = new Map<GiEntry, unknown[]>();
  private groupsStale = true;
  private fieldVersion = -1;
  /** The field's frame whose bricks were last seen (`followMerge`). */
  private mergeSeen = 0;
  private mergeVersion = -1;
  private sky: unknown = null;
  private cookieAtlas: unknown = null;
  private readonly params: GpuBuffer;
  private readonly paramsF32 = new Float32Array(GI_PARAMS.WORDS);
  private readonly paramsU32 = new Uint32Array(this.paramsF32.buffer);
  private readonly paramsI32 = new Int32Array(this.paramsF32.buffer);
  private readonly paramWords = { f32: this.paramsF32, u32: this.paramsU32, i32: this.paramsI32 };
  private readonly buffers: Record<"materials" | "lights" | "cells" | "surface" | "radiance" | "probes" | "schedule" | "counters" | "solidAngles" | "stamps", GpuBuffer>;
  private materialRows = 0;
  private lightRows = 0;
  private materials: GiMaterialSource | null = null;
  private lights: GiLightSource | null = null;
  private lightsVersion = -1;
  private gridOrigin = new Float64Array(3).fill(NaN);
  private readonly volumeGpu: unknown[] = [];
  private readonly volumeViews: unknown[] = [];
  private readonly blackSky: unknown;
  private readonly skySampler: unknown;
  /** A 1 × 1 stand-in while there is no cookie atlas (no row points into it then), and the atlas's sampler. */
  private readonly noCookies: unknown;
  private readonly cookieSampler: unknown;
  private frameNumber = 0;
  private disposed = false;
  private readonly voxelLights: number;
  private readonly fieldSize: number;
  private readonly options: GlobalIlluminationOptions;
  /** The views' passes: made with the module when the tier gathers, else the first time a world debug view is asked. */
  private viewPass: GiViewPass | null = null;
  /** The world's group-0 resources and the trace library's entries, as the view entries bind them. */
  private readonly worldResources = new Map<number, unknown>();
  private readonly worldTrace: { binding: number; resource: unknown }[] = [];
  private readonly worldGroups: GiWorldGroups & { version: number } = {
    resource: (binding) => this.worldResources.get(binding),
    traceEntries: this.worldTrace,
    version: 0,
  };

  constructor(
    private readonly device: GiDevice,
    options: GlobalIlluminationOptions,
  ) {
    const world = options.rules.world!;
    const fieldRules = options.rules.field!;
    this.field = options.field;
    this.options = options;
    this.voxelLights = world.voxelLights;
    this.fieldSize = fieldRules.fieldSize;
    this.world = new WorldSchedule({ fieldSize: fieldRules.fieldSize, voxelsPerBrick: world.voxelsPerBrick, probeGrid: world.probeGrid, probesPerFrame: world.probesPerFrame });
    this.readback = new GiCounterReadback(device);
    const n = this.world.voxelSize;
    const storage = (label: string, bytes: number, extra = 0) => device.createBuffer({ label: `gi.${label}`, size: Math.max(16, bytes), usage: BUFFER.STORAGE | BUFFER.COPY_DST | extra });
    this.params = device.createBuffer({ label: "gi.params", size: GI_PARAMS.WORDS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.materialRows = 256;
    this.lightRows = 64;
    const cells = LIGHT_GRID[0] * LIGHT_GRID[1] * LIGHT_GRID[2];
    this.buffers = {
      materials: storage("materials", this.materialRows * GI_MATERIAL.WORDS * 4),
      lights: storage("lights", this.lightRows * GI_LIGHT.WORDS * 4),
      cells: storage("cells", cells * (CELL_LIGHTS + 1) * 4),
      // (behind the clipmaps' faces, the still ones of the bricks whose still content the field keeps in its stash)
      surface: storage("voxelSurface", (FIELD_CLIPMAPS * n ** 3 + fieldRules.stashBricks * world.voxelsPerBrick ** 3) * VOXEL_FACES * 4),
      radiance: storage("voxelRadiance", FIELD_CLIPMAPS * VOXEL_FACES * n ** 3 * 4),
      probes: storage("probes", this.world.probeTotal * PROBE_WORDS * 4),
      schedule: storage("schedule", this.world.schedule.length * 4),
      counters: storage("counters", GI_COUNTERS.WORDS * 4, BUFFER.COPY_SRC),
      stamps: storage("stamps", (this.world.probeTotal + FIELD_CLIPMAPS * n ** 3) * 4),
      solidAngles: storage("solidAngles", PROBE_OCT_SIZE * PROBE_OCT_SIZE * 4),
    };
    const solid = new Float32Array(PROBE_OCT_SIZE * PROBE_OCT_SIZE);
    for (let j = 0; j < PROBE_OCT_SIZE; j++) for (let i = 0; i < PROBE_OCT_SIZE; i++) solid[j * PROBE_OCT_SIZE + i] = octTexelSolidAngle(i, j, PROBE_OCT_SIZE);
    device.queue.writeBuffer(this.buffers.solidAngles, 0, solid);
    // The surfaces start empty (every face sees nothing until its brick merges).
    device.queue.writeBuffer(this.buffers.surface, 0, new Uint32Array(FIELD_CLIPMAPS * VOXEL_FACES * n ** 3).fill(0xffffffff));
    this.blackSky = device.createTexture({ label: "gi.blackSky", size: [1, 1, 6], dimension: "2d", format: "rgba8unorm", usage: TEXTURE.TEXTURE_BINDING }).createView({ dimension: "cube" });
    this.skySampler = device.createSampler({ label: "gi.sky", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" });
    this.noCookies = device.createTexture({ label: "gi.noCookies", size: [1, 1, 1], dimension: "2d", format: "rgba8unorm", usage: TEXTURE.TEXTURE_BINDING }).createView();
    this.cookieSampler = device.createSampler({ label: "gi.cookies", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" });

    const volumes: ProbeVolumeEntry[] = [];
    const [gx, gy, gz] = world.probeGrid;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const made = options.volumeTexture?.(k, gx * 3, gy, gz) ?? null;
      const gpu = made?.gpu as { createView(d: unknown): unknown } | null | undefined;
      this.volumeGpu.push(made?.gpu ?? null);
      this.volumeViews.push(gpu ? gpu.createView({ dimension: "3d" }) : null);
      if (made && gpu) volumes.push({ box: { center: [0, 0, 0], size: [0, 0, 0] }, counts: [gx, gy, gz], blendDistance: 0, normalBias: 0, intensity: 1, texture: made.handle });
    }
    this.probeVolumes = { kind: "dynamic", volumes, version: 0 };

    const made = pipelineErrors(device);
    const module = device.createShaderModule({ label: "gi.world", code: giWorldKernelWgsl() });
    for (const entry of GI_ENTRY) this.pipelines.set(entry, device.createComputePipeline({ label: `gi.${entry}`, layout: "auto", compute: { module, entryPoint: entry } }));
    const worldErrors: Promise<string[]> =
      typeof module.getCompilationInfo === "function"
        ? module.getCompilationInfo().then((info: { messages: { type: string; message: string; lineNum: number }[] }) => info.messages.filter((m) => m.type === "error").map((m) => `${m.lineNum}: ${m.message}`))
        : Promise.resolve([]);
    if (options.rules.gather && options.viewTexture) {
      this.viewPass = new GiViewPass(device, options.rules, this.worldGroups, options.viewTexture);
      const views = this.viewPass.compiled;
      this.compiled = Promise.all([worldErrors, views, made()]).then(([a, b, c]) => [...a, ...b, ...c]);
    } else this.compiled = Promise.all([worldErrors, made()]).then(([a, c]) => [...a, ...c]);
    void this.compiled.then((errors) => {
      if (errors.length) this.failed = true;
    });
    if (device.lost) void device.lost.then(() => (this.lost = true));
    this.mergeSeen = options.field.merge.latest;
    if (options.field.merge.frame >= 0) options.remergeField();
  }

  get counters(): GiCounters {
    return this.readback.counters;
  }

  setMaterials(table: GiMaterialSource): void {
    this.materials = table;
  }

  setLights(table: GiLightSource): void {
    this.lights = table;
    this.lightsVersion = -1;
  }

  encodeFrame(encoder: GpuEncoder, frame: GiFrame): void {
    if (this.lost || this.disposed || this.failed) return;
    this.frameNumber++;
    const merge = this.field.merge;
    const placed = merge.frame >= 0;
    this.uploadMaterials();
    const lightsChanged = this.uploadLights();
    const shift = frame.originShift;
    if (shift) this.world.rebase(shift[0]!, shift[1]!, shift[2]!);
    this.world.plan(frame.eye, frame.cut, this.frameNumber, placed ? merge.origins : null, this.paramWords);
    this.writeFrame(frame, this.followMerge());
    const gridMoved = this.placeGrid(frame.eye);
    this.device.queue.writeBuffer(this.params, 0, this.paramsU32);
    if (this.world.scheduled > 0) this.device.queue.writeBuffer(this.buffers.schedule, 0, this.world.schedule, 0, this.world.scheduled);
    if (this.world.scrolled || frame.cut) this.moveVolumes();
    if (frame.sky !== this.sky) {
      this.sky = frame.sky;
      this.groupsStale = true;
    }
    if ((frame.cookieAtlas ?? null) !== this.cookieAtlas) {
      this.cookieAtlas = frame.cookieAtlas ?? null;
      this.groupsStale = true;
    }
    if (this.fieldVersion !== this.field.bindings.version || this.mergeVersion !== merge.version) {
      this.fieldVersion = this.field.bindings.version;
      this.mergeVersion = merge.version;
      this.groupsStale = true;
    }
    if (this.groupsStale) this.makeGroups();

    // Last frame's counters (its world and every view since), before they start again.
    const counted = frame.readCounters === true && frame.commands !== undefined;
    if (counted) this.readback.request(frame.commands as GpuCommands, this.buffers.counters);
    encoder.clearBuffer(this.buffers.counters);
    const pass = encoder.beginComputePass();
    const lightCount = this.paramsU32[GI_PARAMS.LIGHT_COUNT]!;
    // A workgroup a 4 × 4 × 4 block of cells.
    if (lightCount > 0 && (lightsChanged || gridMoved)) this.run(pass, "lightGrid", Math.ceil(LIGHT_GRID[0] / 4) * Math.ceil(LIGHT_GRID[1] / 4) * Math.ceil(LIGHT_GRID[2] / 4));
    const bricks = this.paramsU32[GI_PARAMS.BRICKS]!;
    if (bricks > 0) this.run(pass, "voxelSurface", bricks);
    if (this.world.faceTotal > 0) this.run(pass, "voxelLight", Math.ceil(this.world.faceTotal / GI_WORKGROUP));
    if (placed && this.world.scheduled > 0) this.run(pass, "probeTrace", this.world.scheduled);
    if (this.volumeViews[0]) this.run(pass, "probePublish", Math.ceil(this.world.probeTotal / GI_WORKGROUP));
    pass.end();
  }

  encodeView(encoder: GpuEncoder, view: GiView): void {
    if (this.lost || this.disposed || this.failed || !this.options.viewTexture || this.frameNumber === 0) return;
    if (!this.viewPass) {
      if (view.debug === null) return;
      // A world debug view at `low`: the view module, made once.
      const made = pipelineErrors(this.device);
      this.viewPass = new GiViewPass(this.device, this.options.rules, this.worldGroups, this.options.viewTexture);
      void Promise.all([this.viewPass.compiled, made()]).then(([a, b]) => {
        if (!a.length && !b.length) return;
        this.failed = true;
        console.warn(`[myco] global illumination views: ${[...a, ...b].join("; ")}`);
      });
    }
    if (this.groupsStale) this.makeGroups();
    this.viewPass.encode(encoder, view, this.frameNumber);
  }

  outputs(view: number): GiOutputs | null {
    return this.failed ? null : (this.viewPass?.outputs(view) ?? null);
  }

  debugImage(view: number): GiViewTexture | null {
    return this.failed ? null : (this.viewPass?.debugImage(view) ?? null);
  }

  removeView(view: number): void {
    this.viewPass?.remove(view);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.readback.dispose();
    this.viewPass?.dispose();
    for (const b of Object.values(this.buffers)) b.destroy();
    this.params.destroy();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private run(pass: any, entry: GiEntry, workgroups: number): void {
    const groups = this.groups.get(entry)!;
    pass.setPipeline(this.pipelines.get(entry));
    for (let g = 0; g < groups.length; g++) pass.setBindGroup(g, groups[g]);
    pass.dispatchWorkgroups(Math.min(workgroups, GI_DISPATCH_X), Math.ceil(workgroups / GI_DISPATCH_X));
  }

  /**
   * The bricks the field merged this frame, whose surfaces are to be found; those of a field's frame that wasn't
   * recorded here are gone (the work list holds one frame), so the field is asked for every brick again. Only the last
   * frame that merged is known: when that is this one, a skipped frame may have merged too, and counts as one that did.
   */
  private followMerge(): number {
    const { frame, latest } = this.field.merge;
    const skipped = latest > this.mergeSeen + 1;
    if (skipped && frame > this.mergeSeen) this.options.remergeField();
    this.mergeSeen = latest;
    return frame === latest ? sum(this.field.merge.clipmapBricks) : 0;
  }

  /** The frame's sun, sky and counts into the params. */
  private writeFrame(frame: GiFrame, bricks: number): void {
    const f = this.paramsF32, u = this.paramsU32, e = frame.preExposure;
    const sun = frame.sunDirection, irr = frame.sunIrradiance;
    for (let a = 0; a < 3; a++) {
      f[GI_PARAMS.SUN_DIRECTION + a] = sun ? sun[a]! : 0;
      f[GI_PARAMS.SUN_COLOR + a] = sun && irr ? irr[a]! * e : 0;
    }
    f[GI_PARAMS.SUN_CONE_TAN] = frame.sunConeTan;
    f[GI_PARAMS.PRE_EXPOSURE] = e;
    u[GI_PARAMS.VOXEL_LIGHTS] = this.voxelLights;
    u[GI_PARAMS.FRAME] = this.frameNumber;
    u[GI_PARAMS.BRICKS] = bricks;
    f[GI_PARAMS.SKY_INTENSITY] = frame.sky ? (frame.skyIntensity ?? 1) : 0;
    f[GI_PARAMS.SKY_MIPS] = frame.skyMip ?? 0;
    u[GI_PARAMS.SKY_RGBD] = frame.skyRgbd ? 1 : 0;
    // (no caller gives a turn: the cube as it stands)
    f[GI_PARAMS.SKY_TURN] = 1;
    f[GI_PARAMS.SKY_TURN + 1] = 0;
    f[GI_PARAMS.HYSTERESIS] = frame.cut ? 0 : PROBE_HYSTERESIS;
    // The sun's cookie row (ADR 0785 §2.4, T23); without one (or without an atlas to read it from) its kind is 0.
    const cookie = frame.cookieAtlas ? frame.sunCookie : null;
    for (let k = 0; k < COOKIE_ROW_FLOATS; k++) f[GI_PARAMS.SUN_COOKIE + k] = cookie ? cookie[k]! : 0;
    // The probe volumes' reader views (ADR 0805); none told, or too many, and every probe counts as seen.
    const views = frame.readerViews, count = views ? views.length >> 4 : 0;
    u[GI_PARAMS.READER_VIEWS] = views && count <= GI_READER_VIEWS ? count : GI_ALL_READERS;
    if (views && count <= GI_READER_VIEWS) for (let k = 0; k < count * 16; k++) f[GI_PARAMS.READER_PLANES + k] = views[k]!;
  }

  /** The light grid around the eye, as wide as field clipmap 1, snapped to its cells; true when it moved. */
  private placeGrid(eye: ArrayLike<number>): boolean {
    const f = this.paramsF32, u = this.paramsU32;
    const cell = (this.world.fieldVoxels[1]! * this.fieldSize) / LIGHT_GRID[0];
    let moved = false;
    for (let a = 0; a < 3; a++) {
      const origin = (Math.floor(eye[a]! / cell) - LIGHT_GRID[a]! / 2) * cell;
      if (origin !== this.gridOrigin[a]) moved = true;
      this.gridOrigin[a] = origin;
      f[GI_PARAMS.GRID_ORIGIN + a] = origin;
      u[GI_PARAMS.GRID_SIZE + a] = LIGHT_GRID[a]!;
    }
    f[GI_PARAMS.GRID_CELL] = cell;
    u[GI_PARAMS.CELL_LIGHTS] = CELL_LIGHTS;
    return moved;
  }

  /** The changed material rows (the table's whole when it grew). */
  private uploadMaterials(): void {
    const t = this.materials;
    if (!t) return;
    const q = this.device.queue;
    if (t.capacity > this.materialRows) {
      this.materialRows = t.capacity;
      this.buffers.materials.destroy();
      this.buffers.materials = this.device.createBuffer({ label: "gi.materials", size: t.capacity * GI_MATERIAL.WORDS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
      this.groupsStale = true;
      q.writeBuffer(this.buffers.materials, 0, t.u32, 0, t.capacity * GI_MATERIAL.WORDS);
    } else
      for (let i = 0; i < t.changedCount; i++) {
        const r = t.changed[i]!;
        q.writeBuffer(this.buffers.materials, r * GI_MATERIAL.WORDS * 4, t.u32, r * GI_MATERIAL.WORDS, GI_MATERIAL.WORDS);
      }
    t.takeChanges();
  }

  /** The light rows when they changed; true when they did. */
  private uploadLights(): boolean {
    const t = this.lights;
    this.paramsU32[GI_PARAMS.LIGHT_COUNT] = t ? t.count : 0;
    if (!t || t.version === this.lightsVersion) return false;
    this.lightsVersion = t.version;
    if (t.count > this.lightRows) {
      this.lightRows = Math.max(t.count, this.lightRows * 2);
      this.buffers.lights.destroy();
      this.buffers.lights = this.device.createBuffer({ label: "gi.lights", size: this.lightRows * GI_LIGHT.WORDS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
      this.groupsStale = true;
    }
    if (t.count > 0) this.device.queue.writeBuffer(this.buffers.lights, 0, t.u32, 0, t.count * GI_LIGHT.WORDS);
    return true;
  }

  /** The probe volumes' boxes where the probe clipmaps are now (first probe to last). */
  private moveVolumes(): void {
    const volumes = this.probeVolumes.volumes as unknown as { box: { center: number[]; size: number[] }; counts: readonly number[]; blendDistance: number; normalBias: number }[];
    for (let k = 0; k < volumes.length; k++) {
      const v = volumes[k]!, spacing = this.world.probeSpacing[k]!;
      for (let a = 0; a < 3; a++) {
        const size = (v.counts[a]! - 1) * spacing;
        v.box.size[a] = size;
        v.box.center[a] = (this.world.probeOrigins[k * 3 + a]! + 0.5) * spacing + size / 2;
      }
      v.blendDistance = spacing;
      v.normalBias = spacing * 0.3;
    }
    this.probeVolumes.version++;
  }

  private makeGroups(): void {
    this.groupsStale = false;
    const merge = this.field.merge, fb = this.field.bindings, b = this.buffers;
    const inst = fieldInstanceBindings(GI_BINDINGS.INSTANCE);
    const resources = new Map<number, unknown>([
      [GI_BINDINGS.PARAMS, { buffer: this.params }],
      [GI_BINDINGS.MATERIALS, { buffer: b.materials }],
      [GI_BINDINGS.LIGHTS, { buffer: b.lights }],
      [GI_BINDINGS.CELLS, { buffer: b.cells }],
      [GI_BINDINGS.SURFACE, { buffer: b.surface }],
      [GI_BINDINGS.RADIANCE, { buffer: b.radiance }],
      [GI_BINDINGS.PROBES, { buffer: b.probes }],
      [GI_BINDINGS.SCHEDULE, { buffer: b.schedule }],
      [GI_BINDINGS.COUNTERS, { buffer: b.counters }],
      [GI_BINDINGS.STAMPS, { buffer: b.stamps }],
      [GI_BINDINGS.SKY, this.sky ?? this.blackSky],
      [GI_BINDINGS.SKY_SAMPLER, this.skySampler],
      [GI_BINDINGS.BRICKS, { buffer: merge.bricks }],
      [GI_BINDINGS.PAIRS, { buffer: merge.pairs }],
      [GI_BINDINGS.SOLID_ANGLES, { buffer: b.solidAngles }],
      [GI_BINDINGS.COOKIE_ATLAS, this.cookieAtlas ?? this.noCookies],
      [GI_BINDINGS.COOKIE_SAMPLER, this.cookieSampler],
      [inst.instances, { buffer: merge.instances }],
      [inst.entries, { buffer: merge.entries }],
      [inst.heightmaps, { buffer: merge.heightmaps }],
      [inst.heights, { buffer: merge.heights }],
      [inst.sampler, merge.sampler],
    ]);
    for (let k = 0; k < FIELD_CLIPMAPS; k++) resources.set(GI_BINDINGS.VOLUMES + k, this.volumeViews[k]);
    this.worldResources.clear();
    for (const [binding, resource] of resources) this.worldResources.set(binding, resource);
    for (let p = 0; p < merge.atlasPages.length; p++) resources.set(inst.atlas + p, merge.atlasPages[p]);
    const trace: { binding: number; resource: unknown }[] = [];
    for (let k = 0; k < FIELD_CLIPMAPS; k++) trace.push({ binding: FIELD_TRACE_BINDINGS.CLIPMAPS + k, resource: fb.clipmaps[k] });
    trace.push({ binding: FIELD_TRACE_BINDINGS.SAMPLER, resource: fb.sampler });
    trace.push({ binding: FIELD_TRACE_BINDINGS.UNIFORMS, resource: { buffer: fb.uniforms } });
    trace.push({ binding: FIELD_TRACE_BINDINGS.COUNTERS, resource: { buffer: fb.counters } });
    this.worldTrace.length = 0;
    this.worldTrace.push(...trace);
    this.worldGroups.version++;
    for (const entry of GI_ENTRY) {
      const spec = GI_ENTRY_BINDINGS[entry];
      if (entry === "probePublish" && !this.volumeViews[0]) continue;
      const pipeline = this.pipelines.get(entry);
      const groups: unknown[] = [
        this.device.createBindGroup({ label: `gi.${entry}`, layout: pipeline.getBindGroupLayout(0), entries: spec.group0.map((binding) => ({ binding, resource: resources.get(binding) })) }),
      ];
      if (spec.traces) groups.push(this.device.createBindGroup({ label: `gi.${entry}.field`, layout: pipeline.getBindGroupLayout(GI_TRACE_GROUP), entries: trace }));
      this.groups.set(entry, groups);
    }
  }
}

const sum = (a: Uint32Array): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]!;
  return s;
};

/**
 * GI on `device` with `options` (the tier's rules: `rules.world` and `rules.field` set), tracing `options.field`. Null
 * when the rules have no world lighting.
 */
export function createGlobalIllumination(device: GiDevice, options: GlobalIlluminationOptions): GlobalIllumination | null {
  if (!options.rules.world || !options.rules.field) return null;
  return new GpuGlobalIllumination(device, options);
}
