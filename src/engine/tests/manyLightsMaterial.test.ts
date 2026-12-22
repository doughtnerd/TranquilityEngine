// ADR 0783 §1 (T19): the many-lights pass in lit materials. The clustered container's light compiles out whole and the
// pass's textures go into the totals, for opaque draws by a camera with the pass, in WGSL and GLSL, with uniform buffers
// and without (real devices spell `light{X}.vLightData`, NullEngine `vLightData{X}`: ground rule 12).
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it, vi } from "vitest";
// The contact-shadow plugin owns the `lightShadow` point and carries the ratio's per-light statement (as in the engine).
import "../render/babylon/contactShadowMaterial";
import type { ManyLightsVolume } from "../render/manyLights/index";
import { manyLightsOutputsPending, manyLightsView, setManyLightsAreas, setManyLightsFed, setManyLightsFroxels, setManyLightsPlanned, setManyLightsView } from "../render/babylon/manyLightsMaterial";
import { DEFAULT_EYE_PARAMS, setEye } from "../render/babylon/eyeMaterial";
import { setHair } from "../render/babylon/hairMaterial";
import { DEFAULT_SKIN_PARAMS, setSkin } from "../render/babylon/skinMaterial";
import { nullEngine, shaderText } from "./pbrShaderSource";

/** Lines holding nothing but ";" (a "!"-pattern replacement that stranded one; WebGL2's processing drops them). */
const stranded = (text: string): number => text.split("\n").filter((l) => l.trim() === ";").length;
const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length;

describe("the many-lights pass in lit materials (ADR 0783 §1)", () => {
  for (const language of ["wgsl", "glsl"] as const) for (const ubo of [false, true]) {
    it(`compiles the container's light out and adds the pass's lighting to the totals in ${language}${ubo ? " with uniform buffers" : ""}, for a camera with the pass`, async () => {
      const engine = nullEngine(language);
      if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
      const scene = new Scene(engine);
      try {
        const camera = new TargetCamera("main", new Vector3(0, 0, -5), scene);
        const probe = new TargetCamera("probe", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        new PointLight("a", new Vector3(0, 2, 0), scene);
        new PointLight("b", new Vector3(2, 0, 0), scene);
        const box = CreateBox("box", { size: 1 }, scene);
        const plain = await shaderText(new PBRMaterial("off", scene), box);
        expect(plain.defines).not.toContain("MYCO_MANY_LIGHTS");

        const diffuse = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        const specular = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        // ADR 0821: the camera's plan has the pass: its draws compile it in before the pass's first output exists (they
        // read black until then), and the output arriving changes no material.
        setManyLightsPlanned(scene, camera, true);
        expect((await shaderText(new PBRMaterial("planned", scene), box)).defines).toMatch(/^#define MYCO_MANY_LIGHTS\b/m);
        expect(manyLightsOutputsPending(scene)).toBe(1); // what a load's lighting phase waits for
        const dirtied = vi.spyOn(scene, "markAllMaterialsAsDirty");
        setManyLightsView(scene, camera, { diffuse, specular });
        expect(manyLightsOutputsPending(scene)).toBe(0);
        expect(dirtied).not.toHaveBeenCalled();
        dirtied.mockRestore();
        expect(manyLightsView(scene, camera)?.diffuse).toBe(diffuse);
        expect(manyLightsView(scene, probe)).toBeNull();
        const on = await shaderText(new PBRMaterial("on", scene), box);
        expect(on.defines).toContain("#define MYCO_MANY_LIGHTS");
        const f = on.fragment;
        const lights = count(f, /aggShadow\s*\+=\s*shadow\s*;/g);
        expect(lights).toBeGreaterThanOrEqual(2); // every slot of the unrolled loop (`maxSimultaneousLights`)
        for (let i = 0; i < lights; i++) {
          // Light i's body sits in the `#else` of a condition that now holds the container's light under the pass.
          expect(f).toMatch(new RegExp(`#ifdef LIGHT${i}\\s*#if defined\\(SHADOWONLY\\)[^\\n]*\\|\\| defined\\(CLUSTLIGHT${i}\\) && defined\\(MYCO_MANY_LIGHTS\\)[^\\n]*\\s*#else\\s*(?:var|vec4)\\s+diffuse${i}\\b[^;]*(?:light${i}\\.vLightDiffuse|vLightDiffuse${i})`));
        }
        // The pass's lighting, once, after every light and before the final components read the totals.
        const load = language === "wgsl" ? "textureLoad" : "texelFetch";
        expect(count(f, new RegExp(`diffuseBase \\+= ${load}\\(mycoManyLightsDiffuse, mycoManyPixel, 0\\)\\.rgb;`, "g"))).toBe(1);
        expect(f).toMatch(new RegExp(`diffuseBase \\+= ${load}\\(mycoManyLightsDiffuse[^\\n]*\\n#ifdef SPECULARTERM\\nspecularBase \\+= ${load}\\(mycoManyLightsSpecular[^\\n]*\\n#endif\\n\\}\\n#endif\\s*aggShadow=aggShadow/numLights;`));
        const last = f.lastIndexOf("aggShadow+=shadow;");
        expect(f.indexOf("diffuseBase += ")).toBeGreaterThan(last);
        expect(f).toContain(language === "wgsl" ? "var mycoManyLightsDiffuse: texture_2d<f32>;" : "uniform sampler2D mycoManyLightsDiffuse;");
        expect(f).toContain(language === "wgsl" ? "fragmentInputs.position.xy" : "ivec2(gl_FragCoord.xy)");
        expect(stranded(f)).toBe(stranded(plain.fragment));

        // A camera without the pass (a probe), a blended draw and a clear-coated material keep Babylon's loop.
        scene.activeCamera = probe;
        expect((await shaderText(new PBRMaterial("probe", scene), box)).defines).not.toContain("MYCO_MANY_LIGHTS");
        scene.activeCamera = camera;
        const blended = new PBRMaterial("blended", scene);
        blended.alpha = 0.5;
        blended.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
        expect((await shaderText(blended, box)).defines).not.toContain("MYCO_MANY_LIGHTS");

        // ADR 0783 §1, the ratio for extra lobes: each lobe the pass doesn't shade keeps the container's light in
        // Babylon's loop, its `shadow` multiplied by the pass's ratio (the diffuse texture's alpha, read once before the
        // lights), on every light slot that holds the container.
        const lobes: [string, (m: PBRMaterial) => void][] = [
          ["clear coat", (m) => (m.clearCoat.isEnabled = true)],
          ["sheen", (m) => (m.sheen.isEnabled = true)],
          ["anisotropy", (m) => (m.anisotropy.isEnabled = true)],
          ["iridescence", (m) => (m.iridescence.isEnabled = true)],
          ["translucency", (m) => (m.subSurface.isTranslucencyEnabled = true)],
        ];
        for (const [lobe, enable] of lobes) {
          const m = new PBRMaterial(lobe, scene);
          enable(m);
          const t = await shaderText(m, box);
          expect(t.defines, lobe).toContain("#define MYCO_MANY_LIGHTS_RATIO");
          expect(t.defines, lobe).not.toMatch(/#define MYCO_MANY_LIGHTS\n/);
          const g = t.fragment;
          const slots = count(g, /aggShadow\s*\+=\s*shadow\s*;/g);
          for (let i = 0; i < slots; i++) {
            expect(g, `${lobe}, light ${i}`).toMatch(new RegExp(`#if defined\\(MYCO_MANY_LIGHTS_RATIO\\) && defined\\(CLUSTLIGHT${i}\\)\\nshadow \\*= mycoManyRatio;\\n#endif\\s*(?:#if defined\\(MYCO_MANY_LIGHTS_RATIO\\) && defined\\(AREALIGHT${i}\\) && defined\\(MYCO_MANY_LIGHTS_AREAS\\)\\nshadow \\*= mycoManyRatio;\\n#endif\\s*)?#if defined\\(MYCO_ML_FED${i}\\) && !defined\\(MYCO_MANY_LIGHTS\\)\\nshadow \\*= mycoManyRatio;\\n#endif\\s*aggShadow\\+=shadow;`));
          }
          const read = language === "wgsl" ? "let mycoManyRatio = textureLoad(mycoManyLightsDiffuse" : "float mycoManyRatio = texelFetch(mycoManyLightsDiffuse";
          expect(count(g, new RegExp(read.replace(/[()]/g, "\\$&"), "g")), lobe).toBe(1);
          expect(g.indexOf(read), lobe).toBeLessThan(g.indexOf("shadow *= mycoManyRatio;"));
          expect(g, lobe).toContain(language === "wgsl" ? "var mycoManyLightsDiffuse: texture_2d<f32>;" : "uniform sampler2D mycoManyLightsDiffuse;");
          expect(stranded(g), lobe).toBe(stranded(plain.fragment));
        }
        // Without the pass, no ratio: a probe's draw of the coated material is Babylon's.
        scene.activeCamera = probe;
        const coatedProbe = new PBRMaterial("coated probe", scene);
        coatedProbe.clearCoat.isEnabled = true;
        expect((await shaderText(coatedProbe, box)).defines).not.toContain("MYCO_MANY_LIGHTS");
        scene.activeCamera = camera;

        // The camera losing the pass compiles it out again.
        setManyLightsPlanned(scene, camera, false);
        setManyLightsView(scene, camera, null);
        expect(manyLightsView(scene, camera)).toBeNull();
        expect((await shaderText(new PBRMaterial("after", scene), box)).defines).not.toContain("MYCO_MANY_LIGHTS");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });

    it(`keeps hair, eye and skin lobes in Babylon's loop × the pass's ratio (T30) in ${language}${ubo ? " with uniform buffers" : ""}`, async () => {
      const engine = nullEngine(language);
      if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
      const scene = new Scene(engine);
      try {
        const camera = new TargetCamera("main", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        new PointLight("a", new Vector3(0, 2, 0), scene);
        new PointLight("b", new Vector3(2, 0, 0), scene);
        const box = CreateBox("box", { size: 1 }, scene);
        const t = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        setManyLightsPlanned(scene, camera, true);
        setManyLightsView(scene, camera, { diffuse: t, specular: t });
        const shaders: [string, (m: PBRMaterial) => void][] = [
          ["hair", (m) => setHair(m, { primaryShift: -0.1, secondaryShift: 0.1, primaryRoughness: 0.3, secondaryRoughness: 0.5, transmission: 0.5, alphaCutoff: 0.5, rimTint: [1, 1, 1] })],
          ["eye", (m) => setEye(m, DEFAULT_EYE_PARAMS)],
          ["skin", (m) => setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0 })], // its own lobes without the back-light
        ];
        for (const [name, setup] of shaders) {
          const m = new PBRMaterial(name, scene);
          setup(m);
          const text = await shaderText(m, box);
          expect(text.defines, name).toContain("#define MYCO_MANY_LIGHTS_RATIO");
          expect(text.defines, name).not.toMatch(/#define MYCO_MANY_LIGHTS\n/);
          const f = text.fragment;
          const slots = count(f, /aggShadow\s*\+=\s*shadow\s*;/g);
          expect(slots, name).toBeGreaterThanOrEqual(2);
          for (let i = 0; i < slots; i++) {
            expect(f, `${name}, light ${i}`).toMatch(new RegExp(`#if defined\\(MYCO_MANY_LIGHTS_RATIO\\) && defined\\(CLUSTLIGHT${i}\\)\\nshadow \\*= mycoManyRatio;\\n#endif`));
          }
        }
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });

    it(`shadows a blended draw's container light by the froxel volume while the camera's fog samples one (T29) in ${language}${ubo ? " with uniform buffers" : ""}`, async () => {
      const engine = nullEngine(language);
      if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
      const scene = new Scene(engine);
      try {
        const camera = new TargetCamera("main", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        new PointLight("a", new Vector3(0, 2, 0), scene);
        new PointLight("b", new Vector3(2, 0, 0), scene);
        const box = CreateBox("box", { size: 1 }, scene);
        const t = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        setManyLightsPlanned(scene, camera, true);
        setManyLightsView(scene, camera, { diffuse: t, specular: t });
        const blended = (name: string): PBRMaterial => {
          const m = new PBRMaterial(name, scene);
          m.alpha = 0.5;
          m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
          return m;
        };
        // No volume (no volumetric fog): blended draws stay Babylon's, unshadowed.
        expect((await shaderText(blended("no fog"), box)).defines).not.toContain("MYCO_MANY_LIGHTS");

        const volume = { texture: t, columns: 2, rows: 1, slices: 4, tilesAcross: 2, tilesDown: 2, width: 4, height: 2, version: 1 } as unknown as ManyLightsVolume;
        setManyLightsFroxels(scene, camera, { texture: t, volume, lookup: new Float32Array(28) });
        const on = await shaderText(blended("fog"), box);
        expect(on.defines).toContain("#define MYCO_MANY_LIGHTS_FROXEL");
        expect(on.defines).not.toMatch(/#define MYCO_MANY_LIGHTS\n/);
        const f = on.fragment;
        const slots = count(f, /aggShadow\s*\+=\s*shadow\s*;/g);
        expect(slots).toBeGreaterThanOrEqual(2);
        for (let i = 0; i < slots; i++) {
          expect(f, `light ${i}`).toMatch(new RegExp(`#if defined\\(MYCO_MANY_LIGHTS_FROXEL\\) && defined\\(CLUSTLIGHT${i}\\)\\nshadow \\*= mycoManyRatio;\\n#endif`));
        }
        const read = language === "wgsl" ? "let mycoManyRatio = mycoManyFroxelRatio(fragmentInputs.vPositionW, uniforms.mycoManyFroxelView0" : "float mycoManyRatio = mycoManyFroxelRatio(vPositionW, mycoManyFroxelView0";
        expect(count(f, new RegExp(read.replace(/[().]/g, "\\$&"), "g"))).toBe(1);
        expect(f.indexOf(read)).toBeLessThan(f.indexOf("shadow *= mycoManyRatio;"));
        expect(f).toContain(language === "wgsl" ? "var mycoManyFroxels: texture_2d<f32>;" : "uniform sampler2D mycoManyFroxels;");
        expect(f).toContain("mycoManyFroxelAtlas");
        expect(stranded(f)).toBe(stranded((await shaderText(new PBRMaterial("plain", scene), box)).fragment));

        // Opaque draws keep the pass; the volume leaving compiles the ratio out again.
        expect((await shaderText(new PBRMaterial("opaque", scene), box)).defines).not.toContain("MYCO_MANY_LIGHTS_FROXEL");
        setManyLightsFroxels(scene, camera, null);
        expect((await shaderText(blended("fog gone"), box)).defines).not.toContain("MYCO_MANY_LIGHTS");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });

    it(`compiles area lights out too while the rig feeds them to the pass (T23) in ${language}${ubo ? " with uniform buffers" : ""}`, async () => {
      const engine = nullEngine(language);
      if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
      const scene = new Scene(engine);
      try {
        const camera = new TargetCamera("main", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        new PointLight("a", new Vector3(0, 2, 0), scene);
        const box = CreateBox("box", { size: 1 }, scene);
        const t = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        setManyLightsPlanned(scene, camera, true);
        setManyLightsView(scene, camera, { diffuse: t, specular: t });
        // Not fed (a lit area light has a cookie, or the pass isn't running): area lights stay Babylon's.
        expect((await shaderText(new PBRMaterial("forward areas", scene), box)).defines).not.toContain("MYCO_MANY_LIGHTS_AREAS");
        setManyLightsAreas(scene, true);
        const on = await shaderText(new PBRMaterial("fed areas", scene), box);
        expect(on.defines).toContain("#define MYCO_MANY_LIGHTS_AREAS");
        const f = on.fragment;
        const lights = count(f, /aggShadow\s*\+=\s*shadow\s*;/g);
        for (let i = 0; i < lights; i++) {
          expect(f).toMatch(new RegExp(`#ifdef LIGHT${i}\\s*#if defined\\(SHADOWONLY\\)[^\\n]*\\|\\| defined\\(CLUSTLIGHT${i}\\) && defined\\(MYCO_MANY_LIGHTS\\) \\|\\| defined\\(AREALIGHT${i}\\) && defined\\(MYCO_MANY_LIGHTS\\) && defined\\(MYCO_MANY_LIGHTS_AREAS\\) \\|\\| defined\\(MYCO_MANY_LIGHTS\\) && defined\\(MYCO_ML_FED${i}\\)\\s*#else`));
        }
        // An extra-lobe material keeps them, shadowed by the ratio like the container's light.
        const coated = new PBRMaterial("coated", scene);
        coated.clearCoat.isEnabled = true;
        const c = await shaderText(coated, box);
        expect(c.defines).toContain("#define MYCO_MANY_LIGHTS_AREAS");
        expect(c.fragment).toMatch(/#if defined\(MYCO_MANY_LIGHTS_RATIO\) && defined\(AREALIGHT0\) && defined\(MYCO_MANY_LIGHTS_AREAS\)\nshadow \*= mycoManyRatio;\n#endif/);
        // Without the pass the setting changes nothing.
        setManyLightsPlanned(scene, camera, false);
        setManyLightsView(scene, camera, null);
        expect((await shaderText(new PBRMaterial("no pass", scene), box)).defines).not.toContain("MYCO_MANY_LIGHTS");
        setManyLightsAreas(scene, false);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
    it(`compiles a fed scene light (a cookie light the pass holds) out of opaque draws by its index, ADR 0785 T20, in ${language}${ubo ? " with uniform buffers" : ""}`, async () => {
      const engine = nullEngine(language);
      if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
      const scene = new Scene(engine);
      try {
        const camera = new TargetCamera("main", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        const plainLight = new PointLight("plain", new Vector3(0, 2, 0), scene);
        const cookieLight = new PointLight("cookie", new Vector3(2, 0, 0), scene);
        const box = CreateBox("box", { size: 1 }, scene);
        const t = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        setManyLightsPlanned(scene, camera, true);
        setManyLightsView(scene, camera, { diffuse: t, specular: t });
        expect((await shaderText(new PBRMaterial("none fed", scene), box)).defines).not.toContain("MYCO_ML_FED");
        setManyLightsFed(scene, [cookieLight]);
        const on = await shaderText(new PBRMaterial("fed", scene), box);
        const fed = box.lightSources.indexOf(cookieLight), plain = box.lightSources.indexOf(plainLight);
        expect(fed).toBeGreaterThanOrEqual(0);
        expect(on.defines).toContain(`#define MYCO_ML_FED${fed}`);
        expect(on.defines).not.toContain(`MYCO_ML_FED${plain}`);
        expect(on.fragment).toMatch(new RegExp(`#ifdef LIGHT${fed}\\s*#if defined\\(SHADOWONLY\\)[^\\n]*\\|\\| defined\\(MYCO_MANY_LIGHTS\\) && defined\\(MYCO_ML_FED${fed}\\)\\s*#else`));
        // A blended draw keeps it, with its forward cookie (no froxel volume here: no ratio either).
        const blended = new PBRMaterial("blended", scene);
        blended.alpha = 0.5;
        blended.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
        expect((await shaderText(blended, box)).defines).not.toContain("MYCO_ML_FED");
        // An extra-lobe material keeps it in Babylon's loop, shadowed by the ratio as the container's light is.
        const coated = new PBRMaterial("coated", scene);
        coated.clearCoat.isEnabled = true;
        const c = await shaderText(coated, box);
        expect(c.defines).toContain(`#define MYCO_ML_FED${fed}`);
        expect(c.fragment).toMatch(new RegExp(`#if defined\\(MYCO_ML_FED${fed}\\) && !defined\\(MYCO_MANY_LIGHTS\\)\\nshadow \\*= mycoManyRatio;\\n#endif`));
        // The same set again marks nothing; a new one marks the materials dirty.
        let marked = 0;
        const mark = scene.markAllMaterialsAsDirty.bind(scene);
        scene.markAllMaterialsAsDirty = (flag: number) => (marked++, mark(flag));
        setManyLightsFed(scene, [cookieLight]);
        expect(marked).toBe(0);
        setManyLightsFed(scene, []);
        expect(marked).toBe(1);
        expect((await shaderText(new PBRMaterial("unfed", scene), box)).defines).not.toContain("MYCO_ML_FED");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
