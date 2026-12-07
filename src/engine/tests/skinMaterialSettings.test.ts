// ADR 0691 §2: the skin shader's settings in a material file: written only where they differ from skin's defaults, read
// back the same, skin's own defaults for the fields it shares (specular intensity, secondary roughness), the shader
// switch the Inspector makes, and bad values.
import { describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { defaultMaterialSettings, formatMaterial, MATERIAL_MAPS, parseMaterial, withShader, type MaterialSettings } from "../scene/material";

const materialJSON = (settings: MaterialSettings): Record<string, unknown> => JSON.parse(formatMaterial(settings));
const parse = (raw: Record<string, unknown>) => parseMaterial({ format: "myco.material@1", ...raw });

describe("skin material settings (ADR 0691 §2)", () => {
  it("has the skin defaults, and writes a default skin material as its shader alone", () => {
    const d = defaultMaterialSettings("skin");
    expect(d).toMatchObject({ shader: "skin", scatteringRadius: 3, translucency: 0, specularIntensity: 0.7, secondaryRoughness: 0.6, lobeMix: 0.15, thicknessMap: "", curvatureMap: "", specularMap: "" });
    expect(d.scatteringColor.toHex()).toBe("#d1593a");
    expect(materialJSON(d)).toEqual({ format: "myco.material@1", shader: "skin" });
    expect(parse({ shader: "skin" })).toEqual({ settings: d, problems: [] });
    // The shared fields keep their own defaults elsewhere: hair's second lobe, physical's specular.
    expect(defaultMaterialSettings("hair").secondaryRoughness).toBe(0.5);
    expect(defaultMaterialSettings("physical").specularIntensity).toBe(1);
    expect(MATERIAL_MAPS.filter((m) => m.shader === "skin").map((m) => m.key)).toEqual(["specularMap", "curvatureMap"]);
  });

  it("round-trips every skin field, writing only those away from skin's defaults", () => {
    const s: MaterialSettings = {
      ...defaultMaterialSettings("skin"),
      color: Color.from("#e0b090"),
      roughness: 0.45,
      normalMap: "textures/face_n.png",
      scatteringColor: Color.from("#c04020"),
      scatteringRadius: 5,
      translucency: 0.4,
      thicknessMap: "textures/thickness.png",
      curvatureMap: "textures/curvature.png",
      specularMap: "textures/oil.png",
      specularIntensity: 0.9,
      secondaryRoughness: 0.75,
      lobeMix: 0.3,
    };
    const json = materialJSON(s);
    expect(Object.keys(json).sort()).toEqual(
      ["format", "shader", "color", "roughness", "normalMap", "scatteringColor", "scatteringRadius", "translucency", "thicknessMap", "curvatureMap", "specularMap", "specularIntensity", "secondaryRoughness", "lobeMix"].sort(),
    );
    expect(json.scatteringColor).toBe("#c04020");
    const back = parse(json);
    expect(back.problems).toEqual([]);
    expect(formatMaterial(back.settings)).toBe(formatMaterial(s));
    // Specular 1 is written for skin (its default is 0.7), and left out at skin's default.
    expect(materialJSON({ ...defaultMaterialSettings("skin"), specularIntensity: 1 }).specularIntensity).toBe(1);
    expect(materialJSON({ ...defaultMaterialSettings("skin"), secondaryRoughness: 0.5 }).secondaryRoughness).toBe(0.5);
  });

  it("switches shader as the Inspector does: shared fields at the old shader's default take the new one's", () => {
    const skin = withShader(defaultMaterialSettings(), "skin");
    expect(skin).toMatchObject({ shader: "skin", specularIntensity: 0.7, secondaryRoughness: 0.6 });
    const hair = withShader(skin, "hair");
    expect(hair).toMatchObject({ specularIntensity: 1, secondaryRoughness: 0.5, transmission: 0.5 });
    expect(withShader(hair, "skin")).toMatchObject({ specularIntensity: 0.7, secondaryRoughness: 0.6, transmission: 0 });
    // Values the user set are kept.
    expect(withShader({ ...defaultMaterialSettings("physical"), specularIntensity: 0.5 }, "skin").specularIntensity).toBe(0.5);
    expect(withShader({ ...defaultMaterialSettings("skin"), secondaryRoughness: 0.9 }, "hair").secondaryRoughness).toBe(0.9);
  });

  it("uses the default for a bad skin value, and says so", () => {
    const { settings, problems } = parse({ shader: "skin", scatteringRadius: -1, translucency: 2, lobeMix: "half", scatteringColor: "red", specularMap: 3 });
    expect(settings).toMatchObject({ scatteringRadius: 3, translucency: 0, lobeMix: 0.15, specularMap: "" });
    expect(settings.scatteringColor.toHex()).toBe("#d1593a");
    expect(problems).toHaveLength(5);
    expect(problems.join("\n")).toMatch(/scatteringRadius/);
  });
});
