import { describe, expect, it } from "vitest";
import { steadyAllocations } from "./allocationProfile";

const here = /allocationProfile\.test\.ts/;

describe("steadyAllocations", () => {
  it("reports a frame that makes one small object each call", async () => {
    const kept: { i: number }[] = [];
    let n = 0;
    const frame = (): void => {
      if (++n % 1000 === 0) kept.length = 0;
      kept.push({ i: n });
    };
    expect((await steadyAllocations(here, frame)).length).toBeGreaterThan(0);
  });

  it("is empty for a frame that allocates nothing", async () => {
    let sum = 0;
    const frame = (): void => {
      sum += 1;
    };
    expect(await steadyAllocations(here, frame, { tries: 5 })).toEqual([]);
    expect(sum).toBeGreaterThan(0);
  });

  it("is empty for a frame that allocates 512 bytes once and then nothing", async () => {
    let held: Float64Array | null = null;
    let sum = 0;
    const frame = (): void => {
      held ??= new Float64Array(64);
      sum += held.length;
    };
    expect(await steadyAllocations(here, frame)).toEqual([]);
    expect(sum).toBeGreaterThan(0);
  });

  it("reports a frame that allocates an object every second call", async () => {
    const kept: { i: number }[] = [];
    let n = 0;
    const frame = (): void => {
      n++;
      if (n % 1000 === 0) kept.length = 0;
      if ((n & 1) === 0) kept.push({ i: n });
    };
    expect((await steadyAllocations(here, frame)).length).toBeGreaterThan(0);
  });
});
