// The samplers a lit material's WebGPU pipeline declares (the Babylon patch's `MycoDropUnusedSamplers`). A WebGPU stage
// may have 16; Babylon's WGSL declares one beside every texture, and textures read only with `textureLoad` (GI's
// gather, the many-lights pass: inputs read at the pixel) never use theirs. A lightmapped, normal-mapped material
// under the many-lights pass and GI went past 16 in the golden hour demo and its pipeline failed. The material
// is compiled as the WebGPU engine compiles it, through Babylon's WGSL processor, and the layout read from the
// processing context the pipeline is made from.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { WebGPUShaderProcessingContext } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessingContext.js";
import { WebGPUShaderProcessorWGSL } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessorsWGSL.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setManyLightsPlanned, setManyLightsView } from "../render/babylon/manyLightsMaterial";

interface ProcessingContext {
  bindGroupLayoutEntries: { sampler?: unknown; texture?: unknown }[][];
  bindGroupLayoutEntryInfo: { name: string }[][];
}

describe("a lit material's WebGPU samplers", () => {
  let engine: NullEngine;
  let scene: Scene;
  let effects: Effect[];

  beforeEach(() => {
    engine = new NullEngine();
    const e = engine as unknown as Record<string, unknown>;
    e._isWebGPU = true;
    e._getShaderProcessor = (language: ShaderLanguage) => (language === ShaderLanguage.WGSL ? new WebGPUShaderProcessorWGSL() : null);
    e._getShaderProcessingContext = (language: ShaderLanguage) => new WebGPUShaderProcessingContext(language);
    effects = [];
    const create = engine.createEffect.bind(engine) as (...args: unknown[]) => Effect;
    e.createEffect = (...args: unknown[]) => {
      const effect = create(...args);
      effects.push(effect);
      return effect;
    };
    scene = new Scene(engine);
    scene.activeCamera = new TargetCamera("view", new Vector3(0, 0, -5), scene);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  const texel = () => RawTexture.CreateRGBATexture(new Uint8Array([128, 128, 255, 255]), 1, 1, scene);

  /** The fragment stage's code and the names of the samplers and textures in the pipeline's layout. */
  async function compile(material: PBRMaterial): Promise<{ fragment: string; samplers: string[]; textures: string[] }> {
    const mesh = CreateBox("box", { size: 1 }, scene);
    mesh.material = material;
    const before = effects.length;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the effect never compiled")), 20000);
      material.forceCompilation(mesh, () => (clearTimeout(timer), resolve()));
    });
    expect(effects.length).toBeGreaterThan(before);
    const internal = effects.at(-1)! as unknown as { _fragmentSourceCode: string; _processingContext: ProcessingContext };
    const context = internal._processingContext;
    const samplers: string[] = [];
    const textures: string[] = [];
    context.bindGroupLayoutEntries.forEach((group, g) =>
      group.forEach((entry, i) => {
        const name = context.bindGroupLayoutEntryInfo[g]![i]!.name;
        if (entry.sampler) samplers.push(name);
        if (entry.texture) textures.push(name);
      }),
    );
    return { fragment: internal._fragmentSourceCode, samplers, textures };
  }

  it("declares no sampler the code never reads: textures read at the pixel bind without one", async () => {
    new PointLight("lamp", new Vector3(0, 2, 0), scene);
    setManyLightsPlanned(scene, scene.activeCamera!, true);
    setManyLightsView(scene, scene.activeCamera!, { diffuse: texel(), specular: texel() });
    const m = new PBRMaterial("lit", scene);
    m.albedoTexture = texel();
    m.lightmapTexture = texel();
    m.lightmapTexture.coordinatesIndex = 1;

    const { fragment, samplers, textures } = await compile(m);
    expect(fragment).toContain("textureLoad(mycoManyLightsDiffuse");
    // The pass's outputs are bound, read with `textureLoad`, and take no sampler.
    expect(textures).toEqual(expect.arrayContaining(["mycoManyLightsDiffuse", "mycoManyLightsSpecular"]));
    expect(samplers).not.toContain("mycoManyLightsDiffuseSampler");
    expect(samplers).not.toContain("mycoManyLightsSpecularSampler");
    // The material's own maps keep theirs.
    expect(samplers).toContain("albedoSamplerSampler");
    // Every sampler left is read.
    for (const s of samplers) expect(fragment.match(new RegExp(`\\b${s}\\b`, "g"))!.length, s).toBeGreaterThan(1);
  });
});
