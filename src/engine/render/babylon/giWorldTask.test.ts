// ADR 0784 §4–§5, §8 (T31): GI's world lighting in the frame, driven through the renderer's calls
// (`distanceFieldFrame`, `giWorldFrame`) on a NullEngine dressed as WebGPU with a recording device. On a tier with GI,
// GI runs over the scene's field, the lightmaps go inactive and the lighting rig hands it its lights; an Environment
// that asks for its bake, or a tier without GI, keeps the bake and runs nothing.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, GameObject, Graphics } from "../../index";
import { Environment, Light } from "../components";
import { FIELD_FEATURE, type FieldDevice } from "../distanceField/merge";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { GpuEncoder } from "../gpuKernels/commands";
import { addDistanceFieldTask, distanceFieldFrame, sceneDistanceField } from "./distanceFieldTask";
import { addGiWorldTask, giWorldFrame, sceneGlobalIllumination } from "./giWorldTask";
import { BabylonLighting } from "./lighting";
import { lightmapsInactive } from "./lightmapPlugin";
import { probeVolumeSource } from "./probeVolumePlugin";

/** A device that makes inert objects: enough for the field and GI to be made. `scope`: what its error scopes report. */
function device(scope?: { error: string | null }): FieldDevice {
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
    ...(scope ? { pushErrorScope() {}, popErrorScope: async () => (scope.error === null ? null : { message: scope.error }) } : {}),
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
    Graphics.tracedReflections = true;
    Graphics.manyLights = true;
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

  it("turns itself off, with one warning, when a pipeline fails to compile: the bake is back and nothing is made again (render core proof, ticket 2)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const scope = { error: "FXC compile failed with error: E_FAIL." as string | null };
      Object.assign(engine, { _device: device(scope) });
      Graphics.quality = "High";
      frame();
      const gi = sceneGlobalIllumination(scene);
      expect(gi).not.toBeNull();
      expect(await gi!.compiled).toEqual(["FXC compile failed with error: E_FAIL."]);
      await Promise.resolve();
      for (let f = 0; f < 3; f++) frame();
      expect(sceneGlobalIllumination(scene)).toBeNull();
      expect(lightmapsInactive(scene)).toBe(false);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes("global illumination"))).toHaveLength(1);
      expect(String(warn.mock.calls.find((c) => String(c[0]).includes("global illumination"))![0])).toMatch(/^\[myco\] global illumination is off: FXC compile failed/);
      // A device that compiles them (a later setting, the same rules on another device) is not what refused: a change
      // of tier asks again.
      scope.error = null;
      Graphics.quality = "Medium";
      frame();
      expect(sceneGlobalIllumination(scene)).not.toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  // Fault K106: with GI settled in a still scene, a setting switched off and on left the far wall and the blocks black.
  it("fills every brick's surfaces again when a setting remakes GI over a still scene's field, and doesn't remake it for many lights", async () => {
    Graphics.quality = "High";
    // The workgroups each compute pass dispatched this frame, by pipeline label: `gi.voxelSurface` runs one a brick.
    const dispatched = new Map<string, number>();
    let label = "";
    const pass = {
      setPipeline: (p: { label: string }) => void (label = p.label),
      setBindGroup() {},
      dispatchWorkgroups: (x: number, y = 1, z = 1) => void dispatched.set(label, (dispatched.get(label) ?? 0) + x * y * z),
      dispatchWorkgroupsIndirect() {},
      end() {},
    };
    const uploads = { beginComputePass: () => pass, clearBuffer() {}, copyBufferToBuffer() {}, copyBufferToTexture() {}, copyTextureToTexture() {}, finish: () => ({}) } as unknown as GpuEncoder;
    Object.assign(engine, { _uploadEncoder: uploads });
    const camera = new TargetCamera("view", new Vector3(0, 2, -10), scene);
    const graph = new FrameGraph(scene);
    addDistanceFieldTask(graph, scene, camera);
    addGiWorldTask(graph, scene, camera);
    await graph.buildAsync();
    /** Frames of the renderer's calls and its graph: the bricks whose surfaces GI filled in them. */
    const run = (frames: number): number => {
      dispatched.clear();
      for (let f = 0; f < frames; f++) {
        engine.beginFrame();
        frame();
        graph.execute();
        engine.endFrame();
      }
      return dispatched.get("gi.voxelSurface") ?? 0;
    };
    const everyBrick = 4 * (192 / 8) ** 3;
    expect(run(4)).toBe(everyBrick);
    expect(run(4)).toBe(0); // settled: nothing moves, nothing merges
    const field = sceneDistanceField(scene);

    for (const on of [false, true]) {
      const before = sceneGlobalIllumination(scene);
      Graphics.tracedReflections = on;
      expect(run(4)).toBe(everyBrick);
      expect(sceneGlobalIllumination(scene)).not.toBe(before);
      expect(sceneDistanceField(scene)).toBe(field);
      expect(run(4)).toBe(0);
    }

    const kept = sceneGlobalIllumination(scene);
    for (const on of [false, true]) {
      Graphics.manyLights = on;
      expect(run(2)).toBe(0);
      expect(sceneGlobalIllumination(scene)).toBe(kept);
    }
    graph.dispose();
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
