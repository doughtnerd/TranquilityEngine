// ADR 0691 §4: the eye shader's settings in a material file: written only where they differ from the eye's defaults
// (the sclera's lighter profile among them), read back the same, the shader switch the Inspector makes, and bad values.
import { describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { defaultMaterialSettings, formatMaterial, MATERIAL_MAPS, parseMaterial, withShader, type MaterialSettings } from "../scene/material";

const materialJSON = (settings: MaterialSettings): Record<string, unknown> => JSON.parse(formatMaterial(settings));
const parse = (raw: Record<string, unknown>) => parseMaterial({ format: "myco.material@1", ...raw });

describe("eye material settings (ADR 0691 §4)", () => {
  it("has the eye defaults, and writes a default eye material as its shader alone", () => {
    const d = defaultMaterialSettings("eye");
    expect(d).toMatchObject({ shader: "eye", irisRadius: 0.15, irisDepth: 2.5, pupilScale: 1, corneaIOR: 1.376, corneaRoughness: 0.02, limbalRingWidth: 0.1, irisTexture: "", scleraTexture: "" });
    // The sclera: skin's specular, a lighter profile.
    expect(d).toMatchObject({ specularIntensity: 0.7, secondaryRoughness: 0.6, scatteringRadius: 1 });
    expect(d.scatteringColor.toHex()).toBe("#e6b0a0");
    expect(defaultMaterialSettings("skin").scatteringColor.toHex()).toBe("#d1593a");
    expect(materialJSON(d)).toEqual({ format: "myco.material@1", shader: "eye" });
    expect(parse({ shader: "eye" })).toEqual({ settings: d, problems: [] });
    expect(MATERIAL_MAPS.filter((m) => m.shader === "eye").map((m) => [m.key, m.srgb])).toEqual([["irisTexture", true], ["scleraTexture", true]]);
  });

  it("round-trips every eye field, writing only those away from the eye's defaults", () => {
    const s: MaterialSettings = {
      ...defaultMaterialSettings("eye"),
      irisTexture: "textures/iris.png",
      scleraTexture: "textures/sclera.png",
      irisRadius: 0.13,
      irisDepth: 3,
      pupilScale: 1.4,
      corneaIOR: 1.39,
      corneaRoughness: 0.05,
      limbalRingWidth: 0.2,
      limbalRingColor: Color.from("#302010"),
      scatteringColor: Color.from("#ffd0c0"),
    };
    const json = materialJSON(s);
    expect(Object.keys(json).sort()).toEqual(["format", "shader", "irisTexture", "scleraTexture", "irisRadius", "irisDepth", "pupilScale", "corneaIOR", "corneaRoughness", "limbalRingWidth", "limbalRingColor", "scatteringColor"].sort());
    const back = parse(json);
    expect(back.problems).toEqual([]);
    expect(formatMaterial(back.settings)).toBe(formatMaterial(s));
    // Skin's profile on an eye is written (it isn't the eye's default).
    expect(materialJSON({ ...defaultMaterialSettings("eye"), scatteringRadius: 3, scatteringColor: Color.from("#d1593a") })).toMatchObject({ scatteringRadius: 3, scatteringColor: "#d1593a" });
  });

  it("switches shader as the Inspector does: the sclera's profile at skin's default takes the eye's, and back", () => {
    const eye = withShader(defaultMaterialSettings("skin"), "eye");
    expect(eye).toMatchObject({ shader: "eye", scatteringRadius: 1, specularIntensity: 0.7 });
    expect(eye.scatteringColor.toHex()).toBe("#e6b0a0");
    const skin = withShader(eye, "skin");
    expect(skin.scatteringRadius).toBe(3);
    expect(skin.scatteringColor.toHex()).toBe("#d1593a");
    const kept = withShader({ ...defaultMaterialSettings("eye"), scatteringRadius: 2, scatteringColor: Color.from("#123456") }, "skin");
    expect(kept.scatteringRadius).toBe(2);
    expect(kept.scatteringColor.toHex()).toBe("#123456");
  });

  it("uses the default for a bad eye value, and says so", () => {
    const { settings, problems } = parse({ shader: "eye", irisRadius: 0.8, irisDepth: -1, pupilScale: 0, corneaIOR: 3, corneaRoughness: "smooth", limbalRingWidth: 2, limbalRingColor: "dark", irisTexture: 4 });
    expect(settings).toMatchObject({ irisRadius: 0.15, irisDepth: 2.5, pupilScale: 1, corneaIOR: 1.376, corneaRoughness: 0.02, limbalRingWidth: 0.1, irisTexture: "" });
    expect(settings.limbalRingColor.toHex()).toBe("#1f1712");
    expect(problems).toHaveLength(8);
    expect(problems.join("\n")).toMatch(/corneaIOR/);
  });
});
