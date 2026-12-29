// What the host's calls into the module allocate in a steady frame, now that each goes through the one place an
// exception out of the module is caught (task FX13, `CoreMemory.ts`): nothing. In a file of its own so no other test
// has shaped the code's feedback first.
import { afterEach, describe, expect, it } from "vitest";
import { steadyAllocations } from "../../tests/allocationProfile";
import { STATUS_OK } from "./abi";
import { CoreHost } from "./CoreHost";

let host: CoreHost | null = null;

afterEach(() => {
  host?.dispose();
  host = null;
});

describe("the calls into the core's module allocate nothing in a steady frame (task FX13)", () => {
  it("a frame's calls, the look for a death and the views' refresh, without a sampled byte in CoreMemory.ts or CoreHost.ts", async () => {
    const h = (host = await CoreHost.create([], { device: "null", wholeFrame: true }));
    expect(h.attachNullDevice()).toBe(STATUS_OK);
    // Two callers' clocks in turn: a surface's, with a fade clock of its own (layout revision 14), and one without
    // (the hybrid frame's), whose fades run on `time` as the feeds leave it.
    const own = { frame: 0, dt: 1 / 60, time: 0, fade: 0, origin: [0, 0, 0] }, plain = { frame: 0, dt: 1 / 60, time: 0, origin: [0, 0, 0] };
    const call = h.memory.call;
    let refused = 0, dead = 0, failed = 0, words = 0, turn = 0;
    const frame = (): void => {
      const clock = turn++ & 1 ? own : plain;
      clock.frame = turn;
      clock.time = turn * clock.dt;
      own.fade += 1 / 128;
      // what the surface does each frame: the look for a death (twice: its sync and its render), the frame, the draw
      if (h.dead) dead++;
      if (h.dead) dead++;
      if (h.frame(clock).refused) refused++;
      if (h.executeFrame(0) !== STATUS_OK) failed++;
      // and calls of each kind the wrappers are made in: one that may grow the memory, one that cannot
      // (the version as the unsigned word it is: the module hands an i32, and revision 13's has its top bit set)
      words += call.abi_version() >>> 0;
      words += call.args_ptr() >>> 31;
      h.memory.sync();
    };
    for (let i = 0; i < 4000; i++) frame();
    const allocated = await steadyAllocations(/render\/core\/(CoreMemory|CoreHost)\.ts/, frame, { tries: 40 });
    expect(allocated).toEqual([]);
    expect([refused, dead, failed]).toEqual([0, 0, 0]);
    expect(words).toBeGreaterThan(0);
  }, 120_000);
});
