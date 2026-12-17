// W1-A: a steady frame of the shadow maps' update hands the cluster casters (ADR 0781 §7) their cascaded map without
// allocating in `shadowPasses.ts` or `clusterShadows.ts`. Before, about 33 bytes a frame: the caster threshold and the
// pixel error went to `ClusterShadows.follow` as numbers, boxed whenever V8 didn't inline it. In a file of its own: after
// another shadow set-up has run in the same isolate (`shadowPasses.test.ts`), V8's state makes `updateShadowTasks`
// allocate a few dozen bytes a frame whichever runs second (open, W1-A report).
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { Graphics } from "../../index";
import type { ClusterScene } from "../clusters/index";
import { ClusterShadows, type ClusterShadowDevice } from "./clusterShadows";
import { addShadowTask, updateShadowTasks, type ShadowRequest } from "./shadowPasses";

describe("the shadow maps' per-frame update with cluster casters (W1-A, zero allocation)", () => {
  let engine: NullEngine, scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    // Babylon's cascades on the null engine, as `cascadeCache.test.ts` makes them (the cache itself stays off there).
    (engine as unknown as { _features: { supportCSM: boolean } })._features.supportCSM = true;
    // The null engine has no depth textures (a WebGL call).
    Object.assign(engine, { createDepthStencilTexture: () => ({ dispose: () => {}, incrementReferences: () => {} }) });
  });
  afterEach(() => engine.dispose());

  const request = (light: ShadowRequest["light"], cascaded: boolean, casterThreshold: number): ShadowRequest => ({
    light, drawn: true, cascaded, mapSize: 256, numCascades: 2, shadowMaxZ: 100, filter: "pcf", kernel: "medium",
    bias: 0.001, normalBias: 0.02, lightSizeUV: 0, casterThreshold,
  });

  it("allocates nothing handing the cluster casters their cascades each frame (W1-A)", async () => {
    // ADR 0781 §7: with cluster shadows on the scene, each frame hands them the cascaded map with the caster threshold and
    // the pixel error. Before, those went to `ClusterShadows.follow` as numbers, fractional here, boxed whenever V8
    // didn't inline the call (16 bytes each a frame; `--max-inlined-bytecode-size=76` showed it every run).
    Graphics.quality = "Medium"; // a LOD bias of 0.8: a pixel error of 1.25
    try {
      // The cluster culling's port and a device that answers anything: no frame is drawn here, only followed.
      const anything: unknown = new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : anything), apply: () => anything });
      let views = 0;
      const culling = { lost: false, addView: () => views++, removeView: () => {}, addBin: () => 0, removeBin: () => {} };
      const clusters = ClusterShadows.attach(scene, culling as unknown as ClusterScene, anything as ClusterShadowDevice);
      const camera = new FreeCamera("camera", new Vector3(0.5, 5, -10), scene);
      const casters = { meshes: [CreateBox("box", { size: 1 }, scene)], particleSystems: [] } as unknown as FrameGraphObjectList;
      const sun = new DirectionalLight("sun", new Vector3(-1, -2, 1), scene);
      const shadows = [request(sun, true, 0.0125)];
      const tasks = shadows.map((s, i) => addShadowTask(new FrameGraph(scene), s, i, camera, casters));
      const expander = () => null;
      const frame = (): void => updateShadowTasks(tasks, shadows, expander, false, true);
      for (let i = 0; i < 20000; i++) frame();
      expect(views).toBe(2); // the sun's two cascades followed
      const measure = () =>
        allocationsIn(/render\/babylon\/(shadowPasses|clusterShadows)\.ts/, () => {
          for (let i = 0; i < 400; i++) frame();
        });
      // Measured again while a run shows something: V8 optimising mid-run allocates once, a per-frame allocation every time.
      let found = await measure();
      for (let i = 0; i < 4 && found.length; i++) {
        // A busy machine (other test files in parallel) optimises later: give V8's concurrent compiler time, and more frames.
        await new Promise((r) => setTimeout(r, 50));
        for (let j = 0; j < 2000; j++) frame();
        found = await measure();
      }
      expect(found).toEqual([]);
      clusters.dispose();
    } finally {
      Graphics.quality = Graphics.defaultQuality;
    }
  });
});
