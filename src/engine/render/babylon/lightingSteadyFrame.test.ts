// CPU pass 4: a steady frame of the lighting rig allocates nothing in `lighting.ts`, and hands the frame graph the same
// shadow requests in the same list. Before, about 1.4 KB a frame here: `syncLights` made a `ShadowRequest` per
// shadow-casting light, a copy per parked one, a new list, a Set and an array every frame (1.1 KB); the area lights' Set
// was cleared (a new table), the volumetric sun was a new object, `Math.hypot` of three numbers boxed them, and a spot
// light's range and angles were handed to Babylon's setters (boxed) though unchanged. Now each light entry keeps its
// request and updates it in place, and the lists are refilled. Measured with V8's sampling heap profiler on Babylon's
// NullEngine: a cascaded sun followed by a camera, a spot and a point light casting, an off lantern (undrawn map) and a
// parked point light that went away with its map. Not covered yet: a directional light's plain map (`fitShadowArea`
// makes its fit's arrays each frame), cookies, contact shadows and area lights.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, Graphics, Light, SceneManager } from "../../index";
import { allocationsIn } from "../../tests/allocationProfile";
import { BabylonLighting } from "./lighting";

describe("a steady frame of the lighting rig's shadow requests (CPU pass 4, zero allocation)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let lighting: BabylonLighting;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    lighting = new BabylonLighting(scene, { studio: null }); // NullEngine can't make the studio room
  });
  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality; // the tier is global: leave it as other tests expect
    lighting.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  const light = (props: Record<string, unknown>, pos: [number, number, number], euler?: [number, number, number]) => {
    const node = GameObject.create(`light ${String(props.type)}`);
    node.transform!.position.set(...pos);
    if (euler) node.transform!.eulerAngles = euler.map((d) => (d * Math.PI) / 180);
    return node.addBehavior(Light, props);
  };

  it("allocates nothing in lighting.ts for its shadow requests, and hands the same requests in the same list", async () => {
    Graphics.quality = "High"; // cascades for the first directional light
    const camera = new TargetCamera("view", new Vector3(0, 2, -10), scene);
    camera.computeWorldMatrix();
    light({ type: "directional", castShadows: true, sun: true }, [0, 10, 0], [60, 0, 0]);
    light({ type: "spot", castShadows: true }, [0, 5, 0], [90, 0, 0]);
    light({ type: "point", castShadows: true }, [4, 3, 0]);
    const lantern = light({ type: "point", castShadows: true }, [-4, 3, 0]);
    lantern.enabled = false;
    const brazier = light({ type: "point", castShadows: true }, [8, 3, 0]);
    const world = World.require();
    const frame = (): void => lighting.sync(world, camera, 1000);
    frame();
    GameObject.destroy(brazier.node);
    lighting.release(brazier); // parked with its map
    engine.step(1 / 60); // the destroy lands
    for (let i = 0; i < 20000; i++) frame(); // to the steady (optimised) state, as `shadowPasses.test.ts`
    const list = lighting.shadows();
    const requests = [...list];
    expect(requests.map((r) => [r.light.name, r.cascaded, r.drawn])).toEqual([
      ["light:light directional", true, true],
      ["light:light spot", false, true],
      ["light:light point", false, true],
      ["light:light point", false, false], // the lantern, off
      ["light:light point", false, false], // the brazier, parked
    ]);

    const measure = () =>
      allocationsIn(/render\/babylon\/lighting\.ts/, () => {
        for (let i = 0; i < 400; i++) frame();
      });
    let found = await measure();
    if (found.length) found = await measure(); // V8 optimising mid-run allocates once; every frame's shows both times
    expect(found).toEqual([]);
    expect(lighting.shadows()).toBe(list);
    expect(lighting.shadows()).toEqual(requests);
    lighting.shadows().forEach((r, i) => expect(r).toBe(requests[i]));
  });
});
