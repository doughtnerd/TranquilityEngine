// ADR 0118: material assets hold every texture and value a glTF surface has (the base maps, alpha
// mode, the physical layers' textures), and physical shader graphs gain the layers' remaining inputs.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGraphMaterial } from "../render/babylon/graphMaterial";
import { graphShaders } from "./graphPluginCode";
import { applyBuiltinSettings, builtinTextureSlots } from "../render/babylon/builtinMaterials";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { Color } from "../core/math";
import { MATERIAL_MAPS, defaultMaterialSettings, parseMaterial, formatMaterial, type MaterialSettings } from "../scene/material";
import { defaultShaderGraph, type GraphNode, type ShaderGraph } from "../scene/shaderGraph";

/** A material file's JSON object for `settings`. */
const materialJSON = (settings: MaterialSettings): Record<string, unknown> => JSON.parse(formatMaterial(settings));

describe("material asset maps (ADR 0118)", () => {
  it("reads and writes every texture slot and the new values, writing only what differs", () => {
    const raw = {
      format: "myco.material@1",
      shader: "physical",
      emissionMap: "asset:t/e.png",
      clearcoatNormalMap: "asset:t/cn.png",
      anisotropyMap: "asset:t/a.png",
      emissionIntensity: 4,
      alphaMode: "cutout",
      alphaCutoff: 0.3,
      attenuationColor: "#ff0000",
      attenuationDistance: 2,
      iridescenceThicknessMin: 200,
    };
    const { settings, problems } = parseMaterial(raw);
    expect(problems).toEqual([]);
    expect([settings.emissionMap, settings.clearcoatNormalMap, settings.anisotropyMap, settings.metalRoughMap]).toEqual(["asset:t/e.png", "asset:t/cn.png", "asset:t/a.png", ""]);
    expect([settings.emissionIntensity, settings.alphaMode, settings.alphaCutoff, settings.attenuationDistance, settings.iridescenceThicknessMin, settings.iridescenceThicknessMax]).toEqual([4, "cutout", 0.3, 2, 200, 400]);
    expect(materialJSON(settings)).toEqual(raw);
    expect(materialJSON(defaultMaterialSettings())).toEqual({ format: "myco.material@1" });
    const bad = parseMaterial({ format: "myco.material@1", occlusionStrength: 3, alphaMode: "clip", sheenColorMap: 4 }, "m");
    expect(bad.problems).toEqual(['m: "sheenColorMap" should be an asset path; using the default.', 'm: "occlusionStrength" should be a number from 0 to 1; using the default.', 'm: "alphaMode" should be "auto", "opaque", "blend" or "cutout"; using the default.']);
  });

  describe("on Babylon", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
      engine = new NullEngine();
      scene = new Scene(engine);
    });
    afterEach(() => engine.dispose());

    it("puts each slot where the shader uses it, skipping physical slots on lit materials", () => {
      const settings = defaultMaterialSettings();
      for (const m of MATERIAL_MAPS) settings[m.key] = `asset:t/${m.key}.png`;
      settings.normalMap = "asset:t/n.png";
      settings.parallax = "off"; // with parallax (ADR 0691 §1) the normal map arrives composed with the height map, not as a slot
      settings.occlusionStrength = 0.5;
      settings.clearcoatNormalScale = 0.25;
      const lit = new PBRMaterial("lit", scene);
      expect(builtinTextureSlots(lit, settings).map((s) => s.image)).toEqual(["t/n.png", "t/emissionMap.png", "t/metalRoughMap.png", "t/occlusionMap.png"]);
      settings.shader = "physical";
      const m = new PBRMaterial("physical", scene);
      const slots = builtinTextureSlots(m, settings);
      expect(slots).toHaveLength(2 + MATERIAL_MAPS.filter((x) => x.shader !== "hair" && x.shader !== "skin" && x.shader !== "eye" && x.shader !== "subsurface" && x.key !== "heightMap").length - 1); // no base texture set; the normal map and every map but hair's, skin's, the eye's, subsurface's and the height map (ADR 0691: it goes in the normal map's alpha)
      expect(slots.some((s) => s.image === "t/flowMap.png" || s.image === "t/specularMap.png" || s.image === "t/curvatureMap.png")).toBe(false);
      expect(builtinTextureSlots(new PBRMaterial("hair", scene), { ...settings, shader: "hair" }).map((s) => s.image)).toContain("t/flowMap.png");
      expect(slots.find((s) => s.image === "t/sheenColorMap.png")!.srgb).toBe(true);
      expect(slots.find((s) => s.image === "t/thicknessMap.png")!.srgb).toBe(false);
      for (const s of slots) s.apply(new Texture(null, scene));
      expect(m.emissiveTexture).not.toBeNull();
      expect(m.metallicTexture && m.useRoughnessFromMetallicTextureGreen && m.useMetallnessFromMetallicTextureBlue).toBeTruthy();
      expect(m.ambientTextureStrength).toBe(0.5);
      expect(m.clearCoat.texture && m.clearCoat.textureRoughness && m.clearCoat.bumpTexture).toBeTruthy();
      expect(m.clearCoat.bumpTexture!.level).toBe(0.25);
      expect(m.sheen.texture && m.sheen.textureRoughness).toBeTruthy();
      expect(m.subSurface.refractionIntensityTexture && m.subSurface.thicknessTexture && m.subSurface.useGltfStyleTextures).toBeTruthy();
      expect(m.iridescence.texture && m.iridescence.thicknessTexture).toBeTruthy();
      expect(m.anisotropy.texture).toBeTruthy();
      expect(m.metallicReflectanceTexture && m.reflectanceTexture && m.useOnlyMetallicFromMetallicReflectanceTexture).toBeTruthy();
    });

    it("applies alpha mode, emission intensity, attenuation and the iridescence thickness range", () => {
      const s = defaultMaterialSettings();
      s.shader = "physical";
      s.alphaMode = "cutout";
      s.alphaCutoff = 0.4;
      s.emission = new Color(1, 0, 0, 1);
      s.emissionIntensity = 3;
      s.attenuationDistance = 2;
      s.iridescenceThicknessMin = 200;
      s.iridescenceThicknessMax = 800;
      const m = new PBRMaterial("m", scene);
      applyBuiltinSettings(m, s);
      expect(m.transparencyMode).toBe(PBRMaterial.PBRMATERIAL_ALPHATEST);
      expect(m.alphaCutOff).toBe(0.4);
      expect(m.emissiveColor.r).toBeCloseTo(3);
      expect(m.subSurface.tintColorAtDistance).toBe(2);
      expect([m.iridescence.minimumThickness, m.iridescence.maximumThickness]).toEqual([200, 800]);
      const opaque = new PBRMaterial("o", scene);
      const o = defaultMaterialSettings();
      o.color = new Color(1, 1, 1, 0.5);
      o.alphaMode = "opaque";
      applyBuiltinSettings(opaque, o);
      expect(opaque.transparencyMode).toBe(PBRMaterial.PBRMATERIAL_OPAQUE);
    });
  });
});

describe("physical shader graph layer inputs (ADR 0118)", () => {
  const graph = (inputs: Record<string, unknown>, edges: [string, string][] = [], nodes: GraphNode[] = []): ShaderGraph => ({
    ...defaultShaderGraph(),
    target: "physical",
    nodes: [{ id: "output", type: "output", position: [0, 0], inputs: inputs as GraphNode["inputs"] }, ...nodes],
    edges: edges.map(([from, to]) => ({ from, to })),
  });
  it("compiles specular colour, iridescence thickness, anisotropy and its direction into Babylon's shader", async () => {
    const c = compileShaderGraph(graph({ specularColor: [1, 0.5, 0], iridescence: 1, iridescenceThickness: 250, anisotropy: 0.7, anisotropyDirection: [0, 1] }));
    expect(c.problems).toEqual([]);
    const p = c.fragment.physical!;
    expect(Object.keys(p).sort()).toEqual(["anisotropy", "anisotropyDirection", "iridescence", "iridescenceThickness", "specularColor"]);
    const src = (await graphShaders(c)).main.fragment;
    expect(src).toContain(`var metallicReflectanceFactors: vec4f = vec4f(${p.specularColor}, uniforms.vMetallicReflectanceFactors.a);`);
    expect(src).not.toMatch(/metallicReflectanceFactors\s*:\s*vec4f\s*=\s*uniforms\.vMetallicReflectanceFactors;/);
    expect(src).toContain(`vec4f(${p.iridescence}, uniforms.vIridescenceParams.y, ${p.iridescenceThickness}, ${p.iridescenceThickness})`);
    expect(src).toContain(`vec3f(${p.anisotropyDirection}, ${p.anisotropy})`);
    expect(src).not.toMatch(/uniforms\.vAnisotropy\b/);
  });

  it("leaves iridescence thickness out without iridescence, and turns anisotropy on in the material", () => {
    expect(compileShaderGraph(graph({ iridescenceThickness: 250 })).fragment.physical).toEqual({});
    const engine = new NullEngine();
    try {
      const c = compileShaderGraph(graph({ anisotropy: 0.7 }));
      expect(c.fragment.physical).toHaveProperty("anisotropy");
      const m = createGraphMaterial(new Scene(engine), "m", c, {}, { time: 0, resolution: [1, 1] }, () => Promise.reject(new Error("no textures"))).material;
      expect(m.anisotropy.isEnabled).toBe(true);
      expect(m.anisotropy.legacy).toBe(false);
    } finally {
      engine.dispose();
    }
  });

  it("hands a connected clearcoat normal to the clear coat block, with the tangent frame", async () => {
    const c = compileShaderGraph(graph({ clearcoat: 1 }, [["n.out", "output.clearcoatNormal"]], [{ id: "n", type: "vector3", position: [0, 0], inputs: { x: 0, y: 0.2, z: 1 } }]));
    expect(c.problems).toEqual([]);
    expect(c.fragment.physical).toHaveProperty("clearcoatNormal");
    expect(c.vertex.varyings).toContain("vMycoUv");
    const src = (await graphShaders(c)).main.fragment;
    expect(src).toContain("fn mycoBabylonTangentFrame");
    const call = src.slice(src.indexOf("clearcoatOut = clearcoatBlock(")).split("\n")[0];
    expect(call).toContain("clearcoatOut = clearcoatBlock(fragmentInputs.vPositionW, normalize(mycoBabylonTangentFrame(");
    expect(call).toContain(`* (${c.fragment.physical!.clearcoatNormal})`);
    expect(src).not.toMatch(/clearcoatBlock\(\s*fragmentInputs\.vPositionW\s*,\s*geometricNormalW/);
    // Unconnected, it compiles nothing.
    expect(compileShaderGraph(graph({ clearcoat: 1 })).fragment.physical).not.toHaveProperty("clearcoatNormal");
  });
});

describe("a built-in material's alpha from its texture", () => {
  it("tells Babylon the base texture has alpha when the material is masked or hair, so the alpha test cuts", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
      const cases: [Partial<MaterialSettings> & { shader?: string }, boolean][] = [
        [{ alphaMode: "cutout" }, true],
        [{ shader: "hair" }, true],
        [{ alphaMode: "opaque" }, false],
        [{}, false],
      ];
      for (const [patch, alpha] of cases) {
        const m = new PBRMaterial("m", scene);
        const s = { ...defaultMaterialSettings(patch.shader ?? "lit"), ...patch, texture: "textures/cards.webp" } as MaterialSettings;
        applyBuiltinSettings(m, s);
        const tex = new Texture(null, scene);
        builtinTextureSlots(m, s).find((slot) => slot.image === "textures/cards.webp")!.apply(tex);
        expect(m.albedoTexture).toBe(tex);
        expect(tex.hasAlpha).toBe(alpha);
      }
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });

  it("loads the base texture for its alpha: mips that keep coverage when masked, filtered ones when blended (ADR 0760, 0766)", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
      const cases: [Partial<MaterialSettings>, string | undefined][] = [
        [{ alphaMode: "cutout", alphaCutoff: 0.4 }, "cutout@0.4"],
        [{ alphaMode: "blend" }, "blend"],
        [{ alphaMode: "opaque" }, undefined],
        [{}, undefined],
      ];
      for (const [patch, use] of cases) {
        const m = new PBRMaterial("m", scene);
        const s = { ...defaultMaterialSettings("lit"), ...patch, texture: "textures/cards.webp" } as MaterialSettings;
        applyBuiltinSettings(m, s);
        expect(builtinTextureSlots(m, s).find((slot) => slot.image === "textures/cards.webp")!.use).toBe(use);
      }
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});
