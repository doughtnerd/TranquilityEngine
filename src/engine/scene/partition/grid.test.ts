// ADR 0786 §1.1, §1.5: the partition grid's keys, loose levels, cell assignment, range queries and hysteresis.
import { describe, expect, it } from "vitest";
import { assignCell, cellAt, cellKey, cellKeyText, cellLevel, cellLooseBox, cellsInRange, cellSquare, cellX, cellY, cellZ, distanceToCell, hysteresis, levelCellSize, parseCellKey, unionBounds, type CellAssignment } from "./grid";
import { DEFAULT_PARTITION, type CellKey, type PartitionSettings } from "./types";

const flat: PartitionSettings = { ...DEFAULT_PARTITION, enabled: true };
const cubes: PartitionSettings = { ...flat, is2D: false };

describe("cell keys", () => {
  it("pack and unpack level, x, y and z at the grid's extremes, and stay safe integers", () => {
    for (const [l, x, y, z] of [[0, 0, 0, 0], [7, -131072, -8192, 131071], [3, 131071, 8191, -131072], [1, -5, 2, 17]] as const) {
      const key = cellKey(l, x, y, z);
      expect(Number.isSafeInteger(key)).toBe(true);
      expect([cellLevel(key), cellX(key), cellY(key), cellZ(key)]).toEqual([l, x, y, z]);
    }
    expect(() => cellKey(8, 0, 0, 0)).toThrow(RangeError);
    expect(() => cellKey(0, 131072, 0, 0)).toThrow(RangeError);
    expect(() => cellKey(0, 0, 8192, 0)).toThrow(RangeError);
    expect(new Set([cellKey(0, 1, 0, 0), cellKey(0, 0, 0, 1), cellKey(1, 0, 0, 0), cellKey(0, 0, 1, 0)]).size).toBe(4);
  });

  it("round-trip through partition.json's text", () => {
    const key = cellKey(2, -3, 0, 14);
    expect(cellKeyText(key, true)).toBe("2,-3,14");
    expect(parseCellKey("2,-3,14")).toBe(key);
    expect(cellKeyText(cellKey(1, 4, -2, 9), false)).toBe("1,4,-2,9");
    expect(parseCellKey("1,4,-2,9")).toBe(cellKey(1, 4, -2, 9));
    expect(() => parseCellKey("1,2")).toThrow(/not a cell key/);
    expect(() => parseCellKey("a,b,c")).toThrow(/not a cell key/);
  });
});

describe("the loose hierarchical grid", () => {
  it("doubles the cell size per level and finds the cell holding a point (negative coordinates floor)", () => {
    expect([0, 1, 3].map((l) => levelCellSize(flat, l))).toEqual([128, 256, 1024]);
    const k = cellAt(flat, 0, -0.5, 1000, 130);
    expect([cellX(k), cellY(k), cellZ(k)]).toEqual([-1, 0, 1]);
    const c = cellAt(cubes, 1, 10, -300, 600);
    expect([cellLevel(c), cellX(c), cellY(c), cellZ(c)]).toEqual([1, 0, -2, 2]);
    const box = new Float64Array(6);
    expect([...cellSquare(flat, k, box)]).toEqual([-128, -Infinity, 128, 0, Infinity, 256]);
    expect([...cellLooseBox(flat, k, box)]).toEqual([-192, -Infinity, 64, 64, Infinity, 320]);
    expect([...cellLooseBox(cubes, c, box)]).toEqual([-128, -640, 384, 384, -128, 896]);
  });

  it("assigns bounds to their centre's cell at the lowest level they fit, a group by its union", () => {
    const a: CellAssignment = { key: 0, tooLarge: false };
    assignCell(flat, [10, 0, 10, 30, 50, 30], a); // a 20 m prop
    expect([cellLevel(a.key), cellX(a.key), cellZ(a.key), a.tooLarge]).toEqual([0, 0, 0, false]);
    assignCell(flat, [100, 0, 0, 228, 500, 10], a); // 128 m wide: still fits level 0's loose box (tall is fine in 2D)
    expect(cellLevel(a.key)).toBe(0);
    assignCell(flat, [100, 0, 0, 229, 0, 10], a); // just over a level-0 cell: level 1
    expect([cellLevel(a.key), cellX(a.key)]).toEqual([1, 0]);
    assignCell(cubes, [0, 0, 0, 10, 300, 10], a); // 300 m tall in a 3D grid: level 2
    expect(cellLevel(a.key)).toBe(2);
    assignCell(flat, [-5000, 0, 0, 5000, 0, 1], a); // larger than level 3 (1,024 m): reported, at the top level
    expect([cellLevel(a.key), a.tooLarge]).toEqual([3, true]);
    const group = unionBounds([0, 0, 0, 10, 10, 10], [200, -5, 40, 260, 2, 50]);
    expect(group).toEqual([0, -5, 0, 260, 10, 50]);
    assignCell(flat, group, a);
    expect([cellLevel(a.key), cellX(a.key), cellZ(a.key)]).toEqual([2, 0, 0]);
  });
});

describe("range queries", () => {
  const collect = (settings: PartitionSettings, level: number, x: number, y: number, z: number, range: number) => {
    const out = new Map<CellKey, number>();
    cellsInRange(settings, level, x, y, z, range, { visit: (l, cx, cy, cz, d) => out.set(cellKey(l, cx, cy, cz), d) });
    return out;
  };

  it("visits exactly the cells whose loose boxes are within range, each once, with its distance", () => {
    const x = 37, z = -411, range = 256;
    const got = collect(flat, 0, x, 0, z, range);
    // Brute force over a wide square.
    const expected = new Map<CellKey, number>();
    for (let cx = -20; cx <= 20; cx++) for (let cz = -20; cz <= 20; cz++) {
      const k = cellKey(0, cx, 0, cz);
      const d = distanceToCell(flat, k, x, 0, z);
      if (d <= range) expected.set(k, d);
    }
    expect(got).toEqual(expected);
    expect(got.size).toBeGreaterThan(12);
    // The cell under the source is at distance 0; distance is to the loose box (half a cell past the square).
    expect(got.get(cellAt(flat, 0, x, 0, z))).toBe(0);
    expect(distanceToCell(flat, cellKey(0, 0, 0, 0), 64, 0, 128 + 64 + 6)).toBe(6);
    expect(distanceToCell(flat, cellKey(0, 1, 0, 0), 0, 0, 198)).toBeCloseTo(Math.hypot(64, 6), 9);
  });

  it("measures in 3D for cube cells, and ignores height in 2D", () => {
    expect(distanceToCell(flat, cellKey(0, 0, 0, 0), 64, 10_000, 64)).toBe(0);
    expect(distanceToCell(cubes, cellKey(0, 0, 0, 0), 64, 10_000, 64)).toBe(10_000 - 192);
    const near = collect(cubes, 0, 64, 64, 64, 100);
    expect(near.size).toBe(27);
  });

  it("hands the visitor small integer coordinates, which distanceToCell agrees with", () => {
    let n = 0;
    cellsInRange(flat, 1, 10, 0, -20, 320, {
      visit: (l, x, y, z, d) => {
        n++;
        expect([l, y, Number.isInteger(x), Number.isInteger(z)]).toEqual([1, 0, true, true]);
        expect(d).toBeCloseTo(distanceToCell(flat, cellKey(l, x, y, z), 10, 0, -20), 9);
      },
    });
    expect(n).toBeGreaterThan(0);
  });
});

describe("hysteresis", () => {
  it("unloads half a cell and deactivates a quarter cell past their ranges", () => {
    expect(hysteresis(flat)).toEqual({ unload: 320 + 64, deactivate: 256 + 32 });
  });
});
