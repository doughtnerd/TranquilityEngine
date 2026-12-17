// ADR 0786 §2.4 (T14): a streamed cell's static light goes into the many-lights table with no Light or Babylon light,
// after the frame's Lights, placed in render space, casting nothing.
import { describe, expect, it } from "vitest";
import { staticLightOf } from "../staticContent";
import { ManyLightsFeed } from "./manyLightsFeed";

describe("the many-lights feed's static lights (ADR 0786 T14)", () => {
  it("describes a static spot light in place, with no light id, and reuses its slot the next frame", () => {
    const feed = new ManyLightsFeed();
    const light = staticLightOf({ type: "spot", color: [1, 0.5, 0, 1], intensity: 3, range: 12, spotAngle: 40, spotSoftness: 0.5 }, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])!;
    feed.begin();
    feed.addStatic(light, 10, 2, -3);
    expect(feed.count).toBe(1);
    expect(feed.ids[0]).toBe(-1);
    const d = feed.lights[0]!;
    expect(d).toMatchObject({ type: "spot", position: [10, 2, -3], direction: [0, 0, 1], range: 12, spotAngle: 40, spotSoftness: 0.5, castShadows: false, cookie: null });
    expect(d.color[0]).toBeCloseTo(3);
    expect(d.color[1]).toBeCloseTo(3 * Math.pow(0.5, 2.2));
    feed.begin();
    feed.addStatic(light, 0, 0, 0);
    expect(feed.lights[0]).toBe(d);
  });
});
