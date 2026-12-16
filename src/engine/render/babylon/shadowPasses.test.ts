// CPU pass 3: a steady frame of the shadow maps' per-frame update allocates nothing in `shadowPasses.ts` (before: a
// closure per frame from `forEach`, the cascade caches' settings text, the caster lists' size and view closures and a view
// object, the changed-places list). Measured with V8's sampling heap profiler on Babylon's NullEngine: a cascaded
// directional light followed by the camera (one view), a plain directional light that culls by caster size, and a point light.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { addShadowTask, updateShadowTasks, type ShadowRequest } from "./shadowPasses";

describe("the shadow maps' per-frame update (CPU pass 3, zero allocation)", () => {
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

  it("allocates nothing in shadowPasses.ts on a steady frame, and keeps each map's caster list", async () => {
    const camera = new FreeCamera("camera", new Vector3(0, 5, -10), scene);
    const meshes = Array.from({ length: 8 }, (_, i) => {
      const m = CreateBox(`b${i}`, { size: 1 }, scene);
      m.position.x = i * 2;
      return m;
    });
    const casters = { meshes, particleSystems: [] } as unknown as FrameGraphObjectList;
    const sun = new DirectionalLight("sun", new Vector3(-1, -2, 1), scene);
    const moon = new DirectionalLight("moon", new Vector3(1, -2, 1), scene);
    const lamp = new PointLight("lamp", new Vector3(0, 3, 0), scene);
    const shadows = [request(sun, true, 0), request(moon, false, 0.01), request(lamp, false, 0)];
    const graph = new FrameGraph(scene);
    const tasks = shadows.map((s, i) => addShadowTask(graph, s, i, camera, casters));
    const expander = () => null;
    const frame = (): void => updateShadowTasks(tasks, shadows, expander, false, true);
    for (let i = 0; i < 5000; i++) frame(); // the first frames make the lists and caches
    const lists = tasks.map((t) => t.shadowGenerator?.getShadowMap()?.getCustomRenderList);
    expect(lists[0]).toBeTypeOf("function");
    expect(lists[1]).toBeTypeOf("function");

    // Measured twice when the first shows something: V8 optimising the code mid-run allocates once (a busy machine
    // optimises later), while code that allocates every frame shows both times.
    const measure = () =>
      allocationsIn(/render\/babylon\/(shadowPasses|cascadeBias)\.ts/, () => {
        for (let i = 0; i < 400; i++) frame();
      });
    let found = await measure();
    if (found.length) found = await measure();
    expect(found).toEqual([]);
    expect(tasks.map((t) => t.shadowGenerator?.getShadowMap()?.getCustomRenderList)).toEqual(lists);
  });
});
