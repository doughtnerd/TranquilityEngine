import { describe, expect, it } from "vitest";
import { BAND_3D, OPAQUE_SURFACE, clampPriority, compareBlended, queueOf, queueOrder, takesPart, type Surface } from "./renderQueue";

const surface = (s: Partial<Surface>): Surface => ({ ...OPAQUE_SURFACE, ...s });

describe("render queues (ADR 0779)", () => {
  it("puts each surface kind and draw role in its queue", () => {
    expect(queueOf(OPAQUE_SURFACE)).toBe("opaque");
    expect(queueOf(surface({ kind: "cutout" }))).toBe("cutout");
    expect(queueOf(surface({ kind: "transparent" }))).toBe("transparent");
    expect(queueOf(surface({ kind: "transparent", transmissive: true }))).toBe("transmissive");
    expect(queueOf(OPAQUE_SURFACE, "sky")).toBe("sky");
    expect(queueOf(OPAQUE_SURFACE, "decal")).toBe("decal");
    expect(queueOf(OPAQUE_SURFACE, "overlay")).toBe("overlay");
  });

  it("follows Godot's rules for what a transparent surface takes part in", () => {
    for (const e of ["geometryPass", "depthWrite", "castShadows", "ssao", "contactShadows", "screenSpaceReflections", "screenSpaceGI", "velocity", "fogApply"] as const)
      expect(takesPart("transparent", e)).toBe(false);
    expect(takesPart("transparent", "receiveLighting")).toBe(true);
    expect(takesPart("transparent", "fogInShader")).toBe(true);
    for (const e of ["geometryPass", "depthWrite", "castShadows", "ssao"] as const) expect(takesPart("transparent", e, true)).toBe(true);
    expect(takesPart("transparent", "velocity", true)).toBe(false);
    for (const e of ["geometryPass", "castShadows", "ssao", "screenSpaceReflections", "velocity", "fogApply"] as const) {
      expect(takesPart("opaque", e)).toBe(true);
      expect(takesPart("cutout", e)).toBe(true);
    }
    expect(takesPart("opaque", "fogInShader")).toBe(false);
    expect(takesPart("decal", "geometryPass")).toBe(false);
    // §2 step 5: decals draw before the opaque image is finished, so the fog's apply fogs them, not their own shader.
    expect(takesPart("decal", "fogApply")).toBe(true);
    expect(takesPart("decal", "fogInShader")).toBe(false);
    expect(takesPart("overlay", "receiveLighting")).toBe(false);
  });

  it("clamps priorities to whole numbers in −128…127", () => {
    expect(clampPriority(3.6)).toBe(4);
    expect(clampPriority(500)).toBe(127);
    expect(clampPriority(-500)).toBe(-128);
    expect(clampPriority(Number.NaN)).toBe(0);
    expect(Object.is(clampPriority(-0.2), 0)).toBe(true);
  });

  it("sorts blended draws by band, then priority, then back to front", () => {
    const q = queueOrder("transparent");
    const far = { band: BAND_3D, queue: q, priority: 0, distance: 10 };
    const near = { band: BAND_3D, queue: q, priority: 0, distance: 2 };
    const raised = { band: BAND_3D, queue: q, priority: 1, distance: 50 };
    const twoD = { band: 5, queue: q, priority: 9, distance: 0 };
    expect([near, raised, far, twoD].sort(compareBlended)).toEqual([twoD, far, near, raised]);
  });

  it("orders the queues as §2 draws them", () => {
    const order = ["opaque", "cutout", "sky", "decal", "transmissive", "transparent", "overlay"] as const;
    for (let k = 1; k < order.length; k++) expect(queueOrder(order[k - 1])).toBeLessThan(queueOrder(order[k]));
  });

  it("sorts the transmissive queue before the transparent queue within a band, whatever their priority and distance", () => {
    const glass = { band: BAND_3D, queue: queueOrder("transmissive"), priority: 5, distance: 1 };
    const smoke = { band: BAND_3D, queue: queueOrder("transparent"), priority: -5, distance: 100 };
    const decal = { band: BAND_3D, queue: queueOrder("decal"), priority: 9, distance: 0 };
    expect([smoke, glass, decal].sort(compareBlended)).toEqual([decal, glass, smoke]);
  });
});
