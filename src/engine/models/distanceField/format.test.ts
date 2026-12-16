// ADR 0784 §1: the `.sdf` companion (`myco.meshsdf@1`) round trip, its refusals, and the byte mapping.
import { describe, expect, it } from "vitest";
import { buildMeshField } from "./build";
import { decodeMeshFields, encodeMeshFields, fieldByteToVoxels, FIELD_BAND_VOXELS, voxelsToFieldByte, type MeshField } from "./format";

/** A field of odd sizes (lengths not a multiple of 4) with a varied pattern. */
function synthetic(dims: [number, number, number]): MeshField {
  const mipDims = dims.map((d) => Math.ceil(d / 2)) as [number, number, number];
  const fill = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + seed) & 255);
  return { dims, mipDims, min: [-0.1, 0.25, 3.5], voxel: Math.fround(0.07), flags: 3, triangles: 5, voxels: fill(dims[0] * dims[1] * dims[2], 1), mip: fill(mipDims[0] * mipDims[1] * mipDims[2], 9) };
}

/** A unit box in the engine's winding. */
function box(): { positions: Float32Array; indices: Uint32Array } {
  const positions: number[] = [];
  for (let i = 0; i < 8; i++) positions.push(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1);
  const quads = [[0, 2, 6, 4], [1, 5, 7, 3], [0, 4, 5, 1], [2, 3, 7, 6], [0, 1, 3, 2], [4, 6, 7, 5]];
  return { positions: new Float32Array(positions), indices: new Uint32Array(quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!])) };
}

const same = (a: MeshField, b: MeshField) => {
  expect(b.dims).toEqual(a.dims);
  expect(b.mipDims).toEqual(a.mipDims);
  expect(b.min).toEqual(a.min);
  expect(b.voxel).toBe(a.voxel);
  expect(b.flags).toBe(a.flags);
  expect(b.triangles).toBe(a.triangles);
  expect(b.voxels).toEqual(a.voxels);
  expect(b.mip).toEqual(a.mip);
};

describe("the .sdf file", () => {
  it("round-trips every entry by key, losslessly, odd sizes included", async () => {
    const built = await buildMeshField(box(), { resolution: 24, twoSided: false });
    const odd = synthetic([5, 3, 7]);
    const decoded = (await decodeMeshFields(await encodeMeshFields([{ key: "a", field: built }, { key: "b", field: odd }])))!;
    expect([...decoded.keys()]).toEqual(["a", "b"]);
    same(built, decoded.get("a")!);
    same(odd, decoded.get("b")!);
    expect(decoded.get("b")!.voxels.buffer).toBe(decoded.get("b")!.mip.buffer);
  });

  it("codes a built field smaller than its raw bytes", async () => {
    const built = await buildMeshField(box(), { resolution: 64, twoSided: false });
    const file = await encodeMeshFields([{ key: "a", field: built }]);
    expect(file.length).toBeLessThan((built.voxels.length + built.mip.length) / 2);
  });

  it("writes and reads an empty file", async () => {
    expect((await decodeMeshFields(await encodeMeshFields([])))!.size).toBe(0);
  });

  it("refuses bytes that aren't a .sdf file, are cut short, or lie about their sizes", async () => {
    const file = await encodeMeshFields([{ key: "b", field: synthetic([5, 3, 7]) }]);
    expect(await decodeMeshFields(new Uint8Array(4))).toBeNull();
    expect(await decodeMeshFields(file.subarray(0, file.length - 3))).toBeNull();
    const other = file.slice();
    other[0] = 0;
    expect(await decodeMeshFields(other)).toBeNull();
    const text = new TextDecoder().decode(file);
    const wrongFormat = new TextEncoder().encode(text.replace("myco.meshsdf@1", "myco.meshsdf@9"));
    expect(await decodeMeshFields(wrongFormat)).toBeNull();
    const wrongMip = new TextEncoder().encode(text.replace('"mipDims":[3,2,4]', '"mipDims":[3,2,5]'));
    expect(await decodeMeshFields(wrongMip)).toBeNull();
  });
});

describe("the byte mapping", () => {
  it("matches msdf-core's encoding at the band's ends and the surface", () => {
    expect(voxelsToFieldByte(-FIELD_BAND_VOXELS)).toBe(0);
    expect(voxelsToFieldByte(FIELD_BAND_VOXELS)).toBe(255);
    expect(voxelsToFieldByte(-100)).toBe(0);
    expect(voxelsToFieldByte(0)).toBe(128);
    for (let b = 0; b < 256; b++) expect(voxelsToFieldByte(fieldByteToVoxels(b))).toBe(b);
  });
});
