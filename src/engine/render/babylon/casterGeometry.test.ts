// Task P7b (ruling R48): the caster geometry handed to the render core, through `CasterGeometry` and a port that keeps
// what the core's `mesh_alloc` / `mesh_commit` were given.
import { describe, expect, it } from "vitest";
import { MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV } from "../core/abi";
import type { MeshData } from "../../scene/models";
import { CasterGeometry, casterLayout, type GeometryPort, type GeometryRow } from "./casterGeometry";

/** A port over a memory of its own: each commit records the mesh's layout, vertices and indices as written. */
class Port implements GeometryPort {
  memory = new ArrayBuffer(1 << 16);
  next = 64;
  refuse = new Set<number>();
  readonly commits: { mesh: number; layout: number; vertices: number[]; indices: number[] }[] = [];
  private open = new Map<number, { at: number; vertex: number; index: number; layout: number }>();

  meshAlloc(mesh: number, vertexBytes: number, indexBytes: number, layout: number): number {
    if (this.refuse.has(mesh)) return 0;
    const at = this.next;
    this.next += Math.ceil((vertexBytes + indexBytes + 8) / 8) * 8;
    this.open.set(mesh, { at, vertex: vertexBytes, index: indexBytes, layout });
    return at;
  }

  meshCommit(mesh: number): void {
    const o = this.open.get(mesh)!;
    this.open.delete(mesh);
    const vertices = Array.from(new Float32Array(this.memory, o.at, o.vertex / 4));
    const indices = Array.from(new Uint32Array(this.memory, o.at + Math.ceil(o.vertex / 4) * 4, o.index / 4));
    this.commits.push({ mesh, layout: o.layout, vertices, indices });
  }

  buffer(): ArrayBufferLike {
    return this.memory;
  }
}

const triangle = (uvs: boolean, normals = true): MeshData =>
  ({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: normals ? new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]) : null,
    uvs: uvs ? new Float32Array([0, 0, 1, 0, 0, 1]) : null,
    indices: new Uint32Array([0, 1, 2]),
    groups: [],
  }) as unknown as MeshData;

describe("caster geometry for the render core's cascades (task P7b)", () => {
  it("interleaves position, normal and the UV set when there is one, in the layout the mesh row names", () => {
    const port = new Port(), geometry = new CasterGeometry();
    const plain = triangle(false), textured = triangle(true);
    expect(geometry.sync(port, [{ data: plain, handle: 3 }, { data: textured, handle: 4 }], 1)).toBe(2);
    const [a, b] = port.commits;
    expect(a!.layout).toBe(MESH_VERTEX_LAYOUT_POSITION_NORMAL);
    expect(casterLayout(plain)).toBe(a!.layout);
    expect(a!.vertices).toEqual([0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1]);
    expect(b!.layout).toBe(MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV);
    expect(casterLayout(textured)).toBe(b!.layout);
    expect(b!.vertices.slice(0, 8)).toEqual([0, 0, 0, 0, 0, 1, 0, 0]);
    expect(b!.vertices.slice(8, 16)).toEqual([1, 0, 0, 0, 0, 1, 1, 0]);
    expect(a!.indices).toEqual([0, 1, 2]);
    expect(geometry.complete).toBe(true);
  });

  it("gives a mesh without normals the ones Babylon computes for it", () => {
    const port = new Port();
    new CasterGeometry().sync(port, [{ data: triangle(false, false), handle: 1 }], 1);
    const v = port.commits[0]!.vertices;
    // Babylon's ComputeNormals for this counter-clockwise triangle in its left-handed convention.
    const n = [v[3]!, v[4]!, v[5]!];
    expect(Math.hypot(...n)).toBeCloseTo(1, 5);
    expect(Math.abs(n[2]!)).toBeCloseTo(1, 5);
  });

  it("hands each row's bytes over once, again for a reused handle or a new device, and retries a refused one", () => {
    const port = new Port(), geometry = new CasterGeometry();
    const one = triangle(false), two = triangle(true);
    const rows: GeometryRow[] = [{ data: one, handle: 1 }, { data: two, handle: 2 }, { data: one, handle: 0 }];
    expect(geometry.sync(port, rows, 1)).toBe(2); // a row without a handle has nothing to go to yet
    expect(geometry.sync(port, rows, 1)).toBe(0);
    expect(geometry.sync(port, [{ data: two, handle: 1 }, rows[1]!], 1)).toBe(1); // handle 1 given out again, to other data
    expect(geometry.sync(port, [{ data: two, handle: 1 }, rows[1]!], 2)).toBe(2); // a new device keeps nothing
    port.refuse.add(5);
    expect(geometry.sync(port, [{ data: one, handle: 5 }], 2)).toBe(0);
    expect(geometry.complete).toBe(false);
    port.refuse.clear();
    expect(geometry.sync(port, [{ data: one, handle: 5 }], 2)).toBe(1);
    expect(geometry.complete).toBe(true);
    geometry.forget();
    expect(geometry.sync(port, [{ data: one, handle: 5 }], 2)).toBe(1); // dropped core: handed again
    expect(port.commits.map((c) => c.mesh)).toEqual([1, 2, 1, 1, 2, 5, 5]);
  });
});
