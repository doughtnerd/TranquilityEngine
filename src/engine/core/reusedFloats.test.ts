// ADR 0821 gap 22: per-frame float lists are kept between frames; this is what "kept" promises its callers.
import { describe, expect, it } from "vitest";
import { ReusedFloats } from "./reusedFloats";

describe("floats kept between frames (ADR 0821 gap 22)", () => {
  it("gives the same array while the length asked for is the same, with what was written to it", () => {
    const floats = new ReusedFloats();
    const a = floats.sized(6);
    expect(a.length).toBe(6);
    a.set([1, 2, 3, 4, 5, 6]);
    expect(floats.sized(6)).toBe(a);
    expect(Array.from(floats.sized(6))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("gives an array of the new length when it changes, over the same floats while they fit the room", () => {
    const floats = new ReusedFloats();
    const six = floats.sized(6);
    six.set([1, 2, 3, 4, 5, 6]);
    const three = floats.sized(3);
    expect(three).not.toBe(six);
    expect(Array.from(three)).toEqual([1, 2, 3]);
    three[0] = 9;
    expect(six[0]).toBe(9); // one room
    expect(floats.sized(0).length).toBe(0);
  });

  it("grows its room by doubling, keeping what it held, and only when more is asked for than it has", () => {
    const floats = new ReusedFloats();
    const room = floats.room(10);
    expect(room.length).toBeGreaterThanOrEqual(10);
    room[9] = 7;
    expect(floats.room(4)).toBe(room);
    expect(floats.room(room.length)).toBe(room);
    const held = floats.sized(10);
    const grown = floats.room(room.length + 1);
    expect(grown).not.toBe(room);
    expect(grown.length).toBe(room.length * 2);
    expect(grown[9]).toBe(7);
    // The array of the part in use follows the room: the old one would be written to no more.
    const now = floats.sized(10);
    expect(now).not.toBe(held);
    now[0] = 3;
    expect(grown[0]).toBe(3);
    expect(floats.sized(grown.length)).toBe(grown);
  });
});
