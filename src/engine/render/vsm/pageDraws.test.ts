// ADR 0782 §4 "Babylon-path casters" (wave 5, T26): which casters the renderer draws itself, the pages the CPU places
// their draws in (the sun levels marking gives receivers near them, their light-space box's pages there), one slot a page
// shared by every caster over it, the cap of draws a frame with casters waiting their turn, and each slot's matrix.
import { describe, expect, it } from "vitest";
import type { VsmLocalFace, VsmSunLevel } from "./index";
import { PAGE_DRAWS, pageMatrix, vsmBabylonPath, VsmPageDraws } from "./pageDraws";
import { LOCAL_NEAR, localEntry, localPageMatrix, localTexel, pointClip, spotClip, SUN_ENTRIES, sunEntry } from "./pageMath";

/** A sun whose light space is the world's (x, y across, z along), levels 2…15 centred on the origin, depth 0…100. */
function sun(live = true) {
  return {
    sunLevel: (i: number, out: VsmSunLevel) => {
      if (!live || i > 13) return false;
      out.map = i;
      out.table = i * SUN_ENTRIES;
      out.level = 2 + i;
      out.originX = out.originY = 0;
      out.depthNear = 0;
      out.depthFar = 100;
      out.toLight.fill(0);
      out.toLight[0] = out.toLight[5] = out.toLight[10] = out.toLight[15] = 1;
      return true;
    },
    localFace: () => false,
  };
}

/**
 * The sun of `sun(live)` and local lights by id: 7 a spot at the origin along +x (60°, 40 m), map row 20; 9 a point
 * light at the origin (30 m), rows 30–35. Tables after the sun's 14 levels, `LOCAL_ENTRIES` a row as the core lays them.
 */
function withLocals(live = true) {
  const spot = new Float32Array(16), point = new Float32Array(96);
  spotClip([0, 0, 0, 1, 0, 0, Math.PI / 3, 40], LOCAL_NEAR, spot, 0);
  pointClip([0, 0, 0, 0, 0, 0, 0, 30], LOCAL_NEAR, point, 0);
  return {
    ...sun(live),
    localFace: (light: number, face: number, out: VsmLocalFace) => {
      const row = light === 7 && face === 0 ? 20 : light === 9 && face < 6 ? 30 + face : -1;
      if (row < 0) return false;
      out.map = row;
      out.table = 1000000 + row * 21845;
      out.texel = localTexel(light === 7 ? Math.PI / 3 : Math.PI / 2);
      out.toClip.set(light === 7 ? spot : point.subarray(face * 16, face * 16 + 16));
      return true;
    },
  };
}

const view = { eye: [0, 0.5, 0.5], footprint: 0.001, footprintBase: 0, bias: 0, reverse: false };
/** A box 0.6 m wide, 10 m along x from the eye: level 6 (1 m pages) and 7 (2 m pages), one page each. */
const box = (x: number) => [x + 0.2, 0.2, 0.2, x + 0.8, 0.8, 0.8];
const slotsOf = (d: VsmPageDraws) => Array.from({ length: d.slotCount }, (_, s) => [d.words[PAGE_DRAWS.HEADER + s * 2]!, d.words[PAGE_DRAWS.HEADER + s * 2 + 1]!]);

describe("Babylon-path casters' page draws (ADR 0782 §4, T26)", () => {
  it("sends wrapped materials down the Babylon path: alpha-shaped and still ones always, moving ones within shadowMovesDistance", () => {
    expect(vsmBabylonPath(false, true, true, 0, 30)).toBe(false); // the raw raster draws it
    expect(vsmBabylonPath(true, true, true, 500, 30)).toBe(true); // its alpha shapes its shadow
    expect(vsmBabylonPath(true, false, false, 500, 30)).toBe(true); // a still vertex offset
    expect(vsmBabylonPath(true, false, true, 29, 30)).toBe(true);
    expect(vsmBabylonPath(true, false, true, 31, 30)).toBe(false); // far: rigid, in its rest pose
  });

  it("places a caster's draws in the pages its box covers at the levels marking picks near it, a slot each", () => {
    const d = new VsmPageDraws(128, 14);
    d.plan(sun(), [...box(10)], 1, view);
    // Level 6 (map 4): page (10, 0); level 7 (map 5): page (5, 0). A slot names the page by its global entry (the
    // compose list's items do: the level's table plus its entry), so the merge finds pages past the first level's.
    expect(slotsOf(d)).toEqual([
      [4, 4 * SUN_ENTRIES + sunEntry(10, 0)],
      [5, 5 * SUN_ENTRIES + sunEntry(5, 0)],
    ]);
    expect(d.words[PAGE_DRAWS.COUNT]).toBe(2);
    expect(d.words[PAGE_DRAWS.COLUMNS]).toBe(12); // ⌈√128⌉ slots a side
    expect([d.drawCount, ...d.drawSlots.slice(0, 2), ...d.drawCasters.slice(0, 2)]).toEqual([2, 0, 1, 0, 0]);
    expect([d.slotX(13), d.slotY(13), d.size]).toEqual([128, 128, 1536]);
  });

  it("shares a page's slot among the casters over it", () => {
    const d = new VsmPageDraws(128, 14);
    d.plan(sun(), [...box(10), ...box(10)], 2, view);
    expect(d.slotCount).toBe(2);
    expect(Array.from(d.drawSlots.slice(0, 4))).toEqual([0, 1, 0, 1]);
    expect(Array.from(d.drawCasters.slice(0, 4))).toEqual([0, 0, 1, 1]);
  });

  // ADR 0821 gap 23: a mesh batch's casters source is one caster for every instance of a model in the scene.
  it("places a caster of many instances by each instance's box, and draws it once a page", () => {
    const d = new VsmPageDraws(128, 14);
    // Two instances of caster 1 in the same pages as caster 0's box, and one of its instances 10 m on.
    const boxes = [...box(10), ...box(10), ...box(10), ...box(20)];
    d.plan(sun(), boxes, 4, view, [], 0, [0, 1, 1, 1], 2);
    const draws = Array.from({ length: d.drawCount }, (_, i) => `${d.drawCasters[i]}@${slotsOf(d)[d.drawSlots[i]!]![0]}:${slotsOf(d)[d.drawSlots[i]!]![1]! % SUN_ENTRIES}`);
    expect(draws).toEqual([
      `0@4:${sunEntry(10, 0)}`,
      `0@5:${sunEntry(5, 0)}`,
      `1@4:${sunEntry(10, 0)}`,
      `1@5:${sunEntry(5, 0)}`,
      // The instance at 20 m: level 7 (2 m pages) and 8 (4 m pages), a page each, and nothing around the rest of the batch.
      `1@5:${sunEntry(10, 0)}`,
      `1@6:${sunEntry(5, 0)}`,
    ]);
    // Planned as one box around its instances (10…21 m), the caster would take every page between them at three levels.
    const whole = new VsmPageDraws(128, 14);
    whole.plan(sun(), [...box(10), 10.2, 0.2, 0.2, 20.8, 0.8, 0.8], 2, view);
    expect(whole.drawCount).toBeGreaterThan(d.drawCount);
  });

  it("counts a caster's page once against the cap, and forgets the draws of an instance that has to wait", () => {
    const d = new VsmPageDraws(3, 14);
    const boxes = [...box(10), ...box(10), ...box(20), ...box(10)];
    const owners = [0, 0, 0, 0];
    d.plan(sun(), boxes, 4, view, [], 0, owners, 1);
    // The second instance adds nothing; the third needs two more draws and only one is left: it and the fourth wait.
    expect([d.drawCount, d.slotCount, d.waiting]).toEqual([2, 2, 2]);
    d.plan(sun(), boxes, 4, view, [], 0, owners, 1);
    // It goes first; the fourth's pages are new again this frame, and only one draw is left: it waits, and those after it.
    expect([d.drawCount, d.waiting]).toEqual([2, 3]);
    d.plan(sun(), boxes, 4, view, [], 0, owners, 1);
    // The fourth, then the first two for nothing more, and the third waits.
    expect([d.drawCount, d.waiting]).toEqual([2, 1]);
  });

  it("draws at most its capacity a frame: a caster that doesn't fit whole waits, and goes first next frame", () => {
    const d = new VsmPageDraws(3, 14);
    const boxes = [...box(10), ...box(20), ...box(30)];
    d.plan(sun(), boxes, 3, view);
    expect([d.drawCount, d.waiting]).toEqual([2, 2]); // the second needs two more draws: it and the third wait
    expect(Array.from(d.drawCasters.slice(0, d.drawCount))).toEqual([0, 0]);
    d.plan(sun(), boxes, 3, view);
    expect(Array.from(d.drawCasters.slice(0, d.drawCount))).toEqual([1, 1]);
    d.plan(sun(), boxes, 3, view);
    expect(Array.from(d.drawCasters.slice(0, d.drawCount))).toEqual([2, 2]);
  });

  it("places nothing without a sun", () => {
    const d = new VsmPageDraws(128, 14);
    d.plan(sun(false), [...box(10)], 1, view);
    expect([d.slotCount, d.drawCount, d.words[PAGE_DRAWS.COUNT]]).toEqual([0, 0, 0]);
  });

  it("places a caster's draws in a spot map's pages too: those its box covers at the mips marking picks near it", () => {
    const d = new VsmPageDraws(128, 14);
    const lights = [{ id: 7 }, { id: 3 }]; // 3 has no map this frame
    // A 0.6 m box 10.2–10.8 m along the spot's axis (+x; up y, right −z), seen from 0.5 m off it: a pixel of 10.2–10.8 mm
    // against a mip-0 texel of 0.0705 mm a metre of w gives marking's mip 3, and one past its farthest, mip 4. Its ndc
    // square is x −0.136…−0.032, y 0.032…0.136: pages (6–7, 8–9) of mip 3's 16 a side, (3, 4) of mip 4's 8.
    d.plan(withLocals(false), [...box(10)], 1, view, lights, 2);
    const slots = slotsOf(d);
    expect(new Set(slots.map((s) => s[0]))).toEqual(new Set([20]));
    const entries = slots.map((s) => s[1]! - (1000000 + 20 * 21845));
    expect(entries).toEqual([localEntry(3, 6, 8), localEntry(3, 7, 8), localEntry(3, 6, 9), localEntry(3, 7, 9), localEntry(4, 3, 4)]);
    // Each slot's matrix is its page's (perspective: w the distance along the axis).
    const face = new Float32Array(16);
    spotClip([0, 0, 0, 1, 0, 0, Math.PI / 3, 40], LOCAL_NEAR, face, 0);
    const want = new Float32Array(16);
    const s = slots.findIndex((x) => x[1] === 1000000 + 20 * 21845 + localEntry(3, 7, 8));
    localPageMatrix(face, 3, 7, 8, false, want, 0);
    expect(Array.from(d.matrices.slice(s * 16, s * 16 + 16))).toEqual(Array.from(want));
  });

  it("places a point light's draws only in the faces its box is in front of, after the sun's, under one cap", () => {
    const d = new VsmPageDraws(128, 14);
    d.plan(withLocals(), [...box(10)], 1, view, [{ id: 9 }], 1);
    const maps = slotsOf(d).map((s) => s[0]!);
    expect(maps.slice(0, 2)).toEqual([4, 5]); // the sun's two pages first
    expect(new Set(maps.slice(2))).toEqual(new Set([30])); // then the +x face's alone
    expect(d.drawCount).toBe(d.slotCount);
    // A capacity the sun fills: the local draws wait their turn with the caster.
    const small = new VsmPageDraws(2, 14);
    small.plan(withLocals(), [...box(10)], 1, view, [{ id: 9 }], 1);
    expect([small.drawCount, small.slotCount]).toEqual([2, 2]); // first in line: it takes what fits
  });

  it("gives each slot a matrix filling the clip square with its page and the level's depth, reversed on request", () => {
    const l = { map: 0, table: 0, level: 6, originX: 0, originY: 0, depthNear: 10, depthFar: 30, toLight: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) };
    const m = new Float32Array(16);
    const apply = (p: number[]) => [0, 1, 2].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!);
    pageMatrix(l, 3, 5, 1, false, m, 0);
    expect(apply([3, 5, 10]).map((x) => +x.toFixed(6) + 0)).toEqual([-1, -1, 0]);
    expect(apply([4, 6, 30]).map((x) => +x.toFixed(6) + 0)).toEqual([1, 1, 1]);
    expect(m[15]).toBe(1);
    pageMatrix(l, 3, 5, 1, true, m, 0);
    expect(apply([3, 5, 10]).map((x) => +x.toFixed(6) + 0)).toEqual([-1, -1, 1]);
    expect(apply([4, 6, 30]).map((x) => +x.toFixed(6) + 0)).toEqual([1, 1, 0]);
  });
});
