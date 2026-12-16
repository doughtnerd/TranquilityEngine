// ADR 0760 §2: cut-out edges follow the anti-aliasing mode. Reads the shader text Babylon compiles for alpha-tested
// materials (built-in "cutout" materials, model surfaces with glTF MASK), in both languages: the hashed test under TAA,
// alpha to coverage under MSAA, the plain test otherwise; and that hair keeps its own.
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { defaultGraphics, defaultTier } from "../core/graphics";
import { Graphics } from "../render/Graphics";
import { applyBuiltinSettings } from "../render/babylon/builtinMaterials";
import { cutoutPlugin } from "../render/babylon/cutout";
import { cloneMaterial } from "../render/babylon/materialClone";
import { modelBaseMaterial } from "../render/babylon/modelMaterials";
import { defaultMaterialSettings, type MaterialSettings } from "../scene/material";
import type { ModelMesh, SurfaceInfo } from "../scene/models";
import { HASHED_ALPHA } from "../render/hashedAlpha";
import { nullEngine, shaderText } from "./pbrShaderSource";

const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length;
const defined = (defines: string, name: string): boolean => new RegExp(`#define ${name}\\b`).test(defines);

/** The default tiers and one with MSAA (none of the defaults has it). */
function withMsaaTier(): void {
  const g = defaultGraphics();
  Graphics._configure({ ...g, tiers: [...g.tiers, { ...defaultTier("Msaa"), antialias: "msaa" }] });
}

afterEach(() => {
  Graphics._configure(defaultGraphics());
  Graphics._apply("High");
});

const MASK: MaterialSettings = { ...defaultMaterialSettings(), alphaMode: "cutout", alphaCutoff: 0.4 };

for (const language of ["wgsl", "glsl"] as const) {
  describe(`cut-out edges (ADR 0760 §2), ${language}`, () => {
    async function text(settings: MaterialSettings = MASK) {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const m = new PBRMaterial("m", scene);
        applyBuiltinSettings(m, settings);
        return await shaderText(m);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    }

    it("tests alpha against the cut-out threshold in both of Babylon's tests, set before them", async () => {
      Graphics._apply("Low");
      const t = await text();
      expect(defined(t.defines, "ALPHATEST")).toBe(true);
      expect(defined(t.defines, "MYCO_CUTOUT")).toBe(true);
      expect(count(t.fragment, /alpha\s*<\s*\(mycoCutoutTest\(alpha\)\)/g)).toBe(2);
      expect(t.fragment).toContain("mycoCutoutAt = ALPHATESTVALUE;\nmycoCutoutCut = mycoCutoutAt;");
      expect(t.fragment.indexOf("mycoCutoutAt = ALPHATESTVALUE;")).toBeLessThan(t.fragment.search(/albedoOpacityOut\s*=\s*albedoOpacityBlock\(/));
      expect(t.fragment).toContain(language === "wgsl" ? "var<private> mycoCutoutCut: f32;" : "float mycoCutoutCut;");
    });

    it("hashes the threshold around the cutoff with TAA, and tests plainly without", async () => {
      Graphics._apply("High"); // TAA
      const taa = await text();
      expect(defined(taa.defines, "MYCO_CUTOUT_HASHED")).toBe(true);
      expect(defined(taa.defines, "MYCO_CUTOUT_A2C")).toBe(false);
      expect(taa.fragment).toMatch(/mycoCutoutHash = mycoHashedThreshold\(cutoutP, max\(length\((dpdx|dFdx)\(cutoutP\)\)/);
      expect(taa.fragment.indexOf("mycoCutoutCut = mycoHashedCut(mycoCutoutHash, mycoCutoutAt);")).toBeGreaterThan(taa.fragment.search(/mycoCutoutHash = mycoHashedThreshold/));
      for (const tier of ["Low", "Medium"]) {
        Graphics._apply(tier); // off, SMAA
        const plain = await text();
        expect(defined(plain.defines, "MYCO_CUTOUT_HASHED")).toBe(false);
        expect(defined(plain.defines, "MYCO_CUTOUT_A2C")).toBe(false);
      }
    });

    it("covers by alpha under MSAA: the test passes all and the written alpha is a one-pixel ramp at the cutoff", async () => {
      withMsaaTier();
      Graphics._apply("Msaa");
      const t = await text();
      expect(defined(t.defines, "MYCO_CUTOUT_A2C")).toBe(true);
      expect(defined(t.defines, "MYCO_CUTOUT_HASHED")).toBe(false);
      expect(t.fragment).toMatch(/mycoCutoutParams\.y > 0\.5\) \{\s*mycoCutoutCut = 0\.0;/);
      const ramp = t.fragment.search(/finalColor\.a = clamp\(\(mycoCutoutAlpha - mycoCutoutAt\) \/ cutoutWidth \+ 0\.5, 0\.0, 1\.0\);/);
      expect(ramp).toBeGreaterThan(t.fragment.search(/fwidth\(mycoCutoutAlpha\)/));
      expect(ramp).toBeGreaterThan(t.fragment.search(/finalColor\s*[:=]/)); // after Babylon's final colour (alpha 1 after its test)…
      expect(ramp).toBeLessThan(t.fragment.lastIndexOf(language === "wgsl" ? "fragmentOutputs.color=finalColor" : "gl_FragColor=finalColor")); // …before it is written
    });

    it("gives hair no cut-out code: hair keeps its own test", async () => {
      const hair = await text({ ...defaultMaterialSettings("hair"), alphaMode: "cutout" });
      expect(hair.fragment).not.toContain("mycoCutout");
      expect(count(hair.fragment, /alpha\s*<\s*\(mycoHairCut\)/g)).toBe(2);
    });

    it("gives a material that stops being hair the cut-out edge again, and takes it away when it becomes hair", async () => {
      Graphics._apply("High"); // TAA: the edge is hashed, hair's test too
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const m = new PBRMaterial("m", scene);
        applyBuiltinSettings(m, { ...defaultMaterialSettings("hair"), alphaMode: "cutout" });
        applyBuiltinSettings(m, MASK); // a script's Material: hair, then a lit mask
        const lit = await shaderText(m);
        expect(defined(lit.defines, "MYCO_HAIR")).toBe(false);
        expect(defined(lit.defines, "MYCO_CUTOUT_HASHED")).toBe(true);
        expect(count(lit.fragment, /alpha\s*<\s*\(mycoCutoutTest\(alpha\)\)/g)).toBe(2);
        expect(lit.fragment).not.toMatch(/alpha\s*<\s*\(mycoHairCut\)/);
        applyBuiltinSettings(m, { ...defaultMaterialSettings("hair"), alphaMode: "cutout" }); // and hair again
        const hair = await shaderText(m);
        expect(defined(hair.defines, "MYCO_HAIR")).toBe(true);
        expect(defined(hair.defines, "MYCO_CUTOUT_HASHED")).toBe(false);
        expect(hair.fragment).not.toMatch(/mycoCutoutTest|mycoCutoutCut/); // its uniform stays declared, nothing reads it
        expect(count(hair.fragment, /alpha\s*<\s*\(mycoHairCut\)/g)).toBe(2);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });

    it("leaves opaque and blended materials without it", async () => {
      for (const alphaMode of ["opaque", "blend"] as const) {
        const t = await text({ ...defaultMaterialSettings(), alphaMode });
        expect(t.fragment).not.toContain("mycoCutout");
      }
    });

    it("defines the hashed threshold once, from the chunk hair shares", async () => {
      Graphics._apply("High");
      const t = await text();
      expect(count(t.fragment, language === "wgsl" ? /fn mycoHashedThreshold\(/g : /float mycoHashedThreshold\(/g)).toBe(1);
      expect(t.fragment).toContain(HASHED_ALPHA.text(language));
    });
  });
}

describe("which materials cut out (ADR 0760 §2)", () => {
  it("a mask material, a renderer's copy of it, not once it stops being one", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const m = new PBRMaterial("m", scene);
      applyBuiltinSettings(m, MASK);
      expect(cutoutPlugin(m)).not.toBeNull();
      const copy = cloneMaterial(m, "copy")!;
      expect(cutoutPlugin(copy.material)).not.toBeNull();
      copy.dispose();
      applyBuiltinSettings(m, defaultMaterialSettings());
      expect(cutoutPlugin(m)).toBeNull();
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });

  it("a model surface with glTF MASK, not an opaque one", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const surface = (name: string, alphaMode: SurfaceInfo["alphaMode"]): SurfaceInfo => ({ name, color: [1, 1, 1], opacity: 1, transparent: false, metalness: 0, roughness: 1, doubleSided: false, map: null, alphaMode, alphaCutoff: 0.3 }) as SurfaceInfo;
      const mesh = (s: SurfaceInfo) => ({ name: s.name, surfaces: [s], data: { groups: [] } }) as unknown as ModelMesh;
      const masked = modelBaseMaterial(scene, new WeakMap(), mesh(surface("leaf", "cutout"))) as PBRMaterial;
      expect(masked.transparencyMode).toBe(PBRMaterial.PBRMATERIAL_ALPHATEST);
      expect(masked.alphaCutOff).toBe(0.3);
      expect(cutoutPlugin(masked)).not.toBeNull();
      const opaque = modelBaseMaterial(scene, new WeakMap(), mesh(surface("bark", "opaque"))) as PBRMaterial;
      expect(cutoutPlugin(opaque)).toBeNull();
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});
