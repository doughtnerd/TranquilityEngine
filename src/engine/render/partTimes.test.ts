import { describe, expect, it } from "vitest";
import { PartTimes } from "./partTimes";

describe("part times (ADR 0821, gap 20)", () => {
  it("gives each part the time since the part before it, and names the longest", () => {
    let now = 100;
    const parts = new PartTimes(() => now);
    parts.begin();
    now += 2;
    parts.lap("cameras");
    now += 98;
    parts.lap("meshes");
    now += 0.2;
    parts.lap("sky");
    now += 6;
    parts.lap("lighting");
    now += 1;
    parts.lap("cameras"); // placed again after the content: added to the first
    expect(parts.top(3)).toBe("meshes 98 · lighting 6 · cameras 3");
    expect(parts.top(1)).toBe("meshes 98");
    expect(parts.top(9, 50)).toBe("meshes 98");
  });

  it("starts again with each stretch", () => {
    let now = 0;
    const parts = new PartTimes(() => now);
    parts.begin();
    now += 40;
    parts.lap("meshes");
    parts.begin();
    now += 3;
    parts.lap("meshes");
    expect(parts.top(3)).toBe("meshes 3");
    parts.begin();
    expect(parts.top(3)).toBe("");
  });
});
