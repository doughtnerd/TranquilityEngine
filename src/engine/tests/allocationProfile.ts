// Test helper (not engine code): what a piece of code allocates, by function, from V8's sampling heap profiler through
// `node:inspector`, collected objects included. The owner's zero-allocation goal: a steady frame of a hot system
// allocates nothing, which a test shows as no sampled bytes in that system's functions.
//
// Sampled, not exact: each sample stands for about `interval` bytes. Code that allocates on every run of `run` shows over
// a few dozen runs; code that allocates nothing shows nothing.
import { Session } from "node:inspector/promises";

interface ProfileNode {
  callFrame: { functionName: string; url: string; lineNumber: number };
  selfSize: number;
  children: ProfileNode[];
}

/**
 * Runs `run` while sampling allocations; returns the sampled bytes per function (`file:function:line`) whose script URL
 * matches `files`, largest first. Run the code a few times first, so one-time allocations (caches, feedback) are done.
 */
export async function allocationsIn(files: RegExp, run: () => void, interval = 32): Promise<[string, number][]> {
  const session = new Session();
  session.connect();
  try {
    await session.post("HeapProfiler.enable");
    await session.post("HeapProfiler.startSampling", { samplingInterval: interval, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    run();
    const { profile } = (await session.post("HeapProfiler.stopSampling")) as unknown as { profile: { head: ProfileNode } };
    const by = new Map<string, number>();
    const walk = (n: ProfileNode): void => {
      const f = n.callFrame;
      if (n.selfSize > 0 && files.test(f.url)) {
        const key = `${f.url.replace(/^.*\//, "").replace(/\?.*$/, "")}:${f.functionName || "(anonymous)"}:${f.lineNumber + 1}`;
        by.set(key, (by.get(key) ?? 0) + n.selfSize);
      }
      for (const c of n.children) walk(c);
    };
    walk(profile.head);
    return [...by].sort((a, b) => b[1] - a[1]);
  } finally {
    await session.post("HeapProfiler.disable").catch(() => {});
    session.disconnect();
  }
}
