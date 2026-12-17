// ADR 0786 §3.2–3.3: the render origin's maths.
import { describe, expect, it } from "vitest";
import { chooseRenderOrigin, gridCell, gridCellOffset, needsRebase, rebaseCells, rebaseTransform, REBASE_DISTANCE, RENDER_ORIGIN_GRID, snapToOriginGrid, toRenderMatrix, toRenderPoint } from "./renderOrigin";

describe("the render origin (ADR 0786 §3.3)", () => {
  it("snaps to the 1,024 m grid, halves away from zero", () => {
    expect(RENDER_ORIGIN_GRID).toBe(1024);
    expect(snapToOriginGrid(0)).toBe(0);
    expect(snapToOriginGrid(511.9)).toBe(0);
    expect(snapToOriginGrid(512)).toBe(1024);
    expect(snapToOriginGrid(-512)).toBe(-1024);
    expect(snapToOriginGrid(-511)).toBe(0);
    expect(snapToOriginGrid(2400)).toBe(2048);
    expect(snapToOriginGrid(-5000.5)).toBe(-5120);
    expect(Object.is(snapToOriginGrid(-1), 0)).toBe(true); // never −0
  });

  it("rebases only past 768 m on some axis, to the grid point nearest the camera", () => {
    expect(REBASE_DISTANCE).toBe(768);
    expect(needsRebase(0, 0, 0, 768, -768, 768)).toBe(false);
    expect(needsRebase(0, 0, 0, 768.01, 0, 0)).toBe(true);
    expect(needsRebase(1024, 0, 0, 1024, 0, -769)).toBe(true);
    const out = new Float64Array(3);
    expect(chooseRenderOrigin([0, 0, 0], 700, 10, -700, out)).toBe(false);
    expect([...out]).toEqual([0, 0, 0]);
    expect(chooseRenderOrigin([0, 0, 0], 800, 10, -100, out)).toBe(true);
    expect([...out]).toEqual([1024, 0, 0]);
    // Far from the old origin: the grid point nearest the camera, on every axis.
    expect(chooseRenderOrigin([1024, 0, 0], 2400, 1.7, 2400, out)).toBe(true);
    expect([...out]).toEqual([2048, 0, 2048]);
  });

  it("keeps a camera wherever it wanders within 768 m of the origin (the hysteresis: no rebase back and forth)", () => {
    const origin = new Float64Array(3);
    let rebases = 0;
    for (let x = 0; x < 5000; x += 7.3) {
      if (chooseRenderOrigin(origin, x, 0, 0, origin)) rebases++;
      expect(Math.abs(x - origin[0]!)).toBeLessThanOrEqual(REBASE_DISTANCE);
    }
    expect(rebases).toBe(5); // at 768+, then about every 1,024 m
    // Walking back over the last boundary doesn't rebase until 768 m past it.
    const at = origin[0]!;
    expect(chooseRenderOrigin(origin, at - 700, 0, 0, origin)).toBe(false);
  });

  it("converts points and matrices to render-space f32, subtracting in doubles first", () => {
    const p = new Float32Array(4);
    toRenderPoint(4096.0001, 1.7, -4096.0002, [4096, 0, -4096], p, 1);
    expect(p[0]).toBe(0);
    expect(p[1]).toBeCloseTo(0.0001, 7);
    expect(p[3]).toBeCloseTo(-0.0002, 7);
    // In f32 first, 4,096.0001 is 4,096 (its step there is 0.49 mm): the offset would be lost.
    expect(Math.fround(4096.0001) - 4096).toBe(0);

    const m = new Float64Array(20);
    for (let i = 0; i < 16; i++) m[4 + i] = i === 0 || i === 5 || i === 10 || i === 15 ? 2 : 0.5;
    m[4 + 12] = 2048.25;
    m[4 + 13] = 3.5;
    m[4 + 14] = -1024.125;
    const out = new Float32Array(18);
    toRenderMatrix(m, 4, [2048, 0, -1024], out, 2);
    expect([...out.subarray(2, 14)]).toEqual([2, 0.5, 0.5, 0.5, 0.5, 2, 0.5, 0.5, 0.5, 0.5, 2, 0.5]);
    expect([...out.subarray(14, 18)]).toEqual([0.25, 3.5, -0.125, 2]);
    expect(out[0]).toBe(0);
    expect(out[1]).toBe(0);
  });

  it("gives integer grid cells and small in-cell offsets at any distance", () => {
    expect(gridCell(0, 0.2)).toBe(0);
    expect(gridCell(-0.01, 0.2)).toBe(-1);
    expect(gridCell(4_000_000.3, 0.5)).toBe(8_000_000);
    expect(gridCellOffset(4_000_000.3, 0.5)).toBeCloseTo(0.3, 6);
    expect(gridCellOffset(-0.1, 4)).toBeCloseTo(3.9, 12);
    for (const x of [-12345.678, 0, 0.2, 999.999, 1e6 + 0.123]) {
      const c = gridCell(x, 0.25), o = gridCellOffset(x, 0.25);
      expect(Number.isInteger(c)).toBe(true);
      expect(o).toBeGreaterThanOrEqual(0);
      expect(o).toBeLessThan(0.25);
      expect(c * 0.25 + o).toBeCloseTo(x, 6);
    }
  });

  it("shifts grids by whole cells on a rebase, and refuses a cell that doesn't divide it", () => {
    expect(rebaseCells(1024, 0.2)).toBe(5120);
    expect(rebaseCells(-2048, 512)).toBe(-4);
    expect(rebaseCells(0, 3)).toBe(0);
    expect(() => rebaseCells(1024, 3)).toThrow(/doesn't divide/);
  });

  it("gives a kept view-projection the new origin's render space, so every point keeps its image", () => {
    // A perspective view-projection looking down −z from (100, 5, 300), column-major (render space of the old origin).
    const m = [1.2, 0, 0, 0, 0, 1.6, 0, 0, 0, 0, -1.001, -1, -120, -8, 299.7, 300.2];
    const kept = Float64Array.from(m);
    rebaseTransform(kept, 0, 1024, 0, -2048);
    const apply = (a: ArrayLike<number>, x: number, y: number, z: number) => [0, 1, 2, 3].map((r) => a[r]! * x + a[4 + r]! * y + a[8 + r]! * z + a[12 + r]!);
    // A world point at old render position p is at p − d in the new render space.
    for (const [x, y, z] of [[10, 2, -40], [-300, 0, 5], [0, 0, 0]] as const) {
      const before = apply(m, x, y, z), after = apply(kept, x - 1024, y, z + 2048);
      after.forEach((v, i) => expect(v).toBeCloseTo(before[i]!, 6));
    }
    // At an offset, and no move leaves it as it was.
    const two = new Float32Array(32);
    two.set(m, 16);
    rebaseTransform(two, 16, 0, 0, 0);
    expect([...two.subarray(16)]).toEqual([...Float32Array.from(m)]);
  });
});
