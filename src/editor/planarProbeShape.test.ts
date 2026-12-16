// The planar reflection probe's gizmo shape (ADR 0785 §1.1): the mirror rectangle, the influence slab, the normal arrow,
// the face handles and what a drag on each writes, on a node at the origin and on a turned and scaled one.
import { describe, expect, it } from "vitest";
import { PLANAR_PROBE, planarMirrorWire, planarNormalWire, planarProbeFields, planarSlab } from "./planarProbeShape";
import { axisDrag, type Pose3D, type V3 } from "./shapeKit3d";

const IDENTITY: Pose3D = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
/** 90 degrees about +Y: the node's +X points at world -Z, its +Z at world +X. */
const TURNED: Pose3D = { position: [1, 2, 3], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [2, 3, 4] };
const near = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 5));
const points = (wire: readonly (readonly V3[])[]) => wire.flat();

describe("the mirror rectangle", () => {
  it("is the size's rectangle in the node's XY plane, one closed loop", () => {
    const [loop] = planarMirrorWire(planarProbeFields(10, 4, 0.5), IDENTITY);
    expect(loop).toHaveLength(5);
    near(loop![0]!, [-5, -2, 0]);
    near(loop![2]!, [5, 2, 0]);
    expect(loop![4]).toEqual(loop![0]);
    for (const p of loop!) expect(p[2]).toBeCloseTo(0, 6);
  });

  it("turns with the node, and ignores its scale (the mirror's size is in metres)", () => {
    const [loop] = planarMirrorWire(planarProbeFields(10, 4, 0.5), TURNED);
    // local (5, 2, 0) -> world: +X maps to -Z, +Y stays: position + (0, 2, -5)
    near(loop![2]!, [1, 4, -2]);
  });
});

describe("the influence slab", () => {
  it("is a box of the mirror's size, influenceDepth either side of the plane", () => {
    const slab = planarSlab(planarProbeFields(10, 4, 0.5), IDENTITY);
    expect(slab.half).toEqual([5, 2, 0.5]);
    expect(slab.center).toEqual([0, 0, 0]);
  });

  it("is drawn as twelve edges on top of the mirror and the normal, and not at all at depth 0", () => {
    const deep = PLANAR_PROBE.wire(planarProbeFields(10, 4, 0.5), IDENTITY);
    const flat = PLANAR_PROBE.wire(planarProbeFields(10, 4, 0), IDENTITY);
    expect(deep.length - flat.length).toBe(12);
    expect(flat.length).toBe(1 + 5); // the loop and the normal's shaft and four barbs
  });

  it("never has a negative depth", () => {
    expect(planarSlab(planarProbeFields(1, 1, -3), IDENTITY).half[2]).toBe(0);
  });
});

describe("the normal", () => {
  it("is an arrow from the node out along its +Z", () => {
    const [shaft] = planarNormalWire(planarProbeFields(10, 10, 0.5), IDENTITY);
    near(shaft![0]!, [0, 0, 0]);
    near(shaft![1]!, [0, 0, 2]); // a fifth of 10
    const turned = planarNormalWire(planarProbeFields(10, 10, 0.5), TURNED)[0]!;
    near(turned[1]!, [3, 2, 3]); // +Z turned onto world +X
  });

  it("is at least a quarter of a metre long, for a small mirror", () => {
    const [shaft] = planarNormalWire(planarProbeFields(0.5, 0.5, 0.5), IDENTITY);
    near(shaft![1]!, [0, 0, 0.25]);
  });
});

describe("the handles", () => {
  const f = planarProbeFields(10, 4, 0.5);

  it("sit on the slab's six faces", () => {
    const h = PLANAR_PROBE.handles(f, IDENTITY);
    expect(Object.keys(h).sort()).toEqual(["x+", "x-", "y+", "y-", "z+", "z-"]);
    near(h["x+"]!, [5, 0, 0]);
    near(h["y-"]!, [0, -2, 0]);
    near(h["z+"]!, [0, 0, 0.5]);
    near(h["z-"]!, [0, 0, -0.5]);
  });

  it("resize the mirror about its centre: a side dragged to 3 m out makes the size 6, whichever side", () => {
    expect(PLANAR_PROBE.press(f, IDENTITY, "x+")!(3, false)).toEqual({ size: [6, 4] });
    expect(PLANAR_PROBE.press(f, IDENTITY, "x-")!(3, false)).toEqual({ size: [6, 4] });
    expect(PLANAR_PROBE.press(f, IDENTITY, "y+")!(1.5, false)).toEqual({ size: [10, 3] });
    expect(PLANAR_PROBE.press(f, IDENTITY, "y-")!(1.5, true)).toEqual({ size: [10, 3] }); // Alt changes nothing: it is always about the centre
  });

  it("never shrink the mirror past the shortest extent", () => {
    const patch = PLANAR_PROBE.press(f, IDENTITY, "x+")!(-4, false) as { size: number[] };
    expect(patch.size[0]).toBeGreaterThan(0);
    expect(patch.size[1]).toBe(4);
  });

  it("set the influence depth from either side, never below 0", () => {
    expect(PLANAR_PROBE.press(f, IDENTITY, "z+")!(1.25, false)).toEqual({ influenceDepth: 1.25 });
    expect(PLANAR_PROBE.press(f, IDENTITY, "z-")!(0.75, false)).toEqual({ influenceDepth: 0.75 });
    expect(PLANAR_PROBE.press(f, IDENTITY, "z+")!(-2, false)).toEqual({ influenceDepth: 0 });
  });

  it("do nothing for a handle that isn't one of the six", () => {
    for (const h of ["", "x", "w+", "radius:x+", "blend", "x+x"]) expect(PLANAR_PROBE.press(f, IDENTITY, h)).toBeNull();
  });

  it("drag along the handle's axis: pulling the z+ handle of a flat slab out writes the depth, and x+ the width", () => {
    const flat = planarProbeFields(10, 4, 0);
    // The pointer ray looks down -Y at x = 0, z = 0 from above; the handle at the origin moves with the pointer along +Z.
    const press = { origin: [0, 5, 1], direction: [0, -1, 0] };
    const drag = axisDrag(PLANAR_PROBE, flat, IDENTITY, "z+", press)!;
    expect(drag).not.toBeNull();
    const patch = drag({ origin: [0, 5, 3], direction: [0, -1, 0] }, false)!;
    expect((patch as { influenceDepth: number }).influenceDepth).toBeCloseTo(2, 5);
    const widen = axisDrag(PLANAR_PROBE, f, IDENTITY, "x+", { origin: [5, 5, 0], direction: [0, -1, 0] })!;
    expect((widen({ origin: [7, 5, 0], direction: [0, -1, 0] }, false) as { size: number[] }).size).toEqual([14, 4]);
  });
});
