// ADR 0542 §4 in shadow maps: a generator given `fadeShadows` compiles, for an instanced fade-batch source, Babylon's
// shadow map effect with the crossfade's attribute and the main pass's Bayer discard, in GLSL and WGSL; every other
// caster compiles Babylon's effect as before. A material that draws its own shadow depth fades through its base
// material's plugin instead. On Babylon's NullEngine (WGSL: dressed as WebGPU), reading the effects the generator built.
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, describe, expect, it } from "vitest";
import { nullEngine, shaderText } from "../../tests/pbrShaderSource";
import type { PbrLanguage } from "./pbrInjection";
import { addLodFade, LOD_FADE_ATTRIBUTE, lodFadeCode, markFadeSource, MycoLodFadePlugin } from "./lodFade";
import { FADE_SHADOW_SHADER, fadeShadows } from "./lodFadeShadows";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

describe.each<PbrLanguage>(["glsl", "wgsl"])("LOD fade in shadow maps, %s (ADR 0542 §4)", (language) => {
  let engine: NullEngine;
  let scene: Scene;
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  const setUp = () => {
    engine = nullEngine(language);
    scene = new Scene(engine);
    return new DirectionalLight("sun", new Vector3(0, -1, 0.3), scene);
  };
  /** A box drawn as thin instances, a fade-batch source when `fading` (one value per instance, as `meshBatches.ts`'s pass sources). */
  const box = (name: string, fading: boolean, material = new PBRMaterial(`${name}-m`, scene)): Mesh => {
    const m = CreateBox(name, { size: 1 }, scene);
    m.material = material;
    m.thinInstanceSetBuffer("matrix", IDENTITY, 16, false);
    if (fading) {
      addLodFade(material);
      markFadeSource(m, new Float32Array([-0.25]));
    }
    return m;
  };
  /** The effect `generator` builds for `mesh` drawn instanced, waiting while shader sources load. */
  const shadowEffect = async (generator: ShadowGenerator, mesh: Mesh): Promise<Effect> => {
    const sub = mesh.subMeshes[0]!;
    for (let tries = 0; !generator.isReady(sub, true, false); tries++) {
      if (tries >= 200) throw new Error("the shadow effect never became ready");
      await new Promise((r) => setTimeout(r, 5));
    }
    const material = sub.getMaterial()!;
    const effect = material.shadowDepthWrapper ? material.shadowDepthWrapper.getEffect(sub, generator, engine.currentRenderPassId)?.effect : sub._getDrawWrapper(undefined, true)?.effect;
    if (!effect) throw new Error("no shadow effect");
    return effect;
  };
  const code = () => lodFadeCode(language === "wgsl" ? ShaderLanguage.WGSL : ShaderLanguage.GLSL);
  /** The fade's discard: the statement that compares the rank with the value, as written (whitespace kept apart). */
  const discardLine = () => code().fragmentBegin.split("\n").find((l) => l.includes("discard"))!.trim();

  it("compiles a fading caster with the attribute and the main pass's Bayer discard, and a steady one as Babylon does", async () => {
    const light = setUp();
    const generator = new ShadowGenerator(64, light);
    fadeShadows(generator);
    fadeShadows(generator); // once
    const fading = box("fading", true);
    const steady = box("steady", false);
    const faded = await shadowEffect(generator, fading);
    const plain = await shadowEffect(generator, steady);
    expect(faded).not.toBe(plain);
    expect(JSON.stringify(faded.name)).toContain(FADE_SHADOW_SHADER);
    expect(faded.defines).toContain("#define MYCO_LOD_FADE");
    expect(plain.defines).not.toContain("MYCO_LOD_FADE");
    expect(faded.getAttributesNames()).toContain(LOD_FADE_ATTRIBUTE);
    expect(plain.getAttributesNames()).not.toContain(LOD_FADE_ATTRIBUTE);
    // The vertex passes the value on; the fragment discards first, with the main pass's rank and comparison.
    expect(faded.vertexSourceCode).toContain("vMycoLodFade");
    expect(faded.fragmentSourceCode).toContain("mycoBayer4(");
    expect(faded.fragmentSourceCode).toContain(discardLine());
    const main = await shaderText(fading.material!, fading);
    expect(main.fragment).toContain(discardLine());
    // Nothing of it outside its #ifdef, and no statement end alone on a line (WebGL2 drops it, ground rule 12).
    for (const text of [faded.vertexSourceCode, faded.fragmentSourceCode, plain.vertexSourceCode, plain.fragmentSourceCode]) {
      expect(text.split("\n").some((l) => l.trim() === ";")).toBe(false);
    }
  });

  it("keeps a generator's own define hook (the cascaded one adds its depth clamp there)", async () => {
    const light = setUp();
    // The cascaded generator's texture array can't be made on a NullEngine: a generator with a hook of its own stands in.
    class Clamping extends ShadowGenerator {
      protected override _isReadyCustomDefines(defines: string[]): void {
        defines.push("#define SM_DEPTHCLAMP 1");
      }
    }
    expect(Object.prototype.hasOwnProperty.call(CascadedShadowGenerator.prototype, "_isReadyCustomDefines")).toBe(true);
    const generator = new Clamping(64, light);
    fadeShadows(generator);
    const faded = await shadowEffect(generator, box("fading", true));
    expect(faded.defines).toContain("#define MYCO_LOD_FADE");
    expect(faded.defines).toContain("#define SM_DEPTHCLAMP 1");
  });

  it("leaves a material that draws its own shadow depth to its base material, which gets the fade plugin", async () => {
    const light = setUp();
    const generator = new ShadowGenerator(64, light);
    fadeShadows(generator);
    const material = new PBRMaterial("graph", scene);
    const depth = new PBRMaterial("graph-depth", scene);
    material.shadowDepthWrapper = new ShadowDepthWrapper(depth, scene, { standalone: true });
    const mesh = box("graph", true, material);
    expect(depth.pluginManager?.getPlugin("MycoLodFade")).toBeInstanceOf(MycoLodFadePlugin);
    const effect = await shadowEffect(generator, mesh);
    // One define, the base material's plugin's (the hook adds none of its own here).
    expect(effect.defines.split("\n").filter((l) => l.trim() === "#define MYCO_LOD_FADE")).toHaveLength(1);
    expect(effect.fragmentSourceCode).toContain(discardLine());
  });
});
