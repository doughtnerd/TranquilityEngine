// ADR 0785 §5.3: a `thick` diffusion profile's transmission takes its thickness from the lights' shadow maps
// (`MYCO_SSS_THICK`), per light at the `lightShadow` point, for a sun's cascades, a spot light's map, a point light's
// cube and (WebGPU) the virtual maps; on WebGL2 a PCF map keeps the thickness map's, a PCSS map's metric copy is read;
// thin profiles keep the thickness map's. Reads the shader text Babylon compiles (ADR 0225), and what a draw binds.
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { Effect } from "@babylonjs/core/Materials/effect.js";
import type { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import "../render/babylon/contactShadowMaterial";
import { setVirtualShadowMaterials, type VsmMaterialState, type VsmStorage } from "../render/babylon/virtualShadowMaterial";
import { DEFAULT_SKIN_PARAMS, setSkin } from "../render/babylon/skinMaterial";
import { diffusionProfileOf } from "../render/subsurface";
import { builtinDiffusionProfile, FOLIAGE_DIFFUSION_PROFILE, WAX_DIFFUSION_PROFILE } from "../scene/diffusionProfile";
import { nullEngine, shaderText, type ShaderText } from "./pbrShaderSource";

const wax = diffusionProfileOf(builtinDiffusionProfile(WAX_DIFFUSION_PROFILE)!); // thick
const foliage = diffusionProfileOf(builtinDiffusionProfile(FOLIAGE_DIFFUSION_PROFILE)!); // thin

/**
 * A skin box with `profile`, lit by a sun (light 0), a spot (1) and a point light (2), each with a shadow map. The text's
 * `#if` blocks are unevaluated, so every light's statement holds every kind of map's branch (cascades among them: a
 * NullEngine can't make a cascaded generator); the defines say which one compiles (a NullEngine has no depth textures either, so its 2D maps fall back from PCF to
 * Poisson, which the statement leaves to the thickness map; the engine's are PCF or PCSS, `shadowPasses.ts`).
 */
async function lit(language: "wgsl" | "glsl", profile = wax, options: { ubo?: boolean; vsm?: boolean } = {}): Promise<ShaderText> {
  const engine = nullEngine(language);
  // WebGPU always has uniform buffers (the statement reads `light{X}.…`, as Babylon's own light loop does there).
  const ubo = language === "wgsl" || options.ubo !== false;
  Object.defineProperty(engine, "supportsUniformBuffers", { get: () => ubo });
  const scene = new Scene(engine);
  if (options.vsm) setVirtualShadowMaterials(scene, vsmState(null));
  try {
    const box = CreateBox("box", { size: 1 }, scene);
    box.receiveShadows = true;
    const sun = new DirectionalLight("sun", new Vector3(0, -1, 0.3), scene);
    const generators = [new ShadowGenerator(256, sun)];
    const spot = new SpotLight("spot", new Vector3(0, 3, 0), new Vector3(0, -1, 0), 1, 2, scene);
    generators.push(new ShadowGenerator(256, spot));
    for (const g of generators) g.usePercentageCloserFiltering = true;
    const point = new PointLight("point", new Vector3(2, 1, 0), scene);
    generators.push(new ShadowGenerator(256, point));
    generators[2]!.usePoissonSampling = true;
    for (const g of generators) g.addShadowCaster(box);
    const m = new PBRMaterial("skin", scene);
    setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0.6, profile });
    return await shaderText(m, box);
  } finally {
    scene.dispose();
    engine.dispose();
  }
}

const storage = (label: string): VsmStorage => ({ getBuffer: () => ({ label }) as never });
const texture = (label: string) => ({ label, getInternalTexture: () => null }) as unknown as ThinTexture;

/** The virtual maps' state a scene with only local virtual-map lights binds (no sun, no mask); `rowOf` a light's forward record. */
function vsmState(mask: { width: number; height: number } | null, rowOf: (light: unknown) => number = () => -1): VsmMaterialState {
  return {
    sun: null,
    pageTable: storage("page table"),
    maps: storage("maps"),
    lists: storage("lists"),
    items: storage("items"),
    staticPool: texture("static pool"),
    compositePool: texture("composite pool"),
    levels: 14,
    staticColumns: 32,
    compositeColumns: 16,
    sunBias: 0.5,
    normalBias: 0.5,
    lightBias: 0.02,
    coarseLevel: 10,
    mask: () => (mask ? { texture: texture("mask"), local: texture("local mask"), ...mask } : null),
    footprint: (_camera, out) => void ((out[0] = 0.0012), (out[1] = 0)),
    localSlot: () => 3,
    lights: storage("lights"),
    localBias: 1.25,
    forwardLight: rowOf,
  };
}

afterEach(() => vi.restoreAllMocks());

const defined = (t: ShaderText, name: string): boolean => new RegExp(`^#define ${name}\\b`, "m").test(t.defines);

describe("skin's thick transmission from shadow maps (ADR 0785 §5.3)", () => {
  it("wgsl: each light reads its own map, between its shadow and Babylon's shadowed transmission", async () => {
    const t = await lit("wgsl");
    expect(defined(t, "MYCO_SSS_THICK")).toBe(true);
    expect(defined(t, "SS_TRANSLUCENCY")).toBe(true);
    for (const kind of ["SHADOW0", "SHADOW1", "SHADOW2", "SHADOWCUBE2"]) expect(defined(t, kind)).toBe(true);
    const f = t.fragment;
    expect(f).toMatch(/fn mycoThickPerspective\(/);
    // One statement per light, once its `shadow` is computed, before Babylon adds it to the totals and multiplies the
    // thin transmission by it.
    const choose = "let mycoThickness = mycoThickChoose(mycoThickMap, uniforms.vThicknessParam.x);";
    const at = [...f.matchAll(new RegExp(choose.replace(/[.()]/g, "\\$&"), "g"))].map((m) => m.index!);
    expect(at.length).toBe(4); // Babylon's loop text runs to the material's `maxSimultaneousLights`, 4
    at.forEach((mine, x) => {
      const computed = f.lastIndexOf(`light${x}.shadowsInfo.x`, mine);
      const totals = f.indexOf("aggShadow+=shadow;", mine);
      const babylons = f.indexOf("diffuseTransmissionBase+=info.diffuseTransmission*shadow;", mine);
      expect(computed).toBeGreaterThan(at[x - 1] ?? -1);
      expect(totals).toBeGreaterThan(mine);
      expect(babylons).toBeGreaterThan(totals);
      expect(babylons).toBeLessThan(at[x + 1] ?? f.length);
    });
    // A sun's cascade (the one Babylon chose) or plain map, the spot's perspective map, the point light's distance metric.
    expect(f).toContain("textureLoad(shadowTexture0, vec2i(min(mycoThickUv * mycoThickSize, mycoThickSize - 1.0)), index0, 0)");
    expect(f).toContain("mycoThickOrtho(mycoThickClip.z / mycoThickClip.w, mycoThickDepth, 1.0 / mycoThickGrad)");
    expect(f).toContain("mycoThickPerspective(uniforms.lightMatrix1 * vec4f(light1.vLightData.xyz, 1.0), mycoThickClip, mycoThickDepth, distance(fragmentInputs.vPositionW, light1.vLightData.xyz))");
    expect(f).toContain("mycoThickDistance(mycoThickAway, mycoThickValue, light2.depthValues)");
  });

  it("wgsl: a thin profile keeps the thickness map's", async () => {
    const t = await lit("wgsl", foliage);
    expect(defined(t, "SS_TRANSLUCENCY")).toBe(true);
    expect(defined(t, "MYCO_SSS_THICK")).toBe(false);
  });

  it("wgsl: the sun's virtual maps whether the draw reads the mask or the lookup, and a local light's from its forward record", async () => {
    const f = (await lit("wgsl", wax, { vsm: true })).fragment;
    expect(f).toContain("fn mycoVsmLocalDepths(record: u32,");
    expect(f).toContain("if (abs(f32(0) - uniforms.mycoVsm.x) < 0.5) {\nlet mycoThickVsm = mycoVsmSunDepths(");
    expect(f).not.toContain("uniforms.mycoVsm.y < 0.5 && abs(f32(0) - uniforms.mycoVsm.x)");
    expect(f).toContain("let mycoThickRecord = select(uniforms.mycoThickRecords1[1 % 4], uniforms.mycoThickRecords0[1 % 4], 1 < 4);");
    expect(f).toContain(
      "mycoThickMap = mycoThickPerspective(vec4f(0.0, 0.0, mycoThickLocal.x, mycoThickLocal.y), vec4f(0.0, 0.0, mycoThickLocal.z, 1.0), mycoThickLocal.w, distance(fragmentInputs.vPositionW, light1.vLightData.xyz));",
    );
    // After Babylon's maps: a light on the virtual path has none, and its virtual map is the one that holds it.
    expect(f.indexOf("mycoThickLocal = mycoVsmLocalDepths", f.indexOf("mycoThickDistance(mycoThickAway, mycoThickValue, light1"))).toBeGreaterThan(0);
  });

  it("binds each light's forward record for thick transmission, also when the draw reads the mask (whose slots the virtual shadows bind)", async () => {
    const engine = nullEngine("wgsl");
    Object.defineProperty(engine, "supportsUniformBuffers", { get: () => false }); // each uniform reaches the effect
    const scene = new Scene(engine);
    const floats: Record<string, number[]> = {};
    vi.spyOn(Effect.prototype, "setFloat4").mockImplementation(function (this: Effect, name: string, x: number, y: number, z: number, w: number) {
      floats[name] = [x, y, z, w];
      return this;
    });
    try {
      new TargetCamera("camera", new Vector3(0, 2, -5), scene);
      const sun = new DirectionalLight("sun", new Vector3(0, -1, 0.3), scene);
      const lamp = new PointLight("lamp", new Vector3(2, 1, 0), scene);
      const box = CreateBox("box", { size: 1 }, scene);
      box.receiveShadows = true;
      const state = vsmState({ width: engine.getRenderWidth(), height: engine.getRenderHeight() }, (l) => (l === lamp ? 42 : l === sun ? 7 : -1));
      setVirtualShadowMaterials(scene, { ...state, sun });
      const m = new PBRMaterial("skin", scene);
      setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0.6, profile: wax });
      box.material = m;
      await shaderText(m, box);
      box.material = m;
      const camera = scene.activeCamera!;
      scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
      m.bindForSubMesh(Matrix.Identity(), box, box.subMeshes[0]!);
      const want = [-1, -1, -1, -1, -1, -1, -1, -1];
      want[box.lightSources.indexOf(lamp)] = 42; // the sun has its own lookup: no record
      expect([...floats.mycoThickRecords0!, ...floats.mycoThickRecords1!]).toEqual(want);
      expect(floats.mycoVsm![1]).toBe(1); // the mask
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });

  for (const ubo of [true, false]) {
    it(`glsl, uniform buffers ${ubo ? "on" : "off"}: a PCSS map's metric copy gives the thickness`, async () => {
      const t = await lit("glsl", wax, { ubo });
      expect(defined(t, "MYCO_SSS_THICK")).toBe(true);
      // A NullEngine has no depth textures (its maps fall back to Poisson): the text's unevaluated `#if`s hold every branch.
      const f = t.fragment;
      const l = (name: string, x: number) => (ubo ? `light${x}.${name}` : `${name}${x}`);
      expect(f).toMatch(/float mycoThickPerspective\(/);
      expect(f).toContain("float mycoThickDepth = texelFetch(depthTexture1, ivec2(min(mycoThickUv * mycoThickSize, mycoThickSize - 1.0)), 0).r;");
      expect(f).toContain(`float mycoThickFrom = (mycoThickSign * (lightMatrix1 * vec4(${l("vLightData", 1)}.xyz, 1.0)).z + ${l("depthValues", 1)}.x) / ${l("depthValues", 1)}.y;`);
      expect(f).toContain(`mycoThickMap = mycoThickPerspective(vec4(0.0, 0.0, mycoThickFrom, 1.0), vec4(0.0, 0.0, vDepthMetric1, 1.0), mycoThickDepth, distance(vPositionW, ${l("vLightData", 1)}.xyz));`);
      expect(f).toContain(`mycoThickMap = mycoThickOrtho(vDepthMetric0, mycoThickDepth, ${l("depthValues", 0)}.y / mycoThickGrad);`);
      expect(f).toContain(`mycoThickMap = mycoThickDistance(mycoThickAway, mycoThickValue, ${l("depthValues", 2)});`);
      expect(f).toContain("float mycoThickness = mycoThickChoose(mycoThickMap, vThicknessParam.x);");
      // A cascade with PCSS reads the array's layer Babylon chose.
      expect(f).toContain("texelFetch(depthTexture0, ivec3(ivec2(min(mycoThickUv * mycoThickSize, mycoThickSize - 1.0)), index0), 0).r");
      // No WGSL, no stranded `;`, nothing of the virtual maps (WebGL2 has none).
      expect(f).not.toContain("uniforms.");
      expect(f).not.toContain("mycoVsm");
      expect(f).not.toMatch(/^\s*;\s*$/m);
    });
  }

  it("glsl: a PCF map can't be read (its only sampler compares), so those lights keep the thickness map's", async () => {
    const t = await lit("glsl");
    expect(defined(t, "MYCO_SSS_THICK")).toBe(true);
    // The PCF branches are not in the statement: only PCSS's metric copy and the cube are.
    const f = t.fragment;
    expect(f).not.toMatch(/#if defined\(SHADOWPCF\d\) \|\| defined\(SHADOWPCSS\d\)\n\{\nvec4 mycoThickClip/);
    expect(f).toContain("#elif defined(SHADOWPCSS1)\n{\nvec4 mycoThickClip = vPositionFromLight1;");
  });
});
