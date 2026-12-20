// ADR 0811 §2: an area light's specular is the light's colour × the material's LTC Fresnel (F0·x + (F90 − F0)·y) × the GGX
// LTC's form factor, as Heitz's and three.js's rect lights and Babylon's own OpenPBR area path have it. Babylon's PBR
// `computeAreaSpecularLighting` takes the light's colour where three.js takes the material's specular colour, so its
// specular grew with the square of the light's intensity: a 15 000-nit fill light was hundreds of times too bright.
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import "../render/babylon/areaLightShapes"; // its plugin, on every PBR material, corrects the area specular
import { nullEngine, shaderText } from "./pbrShaderSource";

const noSpace = (s: string): string => s.replace(/\s+/g, "");

describe("area light specular (ADR 0811 §2)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`takes the material's Fresnel, not the light's colour, as the Fresnel's weight in ${language}`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        // The area light functions are in the text whatever the lights (`shaderText` leaves `#if` blocks unevaluated).
        new PointLight("lamp", Vector3.Zero(), scene);
        const box = CreateBox("box", { size: 1 }, scene);
        const f = noSpace((await shaderText(new PBRMaterial("m", scene), box)).fragment);
        const head = language === "wgsl" ? "fncomputeAreaSpecularLighting(" : "vec3computeAreaSpecularLighting(";
        const at = f.indexOf(head);
        expect(at).toBeGreaterThan(0);
        const body = f.slice(at, f.indexOf("}", at));
        // The Fresnel: F0·x + (F90 − F0)·y, with nothing of the light's colour in it.
        const fresnel = language === "wgsl" ? "varfresnel:vec3f=(" : "vec3fresnel=(";
        expect(body).toContain(`${fresnel}reflectance0*info.areaLightFresnel.x+(reflectance90-reflectance0)*info.areaLightFresnel.y);`);
        // The light's colour once, outside it.
        expect(body).toContain("returnspecularColor*fresnel*info.areaLightSpecular;");
        expect(body.split("specularColor").length - 1).toBe(2); // the parameter and the return
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
