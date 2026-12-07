// ADR 0691 §3: the hair shader's settings in a material file: written only where they differ from hair's defaults,
// read back the same, hair's own default transmission, the shader switch the Inspector makes, and bad values.
import { describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { defaultMaterialSettings, formatMaterial, parseMaterial, withShader, type MaterialSettings } from "../scene/material";

const materialJSON = (settings: MaterialSettings): Record<string, unknown> => JSON.parse(formatMaterial(settings));
const parse = (raw: Record<string, unknown>) => parseMaterial({ format: "myco.material@1", ...raw });

describe("hair material settings (ADR 0691 §3)", () => {
  it("has the hair defaults, and writes a default hair material as its shader alone", () => {
    const d = defaultMaterialSettings("hair");
    expect(d).toMatchObject({ shader: "hair", alphaCutoff: 0.5, flowMap: "", primaryShift: -0.1, secondaryShift: 0.1, primaryRoughness: 0.3, secondaryRoughness: 0.5, transmission: 0.5 });
    expect(d.rimTint).toEqual(Color.white);
    expect(materialJSON(d)).toEqual({ format: "myco.material@1", shader: "hair" });
    expect(parse({ shader: "hair" })).toEqual({ settings: d, problems: [] });
    // Other shaders keep their own transmission default.
    expect(defaultMaterialSettings().transmission).toBe(0);
  });

  it("round-trips every hair field, writing only those away from hair's defaults", () => {
    const s: MaterialSettings = {
      ...defaultMaterialSettings("hair"),
      color: Color.from("#553311"),
      texture: "textures/strands.png",
      alphaCutoff: 0.3,
      flowMap: "textures/flow.png",
      primaryShift: -0.25,
      secondaryShift: 0.2,
      primaryRoughness: 0.15,
      secondaryRoughness: 0.6,
      transmission: 0.8,
      rimTint: Color.from("#ffaa88"),
    };
    const json = materialJSON(s);
    expect(Object.keys(json).sort()).toEqual(["format", "shader", "color", "texture", "alphaCutoff", "flowMap", "primaryShift", "secondaryShift", "primaryRoughness", "secondaryRoughness", "transmission", "rimTint"].sort());
    expect(json.rimTint).toBe("#ffaa88");
    const back = parse(json);
    expect(back.problems).toEqual([]);
    expect(formatMaterial(back.settings)).toBe(formatMaterial(s));
    // Transmission 0 is written for hair (its default is 0.5), and left out at hair's default.
    expect(materialJSON({ ...defaultMaterialSettings("hair"), transmission: 0 }).transmission).toBe(0);
  });

  it("switches shader as the Inspector does: fields at the old shader's default take the new one's", () => {
    const hair = withShader(defaultMaterialSettings(), "hair");
    expect(hair.shader).toBe("hair");
    expect(hair.transmission).toBe(0.5);
    expect(withShader(hair, "physical").transmission).toBe(0);
    // A value the user set is kept.
    expect(withShader({ ...defaultMaterialSettings("physical"), transmission: 0.9 }, "hair").transmission).toBe(0.9);
  });

  it("uses the default for a bad hair value, and says so", () => {
    const { settings, problems } = parse({ shader: "hair", primaryShift: 3, secondaryRoughness: "rough", rimTint: 12 });
    expect(settings.primaryShift).toBe(-0.1);
    expect(settings.secondaryRoughness).toBe(0.5);
    expect(settings.rimTint).toEqual(Color.white);
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toMatch(/primaryShift/);
  });
});
