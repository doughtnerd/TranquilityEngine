/**
 * `createVirtualShadows` (ADR 0782): the port `VirtualShadows` over the kernels of `marking.ts`, `manage.ts`,
 * `invalidate.ts` and `cull.ts`, the CPU tables of `maps.ts` and `casters.ts`, the layout of `pool.ts` and the readback
 * of `counters.ts`. Raw WebGPU on `render/gpuKernels/`, no Babylon. Internal: not public API.
 *
 * **Uniform slots.** Slot 0 is the frame's (`encodeFrame`), slot `1 + view` a view's (`markView` writes it, and
 * `encodeView` reads the same). Each kernel binds `params` with a dynamic offset.
 *
 * **Recorded work** (one compute pass each):
 * - `encodeFrame`: the counters read back and cleared, then `FRAME_ENTRIES`, `INVALIDATE` (when there are dirty boxes)
 *   and `COARSE`.
 * - `markView`: `MARK` over the view's tiles, then `MARK_FROXELS` over its fog grid's columns when it has one (ADR 0812).
 * - `encodeView`: `RESET`, `VIEW_ENTRIES`, the three age kernels, then `ARM` before each drained list: `ALLOCATE`,
 *   `RENDER_COUNT`, `RENDER_PREFIX`, `RENDER_SCATTER`, `COMPOSE`, `CULL`, `CULL_MOVERS`, `BIN_PREFIX`, `BIN_SCATTER`, and
 *   `FINISH`. Seven indirect dispatches a view (G0: an indirect dispatch costs about 1.6 µs against 0.13 µs for an indirect draw).
 *
 * **Per frame** nothing is allocated: pipelines, bind groups and the CPU views of every buffer region it writes are
 * made at creation; a view's depth bind group is made again only when its depth texture changes.
 */
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, storageBufferFactory, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { VsmBinDraw, VsmBinId, VsmBuffers, VsmCasterId, VsmCasterState, VsmCounters, VsmLocalFace, VsmMapsState, VsmSunLevel, VsmTextureView, VsmViewId, VsmViewState, VirtualShadows, VirtualShadowsOptions } from "./index";
import { VsmCasterTable } from "./casters";
import { VsmCounterReadback } from "./counters";
import { VsmPoolPressure } from "./pressure";
import { BIN_PREFIX_KERNEL, BIN_SCATTER_KERNEL, CULL_KERNEL, CULL_MOVERS_KERNEL } from "./cull";
import { INVALIDATE_KERNEL } from "./invalidate";
import { makePipeline, WORKGROUP, type VsmPipeline, type VsmKernelSpec, type VsmResource } from "./kernel";
import { BIN, DRAW_ARGS, LIGHT, LIST, LISTS, MAX_SLOTS, NONE, PARAMS, TILE } from "./layout";
import { AGE_COUNT_KERNEL, AGE_PREFIX_KERNEL, AGE_SCATTER_KERNEL, ALLOCATE_KERNEL, ARM_KERNEL, COMPOSE_KERNEL, FINISH_KERNEL, FRAME_ENTRIES_KERNEL, RENDER_COUNT_KERNEL, RENDER_PREFIX_KERNEL, RENDER_SCATTER_KERNEL, RESET_KERNEL, VIEW_ENTRIES_KERNEL } from "./manage";
import { VsmMapTable } from "./maps";
import { COARSE_KERNEL, MARK_FROXELS_KERNEL, MARK_KERNEL } from "./marking";
import { EVICT_FRAMES, LOCAL_ENTRIES } from "./pageMath";
import { initialLists, initialPageTable, initialPages, initialPhysical, poolLayout, type VsmPoolLayout } from "./pool";

/** GPUBufferUsage.INDIRECT. */
const INDIRECT = 0x0100;
/** GPUShaderStage.COMPUTE. */
const COMPUTE = 0x4;

/** The kernels by step. */
const SPECS = {
  frameEntries: FRAME_ENTRIES_KERNEL,
  invalidate: INVALIDATE_KERNEL,
  coarse: COARSE_KERNEL,
  mark: MARK_KERNEL,
  markFroxels: MARK_FROXELS_KERNEL,
  reset: RESET_KERNEL,
  viewEntries: VIEW_ENTRIES_KERNEL,
  ageCount: AGE_COUNT_KERNEL,
  agePrefix: AGE_PREFIX_KERNEL,
  ageScatter: AGE_SCATTER_KERNEL,
  arm: ARM_KERNEL,
  allocate: ALLOCATE_KERNEL,
  renderCount: RENDER_COUNT_KERNEL,
  renderPrefix: RENDER_PREFIX_KERNEL,
  renderScatter: RENDER_SCATTER_KERNEL,
  compose: COMPOSE_KERNEL,
  cull: CULL_KERNEL,
  cullMovers: CULL_MOVERS_KERNEL,
  binPrefix: BIN_PREFIX_KERNEL,
  binScatter: BIN_SCATTER_KERNEL,
  finish: FINISH_KERNEL,
} as const satisfies Record<string, VsmKernelSpec>;
type Step = keyof typeof SPECS;

/** Workgroups across a map's entries in the 2D entry grids (the larger table, a local map's). */
const ENTRY_GROUPS = Math.ceil(LOCAL_ENTRIES / WORKGROUP);

/** The byte offset of list `list`'s dispatch arguments in the dispatch buffer. */
function dispatchAt(list: number): number {
  return (list * LIST.WORDS + LIST.DISPATCH_X) * 4;
}

/** A compute pass (the few methods used). */
interface Pass {
  setPipeline(p: unknown): void;
  setBindGroup(i: number, g: unknown, offsets?: readonly number[]): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  dispatchWorkgroupsIndirect(b: GpuBuffer, offset: number): void;
  end(): void;
}

class Shadows implements VirtualShadows {
  readonly compiled: Promise<string[]>;
  readonly buffers: VsmBuffers;
  readonly firstForwardLight: number;
  private isLost = false;
  private readonly layout: VsmPoolLayout;
  private readonly own: Record<Exclude<VsmResource, "params">, GpuBuffer> & { params: GpuBuffer };
  private readonly kernels: Record<Step, VsmPipeline>;
  private readonly depthLayout: unknown;
  private readonly maps: VsmMapTable;
  private readonly casters: VsmCasterTable;
  /** The render origin the caster rows and maps are in (world metres). */
  private readonly originAt = new Float64Array(3);
  private readonly readback: VsmCounterReadback;
  /** The uniform slots, and a view of each slot to write. */
  private readonly params: ArrayBuffer;
  private readonly paramU: Uint32Array;
  private readonly paramF: Float32Array;
  private readonly paramSlots: Uint32Array[];
  private readonly offsets: number[][];
  /** The view slots' local lights, and a view of each view's 16 rows; then the forward rows, and a view of them. */
  private readonly lightRows: Float32Array;
  private readonly lightWords: Uint32Array;
  private readonly lightViews: Float32Array[];
  private readonly forwardRows: Float32Array;
  private readonly binRows: Uint32Array;
  private readonly binViews: Uint32Array[];
  private readonly binLive: Uint8Array;
  private readonly freeBins: number[] = [];
  private binTop = 0;
  private readonly viewLive: Uint8Array;
  private readonly freeViews: number[] = [];
  private viewTop = 0;
  private readonly viewDepth: unknown[];
  private readonly viewDepthGroup: unknown[];
  private frame = 0;
  private readonly pressure = new VsmPoolPressure();
  private arrivals = 0;
  private dirty = 0;

  constructor(
    private readonly device: GpuDevice,
    private readonly commands: GpuCommands,
    private readonly options: VirtualShadowsOptions,
  ) {
    const { tier, capacities } = options;
    const layout = (this.layout = poolLayout(tier, capacities));
    const factory = options.factory ?? storageBufferFactory(device);
    const b = layout.bytes;
    const plain = (name: string, bytes: number, usage = 0): GpuBuffer => device.createBuffer({ size: bytes, usage: BUFFER.STORAGE | BUFFER.COPY_DST | BUFFER.COPY_SRC | usage, label: `vsm ${name}` });
    const shared = (name: string, bytes: number): GpuBuffer => factory(bytes, `vsm ${name}`);
    this.own = {
      params: device.createBuffer({ size: b.params, usage: BUFFER.UNIFORM | BUFFER.COPY_DST, label: "vsm params" }),
      pageTable: shared("page table", b.pageTable),
      maps: shared("maps", b.maps),
      lights: shared("lights", b.lights),
      requests: plain("requests", b.requests),
      physical: plain("physical", b.physical),
      lists: shared("lists", b.lists),
      dispatch: plain("dispatch", b.lists, INDIRECT),
      items: shared("items", b.items),
      pages: plain("pages", b.pages),
      buckets: plain("buckets", b.buckets),
      casters: shared("casters", b.casters),
      dirty: plain("dirty", b.dirty),
      bins: shared("bins", b.bins),
      flatPairs: plain("flat pairs", b.flatPairs),
      pairs: shared("pairs", b.pairs),
      drawArgs: plain("draw args", b.drawArgs, INDIRECT),
      quadArgs: plain("quad args", b.quadArgs, INDIRECT),
      counters: plain("counters", b.counters),
      tileMasks: shared("tile masks", b.tileMasks),
      mapWork: plain("map work", b.mapWork),
      moverIds: plain("mover ids", b.moverIds),
    };
    const o = this.own;
    this.buffers = { pageTable: o.pageTable, maps: o.maps, casters: o.casters, lists: o.lists, items: o.items, pairs: o.pairs, bins: o.bins, drawArgs: o.drawArgs, quadArgs: o.quadArgs, tileMasks: o.tileMasks, lights: o.lights, requests: o.requests };

    // Before the first frame: every page free, no entry with a page, the lists placed.
    commands.write(o.lists, 0, initialLists(layout));
    commands.write(o.pages, 0, initialPages(layout));
    commands.write(o.physical, 0, initialPhysical(layout));
    commands.write(o.pageTable, 0, initialPageTable(layout));

    this.maps = new VsmMapTable(layout, tier.firstLevel);
    this.casters = new VsmCasterTable(capacities.casters, capacities.dirty);
    const origin = options.renderOrigin?.();
    if (origin) this.originAt.set([origin.x, origin.y, origin.z]);
    this.readback = new VsmCounterReadback(device);

    this.params = new ArrayBuffer(b.params);
    this.paramU = new Uint32Array(this.params);
    this.paramF = new Float32Array(this.params);
    this.paramSlots = [];
    this.offsets = [];
    for (let s = 0; s < layout.paramSlots; s++) {
      this.paramSlots.push(new Uint32Array(this.params, s * PARAMS.SLOT_BYTES, PARAMS.WORDS));
      this.offsets.push([s * PARAMS.SLOT_BYTES]);
    }
    this.firstForwardLight = capacities.views * MAX_SLOTS;
    this.lightRows = new Float32Array((this.firstForwardLight + capacities.localLights) * LIGHT.WORDS);
    this.lightWords = new Uint32Array(this.lightRows.buffer);
    this.lightViews = Array.from({ length: capacities.views }, (_, v) => this.lightRows.subarray(v * MAX_SLOTS * LIGHT.WORDS, (v + 1) * MAX_SLOTS * LIGHT.WORDS));
    this.forwardRows = this.lightRows.subarray(this.firstForwardLight * LIGHT.WORDS);
    this.binRows = new Uint32Array(capacities.bins * BIN.WORDS);
    this.binViews = Array.from({ length: capacities.bins }, (_, i) => this.binRows.subarray(i * BIN.WORDS, (i + 1) * BIN.WORDS));
    this.binLive = new Uint8Array(capacities.bins);
    this.viewLive = new Uint8Array(capacities.views);
    this.viewDepth = new Array<unknown>(capacities.views).fill(null);
    this.viewDepthGroup = new Array<unknown>(capacities.views).fill(null);

    this.depthLayout = device.createBindGroupLayout!({ entries: [{ binding: 0, visibility: COMPUTE, texture: { sampleType: "unfilterable-float" } }] });
    const errors: Promise<string[]>[] = [];
    const kernels = {} as Record<Step, VsmPipeline>;
    for (const step of Object.keys(SPECS) as Step[]) {
      const k = makePipeline(device, SPECS[step], this.depthLayout, errors);
      k.group = device.createBindGroup({
        layout: k.layout,
        label: k.spec.label,
        entries: k.spec.bindings.map((binding) => ({ binding: binding.binding, resource: binding.kind === "uniform" ? { buffer: o.params, size: PARAMS.SLOT_BYTES } : { buffer: o[binding.name] } })),
      });
      kernels[step] = k;
    }
    this.kernels = kernels;
    this.compiled = Promise.all(errors).then((e) => e.flat());
    device.lost?.then(() => {
      this.isLost = true;
    });
  }

  get lost(): boolean {
    return this.isLost;
  }

  addCaster(): VsmCasterId | null {
    return this.casters.add();
  }

  /** The caster rows caught up with the render origin (ADR 0786 §3.2): a rebase moves them, it doesn't invalidate. */
  private followOrigin(): void {
    const o = this.options.renderOrigin?.();
    if (!o) return;
    const at = this.originAt, dx = o.x - at[0]!, dy = o.y - at[1]!, dz = o.z - at[2]!;
    if (dx === 0 && dy === 0 && dz === 0) return;
    at[0] = o.x;
    at[1] = o.y;
    at[2] = o.z;
    this.casters.rebase(dx, dy, dz);
  }

  setCaster(caster: VsmCasterId, state: VsmCasterState): void {
    this.followOrigin();
    this.casters.set(caster, state);
  }

  removeCaster(caster: VsmCasterId): void {
    this.casters.remove(caster);
  }

  sunLevel(index: number, out: VsmSunLevel): boolean {
    return this.maps.sunLevel(index, out);
  }

  localFace(light: number, face: number, out: VsmLocalFace): boolean {
    return this.maps.localFace(light, face, out);
  }

  dirtyBox(box: ArrayLike<number>, offset: number, mover: boolean): void {
    this.followOrigin();
    this.casters.box(box, offset, mover);
  }

  addBin(draw: VsmBinDraw): VsmBinId | null {
    const bin = this.freeBins.pop() ?? (this.binTop < this.binLive.length ? this.binTop++ : -1);
    if (bin < 0) return null;
    this.binLive[bin] = 1;
    const row = this.binViews[bin]!;
    row.fill(0);
    row[BIN.INDEX_COUNT] = draw.indexCount;
    row[BIN.FIRST_INDEX] = draw.firstIndex;
    row[BIN.BASE_VERTEX] = draw.baseVertex >>> 0;
    this.commands.write(this.own.bins, bin * BIN.WORDS * 4, row);
    return bin;
  }

  removeBin(bin: VsmBinId): void {
    if (!this.binLive[bin]) return;
    this.binLive[bin] = 0;
    const row = this.binViews[bin]!;
    row.fill(0);
    this.commands.write(this.own.bins, bin * BIN.WORDS * 4, row);
    this.freeBins.push(bin);
  }

  addView(): VsmViewId | null {
    const view = this.freeViews.pop() ?? (this.viewTop < this.viewLive.length ? this.viewTop++ : -1);
    if (view < 0) return null;
    this.viewLive[view] = 1;
    return view;
  }

  removeView(view: VsmViewId): void {
    if (!this.viewLive[view]) return;
    this.viewLive[view] = 0;
    this.viewDepth[view] = this.viewDepthGroup[view] = null;
    this.freeViews.push(view);
  }

  setMaps(state: VsmMapsState): void {
    this.followOrigin();
    this.maps.update(state, this.originAt);
    this.writeForward(state);
  }

  encodeFrame(encoder: GpuEncoder): void {
    if (this.isLost) return;
    this.followOrigin();
    this.frame++;
    const o = this.own, layout = this.layout;
    // The pool-pressure rule, on each frame's counters as they arrive (`pressure.ts`).
    const arrivals = this.readback.arrivals;
    if (arrivals !== this.arrivals) {
      this.arrivals = arrivals;
      const c = this.readback.counters;
      this.pressure.step(c.requested, c.failures);
    }
    this.dirty = this.casters.upload(this.commands, o.casters, o.dirty, o.moverIds);
    if (this.casters.overflowed) this.maps.invalidateAll();
    this.commands.write(o.maps, 0, this.maps.words);
    this.commands.write(o.lights, this.firstForwardLight * LIGHT.WORDS * 4, this.forwardRows);
    this.writeCommon(0);
    this.commands.write(o.params, 0, this.paramSlots[0]!);
    // Last frame's totals, then cleared for this one.
    this.readback.request(this.commands, o.counters);
    encoder.clearBuffer(o.counters);
    const pass = encoder.beginComputePass() as Pass;
    const slot = this.offsets[0]!;
    this.use(pass, "frameEntries", slot);
    pass.dispatchWorkgroups(ENTRY_GROUPS, layout.maps);
    if (this.dirty > 0) {
      this.use(pass, "invalidate", slot);
      pass.dispatchWorkgroups(Math.ceil(this.dirty / WORKGROUP), layout.maps);
    }
    this.use(pass, "coarse", slot);
    pass.dispatchWorkgroups(layout.maps);
    pass.end();
  }

  markView(encoder: GpuEncoder, view: VsmViewId, state: VsmViewState): void {
    if (this.isLost || !this.viewLive[view]) return;
    const s = 1 + view, at = s * PARAMS.WORDS, u = this.paramU, f = this.paramF;
    this.writeCommon(s);
    for (let k = 0; k < 16; k++) f[at + PARAMS.TO_WORLD + k] = state.toWorld[k]!;
    for (let k = 0; k < 4; k++) {
      f[at + PARAMS.RAY_X + k] = state.rayX[k]!;
      f[at + PARAMS.RAY_Y + k] = state.rayY[k]!;
      u[at + PARAMS.VIEWPORT + k] = state.viewport[k]!;
    }
    for (let k = 0; k < 3; k++) f[at + PARAMS.EYE + k] = state.eye[k]!;
    f[at + PARAMS.EYE + 3] = 1;
    u[at + PARAMS.DEPTH_WIDTH] = state.depthWidth;
    u[at + PARAMS.DEPTH_HEIGHT] = state.depthHeight;
    f[at + PARAMS.FOOTPRINT] = state.footprint;
    f[at + PARAMS.FOOTPRINT_BASE] = state.footprintBase;
    f[at + PARAMS.FAR] = state.far;
    f[at + PARAMS.MIN_SIZE] = state.minSize;
    const tilesX = Math.ceil(state.viewport[2]! / TILE);
    const tilesY = Math.min(Math.ceil(state.viewport[3]! / TILE), Math.floor(this.options.capacities.tiles / Math.max(1, tilesX)));
    u[at + PARAMS.TILES_X] = tilesX;
    u[at + PARAMS.TILES_Y] = tilesY;
    const slots = Math.min(state.slotCount, MAX_SLOTS);
    u[at + PARAMS.LIGHTS] = slots;
    u[at + PARAMS.FIRST_LIGHT] = view * MAX_SLOTS;
    this.writeLights(view, state, slots);
    const froxels = state.froxels;
    const columns = froxels ? Math.max(0, Math.floor(froxels.columns)) : 0;
    const rows = froxels ? Math.max(0, Math.floor(froxels.rows)) : 0;
    u[at + PARAMS.FROXEL_COLUMNS] = columns;
    u[at + PARAMS.FROXEL_ROWS] = rows;
    u[at + PARAMS.FROXEL_SLICES] = froxels ? Math.max(0, Math.floor(froxels.slices)) : 0;
    f[at + PARAMS.FROXEL_START] = froxels?.start ?? 0;
    f[at + PARAMS.FROXEL_END] = froxels?.end ?? 0;
    f[at + PARAMS.FROXEL_DISTRIBUTION] = froxels?.distribution ?? 1;
    this.commands.write(this.own.params, s * PARAMS.SLOT_BYTES, this.paramSlots[s]!);
    this.commands.write(this.own.lights, view * MAX_SLOTS * LIGHT.WORDS * 4, this.lightViews[view]!);
    if (tilesX === 0 || tilesY === 0) return;
    const pass = encoder.beginComputePass() as Pass;
    const depth = this.depthGroup(view, state.depth);
    this.use(pass, "mark", this.offsets[s]!);
    pass.setBindGroup(1, depth);
    pass.dispatchWorkgroups(tilesX, tilesY);
    // ADR 0812: the fog grid's froxels, in the same pass (their requests only add bits).
    if (columns > 0 && rows > 0 && u[at + PARAMS.FROXEL_SLICES]! > 0) {
      this.use(pass, "markFroxels", this.offsets[s]!);
      pass.setBindGroup(1, depth);
      pass.dispatchWorkgroups(Math.ceil(columns / TILE), Math.ceil(rows / TILE));
    }
    pass.end();
  }

  encodeView(encoder: GpuEncoder, view: VsmViewId): void {
    if (this.isLost || !this.viewLive[view]) return;
    const slot = this.offsets[1 + view]!, layout = this.layout;
    const pass = encoder.beginComputePass() as Pass;
    const pageGroups = Math.ceil(layout.staticPages / WORKGROUP);
    this.once(pass, "reset", slot);
    this.use(pass, "viewEntries", slot);
    pass.dispatchWorkgroups(ENTRY_GROUPS, layout.maps);
    this.use(pass, "ageCount", slot);
    pass.dispatchWorkgroups(pageGroups);
    this.once(pass, "agePrefix", slot);
    this.use(pass, "ageScatter", slot);
    pass.dispatchWorkgroups(pageGroups);
    this.drain(pass, "allocate", LISTS.NEED, slot);
    this.drain(pass, "renderCount", LISTS.DRAW, slot);
    this.once(pass, "renderPrefix", slot);
    this.use(pass, "renderScatter", slot);
    pass.dispatchWorkgroupsIndirect(this.own.dispatch, dispatchAt(LISTS.DRAW));
    this.drain(pass, "compose", LISTS.MOVERS, slot);
    this.drain(pass, "cull", LISTS.CULL, slot);
    this.drain(pass, "cullMovers", LISTS.CULL_MOVERS, slot);
    this.once(pass, "binPrefix", slot);
    this.drain(pass, "binScatter", LISTS.PAIRS, slot);
    this.once(pass, "finish", slot);
    pass.end();
  }

  argsOffset(bin: VsmBinId): number {
    return bin * DRAW_ARGS.WORDS * 4;
  }

  localMap(light: number): number {
    const first = this.maps.firstMap(light);
    return first === NONE ? -1 : first;
  }

  get lodBias(): number {
    return this.pressure.offset;
  }

  counters(): VsmCounters {
    return this.readback.counters;
  }

  dispose(): void {
    const buffers = Object.values(this.own);
    const readback = this.readback;
    this.commands.submitted(() => {
      readback.dispose();
      for (const b of buffers) b.destroy();
    });
  }

  /** The fields every slot shares (the frame's and the tier's). */
  private writeCommon(s: number): void {
    const at = s * PARAMS.WORDS, u = this.paramU, f = this.paramF, tier = this.options.tier, layout = this.layout;
    const sun = this.maps.coarse !== NONE;
    const pressure = this.pressure.offset;
    f[at + PARAMS.SUN_BIAS] = tier.lodBias + pressure;
    f[at + PARAMS.LOCAL_BIAS] = tier.localLodBias + pressure;
    f[at + PARAMS.PRESSURE_BIAS] = pressure;
    u[at + PARAMS.FRAME] = this.frame;
    u[at + PARAMS.STRIDE] = tier.markStride;
    u[at + PARAMS.VIEW] = s - 1;
    u[at + PARAMS.SUN_MAP] = sun ? 0 : NONE;
    u[at + PARAMS.SUN_LEVELS] = sun ? layout.sunLevels : 0;
    u[at + PARAMS.COARSE_LEVEL] = this.maps.coarse;
    u[at + PARAMS.MAPS] = layout.maps;
    u[at + PARAMS.ENTRIES] = layout.entries;
    u[at + PARAMS.PAGES_PER_FRAME] = layout.pagesPerFrame;
    u[at + PARAMS.STATIC_PAGES] = layout.staticPages;
    u[at + PARAMS.COMPOSITE_PAGES] = layout.compositePages;
    u[at + PARAMS.EVICT_FRAMES] = EVICT_FRAMES;
    u[at + PARAMS.CASTERS] = this.casters.extent;
    u[at + PARAMS.MOVERS] = this.casters.moverTotal;
    u[at + PARAMS.DIRTY] = this.dirty;
    u[at + PARAMS.BINS] = this.binTop;
    u[at + PARAMS.PAIR_CAPACITY] = tier.pairs;
    u[at + PARAMS.ROW_ENTRIES] = LOCAL_ENTRIES;
  }

  /** View `view`'s slot rows: each slot's light (its maps, position, range) and screen and depth ranges. */
  private writeLights(view: VsmViewId, state: VsmViewState, slots: number): void {
    const f = this.lightRows, u = this.lightWords;
    for (let i = 0; i < MAX_SLOTS; i++) {
      const at = (view * MAX_SLOTS + i) * LIGHT.WORDS;
      const slot = i < slots ? state.slots[i]! : null;
      const first = slot ? this.maps.firstMap(slot.light) : NONE;
      const sphere = first !== NONE ? this.maps.lightOf(slot!.light) : null;
      if (!slot || !sphere) {
        f.fill(0, at, at + LIGHT.WORDS);
        u[at + LIGHT.FIRST_MAP] = NONE;
        continue;
      }
      f[at + LIGHT.POSITION] = sphere[0]!;
      f[at + LIGHT.POSITION + 1] = sphere[1]!;
      f[at + LIGHT.POSITION + 2] = sphere[2]!;
      f[at + LIGHT.RANGE] = sphere[3]!;
      for (let k = 0; k < 4; k++) f[at + LIGHT.RECT + k] = slot.rect[k]!;
      f[at + LIGHT.DEPTH_MIN] = slot.depthMin;
      f[at + LIGHT.DEPTH_MAX] = slot.depthMax;
      f[at + LIGHT.SOFTNESS] = slot.softness;
      f[at + LIGHT.NORMAL_BIAS] = slot.normalBias;
      u[at + LIGHT.FIRST_MAP] = first;
      u[at + LIGHT.KIND] = this.maps.kindOf(slot.light);
    }
  }

  /**
   * The forward rows (ADR 0782 §5 "Forward lookups"): `setMaps`' local lights in order, each with its maps (`NONE`
   * when the table refused them), position, range, kind and normal bias; rows past them `NONE`. Not a view's: blended
   * draws and probe captures read them with any camera.
   */
  private writeForward(state: VsmMapsState): void {
    const f = this.lightRows, u = this.lightWords;
    for (let i = 0; i < this.options.capacities.localLights; i++) {
      const at = (this.firstForwardLight + i) * LIGHT.WORDS;
      const light = i < state.localCount ? state.locals[i]! : null;
      const first = light ? this.maps.firstMap(light.id) : NONE;
      const sphere = first !== NONE ? this.maps.lightOf(light!.id) : null;
      f.fill(0, at, at + LIGHT.WORDS);
      if (!light || !sphere) {
        u[at + LIGHT.FIRST_MAP] = NONE;
        continue;
      }
      f[at + LIGHT.POSITION] = sphere[0]!;
      f[at + LIGHT.POSITION + 1] = sphere[1]!;
      f[at + LIGHT.POSITION + 2] = sphere[2]!;
      f[at + LIGHT.RANGE] = sphere[3]!;
      f[at + LIGHT.NORMAL_BIAS] = light.normalBias ?? 0;
      u[at + LIGHT.FIRST_MAP] = first;
      u[at + LIGHT.KIND] = this.maps.kindOf(light.id);
    }
  }

  /** One workgroup of `step` (the single-workgroup kernels). */
  private once(pass: Pass, step: Step, offsets: readonly number[]): void {
    this.use(pass, step, offsets);
    pass.dispatchWorkgroups(1);
  }

  /** `ARM`, then `step` over list `list` (indirect). */
  private drain(pass: Pass, step: Step, list: number, offsets: readonly number[]): void {
    this.once(pass, "arm", offsets);
    this.use(pass, step, offsets);
    pass.dispatchWorkgroupsIndirect(this.own.dispatch, dispatchAt(list));
  }

  private use(pass: Pass, step: Step, offsets: readonly number[]): void {
    const k = this.kernels[step];
    pass.setPipeline(k.pipeline);
    pass.setBindGroup(0, k.group, offsets);
  }

  /** View `view`'s depth bind group, made again when its depth texture view changes. */
  private depthGroup(view: VsmViewId, depth: VsmTextureView): unknown {
    if (this.viewDepth[view] !== depth || !this.viewDepthGroup[view]) {
      this.viewDepth[view] = depth;
      this.viewDepthGroup[view] = this.device.createBindGroup({ layout: this.depthLayout, entries: [{ binding: 0, resource: depth }], label: "vsm depth" });
    }
    return this.viewDepthGroup[view];
  }
}

/**
 * One device's virtual shadow maps (ADR 0782): buffers sized by `options.tier` and `options.capacities`, recorded through
 * `commands` (the renderer's frame commands, so its writes keep their place among the frame's work).
 */
export function createVirtualShadows(device: GpuDevice, commands: GpuCommands, options: VirtualShadowsOptions): VirtualShadows {
  return new Shadows(device, commands, options);
}
