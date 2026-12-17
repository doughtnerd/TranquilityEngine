// ADR 0786 §1.5: asset residency: shared loads, reference counts across cells, idle assets kept as a cache until the
// budget is passed, then evicted oldest first after their grace period; failures; a tick that allocates nothing.
import { describe, expect, it } from "vitest";
import { AssetResidency, type AssetLoadPort } from "./assetResidency";
import { allocationsIn } from "../../tests/allocationProfile";

const paths = ["a.glb", "b.glb", "tex.png", "c.glb", "d.glb"];

class Port implements AssetLoadPort {
  readonly loads: string[] = [];
  readonly released: string[] = [];
  readonly waiting = new Map<string, { resolve: (n: number) => void; reject: (e: Error) => void }>();
  load(path: string): Promise<number> {
    this.loads.push(path);
    return new Promise((resolve, reject) => this.waiting.set(path, { resolve, reject }));
  }
  release(path: string): void {
    this.released.push(path);
  }
  finish(path: string, bytes: number): void {
    this.waiting.get(path)!.resolve(bytes);
    this.waiting.delete(path);
  }
}

const clock = { t: 0, now() { return this.t; } };
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("asset residency (ADR 0786 §1.5)", () => {
  it("loads an asset once for every cell that needs it, and resolves each cell when its assets are resident", async () => {
    const port = new Port();
    const r = new AssetResidency(paths, port, clock, { budgetBytes: 1000 });
    let firstReady = false, secondReady = false;
    void r.acquire([0, 2]).then(() => void (firstReady = true));
    void r.acquire([0, 1]).then(() => void (secondReady = true));
    expect(port.loads).toEqual(["a.glb", "tex.png", "b.glb"]);
    port.finish("a.glb", 100);
    port.finish("tex.png", 50);
    await flush();
    expect(firstReady).toBe(true);
    expect(secondReady).toBe(false);
    port.finish("b.glb", 10);
    await flush();
    expect(secondReady).toBe(true);
    expect(r.references(0)).toBe(2);
    expect(r.stats).toMatchObject({ bytesResident: 160, inUse: 3, idle: 0, loads: 3 });
    await r.acquire([0]); // resident: resolves at once, no load
    expect(port.loads.length).toBe(3);
  });

  it("keeps idle assets while under budget, then evicts the oldest past their grace when over it", async () => {
    const port = new Port();
    clock.t = 0;
    const r = new AssetResidency(paths, port, clock, { budgetBytes: 250, graceMs: 1000 });
    for (const [i, p] of paths.entries()) {
      void r.acquire([i]);
      port.finish(p, 100);
    }
    await flush();
    expect(r.stats.bytesResident).toBe(500);
    r.release([3]); // idle at t = 0
    clock.t = 100;
    r.release([1]); // idle at t = 100
    clock.t = 200;
    r.release([4]);
    r.release([0]);
    r.acquire([0]); // back in use before eviction: not evicted
    expect(r.stats).toMatchObject({ inUse: 2, idle: 3 });
    r.tick(); // over budget, but everything idle is within its grace
    expect(port.released).toEqual([]);
    clock.t = 1050;
    r.tick(); // c (idle since 0) passed its grace: out; b (since 100) still in grace
    expect(port.released).toEqual(["c.glb"]);
    clock.t = 2000;
    r.tick(); // b, then d: down to 200 bytes, within budget
    expect(port.released).toEqual(["c.glb", "b.glb", "d.glb"]);
    expect(r.stats).toMatchObject({ bytesResident: 200, idle: 0, evictions: 3 });
    expect(r.isResident(0)).toBe(true);
    // Under budget, idle assets stay cached.
    r.release([2]);
    clock.t = 10_000;
    r.tick();
    expect(r.isResident(2)).toBe(true);
    // An evicted asset loads again when a cell needs it.
    void r.acquire([1]);
    expect(port.loads.filter((p) => p === "b.glb").length).toBe(2);
  });

  it("rejects a cell whose asset fails, counts it, and tries again for the next cell", async () => {
    const port = new Port();
    const r = new AssetResidency(paths, port, clock, { budgetBytes: 1000 });
    const failed = r.acquire([3]);
    port.waiting.get("c.glb")!.reject(new Error("404"));
    await expect(failed).rejects.toThrow("404");
    expect(r.stats.failures).toBe(1);
    r.release([3]);
    void r.acquire([3]);
    expect(port.loads).toEqual(["c.glb", "c.glb"]);
    expect(() => r.release([4])).toThrow(/released more often than acquired/);
  });

  it("survives many idle and reuse cycles without its idle list overflowing, and its tick allocates nothing", async () => {
    const port = new Port();
    clock.t = 0;
    const r = new AssetResidency(paths, port, clock, { budgetBytes: 1e9, graceMs: 0 });
    for (const [i, p] of paths.entries()) {
      void r.acquire([i]);
      port.finish(p, 10);
    }
    await flush();
    const one = [1];
    for (let k = 0; k < 1000; k++) {
      r.release(one);
      r.acquire(one);
    }
    expect(r.stats.idle).toBe(0);
    r.release(one);
    const run = () => {
      for (let k = 0; k < 20_000; k++) r.tick();
    };
    run();
    // V8's tiering may show a few KB in one run; code that allocates each tick shows in every run.
    const runs: string[] = [];
    for (let k = 0; k < 5; k++) runs.push(JSON.stringify(await allocationsIn(/assetResidency\.ts/, run)));
    expect(runs).toContain("[]");
    expect(r.isResident(1)).toBe(true); // within budget
  });
});
