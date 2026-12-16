// ADR 0764: the physical shader's transmission is thin glass, a blended surface that shows what is behind it, instead of
// Babylon's sub-surface refraction, which with no refraction texture refracts the environment probe (a window showed a
// flat probe colour instead of the street). Material assets, model surfaces and renderers' copies alike.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { applyBuiltinSettings } from "../render/babylon/builtinMaterials";
import { pbr } from "../render/babylon/enginePbr";
import { applyBuiltinOverrides, applySlotOverrides } from "../render/babylon/materialOverrides";
import { modelBaseMaterial } from "../render/babylon/modelMaterials";
import { queueOfMaterial } from "../render/babylon/queues";
import { nullEngine, shaderText } from "./pbrShaderSource";
import { defaultMaterialSettings, type MaterialSettings } from "../scene/material";
import type { ModelMesh, SurfaceInfo } from "../scene/models";

describe("thin glass (ADR 0764)", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => engine.dispose());

  const physical = (over: Partial<MaterialSettings>): MaterialSettings => ({ ...defaultMaterialSettings("physical"), ...over });
  /** The tavern's window glass. */
  const TAVERN_GLASS = physical({ color: Color.from("#e6eee4"), roughness: 0.04, transmission: 0.92, thickness: 0.01, ior: 1.5 });
  const asset = (settings: MaterialSettings): PBRMaterial => {
    const m = pbr("material:glass", scene);
    applyBuiltinSettings(m, settings);
    return m;
  };

  it("draws a transmissive material asset as blended glass, the transmission its see-through share, not the probe's refraction", () => {
    const m = asset(TAVERN_GLASS);
    expect(m.subSurface.isRefractionEnabled).toBe(false);
    expect(m.needAlphaBlending()).toBe(true);
    expect(m.alpha).toBeCloseTo(0.08, 6);
    // Reflections and highlights stay over the see-through (Fresnel's bright edges included).
    expect(m.useRadianceOverAlpha).toBe(true);
    expect(m.useSpecularOverAlpha).toBe(true);
    expect(m.indexOfRefraction).toBeCloseTo(1.5);
  });

  it("draws glass in the transmissive queue, compiled to refract the camera's scene colour copy (ADR 0779 §2 step 8)", () => {
    const m = asset(TAVERN_GLASS);
    expect(queueOfMaterial(m)).toBe("transmissive");
    const mesh = CreateBox("window", {}, scene);
    mesh.material = m;
    const subMesh = mesh.subMeshes[0]!;
    m.isReadyForSubMesh(mesh, subMesh);
    expect((subMesh.materialDefines as unknown as Record<string, unknown>).MYCO_REFRACTION).toBe(true);
    // Not glass: blended as before, nothing refracted.
    const plain = asset(physical({ color: new Color(1, 1, 1, 0.5), transmission: 0 }));
    expect(queueOfMaterial(plain)).toBe("transparent");
    mesh.material = plain;
    plain.isReadyForSubMesh(mesh, subMesh);
    expect((subMesh.materialDefines as unknown as Record<string, unknown>).MYCO_REFRACTION).toBeFalsy();
  });

  for (const language of ["wgsl", "glsl"] as const) {
    it(`composites glass over the refracted copy after its fog, before it is written out (${language})`, async () => {
      const e = nullEngine(language);
      try {
        const s = new Scene(e);
        const m = pbr("material:glass", s);
        applyBuiltinSettings(m, TAVERN_GLASS);
        const { fragment, defines } = await shaderText(m);
        expect(defines).toContain("MYCO_REFRACTION");
        const sample = fragment.indexOf(language === "wgsl" ? "textureSampleLevel(mycoSceneColor" : "textureLod(mycoSceneColor");
        const out = fragment.indexOf(language === "wgsl" ? "fragmentOutputs.color=finalColor" : "gl_FragColor=finalColor");
        expect(sample).toBeGreaterThan(fragment.lastIndexOf("mycoApplyHeightFog(finalColor.rgb")); // fogged first
        expect(sample).toBeGreaterThan(0);
        expect(sample).toBeLessThan(out);
        // The projected offset's derivatives come before the branch on whether a copy is bound (WGSL's uniformity rule).
        expect(fragment.indexOf(language === "wgsl" ? "dpdx(mycoN0.x)" : "dFdx(mycoN0.x)")).toBeLessThan(fragment.indexOf("mycoSceneColorInfo.z > 0.5"));
      } finally {
        e.dispose();
      }
    });
  }

  it("lets through the transmission share of what the colour's alpha already lets through", () => {
    expect(asset(physical({ color: new Color(1, 1, 1, 0.5), transmission: 0.5 })).alpha).toBeCloseTo(0.25, 6);
    const opaque = asset(physical({ transmission: 0 }));
    expect(opaque.needAlphaBlending()).toBe(false);
    expect(opaque.alpha).toBe(1);
  });

  it("lets less through a thick tinted volume, by how far light travels through it (Beer-Lambert)", () => {
    const tinted = (thickness: number): number => asset(physical({ transmission: 1, thickness, attenuationColor: Color.from("#bfe8d6"), attenuationDistance: 0.6 })).alpha;
    expect(tinted(0)).toBeLessThan(0.01); // no volume (a millimetre at least): nearly all of it
    expect(tinted(0.3)).toBeGreaterThan(0.05);
    expect(tinted(0.3)).toBeLessThan(0.5);
    expect(tinted(0.6)).toBeGreaterThan(tinted(0.3));
    expect(asset(physical({ transmission: 1, thickness: 0.3 })).alpha).toBeCloseTo(0, 6); // no tint: nothing absorbed
  });

  it("leaves hair's transmission (its backlit glow) alone, and stops being glass when a script's Material drops it", () => {
    const hair = asset({ ...defaultMaterialSettings("hair"), transmission: 0.8 });
    expect(hair.alpha).toBe(1);
    expect(hair.transparencyMode).not.toBe(PBRMaterial.PBRMATERIAL_ALPHABLEND);
    const m = asset(TAVERN_GLASS);
    m.alpha = 1; // as a script's Material re-applies its settings
    m.transparencyMode = null;
    applyBuiltinSettings(m, physical({ transmission: 0 }));
    expect(m.alpha).toBe(1);
    expect(m.needAlphaBlending()).toBe(false);
  });

  it("starts a renderer's copy from the base's own alpha, so overrides neither compound nor lose the glass", () => {
    const base = asset(TAVERN_GLASS);
    const copy = base.clone("material:glass:Window");
    for (let i = 0; i < 3; i++) applyBuiltinOverrides(copy, base, {});
    expect(copy.alpha).toBeCloseTo(0.08, 6);
    expect(copy.needAlphaBlending()).toBe(true);
    applyBuiltinOverrides(copy, base, { color: [1, 1, 1, 0.5] });
    expect(copy.alpha).toBeCloseTo(0.04, 6);
    applyBuiltinOverrides(copy, base, { transmission: 0.5 });
    expect(copy.alpha).toBeCloseTo(0.5, 6);
    applyBuiltinOverrides(copy, base, { transmission: 0 });
    expect(copy.alpha).toBe(1);
    expect(copy.needAlphaBlending()).toBe(false);
    applyBuiltinOverrides(copy, base, {});
    expect(copy.alpha).toBeCloseTo(0.08, 6);
    expect(base.alpha).toBeCloseTo(0.08, 6);
    // A script's Material overrides its own material (the base is the copy): still no compounding.
    for (let i = 0; i < 3; i++) applyBuiltinOverrides(base, base, {});
    expect(base.alpha).toBeCloseTo(0.08, 6);
  });

  it("makes a model surface's KHR_materials_transmission glass, and its slot overrides change it like a material's", () => {
    const surface = {
      name: "Glass",
      color: [1, 1, 1],
      opacity: 1,
      transparent: false,
      metalness: 0,
      roughness: 0.05,
      doubleSided: false,
      map: null,
      unlit: false,
      physical: { clearcoat: 0, clearcoatRoughness: 0, sheen: 0, sheenColor: [0, 0, 0], sheenRoughness: 0, transmission: 0.8, thickness: 0, ior: 1.5, specularIntensity: 1, specularColor: [1, 1, 1], iridescence: 0, iridescenceIOR: 1.3 },
    } as unknown as SurfaceInfo;
    const base = modelBaseMaterial(scene, new WeakMap(), { name: "Pane", surfaces: [surface], data: { groups: [] } } as unknown as ModelMesh) as PBRMaterial;
    expect(base.subSurface.isRefractionEnabled).toBe(false);
    expect(base.needAlphaBlending()).toBe(true);
    expect(base.alpha).toBeCloseTo(0.2, 6);
    const copy = base.clone("model:Pane:Glass:copy");
    applySlotOverrides(copy, base, new Map());
    expect(copy.alpha).toBeCloseTo(0.2, 6);
    applySlotOverrides(copy, base, new Map([["color", [1, 1, 1, 0.5]]]));
    expect(copy.alpha).toBeCloseTo(0.1, 6);
    applySlotOverrides(copy, base, new Map([["transmission", 0.25]]));
    expect(copy.alpha).toBeCloseTo(0.75, 6);
    // A volume tint through a thickness lets less through.
    applySlotOverrides(copy, base, new Map<string, number | number[]>([["thickness", 1], ["attenuationColor", [0.25, 0.25, 0.25]], ["attenuationDistance", 1]]));
    expect(copy.alpha).toBeCloseTo(1 - 0.8 * 0.25, 6);
  });
});
