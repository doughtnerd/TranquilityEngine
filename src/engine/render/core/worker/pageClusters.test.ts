// What the worker's core says of its cluster store, on the page (task W12b, protocol 13): `pageClusters.ts`. The rows'
// side is in `frame/clusterRows.test.ts`, the worker's in `workerStores.test.ts`, both together in `workerWorld.test.ts`.
import { describe, expect, it } from "vitest";
import { clusterPageKey, PageClusters } from "./pageClusters";
import type { WorkerClusterStore } from "./protocol";

const store = (said: Partial<WorkerClusterStore> = {}): WorkerClusterStore => ({ lost: 0, marks: 0, wanted: 0, limit: 0, waiting: 0, refusedRecords: null, refusedPages: null, unwrittenPages: null, ...said });
/** A handle of a row used many times. */
const MODEL = 0xffc00007;

function told(c: PageClusters): unknown[][] {
  const out: unknown[][] = [];
  c.take((what, model, page) => out.push([what, model, page]));
  return out;
}

describe("PageClusters", () => {
  it("says each refusal once, by model and page, and not of bytes handed over again since", () => {
    const c = new PageClusters();
    c.records.committed(MODEL);
    for (const page of [0, 1, 70_000]) c.pages.committed(clusterPageKey(MODEL, page));
    expect([c.waits(), c.refused]).toEqual([true, false]);
    c.sent(1);
    const refused = store({ refusedPages: [clusterPageKey(MODEL, 70_000)], unwrittenPages: [clusterPageKey(MODEL, 1)] });
    c.answered(1, refused);
    expect(c.refused).toBe(true);
    expect(told(c)).toEqual([
      ["unwritten", MODEL, 1],
      ["full", MODEL, 70_000],
    ]);
    expect([told(c), c.refused, c.waits()]).toEqual([[], false, false]);
    c.sent(2);
    c.answered(2, refused); // (named until the page's answer reached the worker)
    expect(c.refused).toBe(false);
    c.pages.committed(clusterPageKey(MODEL, 1)); // handed over again
    c.sent(3);
    c.answered(2, refused);
    expect(c.refused).toBe(false);
    c.answered(3, store({ refusedRecords: [MODEL] })); // (taken before: records are answered for once)
    expect([c.refused, c.waits()]).toEqual([false, false]);
  });

  it("tells of a page the worker's device did not write when nothing else was refused, so it is sent again (K67)", () => {
    const c = new PageClusters();
    c.pages.committed(clusterPageKey(MODEL, 5));
    c.sent(1);
    c.answered(1, store({ unwrittenPages: [clusterPageKey(MODEL, 5)] }));
    expect(c.refused).toBe(true);
    expect(told(c)).toEqual([["unwritten", MODEL, 5]]);
    expect([c.refused, c.waits()]).toEqual([false, false]);
  });

  it("knows of nothing on its way that it is in while the worker holds bytes its core has yet to take, and hears what becomes of them (K57)", () => {
    const c = new PageClusters();
    c.records.committed(MODEL);
    c.pages.committed(clusterPageKey(MODEL, 0));
    c.sent(1);
    c.answered(1, store({ waiting: 1 }));
    expect([c.unanswered(MODEL, 0), c.refused]).toEqual([true, false]);
    c.sent(2);
    c.answered(2, store({ refusedPages: [clusterPageKey(MODEL, 0)] }));
    expect([c.unanswered(MODEL, 0), told(c)]).toEqual([true, [["full", MODEL, 0]]]);
    // handed over again, and taken: the frame built before that was known is followed by one more
    c.pages.committed(clusterPageKey(MODEL, 0));
    expect(c.unanswered(MODEL, 0)).toBe(true);
    c.sent(3);
    c.answered(3, store());
    expect(c.waits()).toBe(true);
    expect(c.unanswered(MODEL, 0)).toBe(false);
    c.sent(4);
    expect(c.waits()).toBe(false);
  });

  it("forgets the pages of a model freed, and waits while the worker has bytes to hand its core", () => {
    const c = new PageClusters();
    c.pages.committed(clusterPageKey(MODEL, 3));
    c.pages.committed(clusterPageKey(MODEL + 1, 3));
    c.pages.freedOf(MODEL);
    c.sent(1);
    c.answered(1, store({ waiting: 2, refusedPages: [clusterPageKey(MODEL, 3)] }));
    expect([c.refused, c.waits()]).toEqual([false, true]);
    c.answered(2, null);
    expect(c.waits()).toBe(false);
  });

  it("counts a pool lost, but not the count another core begins with, whose answers alone say anything after `again`", () => {
    const c = new PageClusters();
    c.sent(1);
    c.answered(1, store({ lost: 4, limit: 100 }));
    expect([c.lost, c.limit]).toEqual([0, 100]);
    c.answered(2, store({ lost: 5, limit: 100 }));
    expect(c.lost).toBe(1);
    c.sent(5);
    c.again();
    expect(c.answered(5, store({ lost: 9, limit: 100 })), "a frame before").toBe(false);
    expect([c.lost, c.limit]).toEqual([1, 0]);
    expect(c.answered(6, store({ lost: 0, limit: 200 }))).toBe(true);
    expect([c.lost, c.limit]).toEqual([1, 200]);
  });

  it("knows a cluster kernel refused for as long as the worker's answers say so, and of another core by its own answers alone (FX36)", () => {
    const c = new PageClusters();
    expect(c.kernelsRefused).toBe(false);
    c.sent(1);
    c.kernels(1, true);
    expect(c.kernelsRefused).toBe(true);
    c.sent(2);
    c.again(); // another device: nothing is known of it
    expect(c.kernelsRefused).toBe(false);
    c.kernels(2, true); // (the device before's)
    expect(c.kernelsRefused).toBe(false);
    c.kernels(3, true);
    expect(c.kernelsRefused).toBe(true);
    c.kernels(4, false);
    expect(c.kernelsRefused).toBe(false);
  });
});
