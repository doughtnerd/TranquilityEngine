// ADR 0786 §1.7 `stats` (T30): the counters fold the service's cell states and take the pool's, residency's, the
// loader's and the freezer's numbers in place; the Profiler's rows show them.
import { describe, expect, it } from "vitest";
import { createPartitionStats, partitionStatsRows, refreshPartitionStats } from "./stats";
import { CellStateCode as S, type PartitionStats } from "./types";

describe("partition stats (ADR 0786 §1.7, T30)", () => {
  it("folds cell states and takes every source's counters, in place", () => {
    const byState = new Uint32Array(6);
    byState[S.UNLOADED] = 10;
    byState[S.LOADING] = 2;
    byState[S.LOADED] = 3;
    byState[S.ACTIVATING] = 1;
    byState[S.ACTIVE] = 4;
    byState[S.DEACTIVATING] = 1;
    const service: PartitionStats = { cellsByState: byState, framesOverBudget: 7, cellsPending: 5, poolMisses: 0, bytesResident: 0, loadFailures: 1 };
    const out = createPartitionStats();
    const same = out;
    refreshPartitionStats(out, {
      service,
      pool: { hits: 9, misses: 3, dropped: 0, pooledBytes: 0, outstanding: 2 },
      residency: { bytesResident: 5000, inUse: 6, idle: 2, loads: 8, evictions: 0, failures: 0 },
      loader: { loads: 4, failures: 0, cancels: 0, bytesLoaded: 1000 },
      frozenBodies: 2,
      hlod: { loaded: 5, drawn: 3, bytes: 500 },
      recycle: { made: 4, parked: 6, reused: 5, refused: 1, pooled: 2 },
    });
    expect(out).toBe(same);
    expect(out).toEqual({ unloaded: 10, loading: 2, loaded: 5, active: 4, cellsPending: 5, framesOverBudget: 7, frameMs: 0, poolMisses: 3, bytesResident: 6500, assetsInUse: 6, assetsIdle: 2, loadFailures: 1, frozenBodies: 2, hlodLoaded: 5, hlodDrawn: 3, recycleReused: 5, recycleMade: 4, recycleRefused: 1, recyclePooled: 2 });
    expect([service.poolMisses, service.bytesResident]).toEqual([3, 6500]); // the service's own counters agree
    refreshPartitionStats(out, { service, pool: { hits: 0, misses: 0, dropped: 0, pooledBytes: 0, outstanding: 0 }, residency: null, loader: null, frozenBodies: 0 });
    expect([out.bytesResident, out.assetsInUse, out.assetsIdle, out.hlodLoaded, out.hlodDrawn, out.recycleReused, out.recyclePooled]).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("makes the Profiler's rows", () => {
    const s = { ...createPartitionStats(), active: 4, loaded: 5, loading: 2, unloaded: 10, cellsPending: 5, frameMs: 1.234, framesOverBudget: 7, bytesResident: 3 * 1024 * 1024, assetsInUse: 6, assetsIdle: 2, poolMisses: 3, loadFailures: 1, frozenBodies: 2, hlodLoaded: 5, hlodDrawn: 3, recycleReused: 5, recycleMade: 4, recycleRefused: 1, recyclePooled: 2 };
    expect(partitionStatsRows(s)).toEqual([
      { label: "cells active", value: "4", detail: "5 loaded, 2 loading, 10 unloaded" },
      { label: "cells pending", value: "5" },
      { label: "streaming", value: "1.23 ms", detail: "7 frames over budget" },
      { label: "resident", value: "3.0 MB", detail: "6 assets in use, 2 idle" },
      { label: "pool misses", value: "3" },
      { label: "load failures", value: "1" },
      { label: "frozen bodies", value: "2" },
      { label: "HLOD proxies drawn", value: "3", detail: "5 loaded" },
      { label: "instances recycled", value: "5", detail: "2 parked, 4 made, 1 refused" },
    ]);
  });
});
