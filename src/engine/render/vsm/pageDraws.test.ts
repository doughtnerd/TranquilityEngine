// ADR 0782 §4 "Babylon-path casters" (wave 5, T26): which casters the renderer draws itself, the pages the CPU places
// their draws in (the sun levels marking gives receivers near them, their light-space box's pages there), one slot a page
// shared by every caster over it, the cap of draws a frame with casters waiting their turn, and each slot's matrix.
import { describe, expect, it } from "vitest";
import type { VsmSunLevel } from "./index";
import { PAGE_DRAWS, pageMatrix, vsmBabylonPath, VsmPageDraws } from "./pageDraws";
import { sunEntry } from "./pageMath";

/** A sun whose light space is the world's (x, y across, z along), levels 2…15 centred on the origin, depth 0…100. */
function sun(live = true) {
  return {
    sunLevel: (i: number, out: VsmSunLevel) => {
      if (!live || i > 13) return false;
      out.map = i;
      out.level = 2 + i;
      out.originX = out.originY = 0;
      out.depthNear = 0;
      out.depthFar = 100;
      out.toLight.fill(0);
      out.toLight[0] = out.toLight[5] = out.toLight[10] = out.toLight[15] = 1;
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
    // Level 6 (map 4): page (10, 0); level 7 (map 5): page (5, 0).
    expect(slotsOf(d)).toEqual([
      [4, sunEntry(10, 0)],
      [5, sunEntry(5, 0)],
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

  it("gives each slot a matrix filling the clip square with its page and the level's depth, reversed on request", () => {
    const l = { map: 0, level: 6, originX: 0, originY: 0, depthNear: 10, depthFar: 30, toLight: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) };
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
