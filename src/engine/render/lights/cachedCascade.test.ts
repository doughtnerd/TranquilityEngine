import { beforeEach, describe, expect, it } from "vitest";
import { CASCADE_GUARD, CASCADE_REFRESH_FRAMES, CachedCascade, MOST_RECTS, type WantedCascade } from "./cachedCascade";

const RADIUS = 10, HALF = RADIUS * (1 + CASCADE_GUARD), SIZE = 1100; // 50 texels a metre

/** A light shining straight down on a ball around (x, 0, z): its right is world x, its up world z. */
function over(x: number, z = 0, near = 0): WantedCascade {
  const eye = HALF;
  return { centre: { x, y: 0, z }, radius: RADIUS, view: [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, -x, -z, eye, 1], near, far: 2 * HALF };
}

const box = (x: number, z: number, half = 0.5): number[] => [x - half, 0, z - half, x + half, 1, z + half];

describe("a cascade kept from frame to frame (ADR 0741)", () => {
  let c: CachedCascade;
  beforeEach(() => {
    c = new CachedCascade(SIZE);
    c.place(over(0));
    expect(c.first()).toBe("still");
    c.drew(true);
  });

  it("draws its still casters once while the view stays within its guard, and where it went when it leaves", () => {
    for (const x of [0, 0.5, 0.9, -0.9]) {
      expect(c.place(over(x))).toBe(true);
      expect(c.first()).toBe("nothing");
    }
    expect(c.place(over(1.2))).toBe(false);
    expect(c.first()).toBe("still");
    c.drew(true);
    expect(c.place(over(2))).toBe(true); // within the new one's guard
    expect(c.first()).toBe("nothing");
  });

  it("is drawn whole while it can't stay, then its still casters once it does", () => {
    for (let i = 0; i < 4; i++) c.place(over(0));
    c.place(over(5));
    expect(c.first()).toBe("still"); // it had stayed a while
    c.drew(true);
    c.place(over(10));
    expect(c.first()).toBe("all");
    c.place(over(15));
    expect(c.first()).toBe("all");
    c.place(over(15));
    expect(c.first()).toBe("still");
    c.drew(true);
    c.place(over(15));
    expect(c.first()).toBe("nothing");
  });

  it("moves when the light turns, the ball grows, or a caster rises past its near side", () => {
    const turned = over(0);
    turned.view = [0.9950042, 0, 0.0998334, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, HALF, 1];
    expect(c.place(turned)).toBe(false);
    c.place(over(0));
    expect(c.place({ ...over(0), radius: 11 })).toBe(false);
    c.place(over(0));
    expect(c.place(over(0, 0, -20))).toBe(false);
    expect(c.place(over(0, 0, -20))).toBe(true);
    expect(c.place(over(0, 0, -5))).toBe(true); // it went: the box is deeper than it needs to be
  });

  it("draws its still casters again when one changed in it, not elsewhere or beyond its far side", () => {
    c.place(over(0));
    c.changed([...box(20, 0), 0, -40, 0, 1, -39, 1]);
    expect(c.first()).toBe("nothing");
    c.changed([...box(20, 0), ...box(9, 9)]);
    expect(c.first()).toBe("still");
  });

  it("keeps drawing them while some couldn't be drawn, and now and then whatever happens", () => {
    c.drew(false);
    c.place(over(0));
    expect(c.first()).toBe("still");
    c.drew(true);
    let drawn = 0;
    for (let i = 0; i < CASCADE_REFRESH_FRAMES * 3; i++) {
      c.place(over(0));
      if (c.first() !== "still") continue;
      c.drew(true);
      drawn++;
    }
    expect(drawn).toBe(3);
  });

  it("saves what the still casters drew before movers are first drawn over it, and takes those away after", () => {
    expect(c.movers([])).toEqual({ save: false, restore: [] });
    expect(c.movers(box(0, 0))).toEqual({ save: true, restore: [] });
    // A metre across around the middle (25 texels either way) and three texels around it.
    expect(c.movers(box(2, -4))).toEqual({ save: false, restore: [522, 522, 578, 578] });
    expect(c.movers([])).toEqual({ save: false, restore: [622, 322, 678, 378] });
    expect(c.movers([])).toEqual({ save: false, restore: [] });
    expect(c.movers(box(0, 0)).save).toBe(false);
    c.place(over(0));
    c.changed(box(0, 0));
    c.drew(true);
    expect(c.movers(box(0, 0))).toEqual({ save: true, restore: [] }); // the old copy is no good
  });

  it("restores the whole cascade after more movers than it tells apart", () => {
    c.movers(Array.from({ length: MOST_RECTS + 1 }, () => box(0, 0)).flat());
    expect(c.movers([]).restore).toEqual([0, 0, SIZE, SIZE]);
  });
});
