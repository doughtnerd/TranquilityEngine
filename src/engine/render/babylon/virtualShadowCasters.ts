/**
 * The caster feed of the virtual shadow maps on the Babylon backend (ADR 0782 §4, wave-2 task T13): each frame, the
 * frame's shadow casters (the meshes the cascades would draw, `meshes.ts`'s caster list) into the core's caster table
 * (`VirtualShadows.setCaster`) and their bins into the core and the raster (`addBin`, `VsmRaster.setBin`).
 *
 * - **Geometry is Babylon's own.** A bin draws a submesh's index range straight from the geometry's index and position
 *   `GPUBuffer`s (their usage has `STORAGE` and `INDEX`/`VERTEX`; `spikes/vsm-buffers/`, 0 wrong texels on SwiftShader),
 *   at the vertex buffer's stride and byte offset. No copy.
 * - **Bins:** one per (geometry, submesh range, pool) for opaque and skinned casters, and per (geometry, submesh range,
 *   material, pool) for cutout ones. The pool is the caster's: a mover's bin draws into the composite pool, a still
 *   caster's into the static pool, so a caster that starts or stops moving changes bin. Bins are counted and freed when
 *   their last caster goes.
 * - **Casters:** one per (mesh or instance, submesh). A mesh with thin instances has one per thin instance and submesh:
 *   world = mesh world × instance (`_thinInstanceDataStorage.matrixData`), box = the local box through it.
 * - **Movers** (0741's rule, `lights/casterMotion.ts`, shared with `cascadeCache.ts`'s `CasterWatch`): a skinned mesh
 *   (its positions are the skin kernel's output, `SKIN_STRIDE` bytes a vertex: ADR 0370), a mesh with morph targets or a
 *   Babylon skeleton, a material whose vertices move with time (`shadowMoves`), a fading LOD (`fadesIn`), and one that
 *   moved (world matrix or thin instances) within its settle frames (doubled each time it moves again after settling).
 * - **Cutout:** a material that alpha-tests draws its albedo's (or opacity texture's) alpha against its cutoff; until
 *   the texture is on the GPU the caster is hidden.
 * - **Change detection:** a caster's row is set only when something it holds changed (world, thin instances, mover,
 *   bin, hidden), so a still scene sets nothing. A steady frame allocates nothing: entries, rows and boxes are made when
 *   a mesh first appears, and the frame walks arrays by index.
 *
 * Also the world bounds of every caster seen (grow only), for the sun's depth range (ADR 0782 §1 "Depth range").
 *
 * Relies on Babylon internals: `engine._device`, a vertex buffer's `effectiveByteStride`/`effectiveByteOffset` and
 * `getBuffer().underlyingResource`, `_thinInstanceDataStorage`, a texture's `_hardwareTexture.view`. Re-check on each
 * Babylon upgrade. Not public API (ADR 0010).
 */
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { casterMotion, stepCasterMotion, type CasterMotion } from "../lights/casterMotion";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import { SKIN_STRIDE } from "../skinning/skinKernel";
import type { VirtualShadows, VsmBinId, VsmCasterId, VsmCasterState } from "../vsm/index";
import type { VsmAlphaSource, VsmRaster, VsmRasterBin, VsmVertexFormat } from "../vsm/raster";
import { thinInstancesVersion } from "./localShadows";
import { fadesIn } from "./lodFade";
import { shadowMoves } from "./movingShadows";
import { drawTakesPart, queueOfDraw } from "./queues";

/** A caster's row, kept and changed in place. */
interface Row {
  world: Float32Array;
  boxMin: Float32Array;
  boxMax: Float32Array;
  bin: VsmBinId;
  casts: boolean;
  cutout: boolean;
  mover: boolean;
  mirrored: boolean;
  hidden: boolean;
  geometry: number;
  material: number;
  version: number;
}

/** A bin and how many casters draw with it. */
interface Bin {
  readonly key: string;
  readonly id: VsmBinId;
  users: number;
}

/** One submesh's part of a mesh entry: its two bins (static, composite) and its alpha source. */
interface Part {
  readonly subMesh: SubMesh;
  readonly material: Material | null;
  /** The bins of its still and moving casters (null until first needed, or when the bin table is full). */
  bins: [Bin | null, Bin | null];
  readonly cutout: boolean;
  /** Its alpha source once the texture is on the GPU. */
  alpha: VsmAlphaSource | null;
  readonly alphaTexture: BaseTexture | null;
}

/** A mesh the feed follows. */
interface Entry {
  readonly mesh: AbstractMesh;
  /** What its casters were made from: a change makes them again. */
  geometry: unknown;
  materials: unknown;
  parts: Part[];
  /** Its source's submesh count when built. */
  subMeshes: number;
  /** Casters: `instances × parts`, instance-major. */
  casters: VsmCasterId[];
  rows: Row[];
  instances: number;
  flag: number;
  thin: number;
  /** 0741's mover rule (`casterMotion.ts`). */
  readonly motion: CasterMotion;
  mover: boolean;
  at: number;
  /** Where it was in the live list. */
  index: number;
}

/** Babylon internals read here. */
interface BabylonInternals {
  _thinInstanceDataStorage?: { instancesCount: number; matrixData: Float32Array | null };
  morphTargetManager?: unknown;
  skeleton?: unknown;
  sourceMesh?: AbstractMesh;
  geometry?: { uniqueId: number; getIndexBuffer(): { underlyingResource?: GpuBuffer; is32Bits?: boolean } | null } | null;
}

/** What the feed uses of the core. */
export type VsmFeedShadows = Pick<VirtualShadows, "addCaster" | "setCaster" | "removeCaster" | "addBin" | "removeBin">;

const VERTEX_FORMATS: Record<number, VsmVertexFormat | undefined> = { 2: "float32x2", 3: "float32x3", 4: "float32x4" };

/** The Babylon side of one scene's caster feed (see the head of this file). */
export class VsmCasterFeed {
  private readonly entries = new Map<AbstractMesh, Entry>();
  private readonly live: Entry[] = [];
  private readonly bins = new Map<string, Bin>();
  private frame = 0;
  private readonly sampler: unknown;
  /** The world box of every caster seen: min x, y, z, max x, y, z (grow only). */
  readonly bounds = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  /** Bumped when `bounds` grows. */
  boundsVersion = 0;

  constructor(
    private readonly shadows: VsmFeedShadows,
    private readonly raster: Pick<VsmRaster, "setBin">,
    device: { createSampler?(d: object): unknown },
  ) {
    this.sampler = device.createSampler?.({ label: "vsm alpha", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat" }) ?? null;
  }

  /** How many bins are in use. */
  get binCount(): number {
    return this.bins.size;
  }

  /** This frame's casters (`meshes`, the cascades' caster list). */
  update(meshes: readonly AbstractMesh[]): void {
    const frame = ++this.frame;
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      if (!mesh || !mesh.isEnabled() || !mesh.isVisible) continue;
      let e = this.entries.get(mesh);
      if (!e) {
        e = { mesh, geometry: null, materials: null, parts: [], subMeshes: -1, casters: [], rows: [], instances: 0, flag: -1, thin: -1, motion: casterMotion(frame), mover: false, at: frame, index: this.live.length };
        this.entries.set(mesh, e);
        this.live.push(e);
      }
      e.at = frame;
      this.follow(e, frame);
    }
    // Meshes gone this frame: their casters and bins go.
    for (let i = this.live.length - 1; i >= 0; i--) {
      const e = this.live[i]!;
      if (e.at === frame) continue;
      this.release(e);
      this.entries.delete(e.mesh);
      const last = this.live.pop()!;
      if (last !== e) {
        this.live[i] = last;
        last.index = i;
      }
    }
  }

  /** Every caster and bin removed. */
  dispose(): void {
    for (const e of this.live) this.release(e);
    this.live.length = 0;
    this.entries.clear();
  }

  private follow(e: Entry, frame: number): void {
    const mesh = e.mesh as AbstractMesh & BabylonInternals;
    mesh.computeWorldMatrix();
    const source = (mesh.sourceMesh ?? mesh) as AbstractMesh & BabylonInternals;
    const geometry = source.geometry ?? null;
    const materials = mesh.material;
    const thinStore = mesh._thinInstanceDataStorage;
    const instances = thinStore && thinStore.instancesCount > 0 && thinStore.matrixData ? thinStore.instancesCount : 1;
    // Made again when what its casters come from changed (geometry, materials, submeshes, thin instance count).
    if (e.geometry !== geometry || e.materials !== materials || e.instances !== instances || e.subMeshes !== (source.subMeshes?.length ?? 0)) {
      this.release(e);
      e.geometry = geometry;
      e.materials = materials;
      e.instances = instances;
      e.subMeshes = source.subMeshes?.length ?? 0;
      this.build(e, source);
      e.flag = -1;
    }
    const flag = mesh.getWorldMatrix().updateFlag, thin = thinInstancesVersion(mesh);
    const moved = e.flag !== flag || e.thin !== thin;
    // A first sight, or casters made again, isn't a move.
    const known = e.flag !== -1;
    if (moved) {
      e.flag = flag;
      e.thin = thin;
    }
    let always = !!mesh.skeleton || !!mesh.morphTargetManager || fadesIn(source) || shadowMoves(materials);
    for (let p = 0; p < e.parts.length; p++) if (this.skinned(e.parts[p]!) || shadowMoves(e.parts[p]!.material)) always = true;
    const mover = !stepCasterMotion(e.motion, frame, moved && known, always);
    const turned = e.mover !== mover;
    e.mover = mover;
    if (!moved && !turned && !this.pending(e)) return;
    this.write(e, moved);
  }

  /** Whether a cutout part's texture arrived since (its casters are hidden until it does). */
  private pending(e: Entry): boolean {
    for (let p = 0; p < e.parts.length; p++) {
      const part = e.parts[p]!;
      if (part.cutout && !part.alpha && this.alphaOf(part)) return true;
    }
    return false;
  }

  /** The parts and caster ids of `e` (its rows' boxes and worlds are written by `write`). */
  private build(e: Entry, source: AbstractMesh): void {
    e.parts = [];
    const subMeshes = source.subMeshes ?? [];
    for (let s = 0; s < subMeshes.length; s++) {
      const subMesh = subMeshes[s]!;
      const material = subMesh.getMaterial() ?? null;
      if (material && !drawTakesPart(e.mesh, material, "castShadows")) continue;
      const cutout = !!material && queueOfDraw(e.mesh, material) === "cutout"; // ADR 0779 §1: the queue decides, as `clusterShadows.ts`
      e.parts.push({ subMesh, material, bins: [null, null], cutout, alpha: null, alphaTexture: cutout ? alphaTextureOf(material) : null });
    }
    const count = e.instances * e.parts.length;
    e.casters = [];
    e.rows = [];
    for (let c = 0; c < count; c++) {
      const id = this.shadows.addCaster();
      if (id === null) break;
      e.casters.push(id);
      e.rows.push({ world: new Float32Array(16), boxMin: new Float32Array(3), boxMax: new Float32Array(3), bin: -1, casts: true, cutout: false, mover: false, mirrored: false, hidden: false, geometry: 0, material: 0, version: 0 });
    }
  }

  /** Writes `e`'s rows: worlds and boxes when it `moved`, bins and flags always. */
  private write(e: Entry, moved: boolean): void {
    const mesh = e.mesh as AbstractMesh & BabylonInternals;
    const world = mesh.getWorldMatrix().m;
    const local = ((mesh.sourceMesh ?? mesh) as AbstractMesh).getBoundingInfo().boundingBox;
    const thin = e.instances > 1 || (mesh._thinInstanceDataStorage?.instancesCount ?? 0) > 0 ? mesh._thinInstanceDataStorage!.matrixData : null;
    const pool = e.mover ? 1 : 0;
    const geometryId = (e.geometry as { uniqueId?: number } | null)?.uniqueId ?? 0;
    for (let c = 0; c < e.casters.length; c++) {
      const instance = (c / e.parts.length) | 0;
      const part = e.parts[c % e.parts.length]!;
      const row = e.rows[c]!;
      if (moved) {
        if (thin) multiply(world, thin, instance * 16, row.world);
        else row.world.set(world);
        transformBox(row.world, local.minimum, local.maximum, row.boxMin, row.boxMax);
        row.mirrored = determinant3(row.world) < 0;
        this.grow(row.boxMin, row.boxMax);
      }
      const bin = this.binOf(e, part, pool);
      row.bin = bin ? bin.id : -1;
      row.cutout = part.cutout;
      row.mover = e.mover;
      row.hidden = !bin || (part.cutout && !part.alpha);
      row.geometry = geometryId;
      row.material = part.material?.uniqueId ?? 0;
      row.version = part.alpha ? alphaVersion(part.alpha) : 0;
      this.shadows.setCaster(e.casters[c]!, row as VsmCasterState);
    }
  }

  /** `part`'s bin for `pool` (0 static, 1 composite), made the first time. */
  private binOf(e: Entry, part: Part, pool: 0 | 1): Bin | null {
    const had = part.bins[pool];
    if (had) return had;
    if (part.cutout && !part.alpha && !this.alphaOf(part)) return null;
    const draw = this.rasterBin(e, part, pool);
    if (!draw) return null;
    const sub = part.subMesh;
    const key = `${(e.geometry as { uniqueId?: number } | null)?.uniqueId ?? 0}|${sub.indexStart}|${sub.indexCount}|${pool}|${part.cutout ? (part.material?.uniqueId ?? 0) : ""}|${draw.position.stride}|${draw.position.offset}`;
    let bin = this.bins.get(key);
    if (!bin) {
      const id = this.shadows.addBin({ indexCount: sub.indexCount, firstIndex: sub.indexStart, baseVertex: 0 });
      if (id === null) return null;
      this.raster.setBin(id, draw);
      bin = { key, id, users: 0 };
      this.bins.set(key, bin);
    }
    bin.users += e.instances;
    part.bins[pool] = bin;
    return bin;
  }

  /** The raster's description of `part`'s draws into `pool`, or null when its buffers aren't on the GPU. */
  private rasterBin(e: Entry, part: Part, pool: 0 | 1): VsmRasterBin | null {
    const mesh = (e.mesh as AbstractMesh & BabylonInternals).sourceMesh ?? e.mesh;
    const position = stream(mesh.getVertexBuffer(VertexBuffer.PositionKind));
    const geometry = e.geometry as BabylonInternals["geometry"];
    const index = geometry?.getIndexBuffer();
    if (!position || !index?.underlyingResource) return null;
    const uv = part.cutout ? stream(mesh.getVertexBuffer(VertexBuffer.UVKind)) : null;
    const cutout = part.cutout && !!uv && !!part.alpha;
    return {
      pool: pool === 1 ? "composite" : "static",
      kind: cutout ? "cutout" : position.stride === SKIN_STRIDE ? "skinned" : "opaque",
      position,
      index: { buffer: index.underlyingResource, format: index.is32Bits ? "uint32" : "uint16" },
      ...(cutout ? { uv: uv!, alpha: part.alpha! } : {}),
    };
  }

  /** Whether `part` draws the skin kernel's output (ADR 0370: `SKIN_STRIDE` bytes a vertex). */
  private skinned(part: Part): boolean {
    const mesh = part.subMesh.getMesh();
    const vb = mesh.getVertexBuffer(VertexBuffer.PositionKind);
    return !!vb && byteStride(vb) === SKIN_STRIDE;
  }

  /** `part`'s alpha source, once its texture is on the GPU. */
  private alphaOf(part: Part): VsmAlphaSource | null {
    if (part.alpha) return part.alpha;
    const texture = part.alphaTexture;
    const internal = texture?.getInternalTexture();
    const view = (internal?._hardwareTexture as { view?: unknown } | null | undefined)?.view;
    if (!texture || !internal?.isReady || !view || !this.sampler) return null;
    const m = part.material as { alphaCutOff?: number; opacityTexture?: unknown } & { getAlphaFromRGB?: boolean };
    const fromRgb = texture === m.opacityTexture && !!(texture as { getAlphaFromRGB?: boolean }).getAlphaFromRGB;
    const t = texture as { uScale?: number; vScale?: number; uOffset?: number; vOffset?: number };
    part.alpha = { view, sampler: this.sampler, channel: fromRgb ? 0 : 3, cutoff: m.alphaCutOff ?? 0.4, transform: [t.uScale ?? 1, t.vScale ?? 1, t.uOffset ?? 0, t.vOffset ?? 0] };
    return part.alpha;
  }

  /** Removes `e`'s casters and its parts' uses of their bins. */
  private release(e: Entry): void {
    for (const id of e.casters) this.shadows.removeCaster(id);
    e.casters = [];
    e.rows = [];
    for (const part of e.parts) {
      for (let pool = 0; pool < 2; pool++) {
        const bin = part.bins[pool];
        if (!bin) continue;
        bin.users -= e.instances;
        if (bin.users <= 0) {
          this.shadows.removeBin(bin.id);
          this.raster.setBin(bin.id, null);
          this.bins.delete(bin.key);
        }
      }
      part.bins = [null, null];
    }
    e.parts = [];
  }

  private grow(lo: Float32Array, hi: Float32Array): void {
    const b = this.bounds;
    let grew = false;
    for (let k = 0; k < 3; k++) {
      if (lo[k]! < b[k]!) ((b[k] = lo[k]!), (grew = true));
      if (hi[k]! > b[3 + k]!) ((b[3 + k] = hi[k]!), (grew = true));
    }
    if (grew) this.boundsVersion++;
  }
}

/** A vertex buffer as the raster reads it, or null when it isn't one it can (not float, or not on the GPU). */
function stream(vb: VertexBuffer | null | undefined): VsmRasterBin["position"] | null {
  if (!vb) return null;
  const buffer = (vb.effectiveBuffer ?? vb.getBuffer())?.underlyingResource as GpuBuffer | undefined;
  const format = vb.type === VertexBuffer.FLOAT && !vb.normalized ? VERTEX_FORMATS[vb.getSize()] : undefined;
  const offset = byteOffset(vb);
  if (!buffer || !format || offset % 4 !== 0) return null;
  return { buffer, stride: byteStride(vb), offset, format };
}

// The buffer WebGPU binds may be an aligned copy (Babylon's `buffer.align`, registered with the WebGPU engine): its
// stride and offset then; the buffer's own elsewhere.
const byteStride = (vb: VertexBuffer): number => vb.effectiveByteStride ?? vb.byteStride;
const byteOffset = (vb: VertexBuffer): number => vb.effectiveByteOffset ?? vb.byteOffset;

/** The texture a material's alpha test reads: its opacity texture, else its albedo (diffuse, base colour). */
function alphaTextureOf(material: Material): BaseTexture | null {
  const m = material as { opacityTexture?: BaseTexture | null; albedoTexture?: BaseTexture | null; diffuseTexture?: BaseTexture | null; baseTexture?: BaseTexture | null };
  return m.opacityTexture ?? m.albedoTexture ?? m.diffuseTexture ?? m.baseTexture ?? null;
}

/** A small number that changes with what an alpha test reads (`VsmCasterState.version`). */
function alphaVersion(a: VsmAlphaSource): number {
  return ((a.cutoff * 1024) | 0) ^ (a.channel << 12) ^ (((a.transform[0]! * 64) | 0) << 14) ^ (((a.transform[1]! * 64) | 0) << 20);
}

/** out = a × b (Babylon's row-vector order: b's instance matrix at `offset`, then a's world). Column-major 4 × 4. */
function multiply(a: ArrayLike<number>, b: ArrayLike<number>, offset: number, out: Float32Array): void {
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += b[offset + r * 4 + k]! * a[k * 4 + c]!;
      out[r * 4 + c] = s;
    }
  }
}

/** The world box of local box `lo`…`hi` through `m` (column-major), without corners: centre and absolute extents. */
function transformBox(m: Float32Array, lo: { x: number; y: number; z: number }, hi: { x: number; y: number; z: number }, outMin: Float32Array, outMax: Float32Array): void {
  const cx = (lo.x + hi.x) / 2, cy = (lo.y + hi.y) / 2, cz = (lo.z + hi.z) / 2;
  const ex = (hi.x - lo.x) / 2, ey = (hi.y - lo.y) / 2, ez = (hi.z - lo.z) / 2;
  for (let k = 0; k < 3; k++) {
    const centre = m[k]! * cx + m[4 + k]! * cy + m[8 + k]! * cz + m[12 + k]!;
    const extent = Math.abs(m[k]!) * ex + Math.abs(m[4 + k]!) * ey + Math.abs(m[8 + k]!) * ez;
    outMin[k] = centre - extent;
    outMax[k] = centre + extent;
  }
}

function determinant3(m: Float32Array): number {
  return m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
}
