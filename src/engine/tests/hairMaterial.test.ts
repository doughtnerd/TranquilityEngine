// ADR 0691 §3: the hair shader on Babylon's PBR material. Reads the shader text Babylon compiles for a hair material
// (ADR 0225), in both languages: the lobes in every light of both loops, the environment's two highlights, the hashed
// alpha test, and the defines that select them; and the material settings and copies that carry it.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { Graphics } from "../render/Graphics";
import { applyBuiltinSettings } from "../render/babylon/builtinMaterials";
import { hairPlugin, hairPrepassFrame, setHair, setHairFlowMap, type HairParams } from "../render/babylon/hairMaterial";
import { applyBuiltinOverrides } from "../render/babylon/materialOverrides";
import { cloneMaterial } from "../render/babylon/materialClone";
import { defaultMaterialSettings } from "../scene/material";
import { nullEngine, shaderText } from "./pbrShaderSource";

const PARAMS: HairParams = { primaryShift: -0.1, secondaryShift: 0.1, primaryRoughness: 0.3, secondaryRoughness: 0.5, transmission: 0.5, alphaCutoff: 0.5, rimTint: [1, 1, 1] };
const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length;
const defined = (defines: string, name: string): boolean => new RegExp(`#define ${name}\\b`).test(defines);

afterEach(() => Graphics._apply("High"));

for (const language of ["wgsl", "glsl"] as const) {
  describe(`hair materials (ADR 0691 §3), ${language}`, () => {
    async function hairText(setup: (m: PBRMaterial, scene: Scene) => void = (m) => setHair(m, PARAMS)) {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const m = new PBRMaterial("hair", scene);
        setup(m, scene);
        return await shaderText(m);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    }

    it("puts the hair lobes in every light of the unrolled and the clustered loops, and leaves Babylon's own sums as they were", async () => {
      const plain = await hairText(() => undefined);
      const hair = await hairText();
      expect(plain.fragment).not.toContain("mycoHair");
      const lights = count(hair.fragment, /aggShadow\s*\+=\s*shadow\s*;/g);
      expect(lights).toBe(4);
      const clustered = language === "wgsl" ? lights : 1;
      expect(count(hair.fragment, /info\.diffuse = lightColor \* \(preInfo\.attenuation \* mycoHairDiffuse\(/g)).toBe(lights + clustered);
      expect(count(hair.fragment, /info\.specular = lightColor \* preInfo\.attenuation \* mycoHairSpecular\(/g)).toBe(lights + clustered);
      for (const re of [/diffuseBase\s*\+=\s*info\.diffuse\s*\*\s*shadow\s*;/g, /specularBase\s*\+=\s*info\.specular\s*\*\s*shadow\s*;/g, /result\.diffuse\s*\+=\s*info\.diffuse\s*;/g]) {
        expect(count(hair.fragment, re)).toBe(count(plain.fragment, re));
      }
      // The lobes are defined once; in GLSL before the clustered function that calls them (WGSL has no order).
      const def = language === "wgsl" ? /fn mycoHairSpecular\(/g : /vec3 mycoHairSpecular\(/g;
      expect(count(hair.fragment, def)).toBe(1);
      if (language === "glsl") expect(hair.fragment.search(def)).toBeLessThan(hair.fragment.search(/lightingInfo computeClusteredLighting\(/));
      expect(hair.fragment).toContain(language === "wgsl" ? "var<private> mycoHairT: vec3f;" : "vec3 mycoHairT;");
    });

    it("finds the strand tangent from Babylon's tangent frame (anisotropy on at strength 0), before the lights", async () => {
      const hair = await hairText();
      expect(defined(hair.defines, "ANISOTROPIC")).toBe(true);
      expect(defined(hair.defines, "MYCO_HAIR")).toBe(true);
      const tangent = hair.fragment.indexOf(language === "wgsl" ? "var hairT: vec3f = TBN[0];" : "vec3 hairT = TBN[0];");
      expect(tangent).toBeGreaterThan(hair.fragment.indexOf(language === "wgsl" ? "var TBN: mat3x3f" : "mat3 TBN"));
      expect(tangent).toBeLessThan(hair.fragment.indexOf("aggShadow+=shadow"));
    });

    it("samples the environment along both lobes' shifted reflections, in place of Babylon's radiance, after it", async () => {
      const hair = await hairText();
      const env = hair.fragment.indexOf("var hairLobe: anisotropicOutParams = anisotropicOut;") + hair.fragment.indexOf("anisotropicOutParams hairLobe = anisotropicOut;") + 1;
      expect(env).toBeGreaterThan(0);
      expect(env).toBeGreaterThan(hair.fragment.search(/finalDiffuse\s*\*=\s*ambientOcclusionForDirectDiffuse/));
      expect(env).toBeLessThan(hair.fragment.search(/finalColor\s*[:=]/));
      expect(count(hair.fragment.slice(env), /mycoHairLobeNormal\(mycoHairT, viewDirectionW, mycoHairShifts\.[xy]\)/g)).toBe(2);
      expect(count(hair.fragment.slice(env), /sampleReflectionTexture\(convertRoughnessToAverageSlope\(mycoHairRough\.[xy]\)/g)).toBe(2);
      expect(hair.fragment.slice(env)).toMatch(/finalRadianceScaled = \(hairEnvR/);
    });

    it("tests alpha against the hair threshold: hashed with TAA, the cutoff without", async () => {
      Graphics._apply("High");
      const taa = await hairText();
      expect(defined(taa.defines, "ALPHATEST")).toBe(true);
      expect(defined(taa.defines, "MYCO_HAIR_HASHED")).toBe(true);
      expect(count(taa.fragment, /alpha\s*<\s*\(mycoHairCut\)/g)).toBe(2);
      expect(taa.fragment).toMatch(/mycoHairCut = mycoHashedCut\(mycoHashedThreshold\(hairP, max\(length\((dpdx|dFdx)\(hairP\)\)[^;]*, ALPHATESTVALUE\);/);
      Graphics._apply("Low");
      const plain = await hairText();
      expect(defined(plain.defines, "MYCO_HAIR_HASHED")).toBe(false);
      expect(defined(plain.defines, "ALPHATEST")).toBe(true);
    });

    it("samples a flow map when it has one, with the mesh's UVs", async () => {
      const without = await hairText();
      expect(defined(without.defines, "MYCO_HAIR_FLOW")).toBe(false);
      const flowText = await hairText((m, scene) => {
        setHair(m, PARAMS);
        const flow = RawTexture.CreateRGBATexture(new Uint8Array([255, 128, 128, 255]), 1, 1, scene);
        flow.getInternalTexture()!.isReady = true; // a NullEngine never uploads it
        setHairFlowMap(m, flow);
      });
      expect(defined(flowText.defines, "MYCO_HAIR_FLOW")).toBe(true);
      expect(defined(flowText.defines, "MAINUV1")).toBe(true);
      expect(flowText.fragment).toContain(language === "wgsl" ? "textureSample(mycoHairFlow, mycoHairFlowSampler, fragmentInputs.vMainUV1)" : "texture(mycoHairFlow, vMainUV1)");
    });

    it("compiles with the hair define off once a material stops being hair, and leaves the alpha test Babylon's", async () => {
      const off = await hairText((m) => {
        setHair(m, PARAMS);
        setHair(m, null);
      });
      expect(defined(off.defines, "MYCO_HAIR")).toBe(false);
      expect(defined(off.defines, "ANISOTROPIC")).toBe(false);
      expect(defined(off.defines, "VERTEXOUTPUT_INVARIANT")).toBe(false);
      // No hair code (its uniforms stay declared): the alpha test is Babylon's own, or the cut-out plugin's (ADR 0760 §2).
      expect(off.fragment).not.toContain("mycoHairCut");
      expect(off.fragment).toMatch(/\balpha\s*<\s*ALPHATESTVALUE\b/);
    });

    it("draws the depth prepass as Babylon's depth-only variant: the same hashed alpha test, then nothing lit", async () => {
      Graphics._apply("High");
      const depth = await hairText((m, scene) => {
        setHair(m, PARAMS);
        scene.getEngine().setColorWrite(false); // as the prepass draws
      });
      const lit = await hairText();
      expect(defined(depth.defines, "DEPTHPREPASS")).toBe(true);
      expect(defined(lit.defines, "DEPTHPREPASS")).toBe(false);
      // Positions invariant in both programs, so the render pass meets the prepass's depth exactly (no pale film).
      expect(defined(depth.defines, "VERTEXOUTPUT_INVARIANT")).toBe(true);
      expect(defined(lit.defines, "VERTEXOUTPUT_INVARIANT")).toBe(true);
      // Otherwise the same defines: the same hash, salted the same way, and the same cutoff.
      const others = (t: { defines: string }) => t.defines.split("\n").filter((d) => !/\bDEPTHPREPASS\b/.test(d));
      expect(others(depth)).toEqual(others(lit));
      const f = depth.fragment;
      const threshold = f.search(/mycoHairCut = mycoHashedCut\(mycoHashedThreshold\(/);
      const stop = f.search(/#ifdef DEPTHPREPASS\b/);
      expect(threshold).toBeGreaterThan(0);
      expect(stop).toBeGreaterThan(threshold); // the threshold is set before Babylon's depth-only stop…
      expect(f.slice(threshold, stop)).toMatch(/alpha\s*<\s*\(mycoHairCut\)|albedoOpacityBlock\(/); // …and alpha tested against it there
      expect(f.slice(stop).search(/mycoHairSpecular\(/)).toBeGreaterThan(0); // the lights come after the stop
    });
  });
}

describe("hair material settings on Babylon (ADR 0691 §3)", () => {
  it("applies a hair asset's settings: the plugin with its lobes, alpha tested at the cutoff whatever the alpha mode", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const m = new PBRMaterial("m", scene);
      const s = { ...defaultMaterialSettings("hair"), primaryShift: -0.2, secondaryRoughness: 0.7, alphaCutoff: 0.4, rimTint: Color.from("#ff0000"), alphaMode: "blend" as const };
      applyBuiltinSettings(m, s);
      const p = hairPlugin(m)!;
      expect(p).not.toBeNull();
      expect(p.values).toMatchObject({ primaryShift: -0.2, secondaryShift: 0.1, primaryRoughness: 0.3, secondaryRoughness: 0.7, transmission: 0.5, alphaCutoff: 0.4 });
      expect(p.values.rimTint).toEqual([1, 0, 0]);
      expect(m.transparencyMode).toBe(PBRMaterial.PBRMATERIAL_ALPHATEST);
      expect(m.alphaCutOff).toBe(0.4);
      expect(m.anisotropy.isEnabled).toBe(true);
      expect(m.anisotropy.intensity).toBe(0);
      // Back to lit: no longer hair.
      applyBuiltinSettings(m, defaultMaterialSettings());
      expect(hairPlugin(m)).toBeNull();
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });

  it("carries hair to a renderer's copy, and takes the hair properties as overrides (ADR 0049)", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const base = new PBRMaterial("base", scene);
      applyBuiltinSettings(base, defaultMaterialSettings("hair"));
      const copy = cloneMaterial(base, "copy")!;
      const p = hairPlugin(copy.material)!;
      expect(p).not.toBeNull();
      expect(p.values).toEqual(hairPlugin(base)!.values);
      applyBuiltinOverrides(copy.material, base, { primaryShift: -0.3, transmission: 0.9, rimTint: "#00ff00", secondaryRoughness: 0.2 });
      expect(p.values).toMatchObject({ primaryShift: -0.3, transmission: 0.9, secondaryRoughness: 0.2, primaryRoughness: 0.3 });
      expect(p.values.rimTint).toEqual([0, 1, 0]);
      expect(copy.material.subSurface.isRefractionEnabled).toBe(false); // hair's transmission is its glow, not glass
      // Overrides taken back: the base's values again.
      applyBuiltinOverrides(copy.material, base, {});
      expect(p.values).toEqual(hairPlugin(base)!.values);
      copy.dispose();
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("when hair's depth prepass runs (ADR 0691 §3)", () => {
  it("is built while the scene has hair above the low shader level, and runs while hair drew in the last rendered frame", async () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    const camera = new FreeCamera("view", new Vector3(0, 0, -5), scene);
    camera.setTarget(Vector3.Zero());
    try {
      expect(hairPrepassFrame(scene, "high")).toBe("none"); // no hair ever
      const card = CreatePlane("hair", { size: 1 }, scene);
      const m = new PBRMaterial("hair", scene);
      card.material = m;
      expect(hairPrepassFrame(scene, "high")).toBe("none"); // not a hair material
      setHair(m, PARAMS);
      for (let tries = 0; !m.isReadyForSubMesh(card, card.subMeshes[0]); tries++) {
        if (tries > 200) throw new Error("never ready");
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(hairPrepassFrame(scene, "high")).toBe("idle"); // built, but nothing drew yet
      expect(hairPrepassFrame(scene, "high", true)).toBe("run"); // the warm-up draws a scene with hair through it
      scene.render();
      expect(hairPrepassFrame(scene, "high")).toBe("run");
      expect(hairPrepassFrame(scene, "low")).toBe("none"); // low hair quality has no prepass
      // Out of view: the next rendered frame draws no hair.
      card.position.z = -100;
      scene.render();
      expect(hairPrepassFrame(scene, "high")).toBe("idle");
      card.position.z = 0;
      scene.render();
      expect(hairPrepassFrame(scene, "high")).toBe("run");
      // No longer hair, or gone: no prepass.
      setHair(m, null);
      expect(hairPrepassFrame(scene, "high")).toBe("none");
      setHair(m, PARAMS);
      expect(hairPrepassFrame(scene, "high")).not.toBe("none");
      m.dispose();
      expect(hairPrepassFrame(scene, "high")).toBe("none");
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});
