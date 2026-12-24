/**
 * The geometry the render core draws the sun's cascades with (ADR 0827, the proof's task P7b; ruling R48): for each
 * mesh row of a model mesh, its vertices interleaved as the core reads them and its indices, handed over with
 * `mesh_alloc` and `mesh_commit` (`api-and-models.md` section 5.3).
 *
 * **A vertex** is position, normal, then UV when the mesh has one: the mesh row's `vertex_layout`, which
 * {@link casterLayout} gives to both the row (`coreMeshRows.ts`) and the bytes, so the two always agree (the core's
 * cascade pass draws a mesh only in the layout its row names). Babylon draws a model mesh without normals with the
 * normals `VertexData.ComputeNormals` makes (`modelVertices.ts`), and its shadow pass moves each vertex along that
 * normal (the normal bias), so the core is given the same. The UV set goes with every mesh that has one: a mesh row is
 * written before what draws it is known, and a cutout material tests its alpha texture there.
 *
 * **An index** is 32 bits (`MESH_INDEX_FORMAT_U32`, as the row says), in the model's own winding.
 *
 * **When.** A mesh row's bytes go to the core once, after its row is made; again for a row whose handle changed (the
 * row was freed and given out again), and again, every mesh, after the core is given another device (it keeps
 * nothing of the device before). The core keeps no copy, and gives its room back at the commit.
 *
 * Loaded with the core (`coreCascades.ts`): never in the product while `Graphics.renderCore.cascades` is off.
 */
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV } from "../core/abi";
import type { MeshData } from "../../scene/models";

/** The mesh row's `vertex_layout` for `data`: position and normal, and the UV set when it has one. */
export function casterLayout(data: Pick<MeshData, "uvs">): number {
  return data.uvs ? MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV : MESH_VERTEX_LAYOUT_POSITION_NORMAL;
}

/** Floats a vertex of `data` takes. */
function stride(data: Pick<MeshData, "uvs">): number {
  return data.uvs ? 8 : 6;
}

/** The bytes of `data`'s vertices and of its indices, as `mesh_alloc` takes them. */
export function casterBytes(data: Pick<MeshData, "positions" | "uvs" | "indices">): { vertex: number; index: number } {
  return { vertex: (data.positions.length / 3) * stride(data) * 4, index: data.indices.length * 4 };
}

/** Normals made for meshes without them, by position array, as Babylon makes them (shared by a mesh's levels). */
const made = new WeakMap<object, Float32Array>();

function normalsOf(data: Pick<MeshData, "positions" | "normals" | "indices">): ArrayLike<number> {
  if (data.normals) return data.normals;
  let normals = made.get(data.positions);
  if (!normals) {
    const out: number[] = [];
    VertexData.ComputeNormals(data.positions, data.indices, out);
    made.set(data.positions, (normals = Float32Array.from(out)));
  }
  return normals;
}

/** `data`'s vertices into `out`, interleaved in {@link casterLayout}'s order. */
export function fillCasterVertices(data: Pick<MeshData, "positions" | "normals" | "uvs" | "indices">, out: Float32Array): void {
  const p = data.positions, n = normalsOf(data), uv = data.uvs;
  const count = p.length / 3, step = stride(data);
  for (let v = 0, o = 0; v < count; v++, o += step) {
    out[o] = p[v * 3]!;
    out[o + 1] = p[v * 3 + 1]!;
    out[o + 2] = p[v * 3 + 2]!;
    out[o + 3] = n[v * 3]!;
    out[o + 4] = n[v * 3 + 1]!;
    out[o + 5] = n[v * 3 + 2]!;
    if (uv) {
      out[o + 6] = uv[v * 2]!;
      out[o + 7] = uv[v * 2 + 1]!;
    }
  }
}

/** What the geometry is handed to: the core's two calls and its memory (`CoreHost`). */
export interface GeometryPort {
  /** `mesh_alloc`: where to write mesh row `mesh`'s bytes (vertex bytes, then indices from the next 4-byte boundary), 0 when refused. */
  meshAlloc(mesh: number, vertexBytes: number, indexBytes: number, layout: number): number;
  /** `mesh_commit`: the bytes to the device. */
  meshCommit(mesh: number): void;
  /** The core's memory as it is now (taken after `meshAlloc`, which can grow it). */
  buffer(): ArrayBufferLike;
}

/** A mesh with a row: its data and the row's handle (0: none yet). */
export interface GeometryRow {
  readonly data: MeshData;
  readonly handle: number;
}

/** See the file's header. One per core host. */
export class CasterGeometry {
  /** By mesh row handle: the data whose bytes were handed over for it, and the device they went to. */
  private readonly sent = new Map<number, { data: MeshData; device: number }>();
  private readonly seen = new Set<number>();

  /**
   * Hands over the bytes of every row in `rows` the core lacks on device `device` (a number that changes with each
   * device the core is given). Returns how many it handed over. A row the core refused room for is tried again the
   * next time; a mesh no longer in `rows` is forgotten (the core destroys its buffers when its row is used again).
   */
  sync(port: GeometryPort, rows: Iterable<GeometryRow>, device: number): number {
    const seen = this.seen;
    seen.clear();
    this.missing = 0;
    let handed = 0;
    for (const { data, handle } of rows) {
      if (handle === 0) continue;
      seen.add(handle);
      const was = this.sent.get(handle);
      if (was && was.data === data && was.device === device) continue;
      if (!this.hand(port, data, handle)) {
        this.sent.delete(handle);
        this.missing++;
        continue;
      }
      this.sent.set(handle, { data, device });
      handed++;
    }
    for (const handle of this.sent.keys()) if (!seen.has(handle)) this.sent.delete(handle);
    return handed;
  }

  /** Whether every row of the last {@link sync} has its bytes on that device. */
  get complete(): boolean {
    return this.missing === 0;
  }

  /** The core was dropped: nothing is on any device. */
  forget(): void {
    this.sent.clear();
    this.seen.clear();
    this.missing = 0;
  }

  private missing = 0;

  private hand(port: GeometryPort, data: MeshData, handle: number): boolean {
    const bytes = casterBytes(data);
    if (bytes.vertex === 0 || bytes.index === 0) return false;
    const at = port.meshAlloc(handle, bytes.vertex, bytes.index, casterLayout(data)) >>> 0;
    if (at === 0) return false;
    const buffer = port.buffer();
    fillCasterVertices(data, new Float32Array(buffer, at, bytes.vertex / 4));
    new Uint32Array(buffer, at + Math.ceil(bytes.vertex / 4) * 4, data.indices.length).set(data.indices);
    port.meshCommit(handle);
    return true;
  }
}
