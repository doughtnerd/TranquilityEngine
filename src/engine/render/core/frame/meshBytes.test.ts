import { describe, expect, it } from "vitest";
import type { MeshData } from "../../../scene/models";
import { MESH_STREAMS, MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV } from "../abi";
import { fillMesh, fillVertices, meshLayoutWord, meshStreams, meshVertexBytes, normalsOf, vertexFloats, vertexLayout, vertexNormals } from "./meshBytes";

/**
 * The oracle: Babylon's `VertexData.ComputeNormals` (`node_modules/@babylonjs/core/Meshes/mesh.vertexData.js` lines
 * 1426 to 1533, `faceNormalSign` 1), written out here for one face: `cross(p1 − p2, p3 − p2)`, normalised, a zero length
 * taken as 1 (lines 1442 to 1455); each vertex's sum normalised the same way (lines 1519 to 1533).
 */
function faceNormal(p1: number[], p2: number[], p3: number[]): number[] {
  const a = [p1[0]! - p2[0]!, p1[1]! - p2[1]!, p1[2]! - p2[2]!];
  const b = [p3[0]! - p2[0]!, p3[1]! - p2[1]!, p3[2]! - p2[2]!];
  const n = [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
  return n.map((x) => x / l);
}
const unit = (v: number[]): number[] => {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!) || 1;
  return v.map((x) => x / l);
};
const f32 = (v: number[]): number[] => Array.from(new Float32Array(v));

function mesh(positions: number[], indices: number[], extra: Partial<MeshData> = {}): MeshData {
  return { positions: new Float32Array(positions), normals: null, uvs: null, indices: new Uint32Array(indices), groups: [], ...extra } as MeshData;
}

describe("the core frame's mesh bytes (task F3)", () => {
  it("computes a missing mesh's normals as Babylon's ComputeNormals does: face normals summed, then normalised", () => {
    // Two triangles folded along the edge 1-2 (one in the XY plane, one tilted), and vertex 4 no triangle uses.
    const p = [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [1, 1, 1],
      [5, 5, 5],
    ];
    const m = mesh(p.flat(), [0, 1, 2, 1, 3, 2]);
    const n0 = faceNormal(p[0]!, p[1]!, p[2]!), n1 = faceNormal(p[1]!, p[3]!, p[2]!);
    const sum = (a: number[], b: number[]) => unit([a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!]);
    const expected = [...unit(n0), ...sum(n0, n1), ...sum(n0, n1), ...unit(n1), 0, 0, 0];
    expect(Array.from(vertexNormals(m.positions, m.indices))).toEqual(f32(expected));
    // The winding Babylon's sign gives: a counter-clockwise triangle in XY seen from +Z has its normal along -Z.
    expect(n0).toEqual([0, 0, -1]);
  });

  it("a degenerate triangle adds nothing (its zero length counts as 1)", () => {
    const m = mesh([0, 0, 0, 1, 0, 0, 2, 0, 0], [0, 1, 2]);
    expect(Array.from(vertexNormals(m.positions, m.indices))).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("a mesh with normals draws with its own; one without computes them once for its positions", () => {
    const own = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]);
    const a = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], { normals: own });
    expect(normalsOf(a)).toBe(own);
    const b = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
    // A level shares LOD0's positions with indices of its own: it takes LOD0's normals (`modelVertices.ts` lines 39 to 57).
    const first = normalsOf(b);
    const level = { ...b, indices: new Uint32Array([0, 2, 1]) } as MeshData;
    expect(normalsOf(level)).toBe(first);
  });

  it("interleaves position, normal and UV in the layout the geometry template reads", () => {
    const plain = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
    expect([vertexLayout(plain), vertexFloats(plain)]).toEqual([MESH_VERTEX_LAYOUT_POSITION_NORMAL, 6]);
    const out = new Float32Array(18);
    fillVertices(plain, out);
    expect(Array.from(out.subarray(6, 12))).toEqual([1, 0, 0, 0, 0, -1]);

    const uv = mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], { uvs: new Float32Array([0, 0, 1, 0, 0, 1]) });
    expect([vertexLayout(uv), vertexFloats(uv)]).toEqual([MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, 8]);
    const out2 = new Float32Array(24);
    fillVertices(uv, out2);
    expect(Array.from(out2.subarray(16, 24))).toEqual([0, 1, 0, 0, 0, -1, 0, 1]);
  });

  it("writes the streams after the interleaved vertices in bit order, and the layout word names them (task D24)", () => {
    const p = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    const uvs2 = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
    const colors = new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0.5]);

    // none: the interleaved vertices alone, the layout word the vertex layout
    const plain = mesh(p, [0, 1, 2], { uvs });
    expect(meshStreams(plain)).toBe(0);
    expect(meshLayoutWord(plain)).toBe(MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV);
    expect(meshVertexBytes(plain)).toBe(3 * 8 * 4);

    // both: UV2 (8 bytes a vertex) then COLOR (16), after the 32-byte vertices
    const both = mesh(p, [0, 1, 2], { uvs, uvs2, colors });
    expect(meshStreams(both)).toBe(MESH_STREAMS.UV2 | MESH_STREAMS.COLOR);
    expect(meshLayoutWord(both)).toBe(MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV | ((MESH_STREAMS.UV2 | MESH_STREAMS.COLOR) << 16));
    expect(meshVertexBytes(both)).toBe(3 * (32 + 8 + 16));
    const out = new Float32Array(meshVertexBytes(both) / 4);
    fillMesh(both, out);
    const interleaved = new Float32Array(24);
    fillVertices(both, interleaved);
    expect(Array.from(out.subarray(0, 24))).toEqual(Array.from(interleaved));
    expect(Array.from(out.subarray(24, 30))).toEqual(Array.from(uvs2));
    expect(Array.from(out.subarray(30, 42))).toEqual(Array.from(colors));

    // colours alone follow the vertices directly (no room kept for a second UV set), here with no UVs either
    const coloured = mesh(p, [0, 1, 2], { colors });
    expect(meshLayoutWord(coloured)).toBe(MESH_VERTEX_LAYOUT_POSITION_NORMAL | (MESH_STREAMS.COLOR << 16));
    const out2 = new Float32Array(meshVertexBytes(coloured) / 4);
    expect(out2.length).toBe(3 * (6 + 4));
    fillMesh(coloured, out2);
    expect(Array.from(out2.subarray(18))).toEqual(Array.from(colors));

    // the mesh's tangents, which stand beside its data: first of the streams (16 bytes a vertex)
    const tangents = new Float32Array([1, 0, 0, 1, 0, 1, 0, -1, 0, 0, 1, 1]);
    expect(meshStreams(both, tangents)).toBe(MESH_STREAMS.TANGENT | MESH_STREAMS.UV2 | MESH_STREAMS.COLOR);
    expect(meshLayoutWord(both, tangents)).toBe(MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV | ((MESH_STREAMS.TANGENT | MESH_STREAMS.UV2 | MESH_STREAMS.COLOR) << 16));
    const out3 = new Float32Array(meshVertexBytes(both, tangents) / 4);
    expect(out3.length).toBe(3 * (8 + 4 + 2 + 4));
    fillMesh(both, out3, tangents);
    expect(Array.from(out3.subarray(0, 24))).toEqual(Array.from(interleaved));
    expect(Array.from(out3.subarray(24, 36))).toEqual(Array.from(tangents));
    expect(Array.from(out3.subarray(36, 42))).toEqual(Array.from(uvs2));
    expect(Array.from(out3.subarray(42, 54))).toEqual(Array.from(colors));
    expect(meshStreams(plain, new Float32Array(9))).toBe(0); // three numbers a vertex: not tangents
    expect(meshStreams(plain, null)).toBe(0);

    // a set of the wrong length is not a stream: never read past its end
    const broken = mesh(p, [0, 1, 2], { uvs2: new Float32Array(4), colors: new Float32Array(3) });
    expect(meshStreams(broken)).toBe(0);
    expect(meshVertexBytes(broken)).toBe(3 * 6 * 4);
  });
});
