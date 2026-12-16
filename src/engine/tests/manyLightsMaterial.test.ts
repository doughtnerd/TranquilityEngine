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
import { describe, expect, it } from "vitest";
import { manyLightsView, setManyLightsView } from "../render/babylon/manyLightsMaterial";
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
        setManyLightsView(scene, camera, { diffuse, specular });
        expect(manyLightsView(scene, camera)?.diffuse).toBe(diffuse);
        expect(manyLightsView(scene, probe)).toBeNull();
        const on = await shaderText(new PBRMaterial("on", scene), box);
        expect(on.defines).toContain("#define MYCO_MANY_LIGHTS");
        const f = on.fragment;
        const lights = count(f, /aggShadow\s*\+=\s*shadow\s*;/g);
        expect(lights).toBeGreaterThanOrEqual(2); // every slot of the unrolled loop (`maxSimultaneousLights`)
        for (let i = 0; i < lights; i++) {
          // Light i's body sits in the `#else` of a condition that now holds the container's light under the pass.
          expect(f).toMatch(new RegExp(`#ifdef LIGHT${i}\\s*#if defined\\(SHADOWONLY\\)[^\\n]*\\|\\| defined\\(CLUSTLIGHT${i}\\) && defined\\(MYCO_MANY_LIGHTS\\)\\s*#else\\s*(?:var|vec4)\\s+diffuse${i}\\b[^;]*(?:light${i}\\.vLightDiffuse|vLightDiffuse${i})`));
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
        const coated = new PBRMaterial("coated", scene);
        coated.clearCoat.isEnabled = true;
        expect((await shaderText(coated, box)).defines).not.toContain("MYCO_MANY_LIGHTS");

        // The camera losing the pass compiles it out again.
        setManyLightsView(scene, camera, null);
        expect(manyLightsView(scene, camera)).toBeNull();
        expect((await shaderText(new PBRMaterial("after", scene), box)).defines).not.toContain("MYCO_MANY_LIGHTS");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
