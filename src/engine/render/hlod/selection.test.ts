// ADR 0786 §2.1 (T21): HLOD selection: the draw rule (never over shown cells, the finest layer whose proxies are all
// ready, a coarser proxy kept while finer ones load), the crossfade over hlodFadeFrames, and a frame that allocates
// nothing.
import { describe, expect, it } from "vitest";
import { steadyAllocations } from "../../tests/allocationProfile";
import { cellKey, cellKeyText } from "../../scene/partition/grid";
import { createPartitionService, type CellActivator, type CellLoader, type CellLoadSink, type HlodLoader, type HlodLoadSink } from "../../scene/partition/service";
import { CellStateCode, DEFAULT_BUDGETS, DEFAULT_PARTITION, PARTITION_FORMAT, type CellKey, type CellRecord, type HlodCellRecord, type PartitionManifest } from "../../scene/partition/types";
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
  readonly leaving = new Set<number>();
  cellShown(c: number): boolean {
    return this.shown.has(c);
  }
  proxyReady(h: number): boolean {
    return this.ready.has(h);
  }
  cellLeaving(c: number): boolean {
    return this.leaving.has(c);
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
    input.shown.add(cell(3, 3));
    input.leaving.add(cell(3, 3));
    const run = () => {
      s.select(input, 8);
      s.mayDeactivate(cell(3, 3));
    };
    for (let i = 0; i < 2000; i++) run();
    expect(await steadyAllocations(/render\/hlod\/selection\.ts/, run, { tries: 5 })).toEqual([]);
  });
});

// The fade-in hole (CM3 E1): a cell's content and its proxy crossfade in complement (0542 §4), so the cell is covered
// whole at every moment of a switch, both ways, and neither side is hidden before the other is whole.
describe("HLOD selection: a switch covers the cell throughout (ADR 0786 §2.1, 0542 §4)", () => {
  // Eight level-0 cells in a row along x (128 m each), a "near" proxy for each, loaded within 2 km.
  const rowSettings = { ...DEFAULT_PARTITION, enabled: true, levels: 1 };
  const rowCells: CellRecord[] = [];
  const rowProxies: HlodCellRecord[] = [];
  for (let x = 0; x < 8; x++) {
    const bounds = [x * 128, 0, 0, x * 128 + 128, 10, 128] as const;
    rowCells.push({ key: cellKeyText(cellKey(0, x, 0, 0), true), bounds: [...bounds], offset: 0, length: 0, assets: [], layers: [0] });
    rowProxies.push({ layer: 0, key: `0,${x},0`, bounds: [...bounds], offset: 0, length: 0 });
  }

  class Loads implements CellLoader, HlodLoader {
    sink!: CellLoadSink & HlodLoadSink;
    readonly cells = new Set<CellKey>();
    readonly proxies = new Set<number>();
    bind(sink: CellLoadSink | HlodLoadSink): void {
      this.sink = sink as CellLoadSink & HlodLoadSink;
    }
    load(key: number): void {
      this.cells.add(key);
    }
    cancel(key: number): void {
      this.cells.delete(key);
    }
    unload(): void {}
    finish(): void {
      for (const k of [...this.cells]) this.cells.delete(k), this.sink.loaded(k);
    }
  }
  class ProxyLoads extends Loads {
    override load(h: number): void {
      this.proxies.add(h);
    }
    override finish(): void {
      for (const h of [...this.proxies]) this.proxies.delete(h), this.sink.loaded(h);
    }
  }
  const instant: CellActivator = { activate: () => true, deactivate: () => true };

  /** The streaming service and the selection over the row, wired as the partition runtime wires them. */
  function streamed() {
    const selection = new HlodSelection({ settings: rowSettings, cells: rowCells, hlodCells: rowProxies, layers: [{ cells: 1 }] });
    const loads = new Loads(), proxyLoads = new ProxyLoads();
    const manifest: PartitionManifest = { format: PARTITION_FORMAT, settings: rowSettings, layers: [""], assets: [], cells: rowCells, hlodCells: rowProxies, sceneHash: "h" };
    const service = createPartitionService({
      manifest,
      budgets: { ...DEFAULT_BUDGETS },
      clock: { now: () => 0 },
      loader: loads,
      activator: instant,
      hlod: { layers: [{ cells: 1, loadRange: 2000 }], loader: proxyLoads },
      deactivation: selection,
    });
    const input: HlodSelectionInput = {
      cellShown: (c) => service.cellState(c) === CellStateCode.ACTIVE,
      proxyReady: (h) => service.hlodState(h) === CellStateCode.LOADED,
      cellLeaving: (c) => service.cellLeaving(c),
    };
    const source = service.source(1);
    const frame = (fadeFrames: number) => {
      service.tick(2);
      loads.finish();
      proxyLoads.finish();
      selection.select(input, fadeFrames);
    };
    return { selection, service, source, frame, shown: (c: number) => input.cellShown(c) };
  }

  /** Cell 0's coverage: its own content's fade while shown, plus its proxy's opacity. */
  const coverage = (s: HlodSelection, shown: boolean) => (shown ? s.cellFade[0]! : 0) + s.opacity[0]!;

  for (const fadeFrames of [8, 3, 0]) {
    it(`going far and coming back over ${fadeFrames} frames, the cell is covered whole at every frame`, () => {
      const { selection, source, frame, shown } = streamed();
      source.x = 64;
      source.z = 64; // inside cell 0
      for (let f = 0; f < 40; f++) frame(fadeFrames);
      expect(shown(0)).toBe(true);
      expect(selection.opacity[0]).toBe(0);

      // Far: past cell 0's unload band, within its proxy's load range.
      source.x = 1000;
      let hiddenAt = -1;
      for (let f = 0; f < 20; f++) {
        frame(fadeFrames);
        const isShown = shown(0);
        if (!isShown && hiddenAt < 0) hiddenAt = f;
        expect(coverage(selection, isShown), `far, frame ${f}`).toBeCloseTo(1, 6);
        if (!isShown) expect(selection.opacity[0], `far, frame ${f}: the cell went before its proxy was whole`).toBe(1);
      }
      // The cell stayed shown while the proxy faded in (a snap holds it one frame), then went.
      expect(hiddenAt).toBe(Math.max(fadeFrames, 1));

      // Back: the cell loads and shows; the proxy stays whole until then and fades out over it in complement.
      source.x = 64;
      let proxyGoneAt = -1;
      for (let f = 0; f < 20; f++) {
        frame(fadeFrames);
        const isShown = shown(0);
        if (selection.opacity[0] === 0 && proxyGoneAt < 0) proxyGoneAt = f;
        expect(coverage(selection, isShown), `back, frame ${f}`).toBeCloseTo(1, 6);
      }
      expect(proxyGoneAt).toBeGreaterThan(0);
      expect(selection.cellFade[0]).toBe(1);
    });
  }

  it("a leaving cell with no ready proxy over it may go at once; with one, it waits while the proxy fades in", () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers: [{ cells: 1 }] });
    const input = new Input();
    const c = cell(3, 3), near = proxy(0, 3, 3);
    input.shown.add(c);
    s.select(input, 8);
    input.leaving.add(c);
    expect(s.mayDeactivate(c)).toBe(true); // nothing to stand in for it: it goes as before
    input.leaving.delete(c);
    input.ready.add(near);
    s.select(input, 8);
    expect(s.mayDeactivate(c)).toBe(false); // a ready proxy: the first leaving frame waits for the rule
    input.leaving.add(c);
    s.select(input, 8);
    expect(s.opacity[near]).toBe(0.125);
    expect(s.cellFade[c]).toBe(0.875);
    expect(s.mayDeactivate(c)).toBe(false);
  });

  it("a leaving cell waits for a loaded proxy that is not ready to draw yet, and goes at once if it never will be", () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers: [{ cells: 1 }] });
    const c = cell(3, 3), near = proxy(0, 3, 3);
    const ready = new Set<number>(), coming = new Set<number>([near]);
    let leaving = false;
    const input: HlodSelectionInput = { cellShown: (i) => i === c, proxyReady: (h) => ready.has(h), proxyComing: (h) => coming.has(h), cellLeaving: (i) => leaving && i === c };
    s.select(input, 0);
    expect(s.mayDeactivate(c), "its first leaving frame waits too").toBe(false);
    leaving = true;
    for (let f = 0; f < 3; f++) {
      s.select(input, 0);
      expect([s.opacity[near], s.mayDeactivate(c)]).toEqual([0, false]); // the cell's own content still covers it
    }
    coming.delete(near);
    ready.add(near);
    s.select(input, 0);
    expect([s.opacity[near], s.mayDeactivate(c)]).toEqual([1, true]);
    ready.delete(near); // its entry could not be read: nothing will stand in for the cell
    s.select(input, 0);
    expect(s.mayDeactivate(c)).toBe(true);
  });

  it("names the proxy a cell's content crossfades with: the one of the largest opacity over it, none while none draws", () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers });
    const input = new Input();
    const c = cell(3, 3), near = proxy(0, 3, 3), mid = proxy(1, 0, 0);
    input.shown.add(c);
    s.select(input, 4);
    expect(s.cellProxy[c]).toBe(-1); // nothing draws over it
    // the cell leaves: its own proxy fades in over it
    input.ready.add(near);
    input.leaving.add(c);
    s.select(input, 4);
    expect([s.cellProxy[c], s.opacity[near], s.target[near], s.cellFade[c]]).toEqual([near, 0.25, 1, 0.75]);
    expect(s.cellProxy[cell(3, 4)]).toBe(-1); // (a neighbour's is not it)
    for (let f = 0; f < 3; f++) s.select(input, 4);
    expect([s.cellProxy[c], s.opacity[near], s.cellFade[c]]).toEqual([near, 1, 0]);
    // the layers above it take over (every mid proxy ready, so the far one is replaceable): the near one goes out as
    // the mid one comes in, and the cell's is whichever covers it more
    input.shown.delete(c);
    input.leaving.delete(c);
    input.ready.delete(near);
    for (let h = 0; h < hlodCells.length; h++) if (hlodCells[h]!.layer === 1) input.ready.add(h);
    s.select(input, 4);
    expect([s.opacity[near], s.opacity[mid], s.cellProxy[c]]).toEqual([0.75, 0.25, near]);
    s.select(input, 4);
    s.select(input, 4);
    expect([s.opacity[near], s.opacity[mid], s.cellProxy[c]]).toEqual([0.25, 0.75, mid]);
    // back in: the mid proxy goes out over the shown cell, then nothing is over it
    input.shown.add(c);
    for (let f = 0; f < 2; f++) s.select(input, 4);
    expect([s.cellProxy[c], s.target[mid], s.opacity[mid], s.cellFade[c]]).toEqual([mid, 0, 0.25, 0.75]);
    s.select(input, 4);
    expect([s.cellProxy[c], s.opacity[mid], s.cellFade[c]]).toEqual([-1, 0, 1]);
  });

  it("a leave reversed mid-fade runs back from where it is, still in complement", () => {
    const s = new HlodSelection({ settings: { cellSize: 128 }, cells, hlodCells, layers: [{ cells: 1 }] });
    const input = new Input();
    const c = cell(3, 3), near = proxy(0, 3, 3);
    input.shown.add(c);
    input.ready.add(near);
    input.leaving.add(c);
    for (let f = 0; f < 3; f++) s.select(input, 4);
    expect([s.opacity[near], s.cellFade[c]]).toEqual([0.75, 0.25]);
    input.leaving.delete(c); // wanted active again before it went
    s.select(input, 4);
    expect([s.opacity[near], s.cellFade[c]]).toEqual([0.5, 0.5]);
    expect(s.mayDeactivate(c)).toBe(false);
  });
});
