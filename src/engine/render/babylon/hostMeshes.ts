/**
 * @internal The render interface's meshes on the Babylon backend (ADR 0827 §2.2, stage (a)): `MeshHost` over Babylon
 * geometries, each named by a `MeshId` from a table this module owns (`hostHandles.ts`). A drawable of the mesh
 * (`hostDrawables.ts`) draws the geometry with its own submeshes and materials.
 *
 * A mesh's vertex bytes are interleaved in one of the core's vertex layouts (`MESH_VERTEX_LAYOUT_*`: position, then the
 * normal and one UV set where the layout has them) and copied once into one Babylon buffer, which each attribute reads at
 * its offset; its indices are copied once too. `update` rewrites a byte range in the copy and on the GPU (a ribbon, a
 * terrain patch). The copies stay on the CPU, which Babylon's picking reads (`residency` is the core's to honour).
 * Coarser LOD levels are kept with the mesh for the core; Babylon draws the mesh itself.
 */
import { Buffer, VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Geometry } from "@babylonjs/core/Meshes/geometry.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { MESH_VERTEX_LAYOUT_POSITION, MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, MESH_VERTEX_LAYOUT_POSITION_UV } from "../core/abi.generated";
import type { MeshId } from "../feature/ids";
import type { ByteRange, MeshDesc, MeshHost, SubmeshDesc } from "../feature/services";
import { HandleTable } from "./hostHandles";

/** A vertex layout's attributes: Babylon's kind and its float count, in order. */
const LAYOUTS: Record<number, readonly (readonly [string, number])[]> = {
  [MESH_VERTEX_LAYOUT_POSITION]: [[VertexBuffer.PositionKind, 3]],
  [MESH_VERTEX_LAYOUT_POSITION_UV]: [
    [VertexBuffer.PositionKind, 3],
    [VertexBuffer.UVKind, 2],
  ],
  [MESH_VERTEX_LAYOUT_POSITION_NORMAL]: [
    [VertexBuffer.PositionKind, 3],
    [VertexBuffer.NormalKind, 3],
  ],
  [MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV]: [
    [VertexBuffer.PositionKind, 3],
    [VertexBuffer.NormalKind, 3],
    [VertexBuffer.UVKind, 2],
  ],
};

/** A mesh as its drawables read it. */
export interface MeshAsset {
  readonly geometry: Geometry;
  readonly vertexCount: number;
  readonly submeshes: readonly SubmeshDesc[];
  /** Local bounds. */
  readonly min: Vector3;
  readonly max: Vector3;
  readonly lodLevels: readonly MeshId[];
}

interface MeshEntry extends MeshAsset {
  readonly buffer: Buffer;
  readonly vertices: Float32Array;
  /** The vertex and index copies, as bytes (what `update` writes). */
  readonly vertexBytes: Uint8Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly indexBytes: Uint8Array;
}

/** Rows the table holds (the core's mesh table reserves as many). */
const CAPACITY = 1 << 16;

/** See the file's header. */
export class BabylonMeshAssets implements MeshHost {
  private readonly table = new HandleTable<MeshEntry>(CAPACITY);
  private made = 0;

  constructor(private readonly scene: Scene) {}

  /** Stale ids refused so far. */
  get stale(): number {
    return this.table.stale;
  }

  create(desc: MeshDesc): MeshId {
    const layout = LAYOUTS[desc.vertexLayout];
    if (!layout) throw new Error(`[myco] meshes.create: vertex layout ${desc.vertexLayout} isn't one of the core's (${Object.keys(LAYOUTS).join(", ")})`);
    const stride = layout.reduce((n, [, size]) => n + size, 0);
    const vertices = new Float32Array(desc.vertexCount * stride);
    const vertexBytes = new Uint8Array(vertices.buffer);
    vertexBytes.set(bytesOf(desc.vertices).subarray(0, vertexBytes.length));
    const indices = desc.indices instanceof Uint32Array ? new Uint32Array(desc.indices) : new Uint16Array(desc.indices);
    const engine = this.scene.getEngine();
    const geometry = new Geometry(desc.label ?? `myco.mesh${++this.made}`, this.scene, undefined, true);
    const buffer = new Buffer(engine, vertices, true, stride);
    let offset = 0;
    for (const [kind, size] of layout) {
      geometry.setVerticesBuffer(buffer.createVertexBuffer(kind, offset, size), desc.vertexCount);
      offset += size;
    }
    geometry.setIndices(indices, desc.vertexCount, true);
    const b = desc.bounds;
    const entry: MeshEntry = {
      geometry,
      vertexCount: desc.vertexCount,
      submeshes: desc.submeshes.length ? desc.submeshes.map((s) => ({ ...s })) : [{ firstIndex: 0, indexCount: indices.length, materialSlot: 0 }],
      min: new Vector3(b[0], b[1], b[2]),
      max: new Vector3(b[3], b[4], b[5]),
      lodLevels: desc.lodLevels ? desc.lodLevels.slice(0, 8) : [],
      buffer,
      vertices,
      vertexBytes,
      indices,
      indexBytes: new Uint8Array(indices.buffer),
    };
    const id = this.table.alloc(entry);
    if (id === 0) {
      geometry.dispose();
      buffer.dispose();
      throw new Error(`[myco] meshes.create: more than ${CAPACITY} meshes at once`);
    }
    return id as MeshId;
  }

  update(m: MeshId, range: ByteRange, data: ArrayBufferView): void {
    const e = this.table.get(m);
    if (!e) return;
    const into = range.buffer === "vertex" ? e.vertexBytes : e.indexBytes;
    const length = Math.min(range.length, data.byteLength, into.length - range.offset);
    if (!(length > 0) || range.offset < 0) return;
    into.set(bytesOf(data).subarray(0, length), range.offset);
    if (range.buffer === "vertex") {
      // The whole copy: Babylon keeps the array it was last given whole as the buffer's CPU data (what picking reads), and
      // forgets it after a partial write. A ribbon or a patch is small; the core writes the range alone.
      e.buffer.updateDirectly(e.vertices, 0);
    } else {
      const size = e.indices.BYTES_PER_ELEMENT;
      const first = Math.floor(range.offset / size), last = Math.ceil((range.offset + length) / size);
      e.geometry.updateIndices(e.indices.subarray(first, last), first, true);
    }
  }

  free(m: MeshId): void {
    const e = this.table.free(m);
    if (!e) return;
    e.geometry.dispose();
    e.buffer.dispose();
  }

  /** The mesh `m` names, or undefined when stale. */
  get(m: MeshId): MeshAsset | undefined {
    return this.table.get(m);
  }

  dispose(): void {
    this.table.forEach((_e, id) => this.free(id as MeshId));
  }
}

/** A view's bytes (itself when already bytes). */
function bytesOf(data: ArrayBufferView): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
