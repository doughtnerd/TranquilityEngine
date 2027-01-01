/**
 * `createManyLights` (ADR 0783, T17): the `ManyLights` port composed from the light table, the blue noise and, per view,
 * the depth chain, the light grid and lists, sampling, the trace, shading and the filters. Raw WebGPU, renderer-neutral.
 * Internal.
 *
 * **A view's frame** (`encodeView`, one encoder, outside any pass), in order:
 * 1. its parameters (`PARAMS`) and its counters' readback (last frame's counters, before the grid clears them) are
 *    staged on `commands` (they land before the frame's encoder runs);
 * 2. the depth chain, the grid and the visible lists (from last frame's samples, which sampling then overwrites, so one
 *    samples buffer serves both frames), sampling, the trace, shading, the temporal and spatial filters.
 * With the frame's virtual maps (`ManyLightsViewInputs.virtualMaps`, T20) the samples request their pages after
 * sampling (`vsmSource.ts`), the maps' own work and raster run (`drawPages`), and the trace reads the pages.
 * A cut, the first frame and a change of viewport size start the view over (`VIEW_FLAGS.CUT`: no lists, no history).
 *
 * **Memory a view holds** at its largest `W × H` internal viewport: the chain (`chainSize`, ≈ 11 B a pixel), the grid
 * (`lightGrid.ts`), samples (`samples × 8` B a sample pixel), raw lighting (16 B a pixel), the histories (2 × 24 B a
 * pixel) and the two output textures (2 × 8 B a pixel): about 95 B a pixel besides the grid, 156 MB at 1707 × 960.
 *
 * **Per frame** nothing is allocated: every record and dispatch list is made once per view, the parameter words are
 * rewritten in place, and bind groups are made again only when a bound buffer or texture is replaced.
 */
import { RENDER_ORIGIN_GRID } from "../../core/renderOrigin";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import { MANY_LIGHTS_TIERS, type ManyLightsTier } from "../lights/manyLightRules";
import { ManyLightsCounterReadback } from "./counters";
import { Denoise, denoiseKernel } from "./denoise";
import { CHAIN_LEVELS, DepthChain, DEPTH_CHAIN_KERNEL } from "./depthChain";
import { energyBlocks, ManyLightsEnergy, type EnergyInputs } from "./energy";
import { ManyLightsDebug, ML_DEBUG_MODE, type DebugInputs } from "./debug";
import type { ManyLightDescription, ManyLights, ManyLightsCounters, ManyLightsDebugMode, ManyLightsOptions, ManyLightsOutputs, ManyLightsTexture, ManyLightsViewId, ManyLightsViewInputs, ManyLightsViewState, ManyLightsVirtualMaps, ManyLightsVolume, ManyLightsVolumeGrid } from "./index";
import { PARAMS, SAMPLE, VIEW_FLAGS } from "./layout";
import { gridSize, LIGHT_GRID_KERNEL, LightGrid } from "./lightGrid";
import { LightTable } from "./lightTable";
import { blueNoiseRanks } from "./noise";
import { Sampling, sampleGrid, SAMPLING_KERNEL } from "./sampling";
import { LTC_SIZE, LTC_WORDS, RAW_BYTES, Shade, SHADE_KERNEL } from "./shade";
import { ManyLightsReference, REFERENCE_FRAMES, type ReferenceInputs } from "./reference";
import { Trace, traceKernels, type TraceVirtualMaps } from "./trace";
import { Volume, volumeKernels, type VolumeInputs } from "./volume";
import { VsmRequests, VSM_REQUEST_KERNEL, type VsmRequestInputs } from "./vsmSource";

/** A light whose pre-exposed grey contribution at a pixel is under this isn't weighed (`PARAMS.THRESHOLD`). */
export const LIGHT_THRESHOLD = 0.001;
/** The grid's far plane for a camera with none (`maxZ` 0). */
export const NO_FAR_PLANE = 10000;
/** WebGPU `GPUTextureUsage`: TEXTURE_BINDING | STORAGE_BINDING. */
const TEXTURE_USAGE = 0x04 | 0x08;
/** WebGPU `GPUTextureUsage.TEXTURE_BINDING`. */
const TEXTURE_BINDING = 0x04;

/** The debug image's mode for each debug view (`ML_DEBUG_MODE`). */
const DEBUG_MODES: Readonly<Record<ManyLightsDebugMode, number>> = Object.freeze({
  complexity: ML_DEBUG_MODE.COMPLEXITY,
  picked: ML_DEBUG_MODE.PICKED,
  listed: ML_DEBUG_MODE.LISTED,
  trace: ML_DEBUG_MODE.TRACE,
  noisy: ML_DEBUG_MODE.NOISY,
  history: ML_DEBUG_MODE.HISTORY,
  ratio: ML_DEBUG_MODE.RATIO,
});

interface MutableOutputs {
  diffuse: unknown;
  specular: unknown;
  ratio: unknown;
  version: number;
}

class View {
  readonly params: GpuBuffer;
  readonly words = new Uint32Array(PARAMS.WORDS);
  readonly floats = new Float32Array(this.words.buffer);
  readonly chain: DepthChain;
  readonly grid: LightGrid;
  readonly samples: GpuBuffer;
  readonly raw: GpuBuffer;
  readonly sampling: Sampling;
  readonly trace: Trace;
  /** The samples' page requests and the virtual-map source's parameters (T20). */
  readonly vsm: VsmRequests;
  readonly shade: Shade;
  readonly denoise: Denoise;
  /** The froxel volume (T27), where the tier samples one. */
  readonly volume: Volume | null;
  readonly volumeInputs: VolumeInputs;
  /** `encodeView` ran since the last `setView` (the volume reads what it wrote). */
  encoded = false;
  readonly readback: ManyLightsCounterReadback;
  readonly textures: [ManyLightsTexture, ManyLightsTexture];
  readonly outputs: MutableOutputs;
  width = 0;
  height = 0;
  far = 0;
  cut = true;
  previousWidth = -1;
  previousHeight = -1;
  frame = 0;
  /** The table's state this view was last lit with (`LightTable.changesSince`). */
  lights = -1;
  /** The render origin moved since its last frame: last frame's rows stand elsewhere. */
  rebased = false;
  boundInputs = -1;
  boundTable = -1;
  boundCookies = -1;
  bindVersion = 0;
  /** The debug image's mode (`ML_DEBUG_MODE`), -1 without; its pass and texture, made on first use. */
  debugMode = -1;
  debug: ManyLightsDebug | null = null;
  debugTexture: ManyLightsTexture | null = null;
  debugInputs: DebugInputs | null = null;
  /** Reference mode (T24): on, its pass (made on first use), frames accumulated, and last frame's view matrix. */
  reference = false;
  referencePass: ManyLightsReference | null = null;
  referenceInputs: ReferenceInputs | null = null;
  referenceFrames = 0;
  readonly lastView = new Float32Array(16);
  /** Where its camera was last frame, in render space. */
  readonly lastPlace = new Float32Array(3);
  /** Cut the history at the next `setView` (reference mode was turned off). */
  restart = false;
  /** Whether the lighting's energy is measured (§11), and its pass (made on first use). */
  measureEnergy = false;
  energy: ManyLightsEnergy | null = null;
  energyInputs: EnergyInputs | null = null;
  // The kernels' inputs, rewritten in place when a bound resource changes.
  readonly gridInputs: { params: GpuBuffer; lights: GpuBuffer; chain: GpuBuffer; samples: GpuBuffer; version: number };
  readonly samplingInputs: Parameters<Sampling["encode"]>[1];
  readonly traceInputs: Parameters<Trace["encode"]>[1];
  readonly requestInputs: VsmRequestInputs;
  /** What the trace binds of the frame's virtual maps (copied when they change). */
  readonly traceMaps: { -readonly [K in keyof TraceVirtualMaps]: TraceVirtualMaps[K] };
  /** The virtual maps `traceMaps` was copied from, and their version then. */
  mapsFrom: ManyLightsVirtualMaps | null = null;
  mapsVersion = -1;
  readonly shadeInputs: Parameters<Shade["encode"]>[1];
  readonly denoiseInputs: Parameters<Denoise["encode"]>[1];

  constructor(
    device: GpuDevice,
    commands: GpuCommands,
    readonly tier: ManyLightsTier,
    options: ManyLightsOptions,
    noise: GpuBuffer,
    lights: GpuBuffer,
    changes: GpuBuffer,
    ltc: GpuBuffer,
    makeTexture: (w: number, h: number, label: string) => ManyLightsTexture,
  ) {
    const { maxWidth, maxHeight, quality } = options;
    const storage = (label: string, bytes: number): GpuBuffer => device.createBuffer({ size: Math.max(16, bytes), usage: BUFFER.STORAGE | BUFFER.COPY_DST | BUFFER.COPY_SRC, label: `many lights ${label}` });
    this.params = device.createBuffer({ size: PARAMS.WORDS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights params" });
    this.chain = new DepthChain(device, commands, maxWidth, maxHeight);
    this.grid = new LightGrid(device, maxWidth, maxHeight, tier);
    const most = sampleGrid(maxWidth, maxHeight, tier);
    this.samples = storage("samples", most.width * most.height * tier.samples * SAMPLE.WORDS * 4);
    this.raw = storage("raw lighting", maxWidth * maxHeight * RAW_BYTES);
    this.sampling = new Sampling(device);
    this.trace = new Trace(device);
    this.vsm = new VsmRequests(device);
    this.shade = new Shade(device);
    this.denoise = new Denoise(device, quality, maxWidth, maxHeight);
    this.volume = tier.volumeSamples > 0 ? new Volume(device, makeTexture, (t) => commands.submitted(() => t.destroy())) : null;
    this.readback = new ManyLightsCounterReadback(device, this.grid.poolCapacity);
    this.textures = [makeTexture(maxWidth, maxHeight, "many lights diffuse"), makeTexture(maxWidth, maxHeight, "many lights specular")];
    this.outputs = { diffuse: this.textures[0].sampled, specular: this.textures[1].sampled, ratio: this.textures[0].sampled, version: 1 };
    const g = this.grid.buffers;
    this.gridInputs = { params: this.params, lights, chain: this.chain.buffer, samples: this.samples, version: 0 };
    this.samplingInputs = { params: this.params, lights, cells: g.cells, pool: g.pool, lists: g.lists, noise, samples: this.samples, counters: g.counters, depth: null, normals: null, reflectivity: null, cookieAtlas: null, cookieSampler: null, version: 0 };
    this.traceInputs = { params: this.params, lights, samples: this.samples, counters: g.counters, depth: null, normals: null, chain: this.chain.buffer, version: 0, virtualMaps: null, distanceField: null };
    this.requestInputs = { params: this.params, lights, samples: this.samples, counters: g.counters, depth: null, normals: null, version: 0 };
    this.volumeInputs = { params: this.params, lights, chain: this.chain.buffer, version: 0, virtualMaps: null, distanceField: null, cookieAtlas: null, cookieSampler: null };
    const none = null as unknown as GpuBuffer;
    this.traceMaps = { maps: none, pageTable: none, lists: none, items: none, staticPool: null, compositePool: null, params: this.vsm.params, version: 0 };
    this.shadeInputs = { params: this.params, lights, samples: this.samples, raw: this.raw, depth: null, normals: null, reflectivity: null, ltc, cookieAtlas: null, cookieSampler: null, version: 0 };
    this.denoiseInputs = { params: this.params, raw: this.raw, changes, counters: g.counters, depth: null, normals: null, reflectivity: null, velocity: null, diffuse: this.textures[0].storage, specular: this.textures[1].storage, version: 0 };
  }

  /** Point every kernel's inputs at this frame's textures, the table's buffer and the cookie atlas (ADR 0785 T20). */
  rebind(inputs: ManyLightsViewInputs, lights: GpuBuffer, cookies: unknown, cookieSampler: unknown): void {
    const v = ++this.bindVersion;
    this.gridInputs.lights = lights;
    this.gridInputs.version = v;
    const s = this.samplingInputs;
    s.lights = lights;
    s.depth = inputs.depth;
    s.normals = inputs.normals;
    s.reflectivity = inputs.reflectivity;
    s.cookieAtlas = cookies;
    s.cookieSampler = cookieSampler;
    s.version = v;
    const t = this.traceInputs;
    t.lights = lights;
    t.depth = inputs.depth;
    t.normals = inputs.normals;
    t.version = v;
    this.volumeInputs.lights = lights;
    this.volumeInputs.cookieAtlas = cookies;
    this.volumeInputs.cookieSampler = cookieSampler;
    this.volumeInputs.version = v;
    const r = this.requestInputs;
    r.lights = lights;
    r.depth = inputs.depth;
    r.normals = inputs.normals;
    r.version = v;
    const sh = this.shadeInputs;
    sh.lights = lights;
    sh.depth = inputs.depth;
    sh.normals = inputs.normals;
    sh.reflectivity = inputs.reflectivity;
    sh.cookieAtlas = cookies;
    sh.cookieSampler = cookieSampler;
    sh.version = v;
    const d = this.denoiseInputs;
    d.depth = inputs.depth;
    d.normals = inputs.normals;
    d.reflectivity = inputs.reflectivity;
    d.velocity = inputs.velocity;
    d.version = v;
    if (this.debugInputs) {
      this.debugInputs.depth = inputs.depth;
      this.debugInputs.version = v;
    }
  }

  dispose(): void {
    this.params.destroy();
    this.chain.dispose();
    this.grid.dispose();
    this.samples.destroy();
    this.raw.destroy();
    this.sampling.dispose();
    this.trace.dispose();
    this.vsm.dispose();
    this.shade.dispose();
    this.denoise.dispose();
    this.volume?.dispose();
    this.readback.dispose();
    for (const t of this.textures) t.destroy();
    this.debug?.dispose();
    this.energy?.dispose();
    this.debugTexture?.destroy();
    this.referencePass?.dispose();
  }
}

function copyMatrix(into: Float32Array, at: number, m: ArrayLike<number>): void {
  for (let i = 0; i < 16; i++) into[at + i] = m[i] ?? 0;
}

/** A plain WebGPU lighting texture (no renderer): its view serves both as storage and as what materials bind. */
function deviceTextures(device: GpuDevice): (w: number, h: number, label: string) => ManyLightsTexture {
  return (width, height, label) => {
    if (!device.createTexture) throw new Error("many lights: the device makes no textures; pass `textures`");
    const texture = device.createTexture({ size: [width, height], format: "rgba16float", usage: TEXTURE_USAGE, label });
    const view = texture.createView();
    return { storage: view, sampled: view, destroy: () => texture.destroy() };
  };
}

/** The `ManyLights` port on `device`, recording its uploads on `commands` (the frame's). */
export function createManyLights(device: GpuDevice, commands: GpuCommands, options: ManyLightsOptions): ManyLights {
  const tier = MANY_LIGHTS_TIERS[options.quality];
  const table = new LightTable(device, commands, Math.max(64, tier.sizedForLights));
  const noise = device.createBuffer({ size: blueNoiseRanks().byteLength, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights blue noise" });
  commands.write(noise, 0, blueNoiseRanks());
  // Area lights' LTC tables (T23): zeros, so area lights shade diffuse only, until `setAreaTables` writes them once.
  const ltc = device.createBuffer({ size: LTC_WORDS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights LTC tables" });
  let ltcSet = false;
  // The cookie atlas (ADR 0785 T20, T22): the renderer's view, or a white texel no light's cookie points into; its
  // sampler filters across texels and levels (the reads pick their level).
  const noCookies: unknown = device.createTexture?.({ size: [1, 1, 1], format: "rgba8unorm", usage: TEXTURE_BINDING, label: "many lights no cookies" }).createView() ?? null;
  const cookieSampler: unknown = device.createSampler?.({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", label: "many lights cookies" }) ?? null;
  let cookieAtlas: unknown = null;
  let cookieVersion = 0;
  const makeTexture = options.textures ?? deviceTextures(device);
  const views: (View | null)[] = new Array(Math.max(1, options.views)).fill(null);
  let lost = false;
  device.lost?.then(() => {
    lost = true;
  });
  // Compiled once per device (the views' kernels share these modules).
  // Every trace variant, the request kernel and the volume's variants too (T20, T27, T31): no pipeline is made mid-frame
  // when maps, fog or a field arrive.
  const probes = [DEPTH_CHAIN_KERNEL, LIGHT_GRID_KERNEL, SAMPLING_KERNEL, ...traceKernels(), VSM_REQUEST_KERNEL, ...(tier.volumeSamples > 0 ? volumeKernels() : []), SHADE_KERNEL, denoiseKernel(options.quality)].map((spec) => new GpuKernel(device, spec));
  const compiled = Promise.all(probes.map((k) => k.ready)).then((all) => all.flat());

  const write = (buffer: GpuBuffer, words: Uint32Array): void => commands.write(buffer, 0, words);

  /** The view's debug image, after its passes (the pass and its texture made the first time). */
  const encodeDebug = (encoder: GpuEncoder, v: View): void => {
    const texture = (v.debugTexture ??= makeTexture(options.maxWidth, options.maxHeight, "many lights debug"));
    const g = v.grid.buffers;
    const inputs = (v.debugInputs ??= { params: v.params, cells: g.cells, samples: v.samples, lists: g.lists, raw: v.raw, histories: v.denoise.histories, depth: v.denoiseInputs.depth, diffuse: v.textures[0].storage, image: texture.storage, version: v.bindVersion });
    const debug = (v.debug ??= new ManyLightsDebug(device));
    debug.encode(encoder, write, inputs, v.debugMode, v.denoise.latest, v.width, v.height);
  };

  const viewOf = (id: ManyLightsViewId): View => {
    const v = views[id];
    if (!v) throw new Error(`many lights: no view ${id}`);
    return v;
  };

  return {
    compiled,
    get lost() {
      return lost;
    },

    setLights(lights: ArrayLike<ManyLightDescription>, count: number): void {
      if (lost) return;
      table.set(lights as readonly ManyLightDescription[], count);
      for (const v of views) v?.readback.setLights(table.count);
    },

    setAreaTables(ltc1: ArrayLike<number>, ltc2: ArrayLike<number>): void {
      const texels = LTC_SIZE * LTC_SIZE * 4;
      if (lost || ltcSet) return;
      if (ltc1.length !== texels || ltc2.length !== texels) throw new Error(`many lights: LTC tables of ${ltc1.length} and ${ltc2.length} values, not ${texels}`);
      const data = new Float32Array(LTC_WORDS);
      for (let i = 0; i < texels; i++) {
        data[i] = ltc1[i]!;
        data[texels + i] = ltc2[i]!;
      }
      data[2 * texels] = 1;
      commands.write(ltc, 0, data);
      ltcSet = true;
    },

    setCookieAtlas(atlas: unknown): void {
      if ((atlas ?? null) === cookieAtlas) return;
      cookieAtlas = atlas ?? null;
      cookieVersion++;
    },

    addView(): ManyLightsViewId | null {
      const id = views.indexOf(null);
      if (id < 0) return null;
      views[id] = new View(device, commands, tier, options, noise, table.buffer, table.changes, ltc, makeTexture);
      return id;
    },

    setView(id: ManyLightsViewId, state: ManyLightsViewState): void {
      const v = viewOf(id);
      if (state.width > options.maxWidth || state.height > options.maxHeight) throw new Error(`many lights: ${state.width} × ${state.height} passes ${options.maxWidth} × ${options.maxHeight}`);
      const f = v.floats;
      const w = v.words;
      copyMatrix(f, PARAMS.VIEW, state.view);
      copyMatrix(f, PARAMS.INVERSE_VIEW, state.inverseView);
      copyMatrix(f, PARAMS.PREVIOUS_CLIP, state.previousClip);
      const resized = state.width !== v.width || state.height !== v.height;
      // Reference mode starts over whenever the camera moves at all (a still camera, §10), cuts or resizes.
      let moved = false;
      // (a camera that goes this far without a cut did not go: the world's origin came to it)
      let away = 0;
      for (let i = 12; i < 15; i++) away = Math.max(away, Math.abs(f[PARAMS.INVERSE_VIEW + i]! - v.lastPlace[i - 12]!));
      for (let i = 12; i < 15; i++) v.lastPlace[i - 12] = f[PARAMS.INVERSE_VIEW + i]!;
      v.rebased = away > RENDER_ORIGIN_GRID / 2;
      for (let i = 0; i < 16; i++) {
        const m = f[PARAMS.VIEW + i]!;
        if (m !== v.lastView[i]) moved = true;
        v.lastView[i] = m;
      }
      v.previousWidth = v.width;
      v.previousHeight = v.height;
      v.width = state.width;
      v.height = state.height;
      v.far = state.far;
      v.cut = state.cut || resized || v.frame === 0 || v.restart;
      v.restart = false;
      v.referenceFrames = !v.reference || v.cut || moved ? 0 : v.referenceFrames;
      v.encoded = false;
      f[PARAMS.SIZE] = state.width;
      f[PARAMS.SIZE + 1] = state.height;
      f[PARAMS.INVERSE_SIZE] = 1 / Math.max(1, state.width);
      f[PARAMS.INVERSE_SIZE + 1] = 1 / Math.max(1, state.height);
      f[PARAMS.NEAR] = state.near;
      f[PARAMS.FAR] = state.far > 0 ? state.far : NO_FAR_PLANE;
      f[PARAMS.PROJECT_X] = state.projectX;
      f[PARAMS.PROJECT_Y] = state.projectY;
      f[PARAMS.JITTER] = state.jitterX;
      f[PARAMS.JITTER + 1] = state.jitterY;
      f[PARAMS.EXPOSURE] = state.exposure;
      f[PARAMS.THRESHOLD] = LIGHT_THRESHOLD;
      const g = gridSize(state.width, state.height);
      const s = sampleGrid(state.width, state.height, v.tier);
      w[PARAMS.TILES_X] = g.tilesX;
      w[PARAMS.TILES_Y] = g.tilesY;
      w[PARAMS.COARSE_X] = g.coarseX;
      w[PARAMS.COARSE_Y] = g.coarseY;
      w[PARAMS.FRAME] = v.frame;
      w[PARAMS.POOL_CAPACITY] = v.grid.poolCapacity;
      w[PARAMS.CELL_LIGHTS] = v.tier.cellLights;
      w[PARAMS.GRID_LIGHTS] = v.tier.gridLights;
      w[PARAMS.LIST_LIGHTS] = v.tier.listLights;
      w[PARAMS.SAMPLES] = v.tier.samples;
      w[PARAMS.SAMPLE_STRIDE] = v.tier.sampleStride;
      w[PARAMS.SCREEN_STEPS] = v.tier.screenSteps;
      w[PARAMS.DEPTH_LEVELS] = CHAIN_LEVELS;
      w[PARAMS.FLAGS] = VIEW_FLAGS.DEPTH_SKIP | (v.cut ? VIEW_FLAGS.CUT : 0);
      w[PARAMS.LIST_TILES_X] = g.listTilesX;
      w[PARAMS.SAMPLE_WIDTH] = s.width;
      w[PARAMS.SAMPLE_HEIGHT] = s.height;
      f[PARAMS.PREVIOUS_SIZE] = v.cut ? state.width : v.previousWidth;
      f[PARAMS.PREVIOUS_SIZE + 1] = v.cut ? state.height : v.previousHeight;
    },

    removeView(id: ManyLightsViewId): void {
      const v = views[id];
      if (!v) return;
      views[id] = null;
      commands.submitted(() => v.dispose());
    },

    encodeView(encoder: GpuEncoder, id: ManyLightsViewId, inputs: ManyLightsViewInputs): void {
      if (lost) return;
      const v = viewOf(id);
      if (v.width === 0 || v.height === 0) return;
      v.words[PARAMS.LIGHT_COUNT] = table.count;
      const changes = table.changesSince(v.lights);
      v.lights = changes.state;
      const told = !v.cut && !v.rebased;
      v.words[PARAMS.GONE] = told ? changes.gone : 0;
      v.words[PARAMS.CAME] = told ? changes.came : 0;
      commands.write(v.params, 0, v.words);
      v.readback.request(commands, v.grid.buffers.counters, v.measureEnergy ? energyBlocks(v.width, v.height) : 0);
      if (inputs.version !== v.boundInputs || table.version !== v.boundTable || cookieVersion !== v.boundCookies) {
        v.boundInputs = inputs.version;
        v.boundTable = table.version;
        v.boundCookies = cookieVersion;
        v.rebind(inputs, table.buffer, cookieAtlas ?? noCookies, cookieSampler);
      }
      const s = sampleGrid(v.width, v.height, v.tier);
      v.chain.encode(encoder, inputs.depth, inputs.version, v.width, v.height, v.far);
      v.grid.encode(encoder, v.gridInputs, v.width, v.height);
      v.sampling.encode(encoder, v.samplingInputs, s.width, s.height);
      const maps = inputs.virtualMaps ?? null;
      if (maps) {
        // T20: the samples' page requests, then the maps' page work and raster, then the trace reads the pages.
        commands.write(v.vsm.params, 0, v.vsm.paramWords(maps));
        v.vsm.encode(encoder, v.requestInputs, maps, s.width, s.height);
        maps.drawPages(encoder);
        if (maps !== v.mapsFrom || maps.version !== v.mapsVersion) {
          v.mapsFrom = maps;
          v.mapsVersion = maps.version;
          const t = v.traceMaps;
          t.maps = maps.maps;
          t.pageTable = maps.pageTable;
          t.lists = maps.lists;
          t.items = maps.items;
          t.staticPool = maps.staticPool;
          t.compositePool = maps.compositePool;
          t.version++;
        }
      }
      v.traceInputs.virtualMaps = maps ? v.traceMaps : null;
      v.traceInputs.distanceField = inputs.distanceField ?? null;
      v.trace.encode(encoder, v.traceInputs, s.width, s.height);
      v.shade.encode(encoder, v.shadeInputs, v.width, v.height);
      if (v.reference) {
        const pass = (v.referencePass ??= new ManyLightsReference(device, options.maxWidth, options.maxHeight));
        const r = (v.referenceInputs ??= { params: v.params, raw: v.raw, diffuse: v.textures[0].storage, specular: v.textures[1].storage, version: 0 });
        pass.encode(encoder, write, r, v.referenceFrames === 0, v.width, v.height);
        v.referenceFrames = Math.min(REFERENCE_FRAMES, v.referenceFrames + 1);
      } else v.denoise.encode(encoder, v.denoiseInputs, v.width, v.height);
      v.readback.setReferenceFrames(v.reference ? v.referenceFrames : 0);
      if (v.measureEnergy) {
        const inputs = (v.energyInputs ??= { params: v.params, diffuse: v.textures[0].storage, specular: v.textures[1].storage, counters: v.grid.buffers.counters, version: 0 });
        (v.energy ??= new ManyLightsEnergy(device)).encode(encoder, inputs, v.width, v.height);
      }
      if (v.debugMode >= 0) encodeDebug(encoder, v);
      v.volumeInputs.virtualMaps = v.traceInputs.virtualMaps;
      v.volumeInputs.distanceField = v.traceInputs.distanceField;
      v.encoded = true;
      v.frame = (v.frame + 1) % 0x40000000;
    },

    encodeVolume(encoder: GpuEncoder, id: ManyLightsViewId, grid: ManyLightsVolumeGrid): ManyLightsVolume | null {
      if (lost) return null;
      const v = viewOf(id);
      if (!v.volume || !v.encoded || grid.columns <= 0 || grid.rows <= 0 || grid.slices <= 0) return null;
      commands.write(v.volume.params, 0, v.volume.paramWords(grid, v.tier.volumeSamples));
      return v.volume.encode(encoder, v.volumeInputs, grid);
    },

    outputs(id: ManyLightsViewId): ManyLightsOutputs {
      return viewOf(id).outputs;
    },

    counters(id: ManyLightsViewId): ManyLightsCounters {
      return viewOf(id).readback.counters;
    },

    setDebug(id: ManyLightsViewId, mode: ManyLightsDebugMode | null): void {
      viewOf(id).debugMode = mode === null ? -1 : DEBUG_MODES[mode];
    },

    debugImage(id: ManyLightsViewId): unknown {
      const v = viewOf(id);
      return v.debugMode >= 0 && v.debugTexture ? v.debugTexture.storage : null;
    },

    setReference(id: ManyLightsViewId, on: boolean): void {
      const v = viewOf(id);
      if (v.reference === on) return;
      v.reference = on;
      v.referenceFrames = 0;
      if (!on) v.restart = true;
    },

    setEnergy(id: ManyLightsViewId, on: boolean): void {
      viewOf(id).measureEnergy = on;
    },

    dispose(): void {
      for (let i = 0; i < views.length; i++) {
        views[i]?.dispose();
        views[i] = null;
      }
      for (const k of probes) k.dispose();
      table.dispose();
      noise.destroy();
      ltc.destroy();
    },
  };
}
