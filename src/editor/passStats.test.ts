import { describe, expect, it } from "vitest";
import { passList } from "./passStats";

describe("the Stats view's pass list", () => {
  it("is null without timings", () => {
    expect(passList(null)).toBeNull();
  });

  it("lists the passes that ran, largest first, and folds the rest into one line", () => {
    const list = passList({ colour: 7.6, "gi / trace": 15.7, idle: 0, shadows: 17.1, fog: 8.3 }, 3)!;
    expect(list.rows).toEqual([
      { name: "shadows", ms: 17.1 },
      { name: "gi / trace", ms: 15.7 },
      { name: "fog", ms: 8.3 },
    ]);
    expect(list.more).toEqual({ count: 1, ms: 7.6 });
    expect(passList({ a: 1 })!.more).toBeNull();
  });
});
