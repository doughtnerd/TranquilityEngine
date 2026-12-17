// ADR 0784 §4–§5, §8 (T31): GI's world lighting in the frame, driven through the renderer's calls
// (`distanceFieldFrame`, `giWorldFrame`) on a NullEngine dressed as WebGPU with a recording device. On a tier with GI,
// GI runs over the scene's field, the lightmaps go inactive and the lighting rig hands it its lights; an Environment
// that asks for its bake, or a tier without GI, keeps the bake and runs nothing.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine, GameObject, Graphics } from "../../index";
import { Environment, Light } from "../components";
import { FIELD_FEATURE, type FieldDevice } from "../distanceField/merge";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import { distanceFieldFrame, sceneDistanceField } from "./distanceFieldTask";
import { giWorldFrame, sceneGlobalIllumination } from "./giWorldTask";
import { BabylonLighting } from "./lighting";
import { lightmapsInactive } from "./lightmapPlugin";
import { probeVolumeSource } from "./probeVolumePlugin";

/** A device that makes inert objects: enough for the field and GI to be made. */
function device(): FieldDevice {
  const made = <T>(d: T) => ({ ...d, destroy() {}, createView: (v: unknown) => ({ view: v }) });
  return {
    features: new Set([FIELD_FEATURE]),
    createBuffer: (d) => made(d) as unknown as GpuBuffer,
    createTexture: (d) => made(d),
    createSampler: (d) => d,
    createShaderModule: (d) => ({ code: d.code, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d) => d,
    createPipelineLayout: (d) => d,
    createComputePipeline: (d) => ({ ...d, getBindGroupLayout: (g: number) => g }),
    createBindGroup: (d) => d,
    createCommandEncoder: () => {
      throw new Error("recorded into the caller's encoder");
    },
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
  } as FieldDevice;
}

describe("GI's world task (ADR 0784 §4–§5, §8, T31)", () => {
  let game: Engine;
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(async () => {
    game = await Engine.create({ headless: true });
    engine = new NullEngine();
    Object.assign(engine, { _device: device(), _uploadEncoder: {} });
    Object.defineProperty(engine, "isWebGPU", { value: true });
    scene = new Scene(engine);
  });
  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality;
    scene.dispose();
    engine.dispose();
    game.dispose();
  });

  const frame = () => {
    distanceFieldFrame(scene, game.world, "none", false);
    giWorldFrame(scene, game.world, false);
  };

  it("runs over the scene's field on a tier with GI: lightmaps inactive, the lights handed to it", async () => {
    Graphics.quality = "High";
    const lighting = new BabylonLighting(scene, { studio: null });
    const lamp = GameObject.create("lamp");
    lamp.transform!.position.set(0, 3, 0);
    lamp.addBehavior(Light, { type: "point", intensity: 2, range: 10 });
    frame();
    const gi = sceneGlobalIllumination(scene);
    expect(gi).not.toBeNull();
    expect(sceneDistanceField(scene)).not.toBeNull();
    expect(lightmapsInactive(scene)).toBe(true);
    expect(await gi!.compiled).toEqual([]);
    // NullEngine makes no GPU textures: no probe volumes to publish, so the baked ones stay.
    expect(probeVolumeSource(scene)).toBeNull();
    const camera = new TargetCamera("view", new Vector3(0, 2, -10), scene);
    lighting.sync(game.world, camera, 1000);
    lighting.dispose();
  });

  it("keeps the bake when the Environment asks for it, and when the tier has no GI", () => {
    Graphics.quality = "High";
    const env = GameObject.create("env").addComponent(Environment);
    env.indirectLighting = "baked";
    frame();
    expect(sceneGlobalIllumination(scene)).toBeNull();
    expect(lightmapsInactive(scene)).toBe(false);
    env.indirectLighting = "auto";
    frame();
    expect(sceneGlobalIllumination(scene)).not.toBeNull();
    expect(lightmapsInactive(scene)).toBe(true);
    Graphics.quality = "Low";
    frame();
    expect(sceneGlobalIllumination(scene)).toBeNull();
    expect(lightmapsInactive(scene)).toBe(false);
  });
});
