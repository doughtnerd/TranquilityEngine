// ADR 0782 §1, §3: the map table's rows through `VsmMapTable`: the sun's levels snapped around the camera with their
// scroll and invalidation flags, local lights' rows and tables kept while they stay, released for one frame when they
// go, and reused after.
import { describe, expect, it } from "vitest";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import type { VsmLocalState, VsmMapsState } from "./index";
import { MAP, MAP_FLAGS, MAP_KIND, NONE } from "./layout";
import { VsmMapTable } from "./maps";
import { coarseLevel, levelOrigin, LOCAL_ENTRIES, SUN_ENTRIES } from "./pageMath";
import { poolLayout } from "./pool";

const tier = VIRTUAL_SHADOW_TIERS.high;
const layout = poolLayout(tier, { localLights: 4, casters: 1, dirty: 1, bins: 1, views: 1, tiles: 1 });
const LEVELS = tier.lastLevel - tier.firstLevel + 1;
// Light space: x and y across the light (world x and z here), z along it.
const TO_LIGHT = [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

function state(centre: number[], locals: VsmLocalState[] = [], invalidate = false): VsmMapsState {
  return { sun: { toLight: TO_LIGHT, depthNear: -100, depthFar: 100, invalidate }, locals, localCount: locals.length, shadowDistance: 200, centre };
}
function local(id: number, kind: "spot" | "point", invalidate = false): VsmLocalState {
  return { id, kind, position: [id, 2, 3], range: 10, toClip: new Array(kind === "point" ? 96 : 16).fill(id), texel: 0.001, invalidate };
}
const row = (t: VsmMapTable, r: number) => {
  const ints = new Int32Array(t.words.buffer);
  const at = r * MAP.WORDS;
  return { kind: t.words[at + MAP.KIND], level: t.words[at + MAP.LEVEL], table: t.words[at + MAP.TABLE], flags: t.words[at + MAP.FLAGS], ox: ints[at + MAP.ORIGIN_X], oy: ints[at + MAP.ORIGIN_Y], px: ints[at + MAP.PREVIOUS_X], py: ints[at + MAP.PREVIOUS_Y], rank: t.words[at + MAP.RANK_BASE] };
};

describe("the VSM map table (ADR 0782 §1, §3)", () => {
  it("writes a row a sun level, snapped around the camera in light space, and scrolls it when the camera crosses a page", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([10, 0, -3]));
    for (let i = 0; i < LEVELS; i++) {
      const r = row(t, i), level = tier.firstLevel + i;
      expect(r).toMatchObject({ kind: MAP_KIND.SUN, level, table: i * SUN_ENTRIES, flags: MAP_FLAGS.LIVE, ox: levelOrigin(10, level), oy: levelOrigin(-3, level), rank: level });
      expect([r.px, r.py]).toEqual([r.ox, r.oy]);
    }
    expect(t.coarse).toBe(coarseLevel(200, tier.firstLevel, tier.lastLevel));
    // Level 2's pages are 1/16 m: a 0.5 m step scrolls it, not level 10 (16 m pages).
    t.update(state([10.5, 0, -3]));
    expect(row(t, 0).flags).toBe(MAP_FLAGS.LIVE | MAP_FLAGS.SCROLLED);
    expect([row(t, 0).px, row(t, 0).ox]).toEqual([levelOrigin(10, 2), levelOrigin(10.5, 2)]);
    expect(row(t, 8).flags).toBe(MAP_FLAGS.LIVE);
    t.update(state([10.5, 0, -3], [], true));
    expect(row(t, 8).flags).toBe(MAP_FLAGS.LIVE | MAP_FLAGS.INVALIDATE);
  });

  it("gives a spot one row and a point six, each with a local table after the sun's, and keeps them while the light stays", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([0, 0, 0], [local(7, "spot"), local(9, "point")]));
    const spot = t.firstMap(7), point = t.firstMap(9);
    expect(spot).toBe(LEVELS);
    expect(point).toBe(LEVELS + 1);
    expect(t.kindOf(9)).toBe(MAP_KIND.POINT);
    expect(Array.from(t.lightOf(9)!)).toEqual([9, 2, 3, 10]);
    for (let f = 0; f < 6; f++) expect(row(t, point + f)).toMatchObject({ kind: MAP_KIND.POINT, table: LEVELS * SUN_ENTRIES + (1 + f) * LOCAL_ENTRIES, flags: MAP_FLAGS.LIVE, rank: 8 });
    t.update(state([0, 0, 0], [local(9, "point", true), local(7, "spot")]));
    expect([t.firstMap(7), t.firstMap(9)]).toEqual([spot, point]);
    expect(row(t, point).flags).toBe(MAP_FLAGS.LIVE | MAP_FLAGS.INVALIDATE);
    expect(t.firstMap(123)).toBe(NONE);
  });

  it("releases a light that leaves: RELEASE for one frame, then its rows are free for the next light", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([0, 0, 0], [local(7, "spot")]));
    const rowOf7 = t.firstMap(7);
    // 7 leaves as 8 comes: 8 doesn't take 7's row while the frame pass clears its entries.
    t.update(state([0, 0, 0], [local(8, "spot")]));
    expect(t.firstMap(7)).toBe(NONE);
    expect(row(t, rowOf7).flags).toBe(MAP_FLAGS.RELEASE);
    expect(t.firstMap(8)).not.toBe(rowOf7);
    // The frame after, 9 takes it.
    t.update(state([0, 0, 0], [local(8, "spot"), local(9, "spot")]));
    expect(t.firstMap(9)).toBe(rowOf7);
    expect(row(t, rowOf7).flags).toBe(MAP_FLAGS.LIVE);
  });

  it("gives a light that changes kind new rows, releasing the old ones rather than reusing them in the same frame", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([0, 0, 0], [local(7, "point")]));
    const old = t.firstMap(7);
    t.update(state([0, 0, 0], [local(7, "spot")]));
    expect(t.kindOf(7)).toBe(MAP_KIND.SPOT);
    expect(t.firstMap(7)).not.toBe(old);
    expect(row(t, old).flags).toBe(MAP_FLAGS.RELEASE);
  });

  it("refuses a light past the local rows (it reads no virtual map), and the sun's levels release when it goes", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    // 4 local lights: 24 rows; four points fill them.
    t.update(state([0, 0, 0], [local(1, "point"), local(2, "point"), local(3, "point"), local(4, "point"), local(5, "spot")]));
    expect(t.firstMap(4)).not.toBe(NONE);
    expect(t.firstMap(5)).toBe(NONE);
    t.update({ sun: null, locals: [], localCount: 0, shadowDistance: 200, centre: [0, 0, 0] });
    expect(row(t, 0).flags).toBe(MAP_FLAGS.RELEASE);
    expect(t.coarse).toBe(NONE);
  });

  it("invalidates every live map at once when the dirty boxes overflowed", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([0, 0, 0], [local(7, "spot")]));
    t.invalidateAll();
    expect(row(t, 0).flags & MAP_FLAGS.INVALIDATE).toBeTruthy();
    expect(row(t, t.firstMap(7)).flags & MAP_FLAGS.INVALIDATE).toBeTruthy();
    expect(row(t, layout.maps - 1).flags).toBe(0);
    t.update(state([0, 0, 0], [local(7, "spot")]));
    expect(row(t, 0).flags).toBe(MAP_FLAGS.LIVE);
  });
});
