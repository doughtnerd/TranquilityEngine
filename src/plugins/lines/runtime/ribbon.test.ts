// ADR 0396: ribbon geometry is pure, so it's tested on plain arrays.
import { describe, expect, it } from "vitest";
import { buildRibbon, RibbonBuffers, type RibbonInput, type RibbonMesh } from "./ribbon";

const pts = (...p: number[][]) => p.flat();
const widths = (n: number, hw = 0.5) => new Float32Array(n).fill(hw);

describe("ribbon geometry (ADR 0396)", () => {
  it("builds a ring of two vertices per point and two triangles between rings", () => {
    const r = buildRibbon({ points: pts([0, 0, 0], [1, 0, 0], [2, 0, 0]), halfWidths: widths(3), colors: null })!;
    expect(r.vertexCount).toBe(6);
    expect(r.indices.length).toBe(12);
    expect(r.colors).toBeNull();
  });

  it("drops repeated points and gives nothing with fewer than two distinct ones", () => {
    expect(buildRibbon({ points: pts([0, 0, 0], [0, 0, 0]), halfWidths: widths(2), colors: null })).toBeNull();
    const r = buildRibbon({ points: pts([0, 0, 0], [0, 0, 0], [1, 0, 0]), halfWidths: widths(3), colors: null })!;
    expect(r.vertexCount).toBe(4);
  });

  it("camera-facing: positions on the centre line, with tangents, sides, half widths and along-offsets", () => {
    const r = buildRibbon({ points: pts([0, 0, 0], [2, 0, 0]), halfWidths: new Float32Array([0.5, 0.25]), colors: null })!;
    expect(r.normals).toBeNull();
    expect(Array.from(r.positions)).toEqual([0, 0, 0, 0, 0, 0, 2, 0, 0, 2, 0, 0]);
    expect(Array.from(r.ribbon!.tangents.subarray(0, 8))).toEqual([1, 0, 0, -1, 1, 0, 0, 1]);
    expect(Array.from(r.ribbon!.extents)).toEqual([0.5, 0, 0.5, 0, 0.25, 0, 0.25, 0]);
  });

  it("flat: final positions across `normal × tangent`, with the normal per vertex", () => {
    const r = buildRibbon({ points: pts([0, 0, 0], [2, 0, 0]), halfWidths: widths(2), colors: null, normal: [0, 0, 1] })!;
    expect(r.ribbon).toBeNull();
    // z × x = y: the sides are at y = ∓0.5.
    expect(Array.from(r.positions.subarray(0, 6))).toEqual([0, -0.5, 0, 0, 0.5, 0]);
    expect(Array.from(r.normals!.subarray(0, 3))).toEqual([0, 0, 1]);
  });

  it("mitres a join so its edges meet, and cuts a sharp one back to the limit", () => {
    const right = buildRibbon({ points: pts([0, 0, 0], [1, 0, 0], [1, 1, 0]), halfWidths: widths(3), colors: null, normal: [0, 0, 1] })!;
    // The corner ring: along the bisector of +x and +y, widened by √2, so its outer vertex is the edges' corner.
    const outer = [right.positions[6]!, right.positions[7]!], inner = [right.positions[9]!, right.positions[10]!];
    expect(outer[0]).toBeCloseTo(1.5);
    expect(outer[1]).toBeCloseTo(-0.5);
    expect(inner[0]).toBeCloseTo(0.5);
    expect(inner[1]).toBeCloseTo(0.5);
    const back = buildRibbon({ points: pts([0, 0, 0], [1, 0, 0], [0, 0.01, 0]), halfWidths: widths(3), colors: null })!;
    expect(back.ribbon!.tangents[4 * 2 + 3]).toBeLessThanOrEqual(4);
  });

  it("rounds joins and ends with extra rings", () => {
    const r = buildRibbon({ points: pts([0, 0, 0], [1, 0, 0], [1, 1, 0]), halfWidths: widths(3), colors: null, cornerVertices: 3, capVertices: 2 })!;
    // start cap 2 + start ring 1, corner 1 + 3 + 1, end ring 1 + end cap 2 = 11 rings.
    expect(r.vertexCount).toBe(22);
    // The first cap ring is the tip: on the centre line, a half width back along the tangent.
    expect(r.ribbon!.tangents[3]).toBeCloseTo(0);
    expect(r.ribbon!.extents[1]).toBeCloseTo(-1);
    // The last is the other tip, a half width forward.
    expect(r.ribbon!.extents[21 * 2 + 1]).toBeCloseTo(1);
  });

  it("closes a loop with a join at every point and the texture wrapping once", () => {
    const r = buildRibbon({ points: pts([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]), closed: true, halfWidths: widths(4), colors: null, capVertices: 4 })!;
    expect(r.vertexCount).toBe(10); // four points and point 0 again; caps don't apply
    expect(r.uvs[0]).toBe(0);
    expect(r.uvs[8 * 2]).toBeCloseTo(1);
  });

  it("runs the texture by mode", () => {
    const p = pts([0, 0, 0], [1, 0, 0], [4, 0, 0]);
    const u = (mode: "stretch" | "tile" | "distributePerSegment" | "repeatPerSegment") =>
      Array.from(buildRibbon({ points: p, halfWidths: widths(3), colors: null, textureMode: mode, textureScale: [2, 3] })!.uvs).filter((_, i) => i % 4 === 0);
    expect(u("stretch")).toEqual([0, 0.5, 2]);
    expect(u("tile")).toEqual([0, 2, 8]);
    expect(u("distributePerSegment")).toEqual([0, 1, 2]);
    expect(u("repeatPerSegment")).toEqual([0, 2, 4]);
    const v = Array.from(buildRibbon({ points: p, halfWidths: widths(3), colors: null, textureScale: [1, 3] })!.uvs).filter((_, i) => i % 2 === 1);
    expect(v.slice(0, 2)).toEqual([0, 3]);
  });

  it("gives each vertex its point's colour, and shares indices between ribbons with as many rings", () => {
    const a = buildRibbon({ points: pts([0, 0, 0], [1, 0, 0]), halfWidths: widths(2), colors: [1, 0, 0, 1, 0, 0, 1, 0.5] })!;
    expect(Array.from(a.colors!)).toEqual([1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0.5, 0, 0, 1, 0.5]);
    const b = buildRibbon({ points: pts([5, 5, 5], [6, 6, 6]), halfWidths: widths(2), colors: null })!;
    expect(b.indices).toBe(a.indices);
  });
});

describe("a ribbon built into kept buffers (ADR 0821 gap 22)", () => {
  /** The ribbon's numbers, copied out (the next build into the same buffers writes over them). */
  const numbers = (r: RibbonMesh) => ({
    positions: Array.from(r.positions),
    uvs: Array.from(r.uvs),
    colors: r.colors && Array.from(r.colors),
    indices: Array.from(r.indices),
    normals: r.normals && Array.from(r.normals),
    tangents: r.ribbon && Array.from(r.ribbon.tangents),
    extents: r.ribbon && Array.from(r.ribbon.extents),
    vertexCount: r.vertexCount,
  });
  const shapes: RibbonInput[] = [
    { points: pts([0, 0, 0], [1, 0, 0], [1, 2, 0]), halfWidths: widths(3), colors: new Float32Array(12).fill(0.5) },
    { points: pts([0, 0, 0], [1, 1, 0], [3, 2, 1]), halfWidths: widths(3, 0.25), colors: new Float32Array(12).fill(0.25) }, // the same count, moved
    { points: pts([0, 0, 0], [1, 0, 0], [1, 2, 0], [0, 2, 0]), closed: true, halfWidths: widths(4), colors: null, cornerVertices: 3, textureMode: "tile" },
    { points: pts([0, 0, 0], [4, 0, 0]), halfWidths: widths(2), colors: null, capVertices: 2, normal: [0, 0, 1] }, // fewer vertices, flat
    { points: pts([0, 0, 0], [1, 0, 0], [1, 2, 0]), halfWidths: widths(3), colors: new Float32Array(12).fill(0.5) },
  ];

  it("gives the same ribbon as a build into new arrays, whatever was built into the buffers before", () => {
    const buffers = new RibbonBuffers();
    for (const shape of shapes) expect(numbers(buildRibbon(shape, buffers)!)).toEqual(numbers(buildRibbon(shape)!));
  });

  it("returns the same mesh and arrays while the vertex count and the kinds of data hold, and new ones when they change", () => {
    const buffers = new RibbonBuffers();
    const first = buildRibbon(shapes[0]!, buffers)!;
    const arrays = [first.positions, first.uvs, first.colors, first.indices, first.ribbon!.tangents, first.ribbon!.extents];
    const moved = buildRibbon(shapes[1]!, buffers)!;
    expect(moved).toBe(first);
    expect([moved.positions, moved.uvs, moved.colors, moved.indices, moved.ribbon!.tangents, moved.ribbon!.extents].every((a, i) => a === arrays[i])).toBe(true);
    expect(Array.from(moved.positions.subarray(12))).toEqual([3, 2, 1, 3, 2, 1]);
    const other = buildRibbon(shapes[3]!, buffers)!;
    expect(other).not.toBe(first);
    expect(other.positions.length).toBe(other.vertexCount * 3);
    expect(buildRibbon({ points: pts([0, 0, 0]), halfWidths: widths(1), colors: null }, buffers)).toBeNull();
  });

  it("returns the mesh it held before for a count that comes back, with the ribbon as built now (a trail's count going back and forth)", () => {
    const buffers = new RibbonBuffers();
    const trail = (points: number, x = 0): RibbonInput => ({
      points: Array.from({ length: points }, (_, i) => [i + x, 0, 0]).flat(),
      halfWidths: widths(points),
      colors: new Float32Array(points * 4).fill(0.5),
    });
    buildRibbon(trail(40), buffers); // room for all of them, so the arrays below stay
    const seven = buildRibbon(trail(7), buffers)!, eight = buildRibbon(trail(8), buffers)!;
    expect(eight).not.toBe(seven);
    const arrays = (m: RibbonMesh) => [m.positions, m.uvs, m.colors, m.indices, m.ribbon!.tangents, m.ribbon!.extents];
    const sevens = arrays(seven), eights = arrays(eight);
    for (let frame = 1; frame <= 4; frame++) {
      const a = buildRibbon(trail(7, frame), buffers)!;
      expect(a).toBe(seven);
      expect(arrays(a).every((x, i) => x === sevens[i])).toBe(true);
      expect(numbers(a)).toEqual(numbers(buildRibbon(trail(7, frame))!));
      const b = buildRibbon(trail(8, frame), buffers)!;
      expect(b).toBe(eight);
      expect(arrays(b).every((x, i) => x === eights[i])).toBe(true);
      expect(numbers(b)).toEqual(numbers(buildRibbon(trail(8, frame))!));
    }
    // More points than there was room for: the arrays are of new room, so the mesh for 7 is a new one, and right.
    buildRibbon(trail(200), buffers);
    const again = buildRibbon(trail(7, 9), buffers)!;
    expect(again).not.toBe(seven);
    expect(numbers(again)).toEqual(numbers(buildRibbon(trail(7, 9))!));
    // Without colours, then with: a mesh of the same count and other kinds is another mesh.
    const plain = buildRibbon({ ...trail(7), colors: null }, buffers)!;
    expect(plain.colors).toBeNull();
    expect(buildRibbon(trail(7, 9), buffers)).toBe(again);
    expect(numbers(buildRibbon({ ...trail(7), normal: [0, 0, 1] }, buffers)!)).toEqual(numbers(buildRibbon({ ...trail(7), normal: [0, 0, 1] })!));
  });
});
