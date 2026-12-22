// ADR 0821 (gap 12): our patch to Babylon's effect processing takes an effect's converted code from the store it is
// given (`_SetProcessedStore`), keyed by the content of every input, and gives the store what it converts. Driven
// through `createEffect` on NullEngines with Babylon's real WGSL processor, over the engine's own store
// (`shaderCodeStore.ts`) in a MemoryStorage: a second "run" is the same storage with the page's memory forgotten.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { WebGPUShaderProcessingContext } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessingContext.js";
import { WebGPUShaderProcessorWGSL } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessorsWGSL.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
// @ts-expect-error `_ClearProcessedCache` and `_SetProcessedStore` are our patch's, not in Babylon's types
import { _ClearProcessedCache, _SetProcessedStore } from "@babylonjs/core/Materials/effect.functions.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryStorage, type StorageBackend } from "../platform/Storage";
import { shaderCodeStore, type ShaderCodeStore } from "../render/shaderCodeStore";
import "../render/babylon/lightmapPlugin";
import "../render/babylon/heightFog";
import "../render/babylon/lodFade";

interface Made {
  vertex: string;
  fragment: string;
  context: unknown;
}

/** One run: an engine with the WGSL processor, counting its conversions, that makes four lit materials' effects. */
async function run(storage: StorageBackend, tag = "t"): Promise<{ made: Made[]; converted: number; store: ShaderCodeStore }> {
  _ClearProcessedCache(); // another run: nothing in the page's memory
  const store = shaderCodeStore(() => Promise.resolve(storage), tag);
  await store.ready;
  (_SetProcessedStore as (s: unknown) => void)(store);

  const engine = new NullEngine();
  const e = engine as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  e._isWebGPU = true;
  e._features.needShaderCodeInlining = true;
  let converted = 0;
  const processor = new WebGPUShaderProcessorWGSL();
  const finalize = processor.finalizeShaders.bind(processor);
  processor.finalizeShaders = (...args: Parameters<typeof finalize>) => (converted++, finalize(...args));
  e._getShaderProcessor = (language: ShaderLanguage) => (language === ShaderLanguage.WGSL ? processor : null);
  e._getShaderProcessingContext = (language: ShaderLanguage) => new WebGPUShaderProcessingContext(language);
  const contexts: unknown[] = [];
  const createContext = engine.createPipelineContext.bind(engine);
  e.createPipelineContext = (context: unknown) => (contexts.push(context), createContext(context as never));
  const effects: { vertexSourceCode: string; fragmentSourceCode: string }[] = [];
  const createEffect = engine.createEffect.bind(engine) as (...args: unknown[]) => (typeof effects)[number];
  e.createEffect = (...args: unknown[]) => {
    const effect = createEffect(...args);
    effects.push(effect);
    return effect;
  };

  const scene = new Scene(engine);
  scene.activeCamera = new TargetCamera("view", new Vector3(0, 0, -5), scene);
  new PointLight("lamp", new Vector3(0, 2, 0), scene);
  const texel = () => RawTexture.CreateRGBATexture(new Uint8Array([128, 128, 255, 255]), 1, 1, scene);
  const made: Made[] = [];
  for (let i = 0; i < 4; i++) {
    const material = new PBRMaterial("m" + i, scene);
    if (i & 1) material.albedoTexture = texel();
    if (i & 2) material.metallicTexture = texel();
    const mesh = CreateBox("box" + i, { size: 1 }, scene);
    mesh.material = material;
    const before = contexts.length;
    await new Promise<void>((resolve) => material.forceCompilation(mesh, () => resolve()));
    const effect = effects.at(-1)!;
    made.push({ vertex: effect.vertexSourceCode, fragment: effect.fragmentSourceCode, context: structuredClone({ ...(contexts[before] as object) }) });
  }
  await store.flush();
  engine.dispose();
  return { made, converted, store };
}

afterEach(() => {
  (_SetProcessedStore as (s: unknown) => void)(null);
  _ClearProcessedCache();
});

describe("converted shader code kept between runs (ADR 0821)", () => {
  it("is used by a later run in place of converting: the same code and the same bindings, and no conversion", async () => {
    const storage = new MemoryStorage();
    const first = await run(storage);
    expect(first.converted).toBe(4);
    expect(new Set(first.made.map((m) => m.fragment)).size).toBe(4); // four variants

    const second = await run(storage);
    expect(second.converted).toBe(0);
    for (let i = 0; i < 4; i++) {
      expect(second.made[i]!.vertex).toBe(first.made[i]!.vertex);
      expect(second.made[i]!.fragment).toBe(first.made[i]!.fragment);
      expect(second.made[i]!.context).toStrictEqual(first.made[i]!.context);
    }
  }, 60000);

  it("is what a run without the store converts", async () => {
    const kept = await run(new MemoryStorage());
    const again = await run(new MemoryStorage()); // an empty storage: everything converted
    expect(again.converted).toBe(4);
    for (let i = 0; i < 4; i++) {
      expect(again.made[i]!.fragment).toBe(kept.made[i]!.fragment);
      expect(again.made[i]!.context).toStrictEqual(kept.made[i]!.context);
    }
  }, 60000);

  it("converts again what another conversion kept (the store's tag)", async () => {
    const storage = new MemoryStorage();
    await run(storage, "babylon-1");
    const next = await run(storage, "babylon-2");
    expect(next.converted).toBe(4);
  }, 60000);

  it("keeps one entry per variant, under a key that tells two materials' code apart", async () => {
    const storage = new MemoryStorage();
    const keys: string[] = [];
    await run(storage);
    // A second run over a store that records what is asked: every variant has its own key, found.
    _ClearProcessedCache();
    const store = shaderCodeStore(() => Promise.resolve(storage), "t");
    await store.ready;
    const get = store.get.bind(store);
    const hits: boolean[] = [];
    store.get = (key) => {
      const shader = get(key);
      keys.push(key);
      hits.push(!!shader);
      return shader;
    };
    (_SetProcessedStore as (s: unknown) => void)(store);
    const engine = new NullEngine();
    const e = engine as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    e._isWebGPU = true;
    e._features.needShaderCodeInlining = true;
    e._getShaderProcessor = (language: ShaderLanguage) => (language === ShaderLanguage.WGSL ? new WebGPUShaderProcessorWGSL() : null);
    e._getShaderProcessingContext = (language: ShaderLanguage) => new WebGPUShaderProcessingContext(language);
    const scene = new Scene(engine);
    scene.activeCamera = new TargetCamera("view", new Vector3(0, 0, -5), scene);
    new PointLight("lamp", new Vector3(0, 2, 0), scene);
    for (let i = 0; i < 2; i++) {
      const material = new PBRMaterial("m" + i, scene);
      if (i & 1) material.albedoTexture = RawTexture.CreateRGBATexture(new Uint8Array([128, 128, 255, 255]), 1, 1, scene);
      const mesh = CreateBox("box" + i, { size: 1 }, scene);
      mesh.material = material;
      await new Promise<void>((resolve) => material.forceCompilation(mesh, () => resolve()));
    }
    engine.dispose();
    expect(hits).toEqual([true, true]);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(key).not.toMatch(/^\d+,\d+$/m); // content, not this page's numbering
  }, 60000);
});
