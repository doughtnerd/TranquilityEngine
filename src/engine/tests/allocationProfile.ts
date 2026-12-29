// Test helper (not engine code): what a piece of code allocates, by function, from V8's sampling heap profiler through
// `node:inspector`, collected objects included. The owner's zero-allocation goal: a steady frame of a hot system
// allocates nothing, which a test shows as no sampled bytes in that system's functions.
//
// Sampled, not exact: each sample stands for about `interval` bytes. Code that allocates on every run of `run` shows over
// a few dozen runs; code that allocates nothing shows nothing. V8 names the outermost function of an optimised frame: what
// a function inlines from another file (a Map's `clear`, a helper) counts as its own.
import { Session } from "node:inspector/promises";

interface ProfileNode {
  callFrame: { functionName: string; url: string; lineNumber: number };
  selfSize: number;
  children: ProfileNode[];
}

/**
 * Runs `run` while sampling allocations; returns the sampled bytes per function (`file:function:line <- caller`) whose script URL
 * matches `files` (with its caller), largest first. Run the code a few times first, so one-time allocations (caches, feedback) are done.
 *
 * Code that allocates nothing once optimised still allocates before V8 optimises it (boxed numbers in unoptimised tiers),
 * and how many runs that takes differs between V8 versions (Node 26 takes thousands of calls where Node 22 takes hundreds).
 * A zero-allocation test passes `tries` (about 40): `run` is sampled again, up to `tries` times, until a sample comes back
 * empty; the last sample is returned otherwise. Code that allocates on every run never comes back empty. `ignore` drops
 * the entries it matches (by key) from every sample: allocations the test accepts.
 */
export async function allocationsIn(
  files: RegExp,
  run: () => void,
  { interval = 32, tries = 1, ignore }: { interval?: number; tries?: number; ignore?: RegExp } = {},
): Promise<[string, number][]> {
  const sample = async () => (await sampleOnce(files, run, interval)).filter(([at]) => !ignore?.test(at));
  let sampled = await sample();
  for (let t = 1; t < tries && sampled.length > 0; t++) sampled = await sample();
  return sampled;
}

/**
 * A steady frame allocates nothing: runs `frame` exactly `frames` times (default 400) in one sample and returns the sampled entries
 * only if their summed bytes reach `frames × rate`, else `[]`. The default `rate` of 8 bytes a frame is less than half the
 * smallest object a frame can make (16 bytes), so code that allocates even one small object every second frame fails, while the
 * few hundred bytes V8 charges once to a function still in an unoptimised tier (boxed numbers) do not. A caller whose frame
 * may allocate passes the `rate` it accepts, so sampling stops at the first sample it would accept. `interval`, `tries` and
 * `ignore` are as for `allocationsIn`: `tries` samples again until one is under the rate, and the last sample is returned
 * otherwise.
 */
export async function steadyAllocations(
  files: RegExp,
  frame: () => void,
  { frames = 400, rate = 8, interval, tries, ignore }: { frames?: number; rate?: number; interval?: number; tries?: number; ignore?: RegExp } = {},
): Promise<[string, number][]> {
  const limit = frames * rate;
  const run = (): void => {
    for (let i = 0; i < frames; i++) frame();
  };
  let sampled = await allocationsIn(files, run, { interval, ignore });
  const over = (s: [string, number][]): boolean => s.reduce((sum, [, bytes]) => sum + bytes, 0) >= limit;
  for (let t = 1; t < (tries ?? 1) && over(sampled); t++) sampled = await allocationsIn(files, run, { interval, ignore });
  return over(sampled) ? sampled : [];
}

async function sampleOnce(files: RegExp, run: () => void, interval: number): Promise<[string, number][]> {
  const session = new Session();
  session.connect();
  try {
    await session.post("HeapProfiler.enable");
    await session.post("HeapProfiler.startSampling", { samplingInterval: interval, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    run();
    const { profile } = (await session.post("HeapProfiler.stopSampling")) as unknown as { profile: { head: ProfileNode } };
    const by = new Map<string, number>();
    const name = (f: ProfileNode["callFrame"]): string => `${f.url.replace(/^.*\//, "").replace(/\?.*$/, "")}:${f.functionName || "(anonymous)"}:${f.lineNumber + 1}`;
    const walk = (n: ProfileNode, caller: ProfileNode | null): void => {
      const f = n.callFrame;
      if (n.selfSize > 0 && files.test(f.url)) {
        const key = caller ? `${name(f)} <- ${name(caller.callFrame)}` : name(f);
        by.set(key, (by.get(key) ?? 0) + n.selfSize);
      }
      for (const c of n.children) walk(c, n);
    };
    walk(profile.head, null);
    return [...by].sort((a, b) => b[1] - a[1]);
  } finally {
    await session.post("HeapProfiler.disable").catch(() => {});
    session.disconnect();
  }
}
