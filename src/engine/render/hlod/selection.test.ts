// ADR 0786 §2.1 (T21): HLOD selection: the draw rule (never over shown cells, the finest layer whose proxies are all
// ready, a coarser proxy kept while finer ones load), the crossfade over hlodFadeFrames, and a frame that allocates
// nothing.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { cellKey, cellKeyText } from "../../scene/partition/grid";
import type { HlodCellRecord } from "../../scene/partition/types";
import { HlodSelection, type HlodSelectionInput } from "./selection";

// Partition cells over x, z in [0, 8) (128 m); "near" proxies one per cell, "mid" 4 × 4 cells, "far" 8 × 8 (one).
const cells: { key: string }[] = [];
for (let x = 0; x < 8; x++) for (let z = 0; z < 8; z++) cells.push({ key: cellKeyText(cellKey(0, x, 0, z), true) });
const hlodCells: HlodCellRecord[] = [];
const add = (layer: number, x: number, z: number) => hlodCells.push({ layer, key: `${layer},${x},${z}`, bounds: [0, 0, 0, 0, 0, 0], offset: 0, length: 0 });
for (let x = 0; x < 8; x++) for (let z = 0; z < 8; z++) add(0, x, z);
for (let x = 0; x < 2; x++) for (let z = 0; z < 2; z++) add(1, x, z);
add(2, 0, 0);
const layers = [{ cells: 1 }, { cells: 4 }, { cells: 8 }];
const FAR = hlodCells.length - 1;
const proxy = (layer: number, x: number, z: number) => hlodCells.findIndex((c) => c.key === `${layer},${x},${z}`);
const cell = (x: number, z: number) => cells.findIndex((c) => c.key === `0,${x},${z}`);

/** An input whose shown cells and ready proxies tests set. */
class Input implements HlodSelectionInput {
  readonly shown = new Set<number>();
  readonly ready = new Set<number>();
  cellShown(c: number): boolean {
    return this.shown.has(c);
  }
  proxyReady(h: number): boolean {
    return this.ready.has(h);
  }
}

const drawnKeys = (s: HlodSelection) => hlodCells.flatMap((c, h) => (s.drawing(h) ? [c.key] : [])).sort();

describe("HLOD selection (ADR 0786 §2.1)", () => {
  it("draws the far proxy alone while it is the only one loaded", () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers });
    const input = new Input();
    input.ready.add(FAR);
    s.select(input, 0);
    expect(drawnKeys(s)).toEqual(["2,0,0"]);
    expect(s.drawn).toBe(1);
  });

  it("keeps a coarser proxy while any finer one under it is still loading, then gives way to the finer layer", () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers });
    const input = new Input();
    input.ready.add(FAR);
    for (let h = 0; h < hlodCells.length; h++) if (hlodCells[h]!.layer === 1 && hlodCells[h]!.key !== "1,1,1") input.ready.add(h);
    s.select(input, 0);
    expect(drawnKeys(s)).toEqual(["2,0,0"]); // one mid proxy is missing: no hole, the far proxy stays
    input.ready.add(proxy(1, 1, 1));
    s.select(input, 0);
    expect(drawnKeys(s)).toEqual(["1,0,0", "1,0,1", "1,1,0", "1,1,1"]);
    // All near proxies under mid 0,0 ready: they draw there; the other mid cells stay.
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) input.ready.add(proxy(0, x, z));
    s.select(input, 0);
    expect(drawnKeys(s)).toEqual([...Array.from({ length: 16 }, (_, i) => `0,${i >> 2},${i & 3}`), "1,0,1", "1,1,0", "1,1,1"].sort());
  });

  it("never draws a proxy over a shown cell: its ancestors give way and its siblings draw around the cell", () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers });
    const input = new Input();
    for (let h = 0; h < hlodCells.length; h++) input.ready.add(h);
    input.shown.add(cell(1, 2));
    s.select(input, 0);
    const drawn = drawnKeys(s);
    expect(drawn).not.toContain("0,1,2");
    expect(drawn).not.toContain("1,0,0");
    expect(drawn).not.toContain("2,0,0");
    // Every near proxy is ready, so the near layer covers the rest: the other 63 cells.
    expect(drawn).toHaveLength(63);
    expect(drawn.every((k) => k.startsWith("0,"))).toBe(true);
    // With only mid 0,0's near proxies ready, the other mid proxies cover the rest.
    for (let h = 0; h < hlodCells.length; h++) if (hlodCells[h]!.layer === 0 && !/^0,[0-3],[0-3]$/.test(hlodCells[h]!.key)) input.ready.delete(h);
    s.select(input, 0);
    expect(drawnKeys(s)).toEqual([...Array.from({ length: 16 }, (_, i) => `0,${i >> 2},${i & 3}`).filter((k) => k !== "0,1,2"), "1,0,1", "1,1,0", "1,1,1"].sort());
  });

  it("a cell not shown yet (loading, or rows not warmed) leaves its proxy drawn", () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers: [{ cells: 1 }] });
    const input = new Input();
    const near = proxy(0, 3, 3);
    input.ready.add(near);
    s.select(input, 0);
    expect(s.drawing(near)).toBe(true);
    input.shown.add(cell(3, 3));
    s.select(input, 0);
    expect(s.drawing(near)).toBe(false);
  });

  it("crossfades over the given frames, both ways, and snaps with 0", () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers });
    const input = new Input();
    input.ready.add(FAR);
    const seen: number[] = [];
    for (let f = 0; f < 5; f++) {
      s.select(input, 4);
      seen.push(s.opacity[FAR]!);
    }
    expect(seen).toEqual([0.25, 0.5, 0.75, 1, 1]);
    input.ready.delete(FAR);
    s.select(input, 4);
    expect(s.opacity[FAR]).toBe(0.75);
    expect(s.drawing(FAR)).toBe(true); // still drawn while it fades out
    s.select(input, 0);
    expect(s.opacity[FAR]).toBe(0);
    expect(s.drawn).toBe(0);
  });

  it("allocates nothing in a frame", async () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers });
    const input = new Input();
    for (let h = 0; h < hlodCells.length; h++) input.ready.add(h);
    input.shown.add(cell(1, 2));
    const run = () => {
      for (let i = 0; i < 300; i++) s.select(input, 8);
    };
    run();
    const runs: number[] = [];
    for (let k = 0; k < 5; k++) runs.push((await allocationsIn(/render\/hlod\/selection\.ts/, run)).reduce((n, [, bytes]) => n + bytes, 0));
    expect(Math.min(...runs)).toBe(0);
  });
});
