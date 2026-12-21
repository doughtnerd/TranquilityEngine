// ADR 0785 §6: DBuffer decals on Babylon, without a GPU. The decal host registers the scene's "dbuffer" frame passes
// (`decalBuffer.ts`) while alpha or multiply decals draw; its tasks are seen as the frame graph adds them. The decal
// material's planes and the opaque materials' read are checked in the shader text Babylon makes (ADR 0225), in both
// languages; the resolve's in the shader Babylon's store holds for it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import type { CameraView } from "../render/babylon/cameraView";
import { asDecalMaterial, BabylonDecals } from "../render/babylon/decals";
import { setHeightFog } from "../render/babylon/heightFog";
import { pbr } from "../render/babylon/enginePbr";
import { BabylonFrame } from "../render/babylon/frameGraph";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import "../render/babylon/viewValues";
import { sceneJitter } from "../render/babylon/taaJitter";
import { Graphics } from "../render/Graphics";
import type { DecalLook } from "../render/decals";
import type { PostEffects } from "../render/postEffects";
import { nullEngine, shaderText } from "./pbrShaderSource";

const effects = (over: Partial<PostEffects> = {}): PostEffects => ({ toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null, ...over });
const ssr = { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" as const };
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0).reverse()) d();
});

/** A frame on a NullEngine with one camera and the decal host; the graph's tasks are seen as they are added. */
function setup(e: PostEffects, upscaling: typeof Graphics.upscaling = null) {
  const engine = new NullEngine({ renderWidth: 640, renderHeight: 360, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
  const scene = new Scene(engine);
  const camera = new TargetCamera("c", Vector3.Zero(), scene);
  const frame = new BabylonFrame(scene);
  const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
  const view: CameraView = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: e, toneMapping: "agx", exposure: 1 };
  const before = { tier: Graphics.quality, mode: Graphics.upscaling };
  Graphics._apply("Ultra");
  Graphics.upscaling = upscaling;
  const added = vi.spyOn(FrameGraph.prototype, "addTask");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.resolve());
  const run = vi.spyOn(scene, "render").mockImplementation(() => {});
  const names = () => added.mock.calls.map(([t]) => t.name);
  const named = <T = FrameGraphTask>(name: string): T => added.mock.calls.map(([t]) => t).find((t) => t.name === name) as T;
  const draw = async () => {
    // The scene's frame moves on each frame (its render is stubbed here, so by hand).
    (scene as unknown as { _frameId: number })._frameId++;
    frame.render([view], [], [], 1);
    await vi.waitFor(() => expect(frame.ready).toBe(true));
  };
  const batch = (look: DecalLook) => {
    const b = decals.createBatch(look.blend, look);
    b.setVisible(true);
    b.setInstances(1, IDENTITY, new Float32Array([1, 1, 1, 1]), new Float32Array([1, 1, 0, 0]), new Float32Array([0.5, 0]));
    return b;
  };
  disposers.push(() => {
    build.mockRestore();
    run.mockRestore();
    added.mockRestore();
    logged.mockRestore();
    decals.dispose();
    frame.dispose();
    scene.dispose();
    engine.dispose();
    Graphics._apply(before.tier);
    Graphics.upscaling = before.mode;
  });
  return { engine, scene, camera, view, decals, names, named, draw, batch };
}

type Resolve = FrameGraphTask & { patched: { normal?: FrameGraphTextureHandle; reflectivity?: FrameGraphTextureHandle; albedo?: FrameGraphTextureHandle }; packed: FrameGraphTextureHandle };
type Draw = FrameGraphGeometryRendererTask;

describe("the DBuffer's passes (ADR 0785 §6.2–6.4)", () => {
  it("are added right after the geometry pass while an alpha decal draws; the later readers take the patched normal, the render pass the packed texel", async () => {
    const s = setup(effects({ ssr }));
    s.batch({ material: "", texture: "", blend: "alpha" });
    await s.draw();
    const names = s.names();
    expect(names.indexOf("dbuffer0")).toBe(names.indexOf("geometry0") + 1);
    expect(names.indexOf("decalResolve0")).toBe(names.indexOf("dbuffer0") + 1);
    const resolve = s.named<Resolve>("decalResolve0");
    const reflections = s.named<{ normalTexture: FrameGraphTextureHandle; reflectivityTexture: FrameGraphTextureHandle }>("ssr0");
    expect(reflections.normalTexture).toBe(resolve.patched.normal);
    expect(reflections.reflectivityTexture).toBe(resolve.patched.reflectivity); // SSR reads reflectivity: it is patched
    expect(resolve.patched.albedo).toBeUndefined(); // no SSGI or subsurface: the plan has no albedo target
    expect(s.named<{ reads: FrameGraphTextureHandle[] }>("render0").reads).toContain(resolve.packed);
  });

  it("draws only the alpha and multiply boxes, which no camera's culling picks, into three planes without the tint plane", async () => {
    const s = setup(effects());
    s.batch({ material: "", texture: "", blend: "alpha" });
    s.batch({ material: "", texture: "", blend: "multiply" });
    s.batch({ material: "", texture: "", blend: "additive" });
    await s.draw();
    const draw = s.named<Draw>("dbuffer0");
    const boxes = s.scene.meshes.filter((m) => m.name.startsWith("decals:"));
    const emissive = boxes.find((m) => m.name === "decals:additive")!;
    expect(draw.objectList.meshes).toEqual(boxes.filter((m) => m !== emissive));
    expect(draw.objectList.meshes!.every((m) => m.layerMask === 0)).toBe(true);
    expect(emissive.layerMask).not.toBe(0); // additive decals stay emissive draws of the decal queue (§6.8)
    // A NullEngine blends one way for every target: db0–db2, the luminance of multiply decals in db0's weight.
    expect(s.engine.getCaps().blendParametersPerTarget).toBeFalsy();
    expect(draw.textureDescriptions.map((d) => d.type)).toEqual([Constants.PREPASS_ALBEDO_TEXTURE_TYPE, Constants.PREPASS_WORLD_NORMAL_TEXTURE_TYPE, Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE]);
    expect(draw.depthTest).toBe(false);
  });

  it("leaves the lights' shadows as they are, as the geometry pass does (CPU pass 2: no light-dirty marks a frame)", async () => {
    // Babylon's object renderer sets each shadow-capable light's `shadowEnabled` to "has a shadow map in this task's list,
    // unless it disables shadows" before it draws and restores it after; each flip marks every mesh the light lights as
    // needing its defines worked out again. The decal boxes draw without lights (`drawGeometryOnly`), so the DBuffer
    // takes the frame's shadow maps like every other pass and switches nothing.
    const s = setup(effects());
    s.batch({ material: "", texture: "", blend: "alpha" });
    await s.draw();
    const draw = s.named<Draw>("dbuffer0");
    expect(draw.disableShadows).toBe(false);
    expect(draw.shadowGenerators).toEqual(s.named<Draw>("geometry0").shadowGenerators);
  });

  it("stays while the scene has an alpha decal that isn't drawn (out of range), so no pass or target changes as decals come and go (ADR 0815)", async () => {
    const s = setup(effects()); // nothing else reads normals: the DBuffer alone gives the geometry pass its normal target
    const b = s.batch({ material: "", texture: "", blend: "alpha" });
    await s.draw();
    const normals = () => s.named<Draw>("geometry0").textureDescriptions.some((d) => d.type === Constants.PREPASS_NORMAL_TEXTURE_TYPE);
    expect(normals()).toBe(true);
    // Its decals fade out with distance: the batch stays, with nothing to draw.
    b.setInstances(0, new Float32Array(0), new Float32Array(0), new Float32Array(0), new Float32Array(0));
    for (let i = 0; i < 130; i++) await s.draw();
    expect(s.names().filter((n) => n === "render0")).toHaveLength(1); // the graph was built once
    expect(s.names().filter((n) => n === "dbuffer0")).toHaveLength(1);
    // The last DBuffer decal is gone from the scene: the DBuffer goes a while after it.
    b.dispose();
    for (let i = 0; i < 130; i++) await s.draw();
    const names = s.names();
    expect(names.filter((n) => n === "render0")).toHaveLength(2);
    expect(names.slice(names.lastIndexOf("clear0"))).not.toContain("dbuffer0");
  });

  it("asks for nothing without an alpha or multiply decal: additive ones draw in the decal queue", async () => {
    const s = setup(effects());
    s.batch({ material: "", texture: "", blend: "additive" });
    await s.draw();
    expect(s.names()).not.toContain("dbuffer0");
    expect(s.names()).not.toContain("decalResolve0");
  });

  it("jitters its decal draw with the render pass and fits it to the upscaler's sub-rectangle (ADR 0780)", async () => {
    const s = setup(effects({ antialias: "taa" }), "performance");
    s.batch({ material: "", texture: "", blend: "alpha" });
    await s.draw();
    await s.draw();
    const during = (task: FrameGraphObjectRendererTask) => {
      const r = task.objectRenderer;
      r.onInitRenderingObservable.notifyObservers(r);
      const seen = { jitter: sceneJitter(s.scene).asArray(), viewport: { width: s.camera.viewport.width, height: s.camera.viewport.height } };
      r.onFinishRenderingObservable.notifyObservers(r);
      return seen;
    };
    const render = during(s.named<FrameGraphObjectRendererTask>("render0"));
    expect(render.jitter.some((x) => x !== 0)).toBe(true);
    expect(during(s.named<Draw>("dbuffer0"))).toEqual(render);
  });

  it("sets each plane's blend at every decal draw in the DBuffer, and nowhere else", async () => {
    const s = setup(effects());
    s.batch({ material: "", texture: "", blend: "alpha" });
    await s.draw();
    const mesh = s.scene.meshes.find((m) => m.name === "decals:alpha") as Mesh;
    const plugin = mesh.material!.pluginManager!.getPlugin("MycoDecal")!;
    const set = vi.spyOn(s.engine.alphaState, "setAlphaBlendFunctionParameters");
    plugin.hardBindForSubMesh(null as never, s.scene, s.engine, mesh.subMeshes[0]!);
    expect(set).not.toHaveBeenCalled();
    const renderer = s.named<Draw>("dbuffer0").objectRenderer;
    renderer.onBeforeRenderingManagerRenderObservable.notifyObservers(renderer.renderPassId);
    plugin.hardBindForSubMesh(null as never, s.scene, s.engine, mesh.subMeshes[0]!);
    // ONE, ONE_MINUS_SRC_ALPHA on colour and ZERO, ONE_MINUS_SRC_ALPHA on alpha, for db0–db2 (`DBUFFER_LAYOUT`).
    expect(set.mock.calls).toEqual([0, 1, 2].map((i) => [1, Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA, 0, Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA, i]));
    const wiped = vi.spyOn(s.engine, "wipeCaches");
    renderer.onAfterRenderingManagerRenderObservable.notifyObservers(renderer.renderPassId);
    expect(wiped).toHaveBeenCalledWith(true); // the next pass with several targets doesn't inherit them
    set.mockClear();
    plugin.hardBindForSubMesh(null as never, s.scene, s.engine, mesh.subMeshes[0]!);
    expect(set).not.toHaveBeenCalled();
  });

  it("resolves into the patched normal and the packed texel: an integer output, the planes loaded at the pixel", async () => {
    const s = setup(effects({ ssr }));
    s.batch({ material: "", texture: "", blend: "alpha" });
    await s.draw();
    const glsl = ShaderStore.ShadersStore["mycoDBufferResolveRPixelShader"]!;
    expect(glsl).toContain("layout(location = 0) out highp vec4 mycoOut_normal;");
    expect(glsl).toContain("layout(location = 1) out highp vec4 mycoOut_reflectivity;");
    expect(glsl).toContain("layout(location = 2) out highp uvec4 mycoOut_packed;");
    expect(glsl).toContain("texelFetch(mycoDb1, p, 0)");
    expect(glsl).toMatch(/mycoOut_packed = uvec4\(mycoDBufferPack\(d0, d1, d2, d3, 0u\), mycoDBufferPack\(d0, d1, d2, d3, 1u\)/);
    // Without the tint plane the tint is white.
    expect(glsl).toContain("vec4 d3 = vec4(1.0);");
    const wgsl = ShaderStore.ShadersStoreWGSL["mycoDBufferResolveRPixelShader"]!;
    expect(wgsl).toMatch(/fragmentOutputs\.fragData2 = vec4<u32>\(mycoDBufferPack\(/); // Babylon types the output from it
    expect(wgsl).toContain("textureLoad(mycoDb0, p, 0)");
  });
});

describe("the decal material in the DBuffer (ADR 0785 §6.2)", () => {
  for (const language of ["glsl", "wgsl"] as const) {
    it(`writes the premultiplied planes after Babylon's geometry outputs, and reads the geometry pass's normal and flags (${language})`, async () => {
      const engine = nullEngine(language);
      disposers.push(() => engine.dispose());
      const scene = new Scene(engine);
      const m = pbr("d", scene);
      asDecalMaterial(m, "alpha", null, { affects: { albedo: true, normal: true, mask: false }, normalBlend: 0.25 });
      const text = await shaderText(m);
      expect(text.defines).toContain("#define MYCO_DECAL_DBUFFER");
      expect(text.defines).toContain("#define MYCO_DECAL_NORMAL_BLEND 0.25");
      expect(text.defines).not.toMatch(/#define MYCO_DECAL_MASK\b/);
      const write = (slot: string, value: string) => (language === "wgsl" ? `fragData[PREPASS_${slot}_INDEX] = ${value};` : `WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_${slot}_INDEX, ${value});`);
      const v4 = language === "wgsl" ? "vec4f" : "vec4";
      const albedo = text.fragment.indexOf(write("ALBEDO", `${v4}(mycoDecalAlbedo * mycoDbAa, mycoDbAa)`));
      expect(albedo).toBeGreaterThan(-1);
      expect(text.fragment).toContain(write("WORLD_NORMAL", `${v4}((normalW * 0.5 + 0.5) * mycoDbAn, mycoDbAn)`));
      // After Babylon's own geometry writes (the last write of a slot wins).
      const babylons = language === "wgsl" ? "fragData[PREPASS_ALBEDO_INDEX]=vec4f(surfaceAlbedo" : "WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_ALBEDO_INDEX,vec4(surfaceAlbedo";
      expect(text.fragment.indexOf(babylons)).toBeGreaterThan(-1);
      expect(text.fragment.indexOf(babylons)).toBeLessThan(albedo);
      if (language === "wgsl") {
        // WGSL writes outputs by name: Babylon copies `fragData` into them before this code, so the planes are copied
        // again after it. Without that every DBuffer decal on WebGPU wrote Babylon's values (black, mirror-smooth walls).
        for (let i = 0; i < 4; i++) expect(text.fragment.lastIndexOf(`fragmentOutputs.fragData${i} = fragData[${i}];`)).toBeGreaterThan(albedo);
      }
      // The albedo it writes is taken where Babylon's albedo block ends, before the reflectivity block changes it.
      expect(text.fragment.indexOf("mycoDecalAlbedo = surfaceAlbedo;")).toBeGreaterThan(text.fragment.search(/surfaceAlbedo\s*(?::\s*vec3f)?\s*=\s*albedoOpacityOut\.surfaceAlbedo/));
      expect(text.fragment).toMatch(language === "wgsl" ? /textureLoad\(mycoDecalSurface, vec2i\(fragmentInputs\.position\.xy\), 0\)/ : /texelFetch\(mycoDecalSurface, ivec2\(gl_FragCoord\.xy\), 0\)/);
      expect(text.fragment).toContain(language === "wgsl" ? "if ((i32(mycoG.a + 0.5) & 1) == 0) { discard; }" : "if ((int(mycoG.a + 0.5) & 1) == 0) { discard; }");
    });
  }

  it("keeps an additive decal out of the DBuffer: it stays an emissive draw", async () => {
    const engine = nullEngine("glsl");
    disposers.push(() => engine.dispose());
    const m = pbr("e", new Scene(engine));
    asDecalMaterial(m, "additive");
    expect((await shaderText(m)).defines).not.toMatch(/#define MYCO_DECAL_DBUFFER\b/);
  });
});

describe("additive decals' fog (ADR 0785 §6.8)", () => {
  for (const language of ["glsl", "wgsl"] as const)
    for (const ubo of [false, true]) {
      it(`attenuates an additive decal by the fog and adds no fog colour (${language}${ubo ? ", uniform buffers" : ""})`, async () => {
        const engine = nullEngine(language);
        if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
        disposers.push(() => engine.dispose());
        const scene = new Scene(engine);
        scene.fogMode = Scene.FOGMODE_EXP2;
        setHeightFog(scene, { on: true, density: 0.1, base: 0, falloff: 1, color: [1, 1, 1] });
        const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
        disposers.push(() => decals.dispose());
        for (const blend of ["additive", "alpha"] as const) decals.createBatch(blend, { material: "", texture: "", blend }).setInstances(1, IDENTITY, new Float32Array([1, 1, 1, 1]), new Float32Array([1, 1, 0, 0]), new Float32Array([0.5, 0]));
        const box = (blend: string) => scene.meshes.find((m) => m.name === `decals:${blend}`)!;
        // The emissive box takes fog; a DBuffer box doesn't (its surface's own fog covers it).
        expect([box("additive").applyFog, box("alpha").applyFog]).toEqual([true, false]);
        const { fragment, defines } = await shaderText(box("additive").material!, box("additive"));
        expect(defines).toMatch(/#define MYCO_FOG_TRANSMITTANCE_ONLY\b/);
        expect(defines).toMatch(/#define FOG\b/);
        expect(defines).toMatch(/#define MYCO_HEIGHT_FOG\b/);
        // At the surface the decal lands on (the decal plugin's position), seen from the eye.
        const eye = language === "wgsl" ? "scene.vEyePosition.xyz" : "vEyePosition.xyz";
        const back = fragment.indexOf(`mycoFogTransmitOnly(finalColor.rgb, ${language === "wgsl" ? "uniforms.vFogColor" : "vFogColor"}, fog, mycoDecalPos\n, ${eye})`);
        expect(back).toBeGreaterThan(fragment.indexOf(language === "wgsl" ? "var fog: f32=CalcFogFactor();" : "float fog=CalcFogFactor();"));
        // Under the define the fog's light isn't added (the full fog is the other branch).
        const branch = fragment.slice(fragment.indexOf("#ifdef MYCO_FOG_TRANSMITTANCE_ONLY", fragment.indexOf("mycoFogTransmitOnly(") + 1));
        expect(branch.slice(0, branch.indexOf("#else\n#if defined(MYCO_HEIGHT_FOG)"))).not.toContain("mycoApplyHeightFog");
        expect(fragment).toContain(`mycoFogTransmitOnly(finalColor.rgb, ${language === "wgsl" ? "vec3f(0.0)" : "vec3(0.0)"}, 1.0, mycoDecalPos\n, ${eye})`);
      });
    }

  it("leaves the opaque materials' fog as it was", async () => {
    const engine = nullEngine("glsl");
    disposers.push(() => engine.dispose());
    const scene = new Scene(engine);
    scene.fogMode = Scene.FOGMODE_EXP2;
    setHeightFog(scene, { on: true, density: 0.1, base: 0, falloff: 1, color: [1, 1, 1] });
    const { defines } = await shaderText(pbr("wall", scene));
    expect(defines).toMatch(/#define MYCO_HEIGHT_FOG\b/);
    expect(defines).not.toMatch(/#define MYCO_FOG_TRANSMITTANCE_ONLY\b/);
  });
});

describe("the opaque materials' DBuffer read (ADR 0785 §6.5)", () => {
  for (const language of ["glsl", "wgsl"] as const) {
    it(`mixes the packed texel into albedo, normal, metallic, roughness and AO before lighting, once the decals feature loads (${language})`, async () => {
      const engine = nullEngine(language);
      disposers.push(() => engine.dispose());
      const scene = new Scene(engine);
      const before = pbr("before", scene);
      const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
      disposers.push(() => decals.dispose());
      const after = pbr("after", scene);
      for (const m of [before, after]) {
        const { fragment: f, defines } = await shaderText(m);
        expect(defines).toContain("#define MYCO_DBUFFER_READ");
        const at = (code: string) => {
          const i = f.indexOf(code);
          expect(i, code).toBeGreaterThan(-1);
          return i;
        };
        // One load at the pixel, held to the texture (the neutral texel is 1 × 1).
        if (language === "glsl") {
          at("uniform highp usampler2D mycoDecalDBuffer;");
          at("precision highp int;");
          at("texelFetch(mycoDecalDBuffer, min(ivec2(gl_FragCoord.xy), mycoDbSize - ivec2(1)), 0)");
        } else {
          at("var mycoDecalDBuffer: texture_2d<u32>;");
          at("textureLoad(mycoDecalDBuffer, min(vec2i(fragmentInputs.position.xy), mycoDbSize - vec2i(1)), 0)");
        }
        // Albedo right after Babylon's albedo block; the normal after the final normal; both before the lights.
        const albedo = at("surfaceAlbedo = surfaceAlbedo * mycoDbTint * mycoDbAlbedoW.w + mycoDbAlbedoW.rgb;");
        expect(albedo).toBeGreaterThan(f.search(/surfaceAlbedo\s*(?::\s*vec3f)?\s*=\s*albedoOpacityOut\.surfaceAlbedo/));
        const normal = at("normalW = normalize(normalW * mycoDbNormalW.w + mycoDbNormalW.xyz);");
        expect(normal).toBeLessThan(f.search(/albedoOpacityOut\s*(?::\s*albedoOpacityOutParams)?\s*;|albedoOpacityOutParams\s+albedoOpacityOut\s*;/));
        // Metallic and roughness after the maps, in the reflectivity block; AO just before the first code that reads it.
        const mr = at(`metallicRoughness = ${language === "wgsl" ? "vec2f" : "vec2"}(metallicRoughness.r * mycoDbMaskW.w + mycoDbMaskW.x, metallicRoughness.g * mycoDbMaskW.w + mycoDbMaskW.z);`);
        expect(mr).toBeLessThan(f.search(/microSurface\s*=\s*1\.0\s*-\s*metallicRoughness\.g/));
        const ao = at("aoOut.ambientOcclusionColor = aoOut.ambientOcclusionColor * mycoDbMaskW.w + ");
        const info = f.search(language === "wgsl" ? /var\s+NdotVUnclamped\s*:\s*f32\s*=/ : /float\s+NdotVUnclamped\s*=/);
        expect(ao).toBeLessThan(info);
        expect(f.slice(ao, info)).toMatch(/\n#endif\n$/); // the code ends with a newline: the restated match starts a line
        // Not in the geometry pass: it writes the surface the resolve patches.
        expect(f).toContain("#if defined(MYCO_DBUFFER_READ) && !defined(PREPASS)");
      }
    });
  }

  it("binds the 1 × 1 neutral texel (weights 1, tint white) on a camera without a DBuffer", async () => {
    const engine = nullEngine("glsl");
    disposers.push(() => engine.dispose());
    const scene = new Scene(engine);
    new TargetCamera("c", Vector3.Zero(), scene);
    const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    disposers.push(() => decals.dispose());
    const m = pbr("m", scene);
    const plugin = m.pluginManager!.getPlugin("MycoDecalSurface")!;
    const setTexture = vi.fn();
    plugin.bindForSubMesh({ setTexture } as never, scene, engine, null as never);
    const [name, texture] = setTexture.mock.calls[0]!;
    expect(name).toBe("mycoDecalDBuffer");
    expect(texture.getSize()).toEqual({ width: 1, height: 1 });
    expect(texture.format).toBe(Constants.TEXTUREFORMAT_RGBA_INTEGER);
    expect(texture.textureType).toBe(Constants.TEXTURETYPE_UNSIGNED_INTEGER);
    expect(texture.samplingMode).toBe(Constants.TEXTURE_NEAREST_SAMPLINGMODE); // an integer texture: no filtering
  });

  it("leaves transparent surfaces and the decal boxes without it, and every material without it before decals load", async () => {
    const engine = nullEngine("glsl");
    disposers.push(() => engine.dispose());
    const scene = new Scene(engine);
    const plain = pbr("plain", scene);
    expect(plain.pluginManager?.getPlugin("MycoDecalSurface") ?? null).toBeNull();
    const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    disposers.push(() => decals.dispose());
    const glass = pbr("glass", scene);
    glass.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    glass.alpha = 0.5;
    expect((await shaderText(glass)).defines).not.toMatch(/#define MYCO_DBUFFER_READ\b/);
    const box = pbr("box", scene);
    asDecalMaterial(box, "alpha");
    expect((await shaderText(box)).defines).not.toMatch(/#define MYCO_DBUFFER_READ\b/);
  });
});
