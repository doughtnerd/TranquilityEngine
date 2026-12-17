// ADR 0781 §6 (wave 4, T18): cluster page residency through `ClusterStreaming`'s own interface, with a target that
// records what is placed and evicted and page sources whose reads land when the test lets them.
import { describe, expect, it } from "vitest";
import { defaultGraphics } from "../../core/graphics";
import type { ClusterPageSource } from "../../models/clusters/pageSource";
import type { ClusterMesh } from "../../models/clusters/types";
import { MARKS, marksWords } from "./layout";
import { ClusterStreaming, GRACE, type ClusterResidencyTarget } from "./streaming";

const MB = 1024 * 1024;

/** A page of a test mesh: its level, its dependencies (coarser pages) and its bytes. One group a page, group g on page g. */
type PageSpec = readonly [level: number, deps: readonly number[], bytes: number];

/** A mesh of `specs` pages; `inMemory` gives it `pageBytes` (each page filled with its index). */
function mesh(specs: readonly PageSpec[], inMemory: boolean): ClusterMesh {
  const n = specs.length;
  const byteLength = Uint32Array.from(specs, (s) => s[2]);
  const byteOffset = new Uint32Array(n);
  for (let p = 1; p < n; p++) byteOffset[p] = byteOffset[p - 1] + byteLength[p - 1];
  const dependencyStart = new Uint32Array(n + 1);
  specs.forEach((s, p) => (dependencyStart[p + 1] = dependencyStart[p] + s[1].length));
  const total = byteOffset[n - 1] + byteLength[n - 1];
  let pageBytes: Uint8Array | null = null;
  if (inMemory) {
    pageBytes = new Uint8Array(total);
    specs.forEach((_, p) => pageBytes!.fill(p, byteOffset[p], byteOffset[p] + byteLength[p]));
  }
  return {
    groups: { count: n, page: Uint32Array.from({ length: n }, (_, g) => g) },
    pages: { count: n, byteOffset, byteLength, level: Uint8Array.from(specs, (s) => s[0]), dependencyStart, dependencies: Uint32Array.from(specs.flatMap((s) => s[1])) },
    pageBytes,
  } as unknown as ClusterMesh;
}

/**
 * A binary DAG: page 0 the root (level 2), pages 1–2 (level 1) made from it, pages 3–4 refining 1 and 5–6 refining 2
 * (level 0), each page `bytes` bytes.
 */
const TREE = (bytes: number): PageSpec[] => [
  [2, [], bytes],
  [1, [0], bytes],
  [1, [0], bytes],
  [0, [1], bytes],
  [0, [1], bytes],
  [0, [2], bytes],
  [0, [2], bytes],
];

/** A target that keeps what is resident, with room for `capacity` bytes. */
function target(capacity = Infinity) {
  const resident = new Map<string, number>();
  const log: string[] = [];
  let used = 0;
  const t: ClusterResidencyTarget = {
    place(mesh, page, bytes) {
      if (used + bytes.byteLength > capacity) return false;
      used += bytes.byteLength;
      resident.set(`${mesh}:${page}`, bytes.byteLength);
      log.push(`place ${mesh}:${page}`);
      return true;
    },
    evict(mesh, page) {
      used -= resident.get(`${mesh}:${page}`)!;
      resident.delete(`${mesh}:${page}`);
      log.push(`evict ${mesh}:${page}`);
    },
  };
  return { t, resident, log, used: () => used };
}

/** A page source whose reads wait until `land` (all, or one page) or `fail`. */
function heldSource(m: ClusterMesh) {
  const waiting = new Map<number, { resolve: (b: Uint8Array) => void; reject: (e: Error) => void }>();
  const reads: number[] = [];
  const source: ClusterPageSource = {
    read(page, tag, landed) {
      reads.push(page);
      waiting.set(page, { resolve: (b) => landed(tag, b), reject: () => landed(tag, null) });
    },
  };
  const bytes = (page: number) => new Uint8Array(Math.min(16, m.pages.byteLength[page])).fill(page);
  return {
    source,
    reads,
    waiting: () => [...waiting.keys()].sort((a, b) => a - b),
    async land(page?: number) {
      for (const [p, w] of [...waiting]) {
        if (page !== undefined && p !== page) continue;
        waiting.delete(p);
        w.resolve(bytes(p));
      }
      await settle();
    },
    async fail(page: number) {
      waiting.get(page)!.reject(new Error("offline"));
      waiting.delete(page);
      await settle();
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

/** Marks for `groups` global groups: `drawn` and `wanted` groups set. */
function marks(groups: number, drawn: readonly number[], wanted: readonly number[] = []): Uint32Array {
  const words = new Uint32Array(marksWords(groups));
  for (const g of drawn) words[(g >> 5) * MARKS.PER_32 + MARKS.DRAWN] |= 1 << (g & 31);
  for (const g of wanted) words[(g >> 5) * MARKS.PER_32 + MARKS.WANTED] |= 1 << (g & 31);
  return words;
}

/** Every resident page's dependencies are resident (top-down), checked over `m`'s pages as mesh `id`. */
function expectTopDown(s: ClusterStreaming, id: number, m: ClusterMesh): void {
  const p = m.pages;
  for (let page = 0; page < p.count; page++) {
    if (!s.resident(id, page)) continue;
    for (let k = p.dependencyStart[page]; k < p.dependencyStart[page + 1]; k++) expect(s.resident(id, p.dependencies[k]), `page ${page} needs ${p.dependencies[k]}`).toBe(true);
  }
}

const residentPages = (s: ClusterStreaming, id: number, m: ClusterMesh) => Array.from({ length: m.pages.count }, (_, p) => p).filter((p) => s.resident(id, p));

/** `n` frames with no marks. */
const frames = (s: ClusterStreaming, n: number) => {
  for (let i = 0; i < n; i++) s.update();
};

describe("cluster streaming (ADR 0781 §6)", () => {
  it("places an in-memory mesh's pages coarsest first, as many as the budget has room for, roots always", () => {
    const m = mesh(TREE(100), true);
    const all = target();
    const s = new ClusterStreaming(all.t, { groups: 64, budgetBytes: 10_000 });
    expect(s.addMesh(0, m, 0, null)).toBe(true);
    expect(all.log).toEqual(["place 0:0", "place 0:1", "place 0:2", "place 0:3", "place 0:4", "place 0:5", "place 0:6"]);

    const some = target();
    const tight = new ClusterStreaming(some.t, { groups: 64, budgetBytes: 350 });
    tight.addMesh(0, m, 0, null);
    expect(residentPages(tight, 0, m)).toEqual([0, 1, 2]);
    expect(tight.stats.residentBytes).toBe(300);

    // The root goes in over any budget: without it nothing draws.
    const none = target();
    const zero = new ClusterStreaming(none.t, { groups: 64, budgetBytes: 0 });
    zero.addMesh(0, m, 0, null);
    expect(residentPages(zero, 0, m)).toEqual([0]);
  });

  it("refuses a mesh whose roots the pool can't hold, keeping nothing of it", () => {
    const m = mesh([[1, [], 100], [1, [], 100], [0, [0, 1], 100]], true);
    const small = target(150);
    const s = new ClusterStreaming(small.t, { groups: 64, budgetBytes: 1000 });
    expect(s.addMesh(3, m, 10, null)).toBe(false);
    expect(s.resident(3, 0)).toBe(false);
    expect(s.stats.residentBytes).toBe(0);
    // Its groups mark nothing.
    s.marks(marks(64, [10], [12]));
    expect(small.log).toEqual(["place 3:0"]);
  });

  it("loads top-down by range: the roots first, a wanted page only once what it depends on is resident", async () => {
    const m = mesh(TREE(100), false);
    const held = heldSource(m);
    const tg = target();
    const s = new ClusterStreaming(tg.t, { groups: 64, budgetBytes: 10_000 });
    s.addMesh(0, m, 20, held.source);
    expect(held.reads).toEqual([0]); // the root, fetched
    s.update();
    expect(s.resident(0, 0)).toBe(false); // not landed: the mesh draws nothing yet
    await held.land();
    s.update();
    expect(residentPages(s, 0, m)).toEqual([0]);

    // Group 23 (page 3) is wanted; page 1, which it depends on, is fetched first.
    s.marks(marks(64, [20], [23]));
    expect(held.waiting()).toEqual([1]);
    await held.land();
    s.update();
    expect(residentPages(s, 0, m)).toEqual([0, 1]);
    expectTopDown(s, 0, m);
    // Wanted again: now page 3 itself.
    s.marks(marks(64, [21], [23]));
    expect(held.waiting()).toEqual([3]);
    await held.land();
    s.update();
    expect(residentPages(s, 0, m)).toEqual([0, 1, 3]);
    expectTopDown(s, 0, m);
    expect(s.stats).toMatchObject({ residentPages: 3, residentBytes: 300, inFlight: 0, loaded: 3 });
  });

  it("streams a mesh opened by range from its own pageSource when it is given no source", async () => {
    const m = mesh(TREE(100), false);
    const held = heldSource(m);
    const opened = { ...m, pageSource: held.source };
    const tg = target();
    const s = new ClusterStreaming(tg.t, { groups: 64, budgetBytes: 10_000 });
    expect(s.addMesh(0, opened, 0, null)).toBe(true);
    expect(held.reads).toEqual([0]);
    await held.land();
    s.update();
    expect(residentPages(s, 0, m)).toEqual([0]);
  });

  it("places a wanted page of an in-memory mesh at the next update, without waiting for a promise", () => {
    const m = mesh(TREE(100), true);
    const tg = target();
    const s = new ClusterStreaming(tg.t, { groups: 64, budgetBytes: 100 });
    s.addMesh(0, m, 0, null);
    expect(residentPages(s, 0, m)).toEqual([0]);
    s.budgetBytes = 10_000;
    s.marks(marks(64, [0], [1]));
    s.update(); // no await between the marks and the update
    expect(residentPages(s, 0, m)).toEqual([0, 1]);
    // Many fetches through one slot: it is freed by each update and taken again by the next marks.
    const one = new ClusterStreaming(target().t, { groups: 64, budgetBytes: 100, maxInFlight: 1 });
    one.addMesh(0, m, 0, null);
    one.budgetBytes = 10_000;
    for (const g of [1, 2, 3, 4, 5, 6]) {
      one.marks(marks(64, [0], [g]));
      one.update();
    }
    expect(residentPages(one, 0, m)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(one.stats).toMatchObject({ inFlight: 0, loaded: 6 });
  });

  it("evicts least recently drawn first and, among equals, the finest level, never what is drawn, depended on or a root", async () => {
    const m = mesh(TREE(100), true);
    const tg = target();
    const s = new ClusterStreaming(tg.t, { groups: 64, budgetBytes: 10_000 });
    s.addMesh(0, m, 0, null); // all 7 resident
    s.budgetBytes = 700;
    frames(s, GRACE + 1);
    // Frame a: pages 3 and 5 drawn; frame b: page 6 drawn (and 4 nowhere).
    s.marks(marks(64, [3, 5]));
    s.update();
    s.marks(marks(64, [6]));
    s.update();
    // Room for 1 page: 4 goes (never drawn since placed: the least recent).
    s.budgetBytes = 600;
    s.update();
    expect(tg.log.filter((l) => l.startsWith("evict"))).toEqual(["evict 0:4"]);
    // Two fewer: 3 (drawn in frame a), then 1, free once 3 and 4 are gone and never drawn since placed; 5 and 6 are
    // more recent.
    s.budgetBytes = 400;
    s.update();
    expect(tg.log.filter((l) => l.startsWith("evict"))).toEqual(["evict 0:4", "evict 0:3", "evict 0:1"]);
    expectTopDown(s, 0, m);
    // Nothing but 5 may go now: 2 holds 6, and 6 was drawn in the latest marks.
    s.budgetBytes = 0;
    s.update();
    expect(residentPages(s, 0, m)).toEqual([0, 2, 6]);
    expectTopDown(s, 0, m);
    // Marks that no longer draw 6: it goes, then 2; the root stays.
    s.marks(marks(64, [0]));
    frames(s, GRACE + 1);
    expect(residentPages(s, 0, m)).toEqual([0]);
    expect(s.stats.residentBytes).toBe(100);
  });

  it("evicts the finest pages first among those drawn as long ago, even when a coarser one is free", () => {
    const m = mesh(TREE(100), true);
    const tg = target();
    const s = new ClusterStreaming(tg.t, { groups: 64, budgetBytes: 10_000 });
    s.addMesh(0, m, 0, null);
    frames(s, GRACE + 1);
    s.marks(marks(64, [0]));
    s.update();
    s.budgetBytes = 300;
    s.update();
    expect(tg.log.filter((l) => l.startsWith("evict"))).toEqual(["evict 0:3", "evict 0:4", "evict 0:5", "evict 0:6"]);
    expect(residentPages(s, 0, m)).toEqual([0, 1, 2]);
  });

  it("evicts nothing before the first marks come back", () => {
    const tg = target();
    const s = new ClusterStreaming(tg.t, { groups: 64, budgetBytes: 10_000 });
    s.addMesh(0, mesh(TREE(100), true), 0, null);
    s.budgetBytes = 0;
    frames(s, GRACE + 1);
    expect(s.stats.residentPages).toBe(7);
  });

  it("drops an arriving page that has no room within the budget: its coarser cluster keeps drawing", async () => {
    const m = mesh(TREE(100), false);
    const held = heldSource(m);
    const tg = target();
    const s = new ClusterStreaming(tg.t, { groups: 64, budgetBytes: 250 });
    s.addMesh(0, m, 0, held.source);
    await held.land();
    s.update();
    s.marks(marks(64, [0], [1, 2]));
    await held.land();
    s.update();
    // Page 1 fits (200 of 250); page 2 doesn't, and nothing can go (1 is fresh, 0 a root).
    expect(residentPages(s, 0, m)).toEqual([0, 1]);
    expect(s.stats.dropped).toBe(1);
    // Wanted again once page 1 is no longer drawn and old enough: 1 goes, 2 comes.
    frames(s, GRACE + 1);
    s.marks(marks(64, [0], [2]));
    await held.land();
    s.update();
    expect(residentPages(s, 0, m)).toEqual([0, 2]);
    expect(tg.log).toEqual(["place 0:0", "place 0:1", "evict 0:1", "place 0:2"]);
  });

  it("keeps a page a travelling page depends on, and evicts to make room in the pool when it is fragmented", async () => {
    const m = mesh(TREE(100), false);
    const held = heldSource(m);
    const tg = target(300);
    const s = new ClusterStreaming(tg.t, { groups: 64, budgetBytes: 10_000 });
    s.addMesh(0, m, 0, held.source);
    await held.land();
    s.update();
    s.marks(marks(64, [0], [1, 2]));
    await held.land();
    s.update();
    frames(s, GRACE + 1);
    // 3 travels and holds 1; 2 is free to go when the pool (300 bytes) refuses 3.
    s.marks(marks(64, [0], [3]));
    expect(held.waiting()).toEqual([3]);
    s.budgetBytes = 0; // nothing may go but what nothing holds: 2
    s.update();
    expect(residentPages(s, 0, m)).toEqual([0, 1]);
    s.budgetBytes = 10_000;
    await held.land();
    s.update();
    expect(residentPages(s, 0, m)).toEqual([0, 1, 3]);
    expectTopDown(s, 0, m);
  });

  it("fetches at most maxInFlight pages at once, and asks again for a page whose fetch failed", async () => {
    const m = mesh([[1, [], 10], ...Array.from({ length: 8 }, (): PageSpec => [0, [0], 10])], false);
    const held = heldSource(m);
    const s = new ClusterStreaming(target().t, { groups: 64, budgetBytes: 10_000, maxInFlight: 3 });
    s.addMesh(0, m, 0, held.source);
    await held.land();
    s.update();
    s.marks(marks(64, [0], [1, 2, 3, 4, 5, 6, 7, 8]));
    expect(held.waiting()).toEqual([1, 2, 3]);
    s.update();
    s.marks(marks(64, [0], [1, 2, 3, 4, 5, 6, 7, 8]));
    expect(held.reads).toEqual([0, 1, 2, 3]); // nothing more while three travel
    await held.fail(2);
    await held.land();
    s.update();
    expect(s.stats.dropped).toBe(1);
    expect(residentPages(s, 0, m)).toEqual([0, 1, 3]);
    s.marks(marks(64, [0], [2]));
    expect(held.waiting()).toEqual([2]);
  });

  it("ignores a fetch that lands after its mesh was removed, even with a new mesh under the same handle", async () => {
    const a = mesh(TREE(100), false);
    const held = heldSource(a);
    const tg = target();
    const s = new ClusterStreaming(tg.t, { groups: 64, budgetBytes: 10_000 });
    s.addMesh(0, a, 0, held.source);
    s.removeMesh(0);
    const b = mesh(TREE(100), true);
    s.addMesh(0, b, 0, null);
    tg.log.length = 0;
    await held.land();
    s.update();
    expect(tg.log).toEqual([]);
    expect(s.stats.inFlight).toBe(0);
    expect(s.stats.residentPages).toBe(7);
  });

  for (const tier of defaultGraphics().tiers) {
    it(`stays within the ${tier.name} tier's ${tier.clusterMemory} MB however much is wanted`, async () => {
      // A 1 MB root and 64 pages of 16 MB refining it: the tier holds (clusterMemory − 1) / 16 of them.
      const m = mesh([[1, [], 1 * MB], ...Array.from({ length: 64 }, (): PageSpec => [0, [0], 16 * MB])], false);
      const held = heldSource(m);
      const s = new ClusterStreaming(target().t, { groups: 128, budgetBytes: tier.clusterMemory * MB, maxInFlight: 64 });
      s.addMesh(0, m, 0, held.source);
      await held.land();
      s.update();
      for (let round = 0; round < 3; round++) {
        s.marks(marks(128, [0], Array.from({ length: 64 }, (_, i) => i + 1)));
        await held.land();
        s.update();
        frames(s, GRACE + 1);
        expect(s.stats.residentBytes).toBeLessThanOrEqual(tier.clusterMemory * MB);
        expectTopDown(s, 0, m);
      }
      expect(s.stats.residentPages - 1).toBe(Math.floor((tier.clusterMemory - 1) / 16));
    });
  }
});
