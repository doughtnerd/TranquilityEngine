// ADR 0724: engine PBR materials compile Babylon's geometric specular anti-aliasing.
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { pbr } from "../render/babylon/enginePbr";
import { nullEngine, shaderText } from "./pbrShaderSource";

describe("geometric specular anti-aliasing (ADR 0724)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`is compiled into engine PBR materials in ${language}`, async () => {
      const engine = nullEngine(language);
      engine.getCaps().standardDerivatives = true; // as every WebGPU and WebGL2 device (the null engine reports none)
      const scene = new Scene(engine);
      try {
        const box = CreateBox("box", { size: 1 }, scene);
        const { defines } = await shaderText(pbr("m", scene), box);
        expect(defines).toContain("#define SPECULARAA");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
