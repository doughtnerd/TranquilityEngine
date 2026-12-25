// Task C2: the render core's depth group from the Babylon side: the group call's leave and done by layer
// (`DepthGroupCall`, through the flush rule), and the one frame-graph task before the first shadow task.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Graphics } from "../../index";
import { GROUP_DEPTH, STATUS_DEVICE, STATUS_NOT_READY, STATUS_OK, STATUS_PARTIAL } from "../core/abi";
import { CoreHost } from "../core/CoreHost";
import type { CoreCascades } from "./coreCascades";
import { addDepthGroupTask, DepthGroupCall } from "./coreDepthGroup";
import { coreCascadeSeamsOf, coreFeedsOf, offerCascadeFeed } from "./coreFeeds";
import { MeshBatches } from "./meshBatches";
import { addShadowTask, type ShadowRequest } from "./shadowPasses";

describe("the depth group's call (task C2)", () => {
  /** A host whose core answers `status` and `done`, and an engine that counts its flushes before the call. */
  const rig = (status: number, done: number[]) => {
    const order: string[] = [];
    const engine = { flushFramebuffer: () => void order.push("flush") };
    const seen: number[][] = [];
    const host = {
      executeGroup: (group: number, leave: ArrayLike<number>) => {
        expect(group).toBe(GROUP_DEPTH);
        order.push("group");
        seen.push(Array.from(leave));
        return { status, done: Uint32Array.from(done), ms: 0 };
      },
    };
    return { engine, host: host as never as CoreHost, order, seen };
  };

  it("sets leave for every row of a layer it leaves, after Babylon's flush, and reads done back by layer", () => {
    // Rows: layer 0 (one row), layer 1 (three: a chain), layer 2 (two), from group bit 2.
    const layers = [0, 1, 1, 1, 2, 2];
    const { engine, host, order, seen } = rig(STATUS_OK, [0b11_000_1 << 2]);
    const call = new DepthGroupCall();
    expect(call.run(engine, host, 2, layers, layers.length, 0b010)).toBe(STATUS_OK);
    expect(order).toEqual(["flush", "group"]);
    expect(seen[0]![0]).toBe(0b00_111_0 << 2); // layer 1's three rows
    expect([call.drawn, call.left]).toEqual([0b101, 0b010]);
  });

  it("gives a layer to Babylon whole when any row of it is not done (Partial), and every layer when nothing is", () => {
    const layers = [0, 1, 1];
    const partial = rig(STATUS_PARTIAL, [0b011]); // layer 1's second row not done: the core refused its chain
    const call = new DepthGroupCall();
    expect(call.run(partial.engine, partial.host, 0, layers, 3, 0)).toBe(STATUS_PARTIAL);
    expect([call.drawn, call.left]).toEqual([0b01, 0b10]);
    for (const status of [STATUS_NOT_READY, STATUS_DEVICE]) {
      const none = rig(status, [0b111]);
      expect(call.run(none.engine, none.host, 0, layers, 3, 0)).toBe(status);
      expect([call.drawn, call.left]).toEqual([0, 0b11]);
    }
  });

  it("clears the leave words a frame with more rows set, and grows them past 32 rows", () => {
    const call = new DepthGroupCall();
    const many = Array.from({ length: 40 }, (_, i) => i % 4);
    const first = rig(STATUS_OK, [0, 0]);
    call.run(first.engine, first.host, 0, many, many.length, 0b1000);
    expect(first.seen[0]).toEqual([0x8888_8888 >>> 0, 0x88]);
    const second = rig(STATUS_OK, [0b1]);
    call.run(second.engine, second.host, 0, [0], 1, 0);
    expect(second.seen[0]!.every((w) => w === 0)).toBe(true);
  });
});

describe("the depth group's frame-graph task (task C2)", () => {
  let engine: NullEngine, scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    (engine as unknown as { _features: { supportCSM: boolean } })._features.supportCSM = true;
    Object.assign(engine, { createDepthStencilTexture: () => ({ dispose: () => {}, incrementReferences: () => {} }) });
  });
  afterEach(() => {
    Graphics.renderCore.cascades = false;
    engine.dispose();
  });

  const request = (light: ShadowRequest["light"]): ShadowRequest => ({
    light, drawn: true, cascaded: true, mapSize: 256, numCascades: 2, shadowMaxZ: 100, filter: "pcf", kernel: "medium",
    bias: 0.001, normalBias: 0.02, lightSizeUV: 0, casterThreshold: 0,
  });

  it("runs once, before the shadow tasks and their seams, asking the engine's cascade feed for the cascaded task's generator", async () => {
    Graphics.renderCore.cascades = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const batches = new MeshBatches(scene);
    const drop = offerCascadeFeed(scene, { engine: engine as never, batches: () => batches, meshRows: () => null, viewRows: () => null, cascades: () => null });
    const host = await CoreHost.create(coreFeedsOf(scene));
    // The feed the scene's seams find is the one the engine's group task asks (it is loaded by the host's first ask).
    const feed = coreCascadeSeamsOf(scene)! as unknown as CoreCascades;
    const asked: object[] = [];
    vi.spyOn(feed, "group").mockImplementation((generator) => (asked.push(generator), false));
    const before = vi.spyOn(feed, "before");
    const camera = new FreeCamera("camera", new Vector3(0, 5, -10), scene);
    const sun = new DirectionalLight("sun", new Vector3(-1, -2, 1), scene);
    const casters = { meshes: [CreateBox("b", { size: 1 }, scene)], particleSystems: [] } as unknown as FrameGraphObjectList;
    const graph = new FrameGraph(scene);
    let tasks: ReturnType<typeof addShadowTask>[] = [];
    addDepthGroupTask(graph, engine, () => tasks);
    tasks = [addShadowTask(graph, request(sun), 0, camera, casters, true)];
    await graph.buildAsync(false); // the shadow task makes its generator as it records
    // The group first; the proof's seams around the shadow task stay for a frame with a cached cascade (until C17).
    expect(graph.tasks.map((t) => t.name)).toEqual(["core_depth_group", "shadow0_core0", "shadow0", "shadow0_core1"]);
    (graph.getTaskByName("core_depth_group") as unknown as { _execute(): void })._execute();
    const generator = (tasks[0] as unknown as { _shadowGenerator: object })._shadowGenerator;
    expect(asked).toEqual([generator]);
    expect(before).not.toHaveBeenCalled();
    host.dispose();
    drop();
    batches.dispose();
  });
});
