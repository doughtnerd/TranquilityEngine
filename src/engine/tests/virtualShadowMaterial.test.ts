// ADR 0782 §5 (wave 2, T14/T15): the sun's virtual shadow maps in lit materials, without a GPU: the WGSL a PBR material
// compiles (the mask for opaque draws, the lookup for every draw, at each light's `lightShadow`), with uniform buffers
// on and off; GLSL (WebGL2 keeps cascades) compiles none of it; and what a draw binds.
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Effect } from "@babylonjs/core/Materials/effect.js";
import type { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../render/babylon/contactShadowMaterial";
import { setVirtualShadowMaterials, type VsmMaterialState, type VsmStorage } from "../render/babylon/virtualShadowMaterial";
import { nullEngine, shaderText } from "./pbrShaderSource";

const storage = (label: string): VsmStorage => ({ getBuffer: () => ({ label }) as never });
const texture = (label: string) => ({ label, getInternalTexture: () => null }) as unknown as ThinTexture;

type Mask = { texture: ThinTexture; local: ThinTexture; width: number; height: number };

function vsmState(sun: unknown, mask: Mask | null, localSlot: (light: unknown) => number = () => -1, forwardLight: (light: unknown) => number = () => -1): VsmMaterialState {
  return {
    sun,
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
    coarseLevel: 13,
    normalBias: 0.5,
    lightBias: 0.02,
    mask: () => mask,
    footprint: (_camera, out) => void ((out[0] = 0.0012), (out[1] = 0)),
    localSlot: (_camera, light) => localSlot(light),
    lights: storage("lights"),
    localBias: 1.25,
    forwardLight,
  };
}

afterEach(() => vi.restoreAllMocks());

/** Make the engine say whether it has uniform buffers (ADR 0782's shader tests run both ways). */
function uniformBuffers(engine: NullEngine, on: boolean): void {
  Object.defineProperty(engine, "supportsUniformBuffers", { get: () => on });
}

async function lit(language: "wgsl" | "glsl", ubo: boolean) {
  const engine = nullEngine(language);
  uniformBuffers(engine, ubo);
  const scene = new Scene(engine);
  const sun = new DirectionalLight("sun", new Vector3(0, -1, 0), scene);
  new PointLight("lamp", Vector3.Zero(), scene);
  new TargetCamera("camera", new Vector3(0, 2, -5), scene);
  const box = CreateBox("box", { size: 1 }, scene);
  box.receiveShadows = true;
  return { engine, scene, sun, box, dispose: () => (scene.dispose(), engine.dispose()) };
}

describe("virtual shadow maps in lit materials (ADR 0782 §5)", () => {
  for (const ubo of [true, false]) {
    it(`WGSL, uniform buffers ${ubo ? "on" : "off"}: multiplies the sun's shadow by the mask (opaque) or the lookup, only while the scene has a VSM sun`, async () => {
      const { scene, sun, box, dispose } = await lit("wgsl", ubo);
      try {
        const off = await shaderText(new PBRMaterial("off", scene), box);
        expect(off.defines).not.toContain("MYCO_VSM");

        setVirtualShadowMaterials(scene, vsmState(sun, null));
        const on = await shaderText(new PBRMaterial("on", scene), box);
        expect(on.defines).toContain("#define MYCO_VSM\n");
        expect(on.defines).toContain("#define MYCO_VSM_DIRECT");
        const f = on.fragment;
        const lights = [...f.matchAll(/aggShadow\s*\+=\s*shadow\s*;/g)].length;
        expect(lights).toBeGreaterThan(1);
        for (let i = 0; i < lights; i++) {
          // Light i's VSM factor goes in before Babylon adds its shadow to the totals.
          const at = f.indexOf(`if (abs(f32(${i}) - uniforms.mycoVsm.x) < 0.5) { shadow *= mycoVsmFactor; }`);
          expect(at, `light ${i}`).toBeGreaterThan(0);
          expect(f.slice(at).search(/aggShadow\s*\+=\s*shadow/)).toBeLessThan(1800);
        }
        // The factor is made once, before the lights: the mask's red, or the lookup at the fragment.
        expect(f.indexOf("var mycoVsmFactor = 1.0;")).toBeLessThan(f.indexOf("shadow *= mycoVsmFactor"));
        // Wave 4 (T23): each light's local slot, read from the local mask (four bits a slot) with the sun's.
        expect(f).toContain("mycoVsmLocal = textureLoad(mycoVsmLocalMask, mycoVsmTexel, 0).rg;");
        expect(f).toContain("fn vsmLocalUnpack(");
        for (let i = 0; i < Math.min(lights, 8); i++) {
          const at = f.indexOf(`let mycoVsmSlot = select(uniforms.mycoVsmSlots1[${i} % 4], uniforms.mycoVsmSlots0[${i} % 4], ${i} < 4);`);
          expect(at, `light ${i}'s slot`).toBeGreaterThan(0);
          expect(f.slice(at).search(/aggShadow\s*\+=\s*shadow/)).toBeLessThan(1800);
        }
        expect(f).toContain("shadow *= vsmLocalUnpack(select(mycoVsmLocal.y, mycoVsmLocal.x, mycoVsmS < 8u), mycoVsmS);");
        // After wave 4: where the mask doesn't fit, each of the first eight lights' forward row, looked up in its maps.
        expect(f).toContain("fn mycoVsmLocalLight(record: u32,");
        expect(f).toContain("let mycoVsmFootprint = distance(scene.vEyePosition.xyz, fragmentInputs.vPositionW) * uniforms.mycoVsmView.x + uniforms.mycoVsmView.y;");
        for (let i = 0; i < Math.min(lights, 8); i++) {
          expect(f, `light ${i}'s mask only where it fits`).toContain(`if (${i} < 8 && uniforms.mycoVsm.y > 0.5) {`);
          const at = f.indexOf(`if (${i} < 8 && uniforms.mycoVsm.y < 0.5) {\n  let mycoVsmRecord = select(uniforms.mycoVsmSlots1[${i} % 4], uniforms.mycoVsmSlots0[${i} % 4], ${i} < 4);`);
          expect(at, `light ${i}'s lookup`).toBeGreaterThan(0);
          expect(f.slice(at).search(/aggShadow\s*\+=\s*shadow/)).toBeLessThan(1600);
        }
        expect(f).toContain("shadow *= mycoVsmLocalLight(u32(mycoVsmRecord), fragmentInputs.vPositionW, geometricNormalW, mycoVsmFootprint, uniforms.mycoVsm.z, uniforms.mycoVsmView.w, uniforms.mycoVsmPools.zw);");
        expect(f).toContain("let mycoVsmTexel = vec2i(clamp(fragmentInputs.position.xy");
        expect(f).toContain("mycoVsmFactor = textureLoad(mycoVsmMask, mycoVsmTexel, 0).r;");
        expect(f).toContain("mycoVsmSun(fragmentInputs.vPositionW, geometricNormalW, distance(scene.vEyePosition.xyz, fragmentInputs.vPositionW), uniforms.mycoVsmView, uniforms.mycoVsmPools)");
        // The lookup's resources, declared for Babylon's processor to bind (a storage buffer per line, pools without a sampler).
        for (const line of [
          "var<storage, read> mycoVsmPageTable : array<vec2u>;",
          "var<storage, read> mycoVsmMaps : array<vec4f>;",
          "var<storage, read> mycoVsmLists : array<u32>;",
          "var<storage, read> mycoVsmItems : array<vec2u>;",
          "var<storage, read> mycoVsmLights : array<vec4f>;",
          "var mycoVsmStaticPool: texture_depth_2d;",
          "var mycoVsmCompositePool: texture_depth_2d;",
          "var mycoVsmMask: texture_2d<f32>;",
          "var mycoVsmLocalMask: texture_2d<u32>;",
        ]) {
          expect(f).toContain(line);
          expect(line).toMatch(/var<\s*(uniform|storage)\s*(,\s*(read|read_write)\s*)?>\s+(\S+)\s*:\s*(\S+)\s*;|var \w+: texture_/);
        }
        expect(f).not.toContain("mycoVsmMaskSampler");
        for (const u of ["mycoVsm", "mycoVsmView", "mycoVsmPools", "mycoVsmSlots0", "mycoVsmSlots1"]) expect(f).toMatch(new RegExp(`\\b${u}\\s*:\\s*vec4`));

        // A blended draw reads the lookup alone: no mask (it is the opaque surface behind it).
        const blended = new PBRMaterial("blended", scene);
        blended.alpha = 0.8;
        blended.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
        const b = await shaderText(blended, box);
        expect(b.defines).not.toContain("#define MYCO_VSM\n");
        expect(b.defines).toContain("#define MYCO_VSM_DIRECT");
        // Its local lights through the lookup too (after wave 4), not lit unshadowed.
        expect(b.fragment).toContain("shadow *= mycoVsmLocalLight(u32(mycoVsmRecord)");
        // A mesh that receives no shadows gets neither.
        const shy = CreateBox("shy", { size: 1 }, scene);
        shy.receiveShadows = false;
        expect((await shaderText(new PBRMaterial("shy", scene), shy)).defines).not.toContain("MYCO_VSM");

        setVirtualShadowMaterials(scene, null);
        expect((await shaderText(new PBRMaterial("after", scene), box)).defines).not.toContain("MYCO_VSM");
      } finally {
        setVirtualShadowMaterials(scene, null);
        dispose();
      }
    });

    it(`GLSL, uniform buffers ${ubo ? "on" : "off"}: compiles none of it (WebGL2 keeps cascades)`, async () => {
      const { scene, sun, box, dispose } = await lit("glsl", ubo);
      try {
        setVirtualShadowMaterials(scene, vsmState(sun, null));
        const on = await shaderText(new PBRMaterial("on", scene), box);
        expect(on.defines).not.toContain("MYCO_VSM");
        expect(on.fragment).not.toMatch(/mycoVsm|MYCO_VSM/);
      } finally {
        setVirtualShadowMaterials(scene, null);
        dispose();
      }
    });
  }

  it("binds per draw: the sun's light index, the mask when it fits the target, else the lookup's buffers and pools", async () => {
    // Uniform buffers off: Babylon hands each uniform and texture to the draw's effect, where they are seen.
    const { engine, scene, sun, box, dispose } = await lit("wgsl", false);
    const bound: string[] = [];
    (engine as unknown as { setStorageBuffer(name: string, b: VsmStorage): void }).setStorageBuffer = (name, b) => void bound.push(`${name} ${(b.getBuffer() as unknown as { label: string }).label}`);
    const floats: Record<string, number[]> = {};
    vi.spyOn(Effect.prototype, "setFloat4").mockImplementation(function (this: Effect, name: string, x: number, y: number, z: number, w: number) {
      floats[name] = [x, y, z, w];
      return this;
    });
    const textures: Record<string, unknown> = {};
    vi.spyOn(Effect.prototype, "setTexture").mockImplementation(function (this: Effect, name: string, t: unknown) {
      textures[name] = t;
    });
    try {
      const mask = { texture: texture("mask"), local: texture("local mask"), width: engine.getRenderWidth(), height: engine.getRenderHeight() };
      let state = vsmState(sun, mask);
      setVirtualShadowMaterials(scene, state);
      const material = new PBRMaterial("m", scene);
      box.material = material;
      await shaderText(material, box);
      box.material = material;
      const camera = scene.activeCamera!;
      scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
      const draw = () => material.bindForSubMesh(Matrix.Identity(), box, box.subMeshes[0]!);
      draw();
      expect(floats.mycoVsm).toEqual([box.lightSources.indexOf(sun), 1, 1.25, 0]);
      expect(floats.mycoVsmView).toEqual([0.0012, 0, 0.5, 0.5]);
      expect(floats.mycoVsmPools).toEqual([0.02, 14, 32, 16]);
      expect(textures.mycoVsmMask).toBe(mask.texture);
      expect(textures.mycoVsmLocalMask).toBe(mask.local);
      expect([...floats.mycoVsmSlots0!, ...floats.mycoVsmSlots1!]).toEqual([-1, -1, -1, -1, -1, -1, -1, -1]);
      expect([textures.mycoVsmStaticPool, textures.mycoVsmCompositePool]).toEqual([state.staticPool, state.compositePool]);
      expect(bound).toEqual(["mycoVsmPageTable page table", "mycoVsmMaps maps", "mycoVsmLists lists", "mycoVsmItems items", "mycoVsmLights lights"]);

      // A target of another size (a probe): the lookup, and a white placeholder in the mask's place. Its footprint is the
      // target's own (the scene's projection this draw over the target's height), not the camera's.
      state = vsmState(sun, { ...mask, width: mask.width + 1 });
      setVirtualShadowMaterials(scene, state);
      draw();
      expect(floats.mycoVsm![1]).toBe(0);
      const p = scene.getProjectionMatrix().m;
      expect(floats.mycoVsmView![0]).toBeCloseTo(2 / (Math.abs(p[5]!) * engine.getRenderHeight()), 9);
      expect(floats.mycoVsmView![1]).toBe(0);
      expect((textures.mycoVsmMask as { name: string }).name).toBe("myco.vsmMaskNone");
      expect((textures.mycoVsmLocalMask as { name: string }).name).toBe("myco.vsmLocalMaskNone");
      // A mesh the sun doesn't light: no index, so no light's shadow is touched.
      setVirtualShadowMaterials(scene, vsmState({}, mask));
      draw();
      expect(floats.mycoVsm![0]).toBe(-1);

      // Wave 4 (T23): a local light's slot in the camera at its light index. With no sun, only local lights.
      const lamp = scene.getLightByName("lamp");
      const lampAt = box.lightSources.indexOf(lamp!);
      const slotOf = (l: unknown) => (l === lamp ? 11 : -1);
      const rowOf = (l: unknown) => (l === lamp ? 70 : -1);
      setVirtualShadowMaterials(scene, vsmState(null, mask, slotOf, rowOf));
      draw();
      const want = [-1, -1, -1, -1, -1, -1, -1, -1];
      want[lampAt] = 11;
      expect(floats.mycoVsm![0]).toBe(-1);
      expect([...floats.mycoVsmSlots0!, ...floats.mycoVsmSlots1!]).toEqual(want);
      // After wave 4: into a target of another size, the light's forward row for the lookup (the maps any camera reads).
      setVirtualShadowMaterials(scene, vsmState(null, { ...mask, width: mask.width + 1 }, slotOf, rowOf));
      draw();
      want[lampAt] = 70;
      expect([...floats.mycoVsmSlots0!, ...floats.mycoVsmSlots1!]).toEqual(want);
      expect(floats.mycoVsm!.slice(1, 3)).toEqual([0, 1.25]);
      // A light with no maps this frame: no row, so the draw lights it unshadowed.
      setVirtualShadowMaterials(scene, vsmState(null, { ...mask, width: mask.width + 1 }, slotOf));
      draw();
      expect([...floats.mycoVsmSlots0!, ...floats.mycoVsmSlots1!]).toEqual([-1, -1, -1, -1, -1, -1, -1, -1]);

      // A blended draw into the camera's own target: no mask, the lookup with the forward rows, the camera's footprint.
      const blended = new PBRMaterial("blended", scene);
      blended.alpha = 0.5;
      blended.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
      box.material = blended;
      setVirtualShadowMaterials(scene, vsmState(sun, mask, slotOf, rowOf));
      await shaderText(blended, box);
      box.material = blended;
      blended.bindForSubMesh(Matrix.Identity(), box, box.subMeshes[0]!);
      expect(floats.mycoVsm).toEqual([box.lightSources.indexOf(sun), 0, 1.25, 0]);
      expect(floats.mycoVsmView!.slice(0, 2)).toEqual([0.0012, 0]);
      expect([...floats.mycoVsmSlots0!, ...floats.mycoVsmSlots1!]).toEqual(want);
    } finally {
      setVirtualShadowMaterials(scene, null);
      dispose();
    }
  });
});
