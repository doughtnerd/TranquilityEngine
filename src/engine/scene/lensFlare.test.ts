import { describe, expect, it } from "vitest";
import { Color } from "../core/color";
import { checkFormat } from "../core/formatHeader";
import {
  defaultLensFlare,
  defaultLensFlareElement,
  formatLensFlare,
  LENS_FLARE_DISTRIBUTIONS,
  LENS_FLARE_ELEMENT_TYPES,
  LENS_FLARE_FORMAT,
  lensFlareJSON,
  parseLensFlare,
  type LensFlareElement,
} from "./lensFlare";

const element = (patch: Record<string, unknown>) => ({ ...patch });
const parse1 = (patch: Record<string, unknown>) => parseLensFlare({ format: LENS_FLARE_FORMAT, elements: [element(patch)] }, "f.lensflare.json");

describe("lens flare assets (ADR 0785 §4.2)", () => {
  it("defaultLensFlareElement gives every field its default, for each element type", () => {
    for (const type of LENS_FLARE_ELEMENT_TYPES) {
      const e = defaultLensFlareElement(type);
      expect(e).toEqual({
        type,
        texture: "",
        sides: 6,
        roundness: 0,
        tint: new Color(1, 1, 1, 1),
        intensity: 1,
        scale: 1,
        aspect: 1,
        rotation: 0,
        autoRotate: false,
        position: 1,
        count: 1,
        spread: 0,
        distribution: "uniform",
        seed: 0,
        positionCurve: [0, 1],
        scaleCurve: [1, 1],
        edgeFalloff: 0.1,
        modulateByLightColor: true,
      });
    }
    expect(defaultLensFlareElement().type).toBe("circle");
    // each call is its own element
    const a = defaultLensFlareElement();
    a.tint.r = 0;
    a.positionCurve[0] = 5;
    expect(defaultLensFlareElement().tint.r).toBe(1);
    expect(defaultLensFlareElement().positionCurve[0]).toBe(0);
  });

  it("the default flare has elements and parses back to itself without problems", () => {
    const f = defaultLensFlare();
    expect(f.elements.length).toBeGreaterThan(1);
    const r = parseLensFlare(JSON.parse(formatLensFlare(f)));
    expect(r).toMatchObject({ ok: true, problems: [] });
    expect(r.flare).toEqual(f);
  });

  it("parseLensFlare round-trips lensFlareJSON for every element type and distribution", () => {
    const elements: LensFlareElement[] = [];
    for (const type of LENS_FLARE_ELEMENT_TYPES) {
      for (const distribution of LENS_FLARE_DISTRIBUTIONS) {
        elements.push({
          ...defaultLensFlareElement(type),
          distribution,
          texture: type === "image" ? "flares/ghost.png" : "",
          sides: 5,
          roundness: 0.25,
          tint: Color.from("#ff8040"),
          intensity: 2.5,
          scale: 0.4,
          aspect: 1.5,
          rotation: 30,
          autoRotate: true,
          position: 0.25,
          count: 7,
          spread: 1.5,
          seed: 42,
          positionCurve: [0.1, 0.9],
          scaleCurve: [2, 0.5],
          edgeFalloff: 0.6,
          modulateByLightColor: false,
        });
      }
    }
    const json = JSON.parse(JSON.stringify(lensFlareJSON({ elements })));
    const r = parseLensFlare(json);
    expect(r).toMatchObject({ ok: true, problems: [] });
    expect(r.flare.elements).toEqual(elements);
  });

  it("a missing field reads its default with no problem", () => {
    const r = parse1({ type: "ring" });
    expect(r.problems).toEqual([]);
    expect(r.flare.elements[0]).toEqual(defaultLensFlareElement("ring"));
    expect(parseLensFlare({ format: LENS_FLARE_FORMAT })).toMatchObject({ ok: true, problems: [], flare: { elements: [] } });
    expect(parse1({}).flare.elements[0]).toEqual(defaultLensFlareElement("circle"));
  });

  it("a bad value is reported and read as its default, for each field", () => {
    const bad: Record<string, unknown> = {
      texture: 5,
      sides: "six",
      roundness: null,
      tint: "red",
      intensity: "bright",
      scale: {},
      aspect: NaN,
      rotation: "90",
      autoRotate: "yes",
      position: [1],
      count: "3",
      spread: true,
      seed: "a",
      positionCurve: [0, "x"],
      scaleCurve: [1],
      edgeFalloff: "soft",
      modulateByLightColor: 1,
    };
    for (const [key, value] of Object.entries(bad)) {
      const r = parse1({ [key]: value });
      expect(r.ok, key).toBe(true);
      expect(r.problems, key).toHaveLength(1);
      expect(r.problems[0], key).toContain(`"${key}"`);
      expect(r.flare.elements[0], key).toEqual(defaultLensFlareElement());
    }
    const bad2 = parse1({ tint: [1, "a"] });
    expect(bad2.problems).toHaveLength(1);
    expect(bad2.flare.elements[0]!.tint).toEqual(new Color(1, 1, 1, 1));
  });

  it("an unknown type or distribution is reported and read as the default", () => {
    const t = parse1({ type: "star", count: 2 });
    expect(t.problems).toHaveLength(1);
    expect(t.problems[0]).toContain('unknown type "star"');
    expect(t.flare.elements[0]).toMatchObject({ type: "circle", count: 2 });
    const d = parse1({ distribution: "gauss" });
    expect(d.problems[0]).toContain('unknown distribution "gauss"');
    expect(d.flare.elements[0]!.distribution).toBe("uniform");
  });

  it("counts, sides and ranges are held to their limits with a problem", () => {
    const r = parse1({ count: 500, sides: 1, roundness: 2, edgeFalloff: -1, intensity: -3, aspect: 0, positionCurve: [-1, 4], scaleCurve: [-2, 3] });
    const e = r.flare.elements[0]!;
    expect([e.count, e.sides, e.roundness, e.edgeFalloff, e.intensity]).toEqual([64, 3, 1, 0, 0]);
    expect(e.aspect).toBeGreaterThan(0);
    expect(e.positionCurve).toEqual([0, 1]);
    expect(e.scaleCurve).toEqual([0, 3]);
    expect(r.problems).toHaveLength(8);
    expect(parse1({ count: 0 }).flare.elements[0]!.count).toBe(1);
    expect(parse1({ sides: 99 }).flare.elements[0]!.sides).toBe(32);
    expect(parse1({ count: 2.9 }).flare.elements[0]!.count).toBe(2);
    expect(parse1({ count: 2.9 }).problems).toEqual([]);
  });

  it("a malformed list or element is reported", () => {
    expect(parseLensFlare({ format: LENS_FLARE_FORMAT, elements: "x" }, "w")).toMatchObject({ ok: true, flare: { elements: [] }, problems: [expect.stringContaining('"elements"')] });
    const r = parseLensFlare({ format: LENS_FLARE_FORMAT, elements: [3, { type: "ring" }, null] }, "w");
    expect(r.flare.elements.map((e) => e.type)).toEqual(["ring"]);
    expect(r.problems).toHaveLength(2);
  });

  it("a wrong or missing header fails with checkFormat's message and ok false", () => {
    for (const raw of [{ elements: [] }, { format: "myco.material@1", elements: [] }, { format: "myco.lensflare@2" }, [], null, "x"]) {
      const r = parseLensFlare(raw, "a.lensflare.json");
      const check = checkFormat(raw, LENS_FLARE_FORMAT, "a.lensflare.json");
      expect(r.ok).toBe(false);
      expect(r.flare.elements).toEqual([]);
      expect(check.ok).toBe(false);
      expect(r.problems).toEqual([check.ok ? "" : check.message]);
    }
  });

  it("formatLensFlare writes formatJson text, format first, colours as hex", () => {
    const f = { elements: [{ ...defaultLensFlareElement("polygon"), tint: Color.from("#336699") }] };
    const text = formatLensFlare(f);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.startsWith('{\n  "format": "myco.lensflare@1",')).toBe(true);
    const o = JSON.parse(text);
    expect(o.elements[0].tint).toBe("#336699");
    expect(Object.keys(o.elements[0])).toEqual(
      expect.arrayContaining(["type", "tint", "intensity", "scale", "aspect", "rotation", "autoRotate", "position", "count", "spread", "distribution", "seed", "positionCurve", "scaleCurve", "edgeFalloff", "modulateByLightColor", "texture", "sides", "roundness"]),
    );
    expect(text).toContain('"positionCurve": [0, 1]');
    expect(parseLensFlare(o).flare).toEqual(f);
    expect(formatLensFlare(parseLensFlare(o).flare)).toBe(text);
  });
});
