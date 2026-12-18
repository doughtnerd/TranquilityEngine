// ADR 0798: the rig re-mirrors a point, spot or area Light only when it reports a change (a field written to another
// value), its node moves, its colour changes in place, it turns on or off, or the rig's own state changes.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Light as BabylonLight } from "@babylonjs/core/Lights/light.js";
import type { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, Light, SceneManager } from "../../index";
import { BabylonLighting } from "./lighting";

describe("push-based light sync (ADR 0798)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let lighting: BabylonLighting;
  let camera: TargetCamera;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    lighting = new BabylonLighting(scene, { studio: null });
    camera = new TargetCamera("view", new Vector3(0, 2, -10), scene);
  });
  afterEach(() => {
    lighting.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  const frame = (): void => lighting.sync(World.require(), camera, 1000);
  const mirrored = (name: string): BabylonLight => scene.lights.find((l) => l.name === `light:${name}`)!;

  it("mirrors field writes, in-place colour changes, moves and turning off, and keeps a steady light as it was", () => {
    const node = GameObject.create("lamp");
    node.transform!.position.set(0, 3, 0);
    const l = node.addBehavior(Light, { type: "spot", intensity: 2, spotAngle: 40 });
    frame();
    const spot = mirrored("lamp") as SpotLight;
    expect(spot.intensity).toBe(2);
    expect(spot.angle).toBeCloseTo((40 * Math.PI) / 180);

    frame();
    expect(spot.intensity).toBe(2);
    expect(spot.position.y).toBe(3);

    l.intensity = 5;
    frame();
    expect(spot.intensity).toBe(5);

    l.spotAngle = 60;
    frame();
    expect(spot.angle).toBeCloseTo((60 * Math.PI) / 180);

    l.color.g = 0; // in place: no field write
    frame();
    expect(spot.diffuse.g).toBe(0);

    node.transform!.position.set(1, 4, 0);
    frame();
    expect(spot.position.x).toBeCloseTo(1);
    expect(spot.position.y).toBeCloseTo(4);

    l.enabled = false;
    frame();
    expect(spot.intensity).toBe(0);
    l.enabled = true;
    frame();
    expect(spot.intensity).toBe(5);
  });

  it("re-mirrors a light whose type changes", () => {
    const node = GameObject.create("bulb");
    const l = node.addBehavior(Light, { type: "point", intensity: 3 });
    frame();
    expect(mirrored("bulb").getClassName()).toBe("PointLight");
    l.type = "spot";
    frame();
    // The point light it had is parked (dark, kept for the next point light); the spot light lights.
    const lit = scene.lights.filter((b) => b.name === "light:bulb" && b.intensity > 0);
    expect(lit.map((b) => [b.getClassName(), b.intensity])).toEqual([["SpotLight", 3]]);
  });
});
