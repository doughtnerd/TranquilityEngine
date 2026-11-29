import { describe, expect, it } from "vitest";
import { groupFrame } from "./groupFrame";

describe("a group's frame", () => {
  it("surrounds its members with a margin and room for its title above", () => {
    expect(groupFrame([{ x: 0, y: 100, width: 50, height: 40 }, { x: 200, y: 50, width: 100, height: 30 }])).toEqual({ x: -16, y: 6, w: 332, h: 150 });
  });

  it("is null without members on the canvas", () => {
    expect(groupFrame([])).toBeNull();
  });
});
