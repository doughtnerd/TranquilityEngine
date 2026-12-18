/**
 * The global distance field on a WebGPU device (ADR 0784 §2): `createDistanceField` makes the clipmap textures (written
 * with storage writes, D36), the mesh-field atlas pages, the tables and the merge kernel, and each frame uploads what
 * changed and dispatches the bricks `mergeSchedule.ts` lists. Raw WebGPU, renderer-neutral, no Babylon. Internal: not
 * public API.
 *
 * **Needs** `texture-formats-tier1` (`r8unorm` storage textures). Without it the field is never built: `compiled`
 * reports why, every clipmap stays invalid and every trace answers unknown (0783's rays lit, GI rays the sky).
 *
 * **A frame** (`encodeFrame`): the instance rows that changed are written; the atlas' residency follows where the
 * field's instances are (a mesh field is uploaded when an instance of it first comes within clipmap 3, dropped when
 * the last leaves, the farthest dropped to their mip over the budget), and the bricks of instances whose mesh changed
 * residency re-merge; the schedule lists the frame's bricks and pairs; the uniforms (clipmaps, valid boxes) are
 * written; one dispatch a clipmap with work. A steady frame (no scroll, no change, no mover) writes the uniform block
 * and dispatches nothing. Nothing is allocated on a steady frame: uploads pass whole typed arrays with offsets.
 *
 * **Memory** (`fieldBytes`): 4 clipmaps of `size`³ bytes and their mips (32 MB at 192³, 77 MB at 256³), the stash
 * (`stashBricks` × 584 bytes), atlas pages as they fill (16 MB each).
 */
import type { MeshField } from "../../models/distanceField/format";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import { writeClipmapRecord } from "./clipmapMath";
import { FieldCounterReadback } from "./counters";
import type { DistanceField, DistanceFieldBindings, DistanceFieldCounters, DistanceFieldFrame, DistanceFieldMerge, DistanceFieldOptions, FieldHeightmap, FieldInstanceSource } from "./index";
import { BRICK, CLIPMAP, FIELD_CLIPMAPS, FIELD_COUNTERS, FIELD_ENTRY, FIELD_ENTRY_FLAGS, FIELD_GLOBALS, FIELD_MIPS, FIELD_UNIFORMS, HEIGHTMAP, INSTANCE, INSTANCE_SOURCE, MAX_ATLAS_PAGES, STASH_BRICK, ATLAS_PAGE_SIZE } from "./layout";
import { MeshFieldAtlas, UPLOAD_LEVEL0 } from "./atlas";
import { MERGE_BINDINGS, MERGE_BUFFERS, MERGE_DISPATCH_X, MERGE_PARAMS, MERGE_PARAMS_BYTES, mergeKernelWgsl, mergeLayoutEntries, type MergeBuffer } from "./mergeKernel";
import { MergeSchedule } from "./mergeSchedule";
import { FIELD_SAMPLER_DESCRIPTOR } from "./traceShader";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The WebGPU calls the field makes beyond `GpuDevice`'s. */
export interface FieldDevice extends GpuDevice {
  readonly features?: { has(name: string): boolean };
  createTexture(d: any): any;
  createSampler(d: any): any;
  createBindGroupLayout(d: any): any;
  createPipelineLayout(d: any): any;
  queue: GpuDevice["queue"] & { writeTexture(destination: any, data: ArrayBufferView, layout: any, size: any): void };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The feature `r8unorm` storage textures need. */
export const FIELD_FEATURE = "texture-formats-tier1";
/** Heightmaps the field holds at once. */
export const MAX_HEIGHTMAPS = 64;
/** GPUTextureUsage flags. */
const TEXTURE = { COPY_DST: 0x02, TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08 } as const;

/** Bytes of the field's clipmaps at `size` (every mip). */
export function fieldBytes(size: number): number {
  let total = 0;
  for (let m = 0; m < FIELD_MIPS; m++) total += (size >> m) ** 3;
  return FIELD_CLIPMAPS * total;
}

/** Frames between the atlas' distance updates while nothing changes (its budget keeps the nearest meshes). */
const ATLAS_REFRESH_FRAMES = 30;

class GpuDistanceField implements DistanceField {
  readonly compiled: Promise<string[]>;
  lost = false;
  readonly fieldSize: number;
  bindings: DistanceFieldBindings;
  readonly merge: { -readonly [K in keyof DistanceFieldMerge]: DistanceFieldMerge[K] };

  private readonly schedule: MergeSchedule;
  private readonly atlas: MeshFieldAtlas;
  private readonly readback: FieldCounterReadback;
  private readonly supported: boolean;
  private table: FieldInstanceSource | null = null;
  private disposed = false;

  // Textures and views.
  private readonly clipmapTextures: unknown[] = [];
  private readonly clipmapViews: unknown[] = [];
  /** Per clipmap, its mips as storage views. */
  private readonly storageViews: unknown[][] = [];
  private readonly pages: unknown[] = [];
  private readonly pageViews: unknown[] = [];
  private readonly dummyPageView: unknown;
  private readonly sampler: unknown;

  // Buffers.
  private readonly uniforms: GpuBuffer;
  private readonly params: GpuBuffer;
  private readonly buffers: Record<MergeBuffer, GpuBuffer>;
  private instanceRows = 0;
  private brickCapacity = 0;
  private pairCapacity = 0;
  private heightCapacity = 0;

  // Pipeline.
  private readonly pipeline: unknown;
  private readonly layout: unknown;
  private groups: unknown[] = [];
  private groupsStale = true;

  // CPU mirrors.
  private readonly uniformF32 = new Float32Array(FIELD_UNIFORMS.WORDS);
  private readonly uniformI32 = new Int32Array(this.uniformF32.buffer);
  private readonly uniformU32 = new Uint32Array(this.uniformF32.buffer);
  private readonly paramsF32 = new Float32Array((FIELD_CLIPMAPS * MERGE_PARAMS_BYTES) / 4);
  private readonly paramsI32 = new Int32Array(this.paramsF32.buffer);
  private readonly paramsU32 = new Uint32Array(this.paramsF32.buffer);
  /** `FIELD_ENTRY` rows by the caller's mesh number. */
  private readonly entriesU32: Uint32Array;
  private readonly entriesF32: Float32Array;
  private readonly meshSlot: Int32Array;
  private slotMesh = new Int32Array(64).fill(-1);
  private readonly meshRefs: Uint32Array;
  private readonly meshNearest: Float32Array;
  private readonly meshResidencyChanged: Uint8Array;
  private meshesChanged = false;
  private readonly heightmapRecords = new Uint32Array(MAX_HEIGHTMAPS * HEIGHTMAP.WORDS);
  private readonly heightmapRecordsF32 = new Float32Array(this.heightmapRecords.buffer);
  private readonly heightmaps: (FieldHeightmap | null)[] = [];
  private heightmapsChanged = false;
  private readonly box = new Float32Array(6);
  private readonly zeros = new Uint32Array(FIELD_COUNTERS.WORDS);
  private frameNumber = 0;
  /** This frame's rays add to the counters (`FIELD_GLOBALS.COUNT_RAYS`), and whether the last frame's did. */
  private countRays = false;
  private raysCounted = false;
  private readonly steps: number;
  private readonly bricksPerAxis: number;
  private readonly cpuCounts = { instances: 0, instancesWithoutField: 0, atlasBytes: 0, meshesAtMip: 0, meshesDropped: 0 };

  /** `GpuCommands` over the frame's encoder (for the counters' readback). */
  private encoder: GpuEncoder | null = null;
  private afterSubmit: ((done: () => void) => void) | null = null;
  private readonly commands: GpuCommands = {
    record: (work) => work(this.encoder!),
    write: (buffer, offset, bytes) => this.device.queue.writeBuffer(buffer, offset, bytes.buffer, bytes.byteOffset, bytes.byteLength),
    submitted: (done) => this.afterSubmit!(done),
  };

  constructor(
    private readonly device: FieldDevice,
    private readonly options: DistanceFieldOptions,
  ) {
    this.fieldSize = options.fieldSize;
    this.steps = options.steps;
    this.supported = device.features?.has(FIELD_FEATURE) ?? false;
    this.schedule = new MergeSchedule({ fieldSize: options.fieldSize, bricksPerFrame: options.bricksPerFrame, stashBricks: options.stashBricks });
    this.bricksPerAxis = this.schedule.bricksPerAxis;
    this.atlas = new MeshFieldAtlas({ pages: Math.min(options.atlasPages, MAX_ATLAS_PAGES), budgetBytes: options.atlasPages * ATLAS_PAGE_SIZE ** 3 });
    this.readback = new FieldCounterReadback(device);
    this.entriesU32 = new Uint32Array(options.meshFields * FIELD_ENTRY.WORDS);
    this.entriesF32 = new Float32Array(this.entriesU32.buffer);
    this.meshSlot = new Int32Array(options.meshFields).fill(-1);
    this.meshRefs = new Uint32Array(options.meshFields);
    this.meshNearest = new Float32Array(options.meshFields);
    this.meshResidencyChanged = new Uint8Array(options.meshFields);
    device.lost?.then(() => {
      this.lost = true;
    });

    const size = options.fieldSize;
    // Storage writes only where the device has them; the textures exist either way, so callers can bind them.
    const usage = TEXTURE.TEXTURE_BINDING | TEXTURE.COPY_DST | (this.supported ? TEXTURE.STORAGE_BINDING : 0);
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const texture = device.createTexture({ label: `distanceField.clipmap${k}`, size: [size, size, size], dimension: "3d", format: "r8unorm", mipLevelCount: FIELD_MIPS, usage });
      this.clipmapTextures.push(texture);
      this.clipmapViews.push(texture.createView({ dimension: "3d" }));
      const mips: unknown[] = [];
      if (this.supported) for (let m = 0; m < FIELD_MIPS; m++) mips.push(texture.createView({ dimension: "3d", baseMipLevel: m, mipLevelCount: 1 }));
      this.storageViews.push(mips);
    }
    const dummy = device.createTexture({ label: "distanceField.noPage", size: [1, 1, 1], dimension: "3d", format: "r8unorm", usage: TEXTURE.TEXTURE_BINDING });
    this.dummyPageView = dummy.createView({ dimension: "3d" });
    for (let p = 0; p < MAX_ATLAS_PAGES; p++) {
      this.pages.push(null);
      this.pageViews.push(this.dummyPageView);
    }
    this.sampler = device.createSampler(FIELD_SAMPLER_DESCRIPTOR);
    this.uniforms = device.createBuffer({ label: "distanceField.uniforms", size: FIELD_UNIFORMS.WORDS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.params = device.createBuffer({ label: "distanceField.mergeParams", size: FIELD_CLIPMAPS * MERGE_PARAMS_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    const storage = (label: string, bytes: number, extra = 0) => device.createBuffer({ label: `distanceField.${label}`, size: Math.max(16, bytes), usage: BUFFER.STORAGE | BUFFER.COPY_DST | extra });
    this.instanceRows = 64;
    this.brickCapacity = 1024;
    this.pairCapacity = 4096;
    this.heightCapacity = 4;
    this.buffers = {
      instances: storage("instances", this.instanceRows * INSTANCE.WORDS * 4),
      entries: storage("entries", options.meshFields * FIELD_ENTRY.WORDS * 4),
      bricks: storage("bricks", this.brickCapacity * BRICK.WORDS * 4),
      pairs: storage("pairs", this.pairCapacity * 4),
      stash: storage("stash", options.stashBricks * STASH_BRICK.WORDS * 4),
      counters: storage("counters", FIELD_COUNTERS.WORDS * 4, BUFFER.COPY_SRC),
      heightmaps: storage("heightmaps", MAX_HEIGHTMAPS * HEIGHTMAP.WORDS * 4),
      heights: storage("heights", this.heightCapacity * 4),
    };
    this.bindings = { clipmaps: this.clipmapViews, sampler: this.sampler, uniforms: this.uniforms, counters: this.buffers.counters, version: 0 };
    const b = this.buffers;
    this.merge = {
      frame: -1,
      latest: 0,
      bricks: b.bricks,
      clipmapFirst: this.schedule.clipmapFirst,
      clipmapBricks: this.schedule.clipmapBricks,
      pairs: b.pairs,
      origins: new Int32Array(FIELD_CLIPMAPS * 3),
      voxels: new Float32Array(FIELD_CLIPMAPS),
      instances: b.instances,
      entries: b.entries,
      heightmaps: b.heightmaps,
      heights: b.heights,
      atlasPages: this.pageViews,
      sampler: this.sampler,
      version: 0,
    };

    if (!this.supported) {
      this.pipeline = null;
      this.layout = null;
      this.compiled = Promise.resolve([`the distance field needs the "${FIELD_FEATURE}" feature (r8unorm storage textures); the field stays empty`]);
      this.writeUniforms();
      return;
    }
    const module = device.createShaderModule({ label: "distanceField.merge", code: mergeKernelWgsl() });
    this.layout = device.createBindGroupLayout({ label: "distanceField.merge", entries: mergeLayoutEntries() });
    this.pipeline = device.createComputePipeline({ label: "distanceField.merge", layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }), compute: { module, entryPoint: "main" } });
    this.compiled =
      typeof module.getCompilationInfo === "function"
        ? module.getCompilationInfo().then((info: { messages: { type: string; message: string; lineNum: number }[] }) => info.messages.filter((m) => m.type === "error").map((m) => `${m.lineNum}: ${m.message}`))
        : Promise.resolve([]);
    this.writeUniforms();
  }

  get counters(): DistanceFieldCounters {
    return this.readback.counters;
  }

  setInstances(table: FieldInstanceSource): void {
    this.table = table;
  }

  setMeshField(mesh: number, field: MeshField | null): void {
    if (mesh < 0 || mesh >= this.meshSlot.length) return;
    const old = this.meshSlot[mesh]!;
    if (old >= 0) {
      this.atlas.unregister(old);
      this.slotMesh[old] = -1;
      this.meshSlot[mesh] = -1;
      this.meshRefs[mesh] = 0;
      this.entriesU32.fill(0, mesh * FIELD_ENTRY.WORDS, (mesh + 1) * FIELD_ENTRY.WORDS);
      this.meshResidencyChanged[mesh] = 1;
    }
    if (field) {
      const slot = this.atlas.register(field);
      if (slot >= this.slotMesh.length) {
        const next = new Int32Array(Math.max(slot + 1, this.slotMesh.length * 2)).fill(-1);
        next.set(this.slotMesh);
        this.slotMesh = next;
      }
      this.slotMesh[slot] = mesh;
      this.meshSlot[mesh] = slot;
    }
    this.meshesChanged = true;
  }

  setHeightmap(index: number, map: FieldHeightmap | null): void {
    if (index < 0 || index >= MAX_HEIGHTMAPS) return;
    this.heightmaps[index] = map ? { heights: map.heights.slice(), columns: map.columns, rows: map.rows, cell: map.cell } : null;
    this.heightmapsChanged = true;
  }

  brickStates(out: Uint32Array): number {
    return this.schedule.brickStates(out);
  }

  encodeFrame(encoder: GpuEncoder, frame: DistanceFieldFrame): void {
    if (this.lost || this.disposed) return;
    this.frameNumber++;
    this.merge.latest = this.frameNumber;
    const table = this.table;
    if (!this.supported || !table) return;
    this.encoder = encoder;
    this.afterSubmit = frame.afterSubmit ?? null;
    this.uploadInstances(table);
    if (this.heightmapsChanged) this.uploadHeightmaps();
    this.updateAtlas(table);
    const shift = frame.originShift;
    if (shift) this.schedule.rebase(shift[0]!, shift[1]!, shift[2]!);
    const work = this.schedule.plan(frame.eye, frame.cut, table);
    const counted = frame.readCounters === true && this.afterSubmit !== null;
    this.countRays = counted;
    this.writeUniforms();
    if (counted) {
      this.readback.setCpu(this.cpuCounts);
      this.readback.request(this.commands, this.buffers.counters);
    }
    // Cleared after a counted frame too, so rays counted then aren't read with a later frame's.
    if (work || counted || this.raysCounted) encoder.clearBuffer(this.buffers.counters);
    this.raysCounted = counted;
    if (work) this.dispatch(encoder);
    this.encoder = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.readback.dispose();
    for (const b of Object.values(this.buffers)) b.destroy();
    this.uniforms.destroy();
    this.params.destroy();
    for (const t of this.clipmapTextures) (t as { destroy(): void }).destroy();
    for (const p of this.pages) (p as { destroy(): void } | null)?.destroy();
  }

  /** The changed instance rows (the whole changed span when many changed), growing the buffer with the table. */
  private uploadInstances(table: FieldInstanceSource): void {
    const q = this.device.queue;
    if (table.capacity > this.instanceRows) {
      this.instanceRows = table.capacity;
      this.replace("instances", this.instanceRows * INSTANCE.WORDS * 4);
      q.writeBuffer(this.buffers.instances, 0, table.u32, 0, table.capacity * INSTANCE.WORDS);
      return;
    }
    const n = table.changedCount;
    if (n === 0) return;
    if (n > 64) {
      let lo = table.capacity, hi = 0;
      for (let i = 0; i < n; i++) {
        const r = table.changed[i]!;
        if (r < lo) lo = r;
        if (r > hi) hi = r;
      }
      q.writeBuffer(this.buffers.instances, lo * INSTANCE.WORDS * 4, table.u32, lo * INSTANCE.WORDS, (hi - lo + 1) * INSTANCE.WORDS);
      return;
    }
    for (let i = 0; i < n; i++) {
      const r = table.changed[i]!;
      q.writeBuffer(this.buffers.instances, r * INSTANCE.WORDS * 4, table.u32, r * INSTANCE.WORDS, INSTANCE.WORDS);
    }
  }

  private uploadHeightmaps(): void {
    this.heightmapsChanged = false;
    let total = 0;
    for (const m of this.heightmaps) if (m) total += m.heights.length;
    if (total > this.heightCapacity) {
      this.heightCapacity = Math.max(total, this.heightCapacity * 2);
      this.replace("heights", this.heightCapacity * 4);
    }
    let first = 0;
    for (let i = 0; i < MAX_HEIGHTMAPS; i++) {
      const m = this.heightmaps[i];
      const at = i * HEIGHTMAP.WORDS;
      if (!m) {
        this.heightmapRecords.fill(0, at, at + HEIGHTMAP.WORDS);
        continue;
      }
      this.heightmapRecords[at + HEIGHTMAP.FIRST] = first;
      this.heightmapRecords[at + HEIGHTMAP.COLUMNS] = m.columns;
      this.heightmapRecords[at + HEIGHTMAP.ROWS] = m.rows;
      this.heightmapRecordsF32[at + HEIGHTMAP.CELL] = m.cell;
      this.device.queue.writeBuffer(this.buffers.heights, first * 4, m.heights, 0, m.heights.length);
      first += m.heights.length;
    }
    this.device.queue.writeBuffer(this.buffers.heightmaps, 0, this.heightmapRecords, 0, this.heightmapRecords.length);
    // Every heightmap instance re-merges.
    const table = this.table;
    if (!table) return;
    for (let row = 0; row < table.capacity; row++) {
      if (table.u32[row * INSTANCE.WORDS + INSTANCE.SOURCE]! >>> INSTANCE_SOURCE.KIND_SHIFT !== INSTANCE_SOURCE.HEIGHTMAP) continue;
      this.markRowDirty(table, row);
    }
  }

  private markRowDirty(table: FieldInstanceSource, row: number): void {
    const at = row * INSTANCE.WORDS;
    for (let a = 0; a < 3; a++) {
      this.box[a] = table.f32[at + INSTANCE.BOX_MIN + a]!;
      this.box[a + 3] = table.f32[at + INSTANCE.BOX_MAX + a]!;
    }
    this.schedule.markDirty(this.box);
  }

  /**
   * The atlas follows the field's instances: each mesh's instances within clipmap 3 and the nearest's distance, the
   * residency that gives, the uploads and rows that changed, and the bricks of instances whose mesh changed residency.
   */
  private updateAtlas(table: FieldInstanceSource): void {
    const refresh = this.meshesChanged || table.changedCount > 0 || this.frameNumber % ATLAS_REFRESH_FRAMES === 0;
    if (!refresh) return;
    this.meshesChanged = false;
    const meshes = this.meshSlot.length;
    const refs = this.meshRefs, nearest = this.meshNearest;
    const far = this.schedule.clipmaps[FIELD_CLIPMAPS - 1]!;
    const v3 = this.schedule.voxels[FIELD_CLIPMAPS - 1]!;
    const size = this.fieldSize;
    // Each mesh's instances counted afresh, then the atlas told the difference.
    const counts = this.countScratch(meshes);
    nearest.fill(Infinity);
    let live = 0, without = 0;
    for (let row = 0; row < table.capacity; row++) {
      const at = row * INSTANCE.WORDS;
      const source = table.u32[at + INSTANCE.SOURCE]!;
      const kind = source >>> INSTANCE_SOURCE.KIND_SHIFT;
      if (kind === INSTANCE_SOURCE.NONE) continue;
      live++;
      if (kind !== INSTANCE_SOURCE.MESH) continue;
      const mesh = source & INSTANCE_SOURCE.INDEX_MASK;
      if (mesh >= meshes || this.meshSlot[mesh]! < 0) {
        without++;
        continue;
      }
      // Within clipmap 3's box (where it is placed; everywhere before).
      let distance = 0, inside = true;
      for (let a = 0; a < 3; a++) {
        const lo = table.f32[at + INSTANCE.BOX_MIN + a]!, hi = table.f32[at + INSTANCE.BOX_MAX + a]!;
        const min = far.origin[a]! * v3, max = (far.origin[a]! + size) * v3;
        if (far.placed && (hi < min || lo > max)) inside = false;
        const centre = (min + max) / 2;
        const gap = Math.max(lo - centre, centre - hi, 0);
        distance += gap * gap;
      }
      if (!inside) continue;
      counts[mesh]++;
      if (distance < nearest[mesh]!) nearest[mesh] = distance;
      if ((this.entriesU32[mesh * FIELD_ENTRY.WORDS + FIELD_ENTRY.FLAGS]! & (FIELD_ENTRY_FLAGS.RESIDENT | FIELD_ENTRY_FLAGS.MIP_ONLY)) === 0) without++;
    }
    for (let mesh = 0; mesh < meshes; mesh++) {
      const slot = this.meshSlot[mesh]!;
      if (slot < 0) continue;
      const want = counts[mesh]!;
      for (let have = refs[mesh]!; have < want; have++) this.atlas.retain(slot);
      for (let have = refs[mesh]!; have > want; have--) this.atlas.release(slot);
      refs[mesh] = want;
      this.atlas.setDistance(slot, Math.sqrt(nearest[mesh]!));
    }
    this.atlas.update();
    this.uploadAtlas();
    let anyChanged = false;
    for (let i = 0; i < this.atlas.dirtyCount; i++) {
      const slot = this.atlas.dirtyRows[i]!;
      const mesh = this.slotMesh[slot]!;
      if (mesh < 0) continue;
      const from = slot * FIELD_ENTRY.WORDS, to = mesh * FIELD_ENTRY.WORDS;
      let changed = false;
      for (let w = 0; w < FIELD_ENTRY.WORDS; w++) {
        const value = this.atlas.entriesU32[from + w]!;
        if (this.entriesU32[to + w] !== value) changed = true;
        this.entriesU32[to + w] = value;
      }
      if (!changed) continue;
      this.meshResidencyChanged[mesh] = 1;
      anyChanged = true;
      this.device.queue.writeBuffer(this.buffers.entries, to * 4, this.entriesU32, to, FIELD_ENTRY.WORDS);
    }
    this.atlas.takeChanges();
    if (anyChanged) {
      for (let row = 0; row < table.capacity; row++) {
        const source = table.u32[row * INSTANCE.WORDS + INSTANCE.SOURCE]!;
        if (source >>> INSTANCE_SOURCE.KIND_SHIFT !== INSTANCE_SOURCE.MESH) continue;
        const mesh = source & INSTANCE_SOURCE.INDEX_MASK;
        if (mesh < meshes && this.meshResidencyChanged[mesh]) this.markRowDirty(table, row);
      }
      this.meshResidencyChanged.fill(0);
    }
    this.cpuCounts.instances = live;
    this.cpuCounts.instancesWithoutField = without;
    this.cpuCounts.atlasBytes = this.atlas.bytes;
    this.cpuCounts.meshesAtMip = this.atlas.meshesAtMip;
    this.cpuCounts.meshesDropped = this.atlas.meshesDropped;
  }

  private counts = new Uint32Array(0);
  private countScratch(n: number): Uint32Array {
    if (this.counts.length < n) this.counts = new Uint32Array(n);
    this.counts.fill(0);
    return this.counts;
  }

  /** The atlas' uploads, into their pages (a page is made when first used). */
  private uploadAtlas(): void {
    const a = this.atlas;
    for (let i = 0; i < a.uploadCount; i++) {
      const slot = a.uploads[i * 2]!, level = a.uploads[i * 2 + 1]!;
      const field = a.field(slot);
      if (!field) continue;
      const row = slot * FIELD_ENTRY.WORDS;
      const level0 = level === UPLOAD_LEVEL0;
      const page = a.entriesU32[row + (level0 ? FIELD_ENTRY.PAGE : FIELD_ENTRY.MIP_PAGE)]!;
      if (page >= MAX_ATLAS_PAGES) continue;
      const texel = row + (level0 ? FIELD_ENTRY.TEXEL : FIELD_ENTRY.MIP_TEXEL);
      const dims = level0 ? field.dims : field.mipDims;
      this.device.queue.writeTexture(
        { texture: this.page(page), origin: { x: a.entriesU32[texel]!, y: a.entriesU32[texel + 1]!, z: a.entriesU32[texel + 2]! } },
        level0 ? field.voxels : field.mip,
        { offset: 0, bytesPerRow: dims[0], rowsPerImage: dims[1] },
        { width: dims[0], height: dims[1], depthOrArrayLayers: dims[2] },
      );
    }
  }

  private page(p: number): unknown {
    if (!this.pages[p]) {
      const texture = this.device.createTexture({ label: `distanceField.atlas${p}`, size: [ATLAS_PAGE_SIZE, ATLAS_PAGE_SIZE, ATLAS_PAGE_SIZE], dimension: "3d", format: "r8unorm", usage: TEXTURE.TEXTURE_BINDING | TEXTURE.COPY_DST });
      this.pages[p] = texture;
      this.pageViews[p] = (texture as { createView(d: unknown): unknown }).createView({ dimension: "3d" });
      this.groupsStale = true;
      this.merge.version++;
    }
    return this.pages[p];
  }

  /** The uniform block: each clipmap's record, then the globals. */
  private writeUniforms(): void {
    for (let k = 0; k < FIELD_CLIPMAPS; k++) writeClipmapRecord(this.uniformF32, this.uniformI32, k * CLIPMAP.WORDS, this.schedule.clipmaps[k]!, this.schedule.voxels[k]!, this.fieldSize);
    const g = FIELD_UNIFORMS.GLOBALS;
    this.uniformU32[g + FIELD_GLOBALS.CLIPMAP_COUNT] = FIELD_CLIPMAPS;
    this.uniformU32[g + FIELD_GLOBALS.STEPS] = this.steps;
    // §3's lever (only the coarse mip past this distance) stays off: quality first, the step cap bounds the cost.
    this.uniformF32[g + FIELD_GLOBALS.COARSE_DISTANCE] = 1e30;
    this.uniformU32[g + FIELD_GLOBALS.FRAME] = this.frameNumber;
    this.uniformU32[g + FIELD_GLOBALS.COUNT_RAYS] = this.countRays ? 1 : 0;
    this.device.queue.writeBuffer(this.uniforms, 0, this.uniformU32, 0, FIELD_UNIFORMS.WORDS);
  }

  /** The frame's bricks and pairs written, then one dispatch a clipmap with work. */
  private dispatch(encoder: GpuEncoder): void {
    const s = this.schedule, q = this.device.queue;
    if (s.brickCount > this.brickCapacity) {
      this.brickCapacity = Math.max(s.brickCount, this.brickCapacity * 2);
      this.replace("bricks", this.brickCapacity * BRICK.WORDS * 4);
    }
    if (s.pairCount > this.pairCapacity) {
      this.pairCapacity = Math.max(s.pairCount, this.pairCapacity * 2);
      this.replace("pairs", this.pairCapacity * 4);
    }
    q.writeBuffer(this.buffers.bricks, 0, s.bricks, 0, s.brickCount * BRICK.WORDS);
    if (s.pairCount > 0) q.writeBuffer(this.buffers.pairs, 0, s.pairs, 0, s.pairCount);
    let pending = s.stats.bricksPending;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const at = (k * MERGE_PARAMS_BYTES) / 4, origin = s.clipmaps[k]!.origin;
      for (let a = 0; a < 3; a++) this.paramsI32[at + MERGE_PARAMS.ORIGIN_BRICK + a] = origin[a]! / 8;
      this.paramsU32[at + MERGE_PARAMS.CLIPMAP] = k;
      this.paramsF32[at + MERGE_PARAMS.VOXEL] = s.voxels[k]!;
      this.paramsU32[at + MERGE_PARAMS.BRICKS_PER_AXIS] = this.bricksPerAxis;
      this.paramsU32[at + MERGE_PARAMS.FIRST_BRICK] = s.clipmapFirst[k]!;
      this.paramsU32[at + MERGE_PARAMS.PENDING] = s.clipmapBricks[k]! > 0 ? pending : 0;
      this.paramsU32[at + MERGE_PARAMS.COUNT] = s.clipmapBricks[k]!;
      if (s.clipmapBricks[k]! > 0) pending = 0;
    }
    q.writeBuffer(this.params, 0, this.paramsU32, 0, this.paramsU32.length);
    if (this.groupsStale) this.makeGroups();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const n = s.clipmapBricks[k]!;
      if (n === 0) continue;
      pass.setBindGroup(0, this.groups[k], this.offsets[k]);
      pass.dispatchWorkgroups(Math.min(n, MERGE_DISPATCH_X), Math.ceil(n / MERGE_DISPATCH_X));
    }
    pass.end();
    const m = this.merge;
    m.frame = this.frameNumber;
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      for (let a = 0; a < 3; a++) m.origins[k * 3 + a] = s.clipmaps[k]!.origin[a]!;
      m.voxels[k] = s.voxels[k]!;
    }
  }

  /** Each clipmap's dynamic offset, made once. */
  private readonly offsets = Array.from({ length: FIELD_CLIPMAPS }, (_, k) => [k * MERGE_PARAMS_BYTES]);

  private makeGroups(): void {
    this.groupsStale = false;
    this.groups = [];
    for (let k = 0; k < FIELD_CLIPMAPS; k++) {
      const entries: { binding: number; resource: unknown }[] = [{ binding: MERGE_BINDINGS.PARAMS, resource: { buffer: this.params, size: MERGE_PARAMS.WORDS * 4 } }];
      MERGE_BUFFERS.forEach((name, i) => entries.push({ binding: 1 + i, resource: { buffer: this.buffers[name] } }));
      entries.push({ binding: MERGE_BINDINGS.SAMPLER, resource: this.sampler });
      for (let p = 0; p < MAX_ATLAS_PAGES; p++) entries.push({ binding: MERGE_BINDINGS.ATLAS + p, resource: this.pageViews[p] });
      for (let m = 0; m < FIELD_MIPS; m++) entries.push({ binding: MERGE_BINDINGS.OUT + m, resource: this.storageViews[k]![m] });
      this.groups.push(this.device.createBindGroup({ label: `distanceField.merge${k}`, layout: this.layout, entries }));
    }
  }

  /** A buffer of the kernel replaced by a larger one (its content isn't kept: every user writes it whole). */
  private replace(name: MergeBuffer, bytes: number): void {
    this.buffers[name].destroy();
    this.buffers[name] = this.device.createBuffer({ label: `distanceField.${name}`, size: bytes, usage: BUFFER.STORAGE | BUFFER.COPY_DST });
    this.groupsStale = true;
    this.syncMerge();
  }

  /** `merge`'s buffers as they are now, its version bumped. */
  private syncMerge(): void {
    const m = this.merge, b = this.buffers;
    m.bricks = b.bricks;
    m.pairs = b.pairs;
    m.instances = b.instances;
    m.entries = b.entries;
    m.heightmaps = b.heightmaps;
    m.heights = b.heights;
    m.version++;
  }
}

/** The global distance field on `device` with `options` (from the tier's GI rules). */
export function createDistanceField(device: FieldDevice, options: DistanceFieldOptions): DistanceField {
  return new GpuDistanceField(device, options);
}
