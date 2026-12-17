// ADR 0782 T24: a steady frame of the lighting rig while the sun, a spot and a point light cast through virtual shadow
// maps allocates nothing in `lighting.ts` or `virtualShadowTask.ts` (the requests kept per light and updated in place,
// their numbers stored only when changed). Its own file, as `lightingPlainMapSteadyFrame.test.ts`: V8's feedback from
// another test's lights (cascades, Babylon maps) changes what the rig's functions inline here.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, Graphics, Light, SceneManager } from "../../index";
import { allocationsIn } from "../../tests/allocationProfile";
import { BabylonLighting } from "./lighting";

describe("a steady frame of the lighting rig under virtual shadow maps (ADR 0782 T24, zero allocation)", () => {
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

  it("allocates nothing in lighting.ts or virtualShadowTask.ts while the sun, a spot and a point light cast through virtual maps (ADR 0782 T24)", async () => {
    Graphics.quality = "High"; // virtual shadows on
    // WebGPU with a device, as `virtualShadowsRun` asks (NullEngine has no compute: the many-lights pass stays off).
    Object.defineProperty(babylon, "isWebGPU", { get: () => true, configurable: true });
    (babylon as unknown as { _device: unknown })._device = {};
    const camera = new TargetCamera("view", new Vector3(0, 2, -10), scene);
    camera.computeWorldMatrix();
    light({ type: "directional", castShadows: true, sun: true }, [0, 10, 0], [60, 0, 0]);
    light({ type: "spot", castShadows: true, shadowQuality: "pcss" }, [0, 5, 0], [90, 0, 0]);
    light({ type: "point", castShadows: true }, [4, 3, 0]);
    const lantern = light({ type: "point", castShadows: true }, [-4, 3, 0]);
    lantern.enabled = false;
    const world = World.require();
    const frame = (): void => lighting.sync(world, camera, 1000);
    for (let i = 0; i < 20000; i++) frame();
    expect(lighting.shadows()).toEqual([]); // no Babylon map: every caster is virtual
    const measure = () =>
      allocationsIn(/render\/babylon\/(lighting|virtualShadowTask)\.ts/, () => {
        for (let i = 0; i < 400; i++) frame();
      });
    let found = await measure();
    if (found.length) found = await measure(); // V8 optimising mid-run allocates once; every frame's shows both times
    expect(JSON.stringify(found)).toBe("[]");
  });
});
