// The core frame's warm-up wait (task C4b) through the interface the core surface calls (`WarmWait`, `hooks.ts`), over
// a stand-in for the core host's calls: `warmRequest` takes the keys at an address of its memory, `warmProgress` writes the
// four words the core's `warm_progress` writes (asked, ready, failed, drained) and `diagnostics` has the pipelines'
// counts. The core's
// own side (the manager's pacing, the drain) is `render-core`'s `tests/pipeline_warm.rs`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pipelineTierKey } from "../../../core/graphics";
import type { World } from "../../../core/World";
import { Graphics } from "../../Graphics";
import { STATUS_NOT_IMPLEMENTED, STATUS_OK } from "../abi";
import type { CoreFrameContext, WarmWait } from "./hooks";
import { warmWait } from "./warmWait";

const AT = 64;

/** The core's warm-up as the stand-in answers it; tests move it between reads. */
interface CoreWarm {
  asked: number;
  ready: number;
  failed: number;
  drained: boolean;
  /** Pipelines the World's own draws asked for, and those of them made: the warm-up asked for none of these. */
  drawn: number;
  drawnMade: number;
  /** What `warm_progress` answers; anything but OK writes nothing. */
  status: number;
  /** `warm_progress` throws (a disposed core). */
  throws?: boolean;
}

function stand(initial: Partial<CoreWarm> = {}, lit?: () => boolean) {
  const core: CoreWarm = { asked: 0, ready: 0, failed: 0, drained: false, drawn: 0, drawnMade: 0, status: STATUS_OK, ...initial };
  const words = new Uint32Array(1024);
  const requests: number[][] = [];
  let reads = 0;
  const host = {
    diagnostics: () => ({ pipelinesDone: core.ready + core.drawnMade, pipelinesFailed: core.failed, pipelinesPending: core.asked + core.drawn - core.ready - core.failed - core.drawnMade }),
    memory: { call: { args_ptr: () => AT }, sync() {}, u32: words },
    warmRequest(at: number, n: number): number {
      requests.push([...words.subarray(at >>> 2, (at >>> 2) + n)]);
      return STATUS_OK;
    },
    warmProgress(at: number): number {
      reads++;
      if (core.throws) throw new Error("the core is gone");
      if (core.status !== STATUS_OK) return core.status;
      words.set([core.asked, core.ready, core.failed, core.drained ? 1 : 0], at >>> 2);
      return STATUS_OK;
    },
  };
  const wait = warmWait({ host } as unknown as CoreFrameContext, lit);
  return { core, wait, requests, reads: () => reads };
}

const world = { name: "test" } as World;
const POLL = 50;

/** Whether `promise` has settled, after the microtasks queued so far. */
function settled(promise: Promise<unknown>): { readonly done: boolean } {
  const state = { done: false };
  void promise.then(() => (state.done = true));
  return state;
}

let waits: WarmWait[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  for (const w of waits.splice(0)) w.dispose?.();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function made(initial?: Partial<CoreWarm>, lit?: () => boolean) {
  const s = stand(initial, lit);
  waits.push(s.wait);
  return s;
}

describe("the core frame's warm-up wait (C4b)", () => {
  it("a load's readiness asks with no keys, reports the pipelines as the core makes them and resolves at the drain", async () => {
    const { core, wait, requests } = made({ asked: 3 });
    const reports: [string, number, number][] = [];
    const ready = settled(wait.loadReadiness(world, (phase, done, total) => reports.push([phase, done, total]), Date.now() + 15_000));
    expect(requests).toEqual([[]]);
    core.ready = 1;
    await vi.advanceTimersByTimeAsync(POLL);
    core.ready = 2;
    core.failed = 1; // failed is made: it does not hold the wait
    await vi.advanceTimersByTimeAsync(POLL);
    expect(ready.done).toBe(false); // every key is made, but no frame drawn since compiled nothing
    core.drained = true;
    await vi.advanceTimersByTimeAsync(POLL);
    expect(ready.done).toBe(true);
    expect(reports).toEqual([
      ["shaders", 0, 3],
      ["shaders", 1, 3],
      ["shaders", 3, 3],
      ["frame", 1, 1],
    ]);
  });

  it("a load waits for the World's light after its pipelines, an activation doesn't, and a core that is gone is no wait", async () => {
    let lit = false;
    const { core, wait } = made({ asked: 1 }, () => lit);
    const reports: [string, number, number][] = [];
    const load = settled(wait.loadReadiness(world, (phase, done, total) => reports.push([phase, done, total]), Date.now() + 15_000));
    const activation = settled(wait.activationReadiness(world, Date.now() + 15_000));
    Object.assign(core, { ready: 1, drained: true });
    await vi.advanceTimersByTimeAsync(POLL * 4);
    expect([activation.done, load.done]).toEqual([true, false]);
    lit = true;
    await vi.advanceTimersByTimeAsync(POLL);
    expect(load.done).toBe(true);
    expect(reports).toEqual([
      ["shaders", 0, 1],
      ["shaders", 1, 1],
      ["lighting", 0, 1],
      ["lighting", 1, 1],
      ["frame", 1, 1],
    ]);
    const gone = made({ drained: true }, () => {
      throw new Error("the core is gone");
    });
    const over = settled(gone.wait.loadReadiness(world, () => {}, Date.now() + 15_000));
    await vi.advanceTimersByTimeAsync(POLL);
    expect(over.done).toBe(true);
  });

  it("counts from what the core had made when the wait began", async () => {
    const { core, wait } = made({ asked: 4, ready: 4, drained: true });
    core.drained = false;
    core.asked = 6;
    const reports: [string, number, number][] = [];
    const ready = settled(wait.activationReadiness(world, Date.now() + 15_000));
    const load = settled(wait.loadReadiness(world, (phase, done, total) => reports.push([phase, done, total]), Date.now() + 15_000));
    core.ready = 6;
    core.drained = true;
    await vi.advanceTimersByTimeAsync(POLL);
    expect([ready.done, load.done]).toEqual([true, true]);
    expect(reports[0]).toEqual(["shaders", 0, 2]);
    expect(reports).toContainEqual(["shaders", 2, 2]);
  });

  it("resolves at the deadline when the core makes nothing, before a phase would stall", async () => {
    const { wait } = made({ asked: 2 });
    const ready = settled(wait.loadReadiness(world, () => {}, Date.now() + 2_000));
    await vi.advanceTimersByTimeAsync(1_900);
    expect(ready.done).toBe(false);
    await vi.advanceTimersByTimeAsync(150);
    expect(ready.done).toBe(true);
  });

  it("counts a phase without progress for 5 s as done", async () => {
    const { wait } = made({ asked: 2 });
    const ready = settled(wait.activationReadiness(world, Date.now() + 60_000));
    await vi.advanceTimersByTimeAsync(4_900);
    expect(ready.done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(ready.done).toBe(true);
  });

  it("goes on past 5 s while the core keeps making pipelines", async () => {
    const { core, wait } = made({ asked: 400 });
    const ready = settled(wait.loadReadiness(world, () => {}, Date.now() + 15_000));
    for (let t = 0; t < 8_000; t += 1_000) {
      core.ready += 20;
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(ready.done).toBe(false);
    core.ready = 400;
    core.drained = true;
    await vi.advanceTimersByTimeAsync(POLL);
    expect(ready.done).toBe(true);
  });

  it("a load counts the pipelines its World's draws ask for, which the warm-up never asked for (K100)", async () => {
    const { core, wait } = made({ drawn: 4, drawnMade: 1 });
    const reports: [string, number, number][] = [];
    const ready = settled(wait.loadReadiness(world, (phase, done, total) => reports.push([phase, done, total]), Date.now() + 15_000));
    for (let t = 0; t < 3; t++) {
      await vi.advanceTimersByTimeAsync(4_000);
      core.drawnMade++;
      if (t === 1) core.drawn++; // a texture came: its draw asks for another
    }
    expect(ready.done).toBe(false);
    core.drawnMade++;
    core.drained = true;
    await vi.advanceTimersByTimeAsync(POLL);
    expect(ready.done).toBe(true);
    expect(reports).toEqual([
      ["shaders", 0, 3],
      ["shaders", 1, 3],
      ["shaders", 2, 4],
      ["shaders", 4, 4],
      ["frame", 1, 1],
    ]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("one pipeline that takes the browser over 5 s holds a load that goes on drawing, and not one that stopped", async () => {
    const drawing = made({ drawn: 1 }), stopped = made({ drawn: 1 });
    const slow = settled(drawing.wait.loadReadiness(world, () => {}, Date.now() + 15_000));
    const still = settled(stopped.wait.loadReadiness(world, () => {}, Date.now() + 15_000));
    for (let t = 0; t < 22; t++) {
      drawing.wait.drew?.();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect([slow.done, still.done]).toEqual([false, true]);
    Object.assign(drawing.core, { drawnMade: 1, drained: true });
    await vi.advanceTimersByTimeAsync(POLL);
    expect(slow.done).toBe(true);
  });

  it("never rejects: a core that cannot answer has nothing to wait for", async () => {
    const stale = made({ status: STATUS_NOT_IMPLEMENTED });
    await expect(stale.wait.loadReadiness(world, () => {}, Date.now() + 15_000)).resolves.toBeUndefined();
    const gone = made({ throws: true });
    await expect(gone.wait.activationReadiness(world, Date.now() + 15_000)).resolves.toBeUndefined();
    await expect(gone.wait.warmUp({} as never, () => {})).resolves.toBeUndefined();
  });

  it("resolves a warm set with no pipeline keys at once, asking nothing", async () => {
    const { wait, requests } = made({ asked: 3 });
    await expect(wait.warmUp({} as never)).resolves.toBeUndefined();
    expect(requests).toEqual([]);
  });

  it("waits for a quality change only once per change, and only when the tier's pipelines differ", async () => {
    const before = Graphics.quality;
    const { core, wait, requests } = made({ asked: 1, ready: 1 });
    try {
      expect(wait.settingsReadiness(world, Date.now() + 15_000)).toBeNull();
      const made = pipelineTierKey(Graphics.tier);
      const other = Graphics.tiers.find((name) => {
        Graphics.quality = name;
        return pipelineTierKey(Graphics.tier) !== made;
      });
      expect(other).toBeDefined(); // the quality is now that tier
      const change = wait.settingsReadiness(world, Date.now() + 15_000);
      expect(change).not.toBeNull();
      expect(wait.settingsReadiness(world, Date.now() + 15_000)).toBeNull(); // the same change, asked again
      expect(requests).toEqual([[]]);
      const ready = settled(change!);
      await vi.advanceTimersByTimeAsync(POLL);
      expect(ready.done).toBe(false);
      core.drained = true;
      await vi.advanceTimersByTimeAsync(POLL);
      expect(ready.done).toBe(true);
    } finally {
      Graphics.quality = before;
    }
  });

  it("ends its waits when disposed and reads nothing after", async () => {
    const { wait, reads } = made({ asked: 5 });
    const ready = settled(wait.loadReadiness(world, () => {}, Date.now() + 15_000));
    await vi.advanceTimersByTimeAsync(POLL);
    wait.dispose?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(ready.done).toBe(true);
    const after = reads();
    await vi.advanceTimersByTimeAsync(10 * POLL);
    expect(reads()).toBe(after);
    expect(wait.settingsReadiness(world, Date.now())).toBeNull();
  });
});
