import { describe, expect, it } from "vitest";
import { HELD_HEIGHT_BAND, heldHeight } from "./heldHeight";

describe("heldHeight (ADR 0821 gap 35)", () => {
  it("takes the first height, and never changes for a wobble inside the band", () => {
    let held = heldHeight(0, 1080);
    expect(held).toBe(1080);
    for (const d of [1050, 1000, 960, 1080, 1100, 1200]) held = heldHeight(held, d);
    expect(held).toBe(1080);
  });
  it("changes once for a real move, then holds the new height", () => {
    let held = 1080;
    held = heldHeight(held, 540);
    expect(held).toBe(540);
    for (const d of [560, 520, 590]) held = heldHeight(held, d);
    expect(held).toBe(540);
    expect(heldHeight(540, 540 * (1 + HELD_HEIGHT_BAND) + 1)).toBe(540 * (1 + HELD_HEIGHT_BAND) + 1);
  });
});
