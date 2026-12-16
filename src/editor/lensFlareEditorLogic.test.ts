// The lens flare editor's logic (ADR 0785 §4.2): the rows each element shape shows, every option of every row, and the
// list edits, checked through the file the edit would write (`formatLensFlare` / `parseLensFlare`).
import { describe, expect, it } from "vitest";
import { Color } from "../engine/core/color";
import { LENS_FLARE_DISTRIBUTIONS, LENS_FLARE_ELEMENT_TYPES, defaultLensFlare, defaultLensFlareElement, formatLensFlare, parseLensFlare, type LensFlareElement } from "../engine/scene/lensFlare";
import { addElement, duplicateElement, elementSummary, lensFlareFormat, moveElement, patchElement, removeElement, sameLensFlare, visibleRows } from "./lensFlareEditorLogic";

const keys = (e: LensFlareElement) => visibleRows(e).map((r) => r.key);
const element = (patch: Partial<LensFlareElement> = {}): LensFlareElement => ({ ...defaultLensFlareElement("circle"), ...patch });
/** The flare as a file holds it, read back: an edit's whole effect. */
const roundTrip = (flare: { elements: LensFlareElement[] }) => parseLensFlare(JSON.parse(formatLensFlare(flare)));

describe("the rows an element shows", () => {
  it("shows the image row for an image only, sides and roundness for a polygon only", () => {
    expect(keys(element({ type: "image" }))).toContain("texture");
    for (const type of ["circle", "polygon", "ring"] as const) expect(keys(element({ type }))).not.toContain("texture");
    for (const type of ["image", "circle", "ring"] as const) {
      expect(keys(element({ type }))).not.toContain("sides");
      expect(keys(element({ type }))).not.toContain("roundness");
    }
    expect(keys(element({ type: "polygon" }))).toEqual(expect.arrayContaining(["sides", "roundness"]));
  });

  it("shows the edge falloff for the procedural shapes and not for an image", () => {
    expect(keys(element({ type: "image" }))).not.toContain("edgeFalloff");
    for (const type of ["circle", "polygon", "ring"] as const) expect(keys(element({ type }))).toContain("edgeFalloff");
  });

  it("hides spread, distribution, seed and curves for one copy", () => {
    const one = keys(element({ count: 1 }));
    for (const k of ["spread", "distribution", "seed", "positionCurve", "scaleCurve"]) expect(one).not.toContain(k);
  });

  it("shows seed for random copies and the curves for curve copies, each only for its distribution", () => {
    const by = Object.fromEntries(LENS_FLARE_DISTRIBUTIONS.map((distribution) => [distribution, keys(element({ count: 3, distribution }))]));
    expect(by.uniform).toEqual(expect.arrayContaining(["spread", "distribution"]));
    expect(by.uniform).not.toContain("seed");
    expect(by.uniform).not.toContain("positionCurve");
    expect(by.random).toContain("seed");
    expect(by.random).not.toContain("positionCurve");
    expect(by.curve).toEqual(expect.arrayContaining(["positionCurve", "scaleCurve"]));
    expect(by.curve).not.toContain("seed");
  });

  it("always shows type, tint, intensity, scale, aspect, rotation, auto rotate, position, count and the light colour toggle", () => {
    for (const type of LENS_FLARE_ELEMENT_TYPES) {
      expect(keys(element({ type }))).toEqual(expect.arrayContaining(["type", "tint", "intensity", "scale", "aspect", "rotation", "autoRotate", "position", "count", "modulateByLightColor"]));
    }
  });

  it("covers every field the file holds: a flare with all rows shown has a row for each element field", () => {
    const all = new Set<string>();
    for (const type of LENS_FLARE_ELEMENT_TYPES) for (const distribution of LENS_FLARE_DISTRIBUTIONS) for (const k of keys(element({ type, distribution, count: 2 }))) all.add(k);
    expect([...all].sort()).toEqual(Object.keys(defaultLensFlareElement()).sort());
  });
});

describe("setting a value", () => {
  const flare = { elements: [element(), element({ type: "polygon" })] };

  it("sets every type, and every distribution, and writes them to the file", () => {
    for (const type of LENS_FLARE_ELEMENT_TYPES) expect(roundTrip(patchElement(flare, 0, { type })).flare.elements[0]!.type).toBe(type);
    for (const distribution of LENS_FLARE_DISTRIBUTIONS) expect(roundTrip(patchElement(flare, 0, { distribution })).flare.elements[0]!.distribution).toBe(distribution);
  });

  it("sets each number, flag, colour, texture and pair, leaving the other elements and fields alone", () => {
    const patch: Partial<LensFlareElement> = {
      texture: "images/ghost.png",
      sides: 8,
      roundness: 0.5,
      tint: Color.from("#ff8800"),
      intensity: 2.5,
      scale: 0.4,
      aspect: 2,
      rotation: 45,
      autoRotate: true,
      position: 0.75,
      count: 6,
      spread: 1.5,
      seed: 42,
      positionCurve: [0.1, 0.9],
      scaleCurve: [0.5, 2],
      edgeFalloff: 0.7,
      modulateByLightColor: false,
    };
    const next = patchElement(flare, 1, patch);
    const back = roundTrip(next);
    expect(back.problems).toEqual([]);
    const e = back.flare.elements[1]!;
    expect(e.texture).toBe("images/ghost.png");
    expect(e.sides).toBe(8);
    expect(e.roundness).toBe(0.5);
    expect(e.tint.toHex()).toBe("#ff8800");
    expect(e.intensity).toBe(2.5);
    expect(e.scale).toBe(0.4);
    expect(e.aspect).toBe(2);
    expect(e.rotation).toBe(45);
    expect(e.autoRotate).toBe(true);
    expect(e.position).toBe(0.75);
    expect(e.count).toBe(6);
    expect(e.spread).toBe(1.5);
    expect(e.seed).toBe(42);
    expect(e.positionCurve).toEqual([0.1, 0.9]);
    expect(e.scaleCurve).toEqual([0.5, 2]);
    expect(e.edgeFalloff).toBe(0.7);
    expect(e.modulateByLightColor).toBe(false);
    expect(e.type).toBe("polygon"); // untouched
    expect(next.elements[0]).toBe(flare.elements[0]); // the other element is the same object
  });

  it("holds values to the format's limits instead of writing a file the reader would correct", () => {
    const held = patchElement(flare, 1, { sides: 100, count: 0, roundness: 3, edgeFalloff: -1, intensity: -2, scale: -1, aspect: 0, positionCurve: [-1, 2], scaleCurve: [-1, 3] }).elements[1]!;
    expect(held.sides).toBe(32);
    expect(held.count).toBe(1);
    expect(held.roundness).toBe(1);
    expect(held.edgeFalloff).toBe(0);
    expect(held.intensity).toBe(0);
    expect(held.scale).toBe(0);
    expect(held.aspect).toBe(0.001);
    expect(held.positionCurve).toEqual([0, 1]);
    expect(held.scaleCurve).toEqual([0, 3]);
    expect(patchElement(flare, 1, { sides: 2 }).elements[1]!.sides).toBe(3);
    expect(patchElement(flare, 1, { count: 99 }).elements[1]!.count).toBe(64);
    expect(roundTrip(patchElement(flare, 1, { sides: 100 })).problems).toEqual([]);
  });

  it("keeps whole numbers whole", () => {
    const e = patchElement(flare, 1, { sides: 5.7, count: 2.9, seed: 3.4 }).elements[1]!;
    expect([e.sides, e.count, e.seed]).toEqual([5, 2, 3]);
  });

  it("ignores an index outside the list", () => {
    expect(patchElement(flare, 9, { scale: 2 })).toBe(flare);
  });
});

describe("the list", () => {
  it("adds an element of each type at its defaults, after the last", () => {
    for (const type of LENS_FLARE_ELEMENT_TYPES) {
      const next = addElement({ elements: [element({ scale: 7 })] }, type);
      expect(next.elements).toHaveLength(2);
      expect(next.elements[1]).toEqual(defaultLensFlareElement(type));
      expect(next.elements[0]!.scale).toBe(7);
    }
  });

  it("removes an element", () => {
    const flare = { elements: [element({ scale: 1 }), element({ scale: 2 }), element({ scale: 3 })] };
    expect(removeElement(flare, 1).elements.map((e) => e.scale)).toEqual([1, 3]);
    expect(removeElement({ elements: [element()] }, 0).elements).toEqual([]);
  });

  it("duplicates an element right after itself, as a separate copy", () => {
    const flare = { elements: [element({ scale: 1 }), element({ scale: 2, tint: Color.from("#102030") })] };
    const next = duplicateElement(flare, 1);
    expect(next.elements.map((e) => e.scale)).toEqual([1, 2, 2]);
    const patched = patchElement(next, 2, { tint: Color.from("#ffffff"), positionCurve: [0.5, 0.5] });
    expect(patched.elements[1]!.tint.toHex()).toBe("#102030");
    expect(patched.elements[1]!.positionCurve).toEqual([0, 1]);
    expect(duplicateElement(flare, 5)).toBe(flare);
  });

  it("moves an element up or down, and not past either end", () => {
    const flare = { elements: [element({ scale: 1 }), element({ scale: 2 }), element({ scale: 3 })] };
    expect(moveElement(flare, 2, -1).elements.map((e) => e.scale)).toEqual([1, 3, 2]);
    expect(moveElement(flare, 0, 1).elements.map((e) => e.scale)).toEqual([2, 1, 3]);
    expect(moveElement(flare, 0, -1)).toBe(flare);
    expect(moveElement(flare, 2, 1)).toBe(flare);
  });

  it("tells a changed flare from an unchanged one by the file it would write", () => {
    const a = defaultLensFlare();
    expect(sameLensFlare(a, defaultLensFlare())).toBe(true);
    expect(sameLensFlare(a, patchElement(a, 0, { intensity: 0.1 }))).toBe(false);
    expect(sameLensFlare(a, patchElement(a, 0, { intensity: a.elements[0]!.intensity }))).toBe(true);
  });

  it("names each element by its type, copies and position", () => {
    expect(elementSummary(element({ type: "ring", position: 1.8 }))).toBe("Ring at 1.8");
    expect(elementSummary(element({ type: "polygon", count: 4, position: 0.6 }))).toBe("Polygon x4 at 0.6");
    expect(elementSummary(element({ type: "image", position: 0 }))).toBe("Image at 0");
  });
});

describe("the asset format", () => {
  it("starts a new file as the engine's default flare and reads it back unchanged", () => {
    const text = lensFlareFormat.format(lensFlareFormat.empty());
    expect(text).toBe(formatLensFlare(defaultLensFlare()));
    const read = lensFlareFormat.parse(JSON.parse(text), "flares/new.lensflare.json");
    expect(read.problems).toEqual([]);
    expect(read.value.elements).toHaveLength(3);
  });

  it("reports a bad value as a problem, and reads a missing file as an empty flare", () => {
    const read = lensFlareFormat.parse({ format: "myco.lensflare@1", elements: [{ type: "blob" }] }, "f.lensflare.json");
    expect(read.problems.map((p) => p.message).join(" ")).toContain("unknown type");
    expect(lensFlareFormat.parse(undefined, "f.lensflare.json")).toEqual({ value: { elements: [] }, problems: [] });
  });
});
