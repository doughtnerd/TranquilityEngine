// CPU pass 3: a caster's shadow map draw that is the same as last frame's doesn't have its defines built again
// (`ShadowGenerator.isReady` built them for every caster of every map every frame), and is built again when what they're
// made of changes: the material's alpha and cutout, the mesh's bones and morph targets, the generator's settings, clip
// planes. Through Babylon's own generator on its NullEngine, in GLSL and WGSL, counting the define builds with a generator
// whose per-draw define hook (Babylon's `_isReadyCustomDefines`, as the cascaded generator has) counts its calls.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Skeleton } from "@babylonjs/core/Bones/skeleton.js";
import { Bone } from "@babylonjs/core/Bones/bone.js";
import { MorphTarget } from "@babylonjs/core/Morph/morphTarget.js";
import { MorphTargetManager } from "@babylonjs/core/Morph/morphTargetManager.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { nullEngine } from "../../tests/pbrShaderSource";
import type { PbrLanguage } from "./pbrInjection";
import "./shadowReadiness";

/** A generator that counts the draws whose defines it builds, and shows the alpha texture its last check left to bind. */
class CountingGenerator extends ShadowGenerator {
  built = 0;
  protected override _isReadyCustomDefines(): void {
    this.built++;
  }
  get boundAlpha(): BaseTexture | null {
    return this._opacityTexture;
  }
}

describe.each<PbrLanguage>(["glsl", "wgsl"])("shadow map readiness kept from frame to frame, %s (CPU pass 3)", (language) => {
  let engine: NullEngine;
  let scene: Scene;
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  function setUp(): { generator: CountingGenerator; mesh: Mesh; sub: SubMesh; material: PBRMaterial } {
    engine = nullEngine(language);
    scene = new Scene(engine);
    const light = new DirectionalLight("sun", new Vector3(0, -1, 0.3), scene);
    const generator = new CountingGenerator(64, light);
    const mesh = CreateBox("box", { size: 1 }, scene);
    const material = new PBRMaterial("m", scene);
    mesh.material = material;
    return { generator, mesh, sub: mesh.subMeshes[0]!, material };
  }

  /** Ask until ready (shader sources load on demand), then once more; returns the define builds of that last ask. */
  async function ready(generator: CountingGenerator, sub: SubMesh, instances = false, transparent = false): Promise<number> {
    for (let tries = 0; !generator.isReady(sub, instances, transparent); tries++) {
      if (tries >= 400) throw new Error("the shadow effect never became ready");
      await new Promise((r) => setTimeout(r, 5));
    }
    const before = generator.built;
    expect(generator.isReady(sub, instances, transparent)).toBe(true);
    return generator.built - before;
  }
  /** What the next check builds (0: kept), and what it answers. */
  const ask = (generator: CountingGenerator, sub: SubMesh, instances = false, transparent = false) => {
    const before = generator.built;
    const answer = generator.isReady(sub, instances, transparent);
    return { built: generator.built - before, answer };
  };
  const defines = (sub: SubMesh) => sub._getDrawWrapper(undefined, true)!.effect!.defines;

  it("builds a ready caster's defines once, not every frame", async () => {
    const { generator, sub } = setUp();
    await ready(generator, sub);
    for (let i = 0; i < 5; i++) expect(ask(generator, sub)).toEqual({ built: 0, answer: true });
  });

  it("builds them again when the material's alpha or cutout changes, and binds the alpha texture on a kept answer", async () => {
    const { generator, sub, material } = setUp();
    await ready(generator, sub);
    const albedo = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 128]), 1, 1, scene);
    albedo.getInternalTexture()!.isReady = true; // NullEngine never uploads it
    material.albedoTexture = albedo;
    material.useAlphaFromAlbedoTexture = true;
    material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    material.alphaCutOff = 0.25;
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(defines(sub)).toContain("#define ALPHATESTVALUE 0.25");
    expect(ask(generator, sub)).toEqual({ built: 0, answer: true });
    expect(generator.boundAlpha).toBe(albedo);
    material.alphaCutOff = 0.75;
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(defines(sub)).toContain("#define ALPHATESTVALUE 0.75");
    material.transparencyMode = PBRMaterial.PBRMATERIAL_OPAQUE;
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(defines(sub)).not.toContain("ALPHATEXTURE");
    expect(ask(generator, sub).built).toBe(0);
    expect(generator.boundAlpha).toBeNull();
  });

  it("builds them again when the caster gets bones, more influencers or morph targets", async () => {
    const { generator, mesh, sub } = setUp();
    await ready(generator, sub);
    const vertices = mesh.getTotalVertices();
    mesh.setVerticesData(VertexBuffer.MatricesIndicesKind, new Array(vertices * 4).fill(0), false, 4);
    mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, new Array(vertices * 4).fill(0).map((_, i) => (i % 4 === 0 ? 1 : 0)), false, 4);
    const skeleton = new Skeleton("rig", "rig", scene);
    new Bone("root", skeleton, null, Matrix.Identity());
    mesh.skeleton = skeleton;
    mesh.numBoneInfluencers = 1;
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(defines(sub)).toContain("#define NUM_BONE_INFLUENCERS 1");
    mesh.numBoneInfluencers = 2;
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(defines(sub)).toContain("#define NUM_BONE_INFLUENCERS 2");
    const morphs = new MorphTargetManager(scene);
    morphs.addTarget(MorphTarget.FromMesh(mesh, "bulge", 0.5));
    mesh.morphTargetManager = morphs;
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(defines(sub)).toContain("MORPHTARGETS");
    expect(ask(generator, sub).built).toBe(0);
  });

  it("builds them again when the generator's settings, the clip planes, instancing or transparency change", async () => {
    const { generator, sub } = setUp();
    await ready(generator, sub);
    generator.normalBias = 0.02;
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(defines(sub)).toContain("#define NORMAL");
    generator.useExponentialShadowMap = true;
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(defines(sub)).toContain("#define SM_ESM 1");
    scene.clipPlane = new Plane(0, 1, 0, 0);
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(defines(sub)).toContain("CLIPPLANE");
    expect(await ready(generator, sub, true)).toBe(0);
    expect(defines(sub)).toContain("#define INSTANCES");
    generator.enableSoftTransparentShadow = true;
    expect(ask(generator, sub, true, true).built).toBe(1);
    await ready(generator, sub, true, true);
    expect(defines(sub)).toContain("#define SM_SOFTTRANSPARENTSHADOW 1");
    expect(ask(generator, sub, true, true).built).toBe(0);
  });

  it("answers for each generator its own: another generator's check on the same draw builds its own", async () => {
    const { generator, sub } = setUp();
    await ready(generator, sub);
    const other = new CountingGenerator(64, new DirectionalLight("moon", new Vector3(0, -1, -0.3), scene));
    other.useExponentialShadowMap = true;
    await ready(other, sub);
    expect(defines(sub)).toContain("#define SM_ESM 1");
    expect(ask(generator, sub).built).toBe(1);
  });

  // W2-A: a material that draws its own shadow depth (shader graphs, terrain) was always Babylon's to check, its
  // generator defines built for every draw every frame.
  it("keeps a draw with its own shadow depth ready, and follows the generator and the base material's effect", async () => {
    const { generator, sub, material } = setUp();
    const depth = new PBRMaterial("depth", scene);
    depth.unlit = true;
    const wrapper = new ShadowDepthWrapper(depth, scene, { standalone: true });
    material.shadowDepthWrapper = wrapper;
    await ready(generator, sub);
    const effect = wrapper.getEffect(sub, generator, engine.currentRenderPassId)!.effect!;
    expect(effect.defines).toContain("#define SM_ESM 0");
    for (let i = 0; i < 5; i++) expect(ask(generator, sub)).toEqual({ built: 0, answer: true });
    generator.useExponentialShadowMap = true;
    expect(ask(generator, sub).built).toBe(1);
    await ready(generator, sub);
    expect(wrapper.getEffect(sub, generator, engine.currentRenderPassId)!.effect!.defines).toContain("#define SM_ESM 1");
    expect(ask(generator, sub).built).toBe(0);
    // The base material makes a new effect: the wrapper drops its entry, and the depth effect is built anew from it.
    depth.unlit = false;
    await ready(generator, sub);
    expect(wrapper.getEffect(sub, generator, engine.currentRenderPassId)!.effect!).not.toBe(effect);
    expect(ask(generator, sub)).toEqual({ built: 0, answer: true });
    // Transparency is the call's own: a transparent draw's soft shadows build their own defines.
    generator.enableSoftTransparentShadow = true;
    expect(ask(generator, sub, false, true).built).toBe(1);
    await ready(generator, sub, false, true);
    expect(wrapper.getEffect(sub, generator, engine.currentRenderPassId)!.effect!.defines).toContain("#define SM_SOFTTRANSPARENTSHADOW 1");
    expect(ask(generator, sub, false, true)).toEqual({ built: 0, answer: true });
    // The material losing its wrapper draws as any other.
    material.shadowDepthWrapper = null;
    expect(ask(generator, sub, false, true).built).toBe(1);
  });
});
