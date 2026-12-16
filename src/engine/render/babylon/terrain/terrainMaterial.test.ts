// ADR 0780 §1.5: terrain's layers follow the upscaler's mip bias. They sample with explicit gradients, which a sampler's
// bias doesn't move, so the material scales its gradients by 2^mycoMipBias where the mip-bias plugin is on (checked on
// the shader text Babylon compiles on a NullEngine, both languages).
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nullEngine, shaderText } from "../../../tests/pbrShaderSource";
import { registerMipBias, unregisterMipBias } from "../mipBias";
import { TerrainMaterialPlugin, type TerrainShaderState } from "./terrainMaterial";

const noSpace = (s: string): string => s.replace(/[ \t]+/g, "");

beforeAll(() => registerMipBias());
afterAll(() => unregisterMipBias());

/** A terrain material in `language` with every map it waits for. */
function terrain(scene: Scene): PBRMaterial {
  const map = new BaseTexture(scene);
  const state: TerrainShaderState = { size: [64, 64, 30, 65], info: [1, 0.7, 1, 1], layers: [[1, 1, 1, 8]], heights: map, splat0: map, splat1: map, albedo: map, normal: map };
  const m = new PBRMaterial("terrain", scene);
  new TerrainMaterialPlugin(m, state);
  return m;
}

describe("terrain's layers and the mip bias (ADR 0780 §1.5)", () => {
  for (const language of ["glsl", "wgsl"] as const) {
    it(`scales every layer's sample gradients by 2^mycoMipBias (${language})`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const { fragment, defines } = await shaderText(terrain(scene));
        expect(defines).toContain("#define MYCO_MIP_BIAS");
        const text = noSpace(fragment);
        // The gradients, scaled once where they are taken, before the first layer read.
        const scaled =
          language === "glsl"
            ? "#ifdefMYCO_MIP_BIAS\nfloatmycoGrad=exp2(mycoMipBias);\nmycoPdx*=mycoGrad;mycoPdy*=mycoGrad;mycoWdx*=mycoGrad;mycoWdy*=mycoGrad;\n#endif"
            : "#ifdefMYCO_MIP_BIAS\nletmycoGrad=exp2(uniforms.mycoMipBias);\n#else\nletmycoGrad=1.0;\n#endif\nletmycoPdx=dpdx(mycoP)*mycoGrad;\nletmycoPdy=dpdy(mycoP)*mycoGrad;\nletmycoWp=fragmentInputs.vPositionW;\nletmycoWdx=dpdx(mycoWp)*mycoGrad;\nletmycoWdy=dpdy(mycoWp)*mycoGrad;";
        const at = text.indexOf(scaled);
        expect(at).toBeGreaterThan(0);
        const grad = language === "glsl" ? /textureGrad\((mycoAlbedo|mycoNormal),[^;]*?,(mycoPdx|mycoWdx\.\w+)\*k,(mycoPdy|mycoWdy\.\w+)\*k\)/g : /textureSampleGrad\((mycoAlbedo|mycoNormal),\w+,[^;]*?,i,(mycoPdx|mycoWdx\.\w+)\*k,(mycoPdy|mycoWdy\.\w+)\*k\)/g;
        const reads = [...text.matchAll(grad)];
        expect(reads.length).toBe(5); // top-down albedo, three triplanar albedo, the normal map
        for (const r of reads) expect(r.index).toBeGreaterThan(at);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
