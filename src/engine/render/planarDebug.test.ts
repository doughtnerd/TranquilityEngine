// ADR 0785 (T25): what planar reflections' debug views draw from a camera's slots: the mirrors' fills, their outlines
// and the boxes each view kept, as world-space vertices tagged with their slot.
import { describe, expect, it } from "vitest";
import { emptyPlanarDebugSlot, packPlanarDebug, PLANAR_DEBUG_COLORS, PLANAR_DEBUG_VERTEX_FLOATS, planarDebugVertices, reservePlanarDebugBoxes, type PlanarDebugSlot } from "./planarDebug";

/** A slot holding a 2 × 2 mirror in the XY plane at z = `z`, which kept `boxes` (min, max each). */
function slot(z: number, options: { shown?: boolean; drew?: boolean; boxes?: number[][] } = {}): PlanarDebugSlot {
  const s = emptyPlanarDebugSlot();
  s.shown = options.shown ?? true;
  s.drew = options.drew ?? true;
  for (let k = 0; k < 4; k++) s.corners.set([k & 1 ? 1 : -1, k & 2 ? 1 : -1, z], k * 3);
  const boxes = options.boxes ?? [];
  reservePlanarDebugBoxes(s, boxes.length);
  boxes.forEach((b, i) => s.boxes.set(b, i * 6));
  s.boxCount = boxes.length;
  return s;
}

/** The packed vertices as [x, y, z, slot] tuples. */
function vertices(slots: PlanarDebugSlot[], view: "planarVisibility" | "planarProbes") {
  const n = planarDebugVertices(slots, slots.length, view);
  const out = new Float32Array((n.fill + n.lines) * PLANAR_DEBUG_VERTEX_FLOATS).fill(NaN);
  packPlanarDebug(slots, slots.length, view, out);
  const list: number[][] = [];
  for (let i = 0; i < out.length; i += PLANAR_DEBUG_VERTEX_FLOATS) list.push(Array.from(out.subarray(i, i + PLANAR_DEBUG_VERTEX_FLOATS)));
  return { ...n, list };
}

describe("planar reflections' debug views (ADR 0785, T25)", () => {
  it("planarProbes: each shown mirror as two triangles over its corners, then its outline, tagged with its slot", () => {
    const v = vertices([slot(0), slot(5)], "planarProbes");
    expect(v.fill).toBe(12);
    expect(v.lines).toBe(16);
    expect(v.list.slice(0, 6)).toEqual([[-1, -1, 0, 0], [1, -1, 0, 0], [1, 1, 0, 0], [-1, -1, 0, 0], [1, 1, 0, 0], [-1, 1, 0, 0]]);
    expect(v.list.slice(6, 12).every((p) => p[2] === 5 && p[3] === 1)).toBe(true);
    // The outline: four edges around the rectangle, each corner twice.
    expect(v.list.slice(12, 20)).toEqual([[-1, -1, 0, 0], [1, -1, 0, 0], [1, -1, 0, 0], [1, 1, 0, 0], [1, 1, 0, 0], [-1, 1, 0, 0], [-1, 1, 0, 0], [-1, -1, 0, 0]]);
    expect(v.list.slice(20).every((p) => p[3] === 1)).toBe(true);
    expect(v.list.flat().some(Number.isNaN)).toBe(false); // exactly as many as counted
  });

  it("planarVisibility: outlines and each kept box's twelve edges, no fill; boxes only for views that drew this frame", () => {
    const kept = [[0, 0, 0, 1, 2, 3]];
    const v = vertices([slot(0, { boxes: kept }), slot(1, { drew: false, boxes: kept })], "planarVisibility");
    expect(v.fill).toBe(0);
    expect(v.lines).toBe(8 + 24 + 8);
    const edges = v.list.slice(8, 32);
    expect(edges.every((p) => p[3] === 0)).toBe(true);
    // Twelve edges along the axes, each between corners of the box.
    for (let e = 0; e < 12; e++) {
      const [a, b] = [edges[e * 2]!, edges[e * 2 + 1]!];
      const differ = [0, 1, 2].filter((i) => a[i] !== b[i]);
      expect(differ).toHaveLength(1);
      for (let i = 0; i < 3; i++) expect([kept[0]![i], kept[0]![i + 3]]).toContain(a[i]);
    }
    const unique = new Set(edges.map((p) => p.slice(0, 3).join()));
    expect(unique.size).toBe(8);
    // The second slot's view is kept from an earlier frame: its outline alone.
    expect(v.list.slice(32).every((p) => p[3] === 1 && p[2] === 1)).toBe(true);
  });

  it("skips slots that hold no view", () => {
    expect(planarDebugVertices([slot(0, { shown: false, boxes: [[0, 0, 0, 1, 1, 1]] })], 1, "planarVisibility")).toEqual({ fill: 0, lines: 0 });
    expect(planarDebugVertices([slot(0, { shown: false })], 1, "planarProbes")).toEqual({ fill: 0, lines: 0 });
    // Only the first `count` slots.
    expect(planarDebugVertices([slot(0), slot(1)], 1, "planarProbes")).toEqual({ fill: 6, lines: 8 });
  });

  it("grows a slot's box list only when it is outgrown, and has a colour per slot", () => {
    const s = emptyPlanarDebugSlot();
    const first = s.boxes;
    reservePlanarDebugBoxes(s, 3);
    expect(s.boxes).toBe(first);
    reservePlanarDebugBoxes(s, 100);
    expect(s.boxes.length).toBeGreaterThanOrEqual(600);
    const grown = s.boxes;
    reservePlanarDebugBoxes(s, 100);
    expect(s.boxes).toBe(grown);
    expect(PLANAR_DEBUG_COLORS).toHaveLength(4);
    expect(new Set(PLANAR_DEBUG_COLORS.map((c) => c.join())).size).toBe(4);
  });
});
