// W1-A: a steady frame of the lighting rig allocates nothing in `lighting.ts` (nor in the light rules and shadow fit it
// calls) with a directional light's plain map (ADR 0719), contact shadows (ADR 0688) and the editor asking each
// directional light's direction. Before, about 2.3 KB a frame here. Measured with V8's sampling heap profiler on Babylon's
// NullEngine. In a file of its own: after another lighting set-up has run in the same isolate (`lightingSteadyFrame.test.ts`
// first), V8's state makes `syncLights` allocate a few hundred bytes a frame whichever set-up runs second (open, W1-A report).
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, Graphics, Light, SceneManager } from "../../index";
import { allocationsIn } from "../../tests/allocationProfile";
import { BabylonLighting } from "./lighting";

describe("a steady frame of the lighting rig with a plain-map sun and contact shadows (W1-A, zero allocation)", () => {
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

  it("allocates nothing for a directional light's plain map, contact shadows and the editor's light direction (W1-A)", async () => {
    // Before, about 2.3 KB a frame here.(W1-A): `fitShadowArea` made its fit's input, its arrays and the forward vector
    // each frame and handed its half width back boxed; `cascadeNormalBias` got fractional arguments; contact shadows
    // emptied their lists with `length = 0` and pushed again, ran `for…of` and a three-argument `Math.hypot`; and
    // `lightDirection` made a new array.
    Graphics.quality = "Medium"; // one cascaded light: the second directional one has a plain map; contact shadows on
    const camera = new TargetCamera("view", new Vector3(0.5, 2.25, -10.5), scene);
    camera.setTarget(new Vector3(0.25, 0.5, 0.75));
    camera.computeWorldMatrix();
    const sun = light({ type: "directional", castShadows: true, sun: true, contactShadows: true }, [0, 10, 0], [60, 10, 0]);
    const moon = light({ type: "directional", castShadows: true, shadowNormalBias: 0.03, shadowArea: 47.5 }, [3, 12, 1], [70, 35, 0]);
    light({ type: "spot", castShadows: true, contactShadows: true }, [0.5, 5, 0.25], [90, 0, 0]);
    light({ type: "point", castShadows: true, contactShadows: true }, [4.5, 3.25, 0.5]);
    light({ type: "point", contactShadows: true }, [-4.5, 2.75, 1.5]);
    const world = World.require();
    let direction = 0;
    const frame = (): void => {
      lighting.sync(world, camera, 1000);
      direction += lighting.lightDirection(sun)![1] + lighting.lightDirection(moon)![0];
    };
    for (let i = 0; i < 20000; i++) frame(); // to the steady (optimised) state
    expect(lighting.shadows().map((r) => [r.light.name, r.cascaded])).toEqual([
      ["light:light directional", true],
      ["light:light directional", false],
      ["light:light spot", false],
      ["light:light point", false],
    ]);
    expect(lighting.contactShadows.count).toBe(4);
    expect(direction).not.toBeNaN();

    const files = /render\/(babylon\/lighting|lights\/lightRules|lights\/shadowFit)\.ts/;
    const measure = () => allocationsIn(files, () => {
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
  });
});
