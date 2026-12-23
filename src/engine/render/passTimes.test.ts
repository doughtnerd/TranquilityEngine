import { describe, expect, it } from "vitest";
import { OTHER_PASSES, PassTimes, UNNAMED_PASS, passName } from "./passTimes";

describe("passName", () => {
  it("names a pass by its task's own name and its label", () => {
    expect(passName("GiTask (gi)", "gi.trace")).toBe("gi / gi.trace");
    expect(passName("FrameGraphObjectRendererTask (colour)", null)).toBe("colour");
    expect(passName("plain group", null)).toBe("plain group");
    expect(passName(null, "culling")).toBe("culling");
    expect(passName(null, null)).toBe(UNNAMED_PASS);
  });
});

describe("PassTimes", () => {
  it("sums passes of one name, and zeroes names a frame didn't run without dropping them", () => {
    const t = new PassTimes();
    t.begin();
    t.add("GiTask (gi)", "trace", 2);
    t.add("GiTask (gi)", "trace", 1.5);
    t.add(null, "culling", 1);
    expect(t.record).toEqual({ "gi / trace": 3.5, culling: 1 });
    const record = t.record;
    t.begin();
    t.add(null, "culling", 0.5);
    expect(t.record).toBe(record);
    expect(t.record).toEqual({ "gi / trace": 0, culling: 0.5 });
  });

  it("sums the names past its cap into one entry", () => {
    const t = new PassTimes();
    t.begin();
    for (let i = 0; i < 300; i++) t.add(null, `pass${i}`, 1);
    expect(Object.keys(t.record)).toHaveLength(257);
    expect(t.record[OTHER_PASSES]).toBe(300 - 256);
  });
});
