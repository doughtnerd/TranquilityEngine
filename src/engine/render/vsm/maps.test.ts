// ADR 0782 §1, §3: the map table's rows through `VsmMapTable`: the sun's levels snapped around the camera with their
// scroll and invalidation flags, local lights' rows and tables kept while they stay, released for one frame when they
// go, and reused after.
import { describe, expect, it } from "vitest";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import type { VsmLocalState, VsmMapsState } from "./index";
import { MAP, MAP_FLAGS, MAP_KIND, NONE } from "./layout";
import { VsmMapTable } from "./maps";
import { coarseLevel, levelOrigin, LOCAL_ENTRIES, SUN_ENTRIES, SUN_JUMP_DEGREES } from "./pageMath";
import { poolLayout } from "./pool";

const tier = VIRTUAL_SHADOW_TIERS.high;
const layout = poolLayout(tier, { localLights: 4, casters: 1, dirty: 1, bins: 1, views: 1, tiles: 1 });
const LEVELS = tier.lastLevel - tier.firstLevel + 1;
// A sun straight down: light space x and y across the light are world x and z, z along it is −world y.
const DOWN = [0, -1, 0];
const BOUNDS = [-50, -10, -50, 50, 10, 50];

function state(centre: number[], locals: VsmLocalState[] = [], invalidate = false, direction = DOWN, bounds = BOUNDS): VsmMapsState {
  return { sun: { direction, bounds, invalidate }, locals, localCount: locals.length, shadowDistance: 200, centre };
}
/** The sun straight down turned by `degrees` about world x. */
function turned(degrees: number): number[] {
  const a = (degrees * Math.PI) / 180;
  return [0, -Math.cos(a), Math.sin(a)];
}
const floats = (t: VsmMapTable, r: number, word: number, n = 1) => Array.from(new Float32Array(t.words.buffer, (r * MAP.WORDS + word) * 4, n));
/** The rows whose flags have INVALIDATE this frame. */
const invalidated = (t: VsmMapTable) => {
  const out: number[] = [];
  for (let i = 0; i < LEVELS; i++) if (row(t, i).flags & MAP_FLAGS.INVALIDATE) out.push(i);
  return out;
};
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
      // The first frame draws every level in the light's basis.
      expect(r).toMatchObject({ kind: MAP_KIND.SUN, level, table: i * SUN_ENTRIES, flags: MAP_FLAGS.LIVE | MAP_FLAGS.INVALIDATE, ox: levelOrigin(10, level), oy: levelOrigin(-3, level), rank: level });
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

  it("gives each level the light's basis (x, y across the light, z along it) and the casters' depth range plus a margin", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([0, 0, 0]));
    // Column-major world to light: x = world x, y = world z, z = −world y.
    expect(floats(t, 0, MAP.TO_LIGHT, 16).map((v) => v + 0)).toEqual([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
    // The casters lie in world y −10…10: light z −10…10, and 64 m either side.
    expect(floats(t, 3, MAP.DEPTH_NEAR, 2)).toEqual([-74, 74]);
    // The casters' own nearest z, where SMRT's rays stop.
    expect(floats(t, 3, MAP.CASTERS_NEAR)).toEqual([-10]);
    // Casters growing within the margin keep the range; past it, every level gets a new one and is drawn again.
    t.update(state([0, 0, 0], [], false, DOWN, [-50, -60, -50, 50, 10, 50]));
    expect(invalidated(t)).toEqual([]);
    t.update(state([0, 0, 0], [], false, DOWN, [-50, -80, -50, 50, 10, 50]));
    expect(invalidated(t)).toHaveLength(LEVELS);
    expect(floats(t, 0, MAP.DEPTH_NEAR, 2)).toEqual([-74, 144]);
  });

  it("makes a level's depth range smaller again once the casters shrink well inside it (ADR 0786 §2.4), not for a little", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([0, 0, 0], [], false, DOWN, [-50, -400, -50, 50, 10, 50]));
    expect(floats(t, 0, MAP.DEPTH_NEAR, 2)).toEqual([-74, 464]);
    // Casters 100 m nearer the light: room to spare, inside the slack, so nothing is drawn again.
    t.update(state([0, 0, 0], [], false, DOWN, [-50, -300, -50, 50, 10, 50]));
    expect(invalidated(t)).toEqual([]);
    expect(floats(t, 0, MAP.DEPTH_NEAR, 2)).toEqual([-74, 464]);
    // The far casters gone (a cell streamed out): every level gets the casters' range back, and is drawn again.
    t.update(state([0, 0, 0], [], false, DOWN, BOUNDS));
    expect(invalidated(t)).toHaveLength(LEVELS);
    expect(floats(t, 0, MAP.DEPTH_NEAR, 2)).toEqual([-74, 74]);
    t.update(state([0, 0, 0], [], false, DOWN, BOUNDS));
    expect(invalidated(t)).toEqual([]);
  });

  it("gives a sun level's row back to the CPU for the page draws it places (T26); none without a sun", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    const out = { map: -1, table: -1, level: 0, originX: 0, originY: 0, depthNear: 0, depthFar: 0, toLight: new Float32Array(16) };
    expect(t.sunLevel(0, out)).toBe(false);
    t.update(state([10, 0, -3]));
    expect(t.sunLevel(3, out)).toBe(true);
    expect({ ...out, toLight: Array.from(out.toLight, (v) => v + 0) }).toEqual({ map: 3, table: 3 * SUN_ENTRIES, level: tier.firstLevel + 3, originX: levelOrigin(10, 5), originY: levelOrigin(-3, 5), depthNear: -74, depthFar: 74, toLight: [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1] });
    expect(t.sunLevel(LEVELS, out)).toBe(false);
  });

  it("redraws a level in a new basis once the light turns past its band (0.05° doubling a level), one level a frame", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([0, 0, 0]));
    const before = floats(t, 1, MAP.TO_LIGHT, 16);
    t.update(state([0, 0, 0], [], false, turned(0.04)));
    expect(invalidated(t)).toEqual([]);
    // 0.06°: past level 2's band (0.05°), inside level 3's (0.1°).
    t.update(state([0, 0, 0], [], false, turned(0.06)));
    expect(invalidated(t)).toEqual([0]);
    expect(floats(t, 0, MAP.TO_LIGHT + 6, 1)[0]).toBeCloseTo(-Math.cos((0.06 * Math.PI) / 180), 6);
    expect(floats(t, 1, MAP.TO_LIGHT, 16)).toEqual(before);
    // At 0.5° (under a jump): levels 2…5 are past their bands (0.05, 0.1, 0.2, 0.4°). One a frame, furthest past first:
    // level 2 is 0.44° from its basis (8.8× its band), level 3 0.5° (5×), 4 2.5×, 5 1.25×: so 2, 3, 4, 5, then none.
    const order: number[][] = [];
    for (let f = 0; f < 5; f++) {
      t.update(state([0, 0, 0], [], false, turned(0.5)));
      order.push(invalidated(t));
    }
    expect(order).toEqual([[0], [1], [2], [3], []]);
  });

  it("serves the coarser levels while the light keeps turning past the finest band every frame", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([0, 0, 0]));
    // 0.08° a frame (4.8° a second at 60 fps): level 2 is past its band every frame, yet level 3 gets its turn.
    const seen = new Set<number>();
    for (let f = 1; f <= 40; f++) {
      t.update(state([0, 0, 0], [], false, turned(0.08 * f)));
      for (const r of invalidated(t)) seen.add(r);
      expect(invalidated(t).length).toBeLessThanOrEqual(1);
    }
    // 3.2° in all: every level whose band is under it (levels 2…7, 0.05°…1.6°) was redrawn at least once.
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("redraws every level at once when the light jumps past SUN_JUMP_DEGREES in a frame, or the caller says it changed", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    t.update(state([0, 0, 0]));
    t.update(state([0, 0, 0], [], false, turned(SUN_JUMP_DEGREES * 0.9)));
    expect(invalidated(t).length).toBe(1);
    t.update(state([0, 0, 0], [], false, turned(SUN_JUMP_DEGREES * 2)));
    expect(invalidated(t)).toHaveLength(LEVELS);
    t.update(state([0, 0, 0], [], false, turned(SUN_JUMP_DEGREES * 2)));
    expect(invalidated(t)).toEqual([]);
    t.update(state([0, 0, 0], [], true, turned(SUN_JUMP_DEGREES * 2)));
    expect(invalidated(t)).toHaveLength(LEVELS);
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

  it("gives a local light's faces back to the CPU for the page draws it places (T26 for local maps); none without maps", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    const out = { map: -1, table: -1, texel: 0, toClip: new Float32Array(16) };
    t.update(state([0, 0, 0], [local(7, "spot"), local(9, "point")]));
    expect(t.localFace(7, 0, out)).toBe(true);
    expect([out.map, out.table, out.texel, out.toClip[0]]).toEqual([LEVELS, LEVELS * SUN_ENTRIES, expect.closeTo(0.001, 9), 7]);
    expect(t.localFace(7, 1, out)).toBe(false); // a spot has one map
    expect(t.localFace(9, 5, out)).toBe(true);
    expect([out.map, out.table]).toEqual([LEVELS + 6, LEVELS * SUN_ENTRIES + 6 * LOCAL_ENTRIES]);
    expect(t.localFace(9, 6, out)).toBe(false);
    expect(t.localFace(123, 0, out)).toBe(false);
    t.update(state([0, 0, 0], [local(9, "point")]));
    expect(t.localFace(7, 0, out)).toBe(false); // gone this frame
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

describe("the sun's levels across a render origin rebase (ADR 0786 §3.2, T17)", () => {
  const SUN = [0.3, -0.8, 0.52];
  const camera = [5000.3, 2, 7000.2];
  const at = (o: number[]) => state([camera[0]! - o[0]!, camera[1]! - o[1]!, camera[2]! - o[2]!], [], false, SUN, [-50 + camera[0]! - o[0]!, -10, -50 + camera[2]! - o[2]!, 50 + camera[0]! - o[0]!, 10, 50 + camera[2]! - o[2]!]);
  /** World point `p`'s light-space coordinate in level row `r`, through the row's matrix from render space at `o`. */
  const light = (t: VsmMapTable, r: number, p: number[], o: number[]) => {
    const m = floats(t, r, MAP.TO_LIGHT, 16);
    const x = p[0]! - o[0]!, y = p[1]! - o[1]!, z = p[2]! - o[2]!;
    return [0, 1, 2].map((k) => m[k]! * x + m[4 + k]! * y + m[8 + k]! * z + m[12 + k]!);
  };

  it("keeps every level's window and pages: a world point keeps its light coordinate", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    const o1 = [5120, 0, 7168], o2 = [6144, 0, 7168];
    t.update(at(o1), o1);
    t.update(at(o1), o1);
    const before = Array.from({ length: LEVELS }, (_, i) => row(t, i));
    const p = [5010.25, 1, 7003.5];
    const lp = light(t, 0, p, o1);
    t.update(at(o2), o2);
    for (let i = 0; i < LEVELS; i++) {
      expect(row(t, i).flags).toBe(MAP_FLAGS.LIVE);
      expect([row(t, i).ox, row(t, i).oy]).toEqual([before[i]!.ox, before[i]!.oy]);
    }
    light(t, 0, p, o2).forEach((v, k) => expect(v).toBeCloseTo(lp[k]!, 3));
    // Small numbers: the matrix's translation is R·O − anchor, here R·(1,024, 0, 0).
    expect(Math.max(...floats(t, 0, MAP.TO_LIGHT + 12, 3).map(Math.abs))).toBeLessThanOrEqual(1024);
  });

  it("re-anchors a level whose light space drifted past a few kilometres (drawn again)", () => {
    const t = new VsmMapTable(layout, tier.firstLevel);
    const o1 = [5120, 0, 7168], far = [5120 + 6 * 1024, 0, 7168];
    t.update(at(o1), o1);
    t.update(at(o1), o1);
    t.update(at(far), far);
    expect(invalidated(t)).toEqual(Array.from({ length: LEVELS }, (_, i) => i));
    expect(Math.max(...floats(t, 0, MAP.TO_LIGHT + 12, 3).map(Math.abs))).toBe(0);
  });
});
