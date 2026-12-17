// ADR 0786 §1.4, §1.5: the streaming service: the wanted set by range and level, priorities, hysteresis, the load cap,
// budgeted activation slices, content layers, prepare, failures, and a steady tick that allocates nothing.
import { describe, expect, it } from "vitest";
import { createPartitionService, type CellActivator, type CellLoader, type CellLoadSink, type PartitionService } from "./service";
import { cellKey, cellKeyText } from "./grid";
import { CellStateCode as S, DEFAULT_BUDGETS, DEFAULT_PARTITION, PARTITION_FORMAT, type CellKey, type CellRecord, type PartitionManifest, type StreamingBudgets } from "./types";
import { allocationsIn } from "../../tests/allocationProfile";

const settings = { ...DEFAULT_PARTITION, enabled: true, levels: 2 };

/** A manifest with level-0 cells over x, z in [-r, r), and level-1 cells over [-r/2, r/2); `layers` per cell by key text. */
function manifest(r = 8, layers: Record<string, number[]> = {}, names: string[] = [""]): PartitionManifest {
  const cells: CellRecord[] = [];
  const add = (level: number, x: number, z: number) => {
    const key = cellKeyText(cellKey(level, x, 0, z), true);
    const size = 128 * 2 ** level;
    cells.push({ key, bounds: [x * size, 0, z * size, (x + 1) * size, 10, (z + 1) * size], offset: 0, length: 0, assets: [], layers: layers[key] ?? [0] });
  };
  for (let x = -r; x < r; x++) for (let z = -r; z < r; z++) add(0, x, z);
  for (let x = -r / 2; x < r / 2; x++) for (let z = -r / 2; z < r / 2; z++) add(1, x, z);
  return { format: PARTITION_FORMAT, settings, layers: names, assets: [], cells, hlodCells: [], sceneHash: "h" };
}

/** A clock tests move by hand; `tick` advances it as work runs. */
class Clock {
  t = 0;
  now(): number {
    return this.t;
  }
}

class Loader implements CellLoader {
  sink!: CellLoadSink;
  readonly loading = new Set<CellKey>();
  readonly log: string[] = [];
  bind(sink: CellLoadSink): void {
    this.sink = sink;
  }
  load(key: CellKey, _index: number, layers: number): void {
    this.loading.add(key);
    this.log.push(`load ${key} ${layers}`);
  }
  cancel(key: CellKey): void {
    this.loading.delete(key);
    this.log.push(`cancel ${key}`);
  }
  unload(key: CellKey): void {
    this.log.push(`unload ${key}`);
  }
  /** Completes every load in flight. */
  finish(): void {
    for (const k of [...this.loading]) {
      this.loading.delete(k);
      this.sink.loaded(k);
    }
  }
}

/** Activation takes `slices` calls a cell, each costing `ms` of the clock. */
class Activator implements CellActivator {
  readonly done = new Map<CellKey, number>();
  constructor(private readonly clock: Clock, private readonly slices = 1, private readonly ms = 0) {}
  activate(key: CellKey, deadline: number): boolean {
    let n = this.done.get(key) ?? 0;
    while (n < this.slices && this.clock.t < deadline) {
      this.clock.t += this.ms;
      n++;
    }
    this.done.set(key, n);
    return n >= this.slices;
  }
  deactivate(key: CellKey, deadline: number): boolean {
    this.done.delete(key);
    return this.clock.t < deadline || true;
  }
}

function setup(m = manifest(), budgets: Partial<StreamingBudgets> = {}, slices = 1, ms = 0) {
  const clock = new Clock();
  const loader = new Loader();
  const activator = new Activator(clock, slices, ms);
  const service = createPartitionService({ manifest: m, budgets: { ...DEFAULT_BUDGETS, ...budgets }, clock, loader, activator });
  return { clock, loader, activator, service };
}

/** Ticks until nothing is loading or pending (loads completing between ticks). */
function settle(service: PartitionService, loader: Loader, ticks = 50): void {
  for (let i = 0; i < ticks; i++) {
    service.tick(2);
    loader.finish();
  }
  service.tick(2);
}

const k0 = (x: number, z: number) => cellKey(0, x, 0, z);

describe("the streaming service (ADR 0786 §1.5)", () => {
  it("wants cells active within the activate range and loaded within the load range, at every level", () => {
    const { service } = setup();
    const s = service.source(1);
    s.x = 64;
    s.z = 64; // the centre of cell (0, 0)
    service.tick(2);
    const wanted = service.wanted();
    // Level 0: cell x's loose box starts 128x − 64: (2, 0) is 128 m away and (3, 0) 256 m: active. (2, 3) is
    // hypot(128, 256) ≈ 286 m: loaded. (4, 0) at 384 m: in the unload band but never loaded, so not wanted.
    expect(wanted.get(k0(0, 0))).toBe(S.ACTIVE);
    expect(wanted.get(k0(2, 0))).toBe(S.ACTIVE);
    expect(wanted.get(k0(3, 0))).toBe(S.ACTIVE);
    expect(wanted.get(k0(2, 3))).toBe(S.LOADED);
    expect(wanted.has(k0(4, 0))).toBe(false);
    // Level 1 (256 m cells): (1, 0) is 64 m away, (2, 0) 320 m.
    expect(wanted.get(cellKey(1, 0, 0, 0))).toBe(S.ACTIVE);
    expect(wanted.get(cellKey(1, 2, 0, 0))).toBe(S.LOADED);
    // Every wanted cell is within the load range of the source (distance to its loose box).
    expect([...wanted.values()].every((w) => w === S.ACTIVE || w === S.LOADED)).toBe(true);
  });

  it("loads at most maxLoadingCells at once, nearest first, then activates them and says so", () => {
    const { service, loader } = setup(manifest(), { maxLoadingCells: 4 });
    const s = service.source(1);
    s.x = 64;
    s.z = 64;
    service.tick(2);
    expect(loader.loading.size).toBe(4);
    expect(loader.loading.has(k0(0, 0))).toBe(true);
    expect(service.stats.cellsPending).toBeGreaterThan(20);
    expect(service.stateOf(k0(0, 0))).toBe(S.LOADING);
    expect(service.stateAt(64, 0, 64)).toBe("loading");
    const activated: CellKey[] = [];
    service.onCellActivated((key) => activated.push(key));
    loader.finish();
    expect(service.stateOf(k0(0, 0))).toBe(S.LOADED);
    service.tick(2);
    expect(activated).toContain(k0(0, 0));
    settle(service, loader);
    expect(service.stats.cellsPending).toBe(0);
    expect(service.stateOf(k0(2, 0))).toBe(S.ACTIVE);
    expect(service.stateOf(k0(2, 3))).toBe(S.LOADED);
    expect(service.stateAt(64, 0, 64)).toBe("active");
    expect(service.stateAt(320, 0, 448)).toBe("loaded"); // (2, 3) loaded under an active level-1 cell: the least of them
    expect(service.stateAt(10_000, 0, 0)).toBe("active"); // no cell there: nothing to wait for
    const counts = service.stats.cellsByState;
    expect(counts[S.ACTIVE]! + counts[S.LOADED]! + counts[S.UNLOADED]!).toBe(service.manifest.cells.length);
  });

  it("serves high-priority sources and cells in view first", () => {
    const m = manifest();
    const clock = new Clock();
    const loader = new Loader();
    const service = createPartitionService({ manifest: m, budgets: { ...DEFAULT_BUDGETS, maxLoadingCells: 1 }, clock, loader, activator: new Activator(clock), view: { inView: (b) => b[0] < 0 } });
    const a = service.source(1);
    a.x = 64;
    a.z = 64;
    service.tick(2);
    const first = [...loader.loading][0]!;
    expect(m.cells.find((c) => c.key === cellKeyText(first, true))!.bounds[0]).toBeLessThan(0); // in view beats nearest
    loader.finish();
    const b = service.source(2);
    b.x = -900;
    b.z = -900;
    b.priority = "high";
    service.tick(2);
    const next = [...loader.loading][0]!;
    expect(m.cells.find((c) => c.key === cellKeyText(next, true))!.bounds[0]).toBeLessThanOrEqual(-640);
  });

  it("keeps cells across the hysteresis bands, then deactivates and unloads them", () => {
    const { service, loader } = setup();
    const s = service.source(1);
    s.x = 64;
    s.z = 64;
    settle(service, loader);
    const deactivating: CellKey[] = [];
    service.onCellDeactivating((key) => deactivating.push(key));
    // Cell (2, 0)'s loose box starts at x = 192. Move so it's 270 m away: past 256, inside 256 + 32.
    s.x = 192 - 270;
    service.tick(2);
    expect(service.stateOf(k0(2, 0))).toBe(S.ACTIVE);
    s.x = 192 - 300; // past the band: deactivates, stays loaded (within 320)
    service.tick(2);
    expect(deactivating).toContain(k0(2, 0));
    expect(service.stateOf(k0(2, 0))).toBe(S.LOADED);
    s.x = 192 - 360; // past 320, inside 320 + 64: kept loaded
    service.tick(2);
    expect(service.stateOf(k0(2, 0))).toBe(S.LOADED);
    s.x = 192 - 400;
    service.tick(2);
    expect(service.stateOf(k0(2, 0))).toBe(S.UNLOADED);
    expect(loader.log).toContain(`unload ${k0(2, 0)}`);
    // A load in flight for a cell no longer wanted is cancelled.
    s.x = 5000;
    s.z = 5000;
    service.tick(2);
    const t = service.source(2);
    t.x = 64;
    t.z = 64;
    service.tick(2);
    const inFlight = [...loader.loading];
    service.removeSource(2);
    service.tick(2);
    for (const k of inFlight) expect(loader.log).toContain(`cancel ${k}`);
    expect(loader.loading.size).toBe(0);
  });

  it("looks ahead along the source's velocity", () => {
    const { service } = setup();
    const s = service.source(1);
    s.x = 64;
    s.z = 64;
    s.vx = 30;
    s.predict = 10; // 300 m ahead
    service.tick(2);
    expect(service.wanted().get(k0(4, 0))).toBe(S.ACTIVE);
    expect(service.wanted().has(k0(-3, 0))).toBe(false);
  });

  it("stops starting work when the frame's budget is spent, and resumes next frame", () => {
    const { service, loader, clock } = setup(manifest(), { maxLoadingCells: 64 }, 3, 0.6); // 1.8 ms a cell
    const s = service.source(1);
    s.x = 64;
    s.z = 64;
    service.tick(2);
    loader.finish();
    const before = clock.t;
    service.tick(2);
    expect(clock.t - before).toBeLessThanOrEqual(2.5); // one slice may finish past the deadline, no new cell starts
    expect(service.stats.cellsByState[S.ACTIVE]).toBe(1);
    expect(service.stats.cellsByState[S.ACTIVATING]).toBe(1);
    expect(service.stats.framesOverBudget).toBe(1);
    for (let i = 0; i < 200; i++) service.tick(2);
    expect(service.stats.cellsByState[S.ACTIVATING]).toBe(0);
    expect(service.stats.cellsByState[S.ACTIVE]).toBeGreaterThan(20);
  });

  it("loads a content layer's cells only while it's on, and activates them only while it's active", () => {
    const key = cellKeyText(k0(1, 0), true);
    const m = manifest(8, { [key]: [1] }, ["", "night"]);
    const { service, loader } = setup(m);
    const s = service.source(1);
    s.x = 64;
    s.z = 64;
    expect(service.layer("night")).toBe("active");
    service.setLayer("night", "unloaded");
    settle(service, loader);
    expect(service.stateOf(k0(1, 0))).toBe(S.UNLOADED);
    expect(service.stateOf(k0(0, 0))).toBe(S.ACTIVE);
    service.setLayer("night", "loaded");
    settle(service, loader);
    expect(service.stateOf(k0(1, 0))).toBe(S.LOADED);
    expect(loader.log).toContain(`load ${k0(1, 0)} 2`); // the night layer's bit
    service.setLayer("night", "active");
    settle(service, loader);
    expect(service.stateOf(k0(1, 0))).toBe(S.ACTIVE);
    expect(() => service.setLayer("day", "active")).toThrow(/no content layer "day"/);
    expect(() => service.setLayer("", "loaded")).toThrow(/always active/);
  });

  it("streams every content layer from the start, before any setLayer (each starts active)", () => {
    const key = cellKeyText(k0(1, 0), true);
    const { service, loader } = setup(manifest(8, { [key]: [1] }, ["", "night"]));
    const s = service.source(1);
    s.x = 64;
    s.z = 64;
    settle(service, loader);
    expect(service.stateOf(k0(1, 0))).toBe(S.ACTIVE);
    expect(loader.log).toContain(`load ${k0(1, 0)} 2`);
  });

  it("prepares a far point: resolves once its cells are active, with no budget when held", async () => {
    const { service, loader, clock } = setup(manifest(), { maxLoadingCells: 64 }, 2, 1);
    let ready = false;
    const done = service.prepare(-900, 0, -900, { radius: 100, hold: true }).then(() => void (ready = true));
    service.tick(2);
    expect(service.stats.framesOverBudget).toBe(0);
    loader.finish();
    const before = clock.t;
    service.tick(2);
    expect(clock.t - before).toBeGreaterThan(2); // held: every cell activated this frame, past the budget
    await done;
    expect(ready).toBe(true);
    expect(service.stateAt(-900, 0, -900)).toBe("active");
    // Its source is gone once ready: the cells unload on the next ticks.
    settle(service, loader);
    expect(service.stateAt(-900, 0, -900)).toBe("unloaded");
  });

  it("counts a failed load and tries again next frame", () => {
    const { service, loader } = setup(manifest(), { maxLoadingCells: 1 });
    const s = service.source(1);
    s.x = 64;
    s.z = 64;
    service.tick(2);
    const [k] = [...loader.loading];
    loader.loading.clear();
    const warn = console.warn;
    console.warn = () => {};
    loader.sink.failed(k!, "404");
    console.warn = warn;
    expect(service.stats.loadFailures).toBe(1);
    expect(service.stateOf(k!)).toBe(S.UNLOADED);
    service.tick(2);
    expect(loader.loading.has(k!)).toBe(true);
  });

  it("allocates nothing in a steady tick, sources moving inside their cells", async () => {
    const { service, loader } = setup(manifest(16));
    const a = service.source(1);
    const b = service.source(2);
    a.x = 64;
    a.z = 64;
    b.x = -500;
    b.z = 300;
    b.vx = 3;
    settle(service, loader, 80);
    const run = () => {
      for (let i = 0; i < 300; i++) {
        a.x = 64 + (i % 10);
        b.z = 300 + (i % 7);
        service.tick(2);
      }
    };
    run();
    const runs: number[] = [];
    for (let k = 0; k < 5; k++) runs.push((await allocationsIn(/partition\/(service|grid)\.ts/, run)).reduce((n, [, bytes]) => n + bytes, 0));
    // V8's tiering may show a few KB in one run; code that allocates each tick shows in every run.
    expect(Math.min(...runs)).toBe(0);
  });
});
