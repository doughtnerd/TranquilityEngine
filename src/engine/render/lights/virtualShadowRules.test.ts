// ADR 0782 §7, §9: the virtual shadow tier table (every tier) and a camera's 16 slots (nearest first, kept with 25 %
// hysteresis, stable indices).
import { describe, expect, it } from "vitest";
import { SHADOW_QUALITIES } from "../../core/graphics";
import { SLOT_HYSTERESIS, SLOT_METHOD, slotMethod, VIRTUAL_SHADOW_TIERS, VirtualShadowSlots, sphereDistance, virtualShadowTier, type VirtualShadowCandidates } from "./virtualShadowRules";

describe("virtual shadow tiers (ADR 0782 §9, G0)", () => {
  it("sizes each tier's pools, pages a frame, SMRT, stride, clip and pairs", () => {
    const rows = Object.entries(VIRTUAL_SHADOW_TIERS).map(([name, t]) => [name, t.staticPages, t.compositePages, t.lodBias, t.pagesPerFrame, `${t.sunRays}x${t.sunSteps}`, `${t.localRays}x${t.localSteps}`, t.markStride, t.rasterClip, t.pairs, t.shadowMovesDistance]);
    expect(rows).toEqual([
      ["medium", 256, 256, 1, 64, "2x4", "1x4", 2, "discard", 131072, 30],
      ["high", 1024, 512, 0, 256, "4x6", "2x4", 2, "discard", 262144, 50],
      ["ultra", 2048, 1024, 0, 512, "8x8", "4x6", 2, "discard", 262144, 80],
    ]);
  });

  it("lays each pool's pages out in a texture WebGPU guarantees (128² pages, ≤ 8192 a side)", () => {
    for (const t of Object.values(VIRTUAL_SHADOW_TIERS)) {
      for (const [pages, size] of [
        [t.staticPages, t.staticPool],
        [t.compositePages, t.compositePool],
      ] as const) {
        expect((size.width / 128) * (size.height / 128)).toBe(pages);
        expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(8192);
      }
      expect(t.compositePages).toBeLessThanOrEqual(t.staticPages);
      expect(t.slots).toBe(16);
      expect([t.firstLevel, t.lastLevel]).toEqual([2, 15]);
    }
    // 4 bytes a texel: 16 / 64 / 128 MB static, 16 / 32 / 64 MB composite.
    const mb = (s: { width: number; height: number }) => (s.width * s.height * 4) / 2 ** 20;
    expect(Object.values(VIRTUAL_SHADOW_TIERS).map((t) => [mb(t.staticPool), mb(t.compositePool)])).toEqual([
      [16, 16],
      [64, 32],
      [128, 64],
    ]);
  });

  it("gives virtual shadows to medium, high and ultra with the setting on, and to nothing else", () => {
    for (const shadows of SHADOW_QUALITIES) {
      expect(virtualShadowTier(shadows, false)).toBeNull();
      const on = virtualShadowTier(shadows, true);
      if (shadows === "medium" || shadows === "high" || shadows === "ultra") expect(on).toBe(VIRTUAL_SHADOW_TIERS[shadows]);
      else expect(on).toBeNull();
    }
  });
});

describe("a camera's virtual shadow slots (ADR 0782 §7)", () => {
  const candidates = (pairs: readonly (readonly [id: number, distance: number])[]): VirtualShadowCandidates => ({ count: pairs.length, ids: pairs.map((p) => p[0]), distances: pairs.map((p) => p[1]) });
  const holders = (s: VirtualShadowSlots) => [...s.lights].filter((id) => id >= 0).sort((a, b) => a - b);

  it("measures a light's distance to its sphere, 0 inside it", () => {
    expect(sphereDistance(0, 0, 0, 10, 0, 0, 4)).toBe(6);
    expect(sphereDistance(0, 0, 0, 1, 0, 0, 4)).toBe(0);
  });

  it("gives the 16 nearest of 20 lights a slot, nearest in the lowest slots", () => {
    const slots = new VirtualShadowSlots();
    const lights = Array.from({ length: 20 }, (_, i) => [100 + i, 20 - i] as const); // id 119 nearest
    expect(slots.update(candidates(lights))).toBe(16);
    expect(holders(slots)).toEqual(Array.from({ length: 16 }, (_, i) => 104 + i));
    expect(slots.slotOf(119)).toBe(0);
    expect(slots.slotOf(104)).toBe(15);
    expect(slots.slotOf(100)).toBe(-1);
  });

  it("keeps each light's slot index from frame to frame while the order changes", () => {
    const slots = new VirtualShadowSlots(4);
    slots.update(candidates([[1, 1], [2, 2], [3, 3], [4, 4]]));
    const before = [...slots.lights];
    slots.update(candidates([[1, 4], [2, 3], [3, 2], [4, 1]]));
    expect([...slots.lights]).toEqual(before);
  });

  it("keeps a holder until it is 25 % farther than the last slot's distance, then gives its slot to the nearest other", () => {
    const slots = new VirtualShadowSlots(2);
    slots.update(candidates([[1, 1], [2, 10], [3, 20]]));
    expect(holders(slots)).toEqual([1, 2]);
    const held = slots.slotOf(2);
    // Light 3 now nearer than 2, but 2 is within 1.25 × the 2nd nearest (3 at 9): kept.
    expect(slots.update(candidates([[1, 1], [2, 9 * SLOT_HYSTERESIS - 0.01], [3, 9]]))).toBe(2);
    expect(holders(slots)).toEqual([1, 2]);
    // Past 1.25 ×: light 3 takes the slot light 2 held.
    slots.update(candidates([[1, 1], [2, 9 * SLOT_HYSTERESIS + 0.01], [3, 9]]));
    expect(holders(slots)).toEqual([1, 3]);
    expect(slots.slotOf(3)).toBe(held);
  });

  it("frees the slot of a light that is no longer a candidate, and fills the lowest free slot", () => {
    const slots = new VirtualShadowSlots(3);
    slots.update(candidates([[1, 1], [2, 2], [3, 3]]));
    expect([...slots.lights]).toEqual([1, 2, 3]);
    expect(slots.update(candidates([[1, 1], [3, 3]]))).toBe(2);
    expect([...slots.lights]).toEqual([1, -1, 3]);
    slots.update(candidates([[1, 1], [3, 3], [7, 0.5]]));
    expect([...slots.lights]).toEqual([1, 7, 3]);
  });

  describe("by the Light's shadowMethod (ADR 0783 §4, T21)", () => {
    const withMethods = (rows: readonly (readonly [id: number, distance: number, method: number])[]): VirtualShadowCandidates => ({
      count: rows.length,
      ids: rows.map((r) => r[0]),
      distances: rows.map((r) => r[1]),
      methods: rows.map((r) => r[2]),
    });
    const { AUTO, SHADOW_MAP, TRACED } = SLOT_METHOD;

    it("maps each shadowMethod to its slot method", () => {
      expect([slotMethod("auto"), slotMethod("shadowMap"), slotMethod("traced")]).toEqual([AUTO, SHADOW_MAP, TRACED]);
    });
    it("puts shadowMap lights first, however far, then the nearest auto lights; traced lights never take one", () => {
      const slots = new VirtualShadowSlots(3);
      expect(slots.update(withMethods([[1, 1, AUTO], [2, 2, TRACED], [3, 50, SHADOW_MAP], [4, 3, AUTO], [5, 40, SHADOW_MAP], [6, 0.5, TRACED]]))).toBe(3);
      expect(holders(slots)).toEqual([1, 3, 5]);
      // Nearest first among the shadowMap lights: with two slots both go to them.
      const two = new VirtualShadowSlots(2);
      two.update(withMethods([[1, 1, AUTO], [3, 50, SHADOW_MAP], [5, 40, SHADOW_MAP], [7, 60, SHADOW_MAP]]));
      expect(holders(two)).toEqual([3, 5]);
    });
    it("gives a holder's slot to a shadowMap light whatever the hysteresis, and keeps a shadowMap holder ahead of auto lights", () => {
      const slots = new VirtualShadowSlots(2);
      slots.update(withMethods([[1, 1, AUTO], [2, 2, AUTO]]));
      expect(holders(slots)).toEqual([1, 2]);
      // A far shadowMap light arrives: the farther auto holder (well within 25 % of anything) gives way.
      slots.update(withMethods([[1, 1, AUTO], [2, 2, AUTO], [9, 100, SHADOW_MAP]]));
      expect(holders(slots)).toEqual([1, 9]);
      // The shadowMap holder stays while nearer auto lights come.
      slots.update(withMethods([[1, 1, AUTO], [2, 0.5, AUTO], [3, 0.2, AUTO], [9, 100, SHADOW_MAP]]));
      expect(holders(slots)).toContain(9);
    });
    it("lets a light that turns traced go at once", () => {
      const slots = new VirtualShadowSlots(2);
      slots.update(withMethods([[1, 1, AUTO], [2, 2, AUTO]]));
      slots.update(withMethods([[1, 1, TRACED], [2, 2, AUTO]]));
      expect([...slots.lights]).toEqual([-1, 2]);
    });
    it("without methods, every light is auto (0782's rule)", () => {
      const a = new VirtualShadowSlots(2);
      const b = new VirtualShadowSlots(2);
      a.update(candidates([[1, 3], [2, 1], [3, 2]]));
      b.update(withMethods([[1, 3, AUTO], [2, 1, AUTO], [3, 2, AUTO]]));
      expect([...a.lights]).toEqual([...b.lights]);
    });
  });

  it("uses fewer slots with fewer candidates, none with none", () => {
    const slots = new VirtualShadowSlots();
    expect(slots.update(candidates([[5, 3]]))).toBe(1);
    expect(slots.update(candidates([]))).toBe(0);
    expect([...slots.lights].every((id) => id === -1)).toBe(true);
  });
});
