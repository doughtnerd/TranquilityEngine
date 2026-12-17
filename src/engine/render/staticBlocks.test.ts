// ADR 0786 §1.5, §1.6 (T14, the gather half): a cell's static rows as one block, one sink call a cell: added on its
// first show (prepared hidden), shown on the active layers, hidden and kept, removed on unload, refused and retried
// when a table is full; a row's render-space matrix holds metres however far its cell is.
import { describe, expect, it } from "vitest";
import type { CellRowsPort } from "../scene/partition/activation";
import type { LoadedCell } from "../scene/partition/cellLoader";
import { STATIC_ROW, StaticBlocks, staticRowLayer, staticRowMatrix, type StaticBlockAdd, type StaticBlockCell, type StaticBlockSink } from "./staticBlocks";

function recordingSink(capacity = Infinity) {
  const calls: string[] = [];
  let rows = 0;
  const held = new Map<number, number>();
  const sink: StaticBlockSink = {
    add: (b: StaticBlockAdd) => {
      if (rows + b.rows > capacity) {
        calls.push(`refuse ${b.cell}`);
        return false;
      }
      rows += b.rows;
      held.set(b.id, b.rows);
      calls.push(`add ${b.id} ${b.cell} ${b.rows} ${b.assets.join(",")}`);
      return true;
    },
    show: (id, layers) => void calls.push(`show ${id} ${layers}`),
    hide: (id) => void calls.push(`hide ${id}`),
    remove: (id) => {
      rows -= held.get(id) ?? 0;
      calls.push(`remove ${id}`);
    },
    ready: () => true,
  };
  return { sink, calls };
}

function cell(key: number, rows: number, origin: [number, number, number] = [0, 0, 0]): StaticBlockCell {
  const words = new Uint32Array(rows * STATIC_ROW.WORDS);
  return { key, header: { origin, layerRuns: [{ layer: 0, draws: rows - 1 }, { layer: 2, draws: 1 }] }, json: { statics: null }, draws: { words, floats: new Float32Array(words.buffer), rows } };
}

describe("static blocks, the gather half (ADR 0786 §1.5, T14)", () => {
  it("adds a cell's block once, shows it on the layers, hides it kept, and removes it on unload", () => {
    const { sink, calls } = recordingSink();
    const blocks = new StaticBlocks(sink, () => ["a.glb#0"]);
    const port: CellRowsPort = { show: (c, layers) => blocks.show(c, layers), hide: (k) => blocks.hide(k) };
    const c = cell(7, 3) as unknown as LoadedCell;
    port.show(c, 0b101);
    port.hide(7);
    port.show(c, 0b001);
    expect(blocks.ready(7)).toBe(true);
    blocks.release(7);
    expect(calls).toEqual(["add 1 7 3 a.glb#0", "show 1 5", "hide 1", "show 1 1", "hide 1", "remove 1"]);
    expect(blocks.stats).toEqual({ blocks: 0, shown: 0, refused: 0 });
  });

  it("counts a refused block and tries it again on its next show", () => {
    const { sink, calls } = recordingSink(4);
    const blocks = new StaticBlocks(sink, () => []);
    blocks.show(cell(1, 3), 1);
    blocks.show(cell(2, 3), 1);
    expect(blocks.stats).toEqual({ blocks: 1, shown: 1, refused: 1 });
    blocks.release(1);
    blocks.show(cell(2, 3), 1);
    expect(calls.slice(-2)).toEqual(["add 2 2 3 ", "show 2 1"]);
    expect(blocks.ready(2)).toBe(true);
  });

  it("places a row from its cell's origin less the render origin, summed in doubles", () => {
    const c = cell(1, 1, [70_000.5, 2, -40_960.25]);
    const f = c.draws!.floats, m = STATIC_ROW.MATRIX;
    // Row-major 3 × 4: a 90° turn about y and a small offset from the cell's origin.
    f.set([0, 0, 1, 1.25, 0, 1, 0, 0.5, -1, 0, 0, -3], m);
    const out = new Float32Array(16);
    staticRowMatrix(f, 0, c.header.origin, [70_656, 0, -40_960], out, 0);
    expect(Array.from(out)).toEqual([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1.25 - 655.5, 2.5, -3.25, 1]);
  });

  it("finds a row's content layer from the runs", () => {
    const runs = cell(1, 4).header.layerRuns;
    expect([0, 1, 2, 3].map((r) => staticRowLayer(runs, r))).toEqual([0, 0, 0, 2]);
    expect(staticRowLayer(undefined, 3)).toBe(0);
  });
});
