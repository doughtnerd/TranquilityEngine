// ADR 0784 §8 (T29): while dynamic GI lights the world the lightmaps aren't read, and a `baked` light, which lights
// nothing at runtime once the World draws with lightmaps, is live again; when GI stops, both come back as they were.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, Light, SceneManager } from "../../index";
import { worldLightmaps } from "../lightmaps/worldLightmaps";
import { BabylonLighting } from "./lighting";
import { lightmapsInactive, setLightmapsInactive } from "./lightmapPlugin";

describe("lightmaps inactive under dynamic GI (ADR 0784 §8, T29)", () => {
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
    lighting = new BabylonLighting(scene, { studio: null });
  });
  afterEach(() => {
    lighting.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  it("lights a baked light while the lightmaps are inactive, and darkens it again when they're read", () => {
    const camera = new TargetCamera("view", new Vector3(0, 2, -10), scene);
    const node = GameObject.create("lamp");
    node.transform!.position.set(0, 3, 0);
    node.addBehavior(Light, { type: "point", bakeMode: "baked", intensity: 2 });
    const world = World.require();
    const lightmaps = worldLightmaps(world);
    const frame = () => {
      lightmaps.beginFrame();
      lightmaps.keep(); // a renderer draws with its lightmap: the World is baked
      lighting.sync(world, camera, 1000);
      return scene.lights.find((l) => l.name === "light:lamp")!.intensity;
    };
    expect(frame()).toBe(0);

    let dirtied = 0;
    const mark = scene.markAllMaterialsAsDirty.bind(scene);
    scene.markAllMaterialsAsDirty = (flag: number) => {
      dirtied++;
      mark(flag);
    };
    setLightmapsInactive(scene, true);
    setLightmapsInactive(scene, true); // no change: nothing to rebuild
    expect(dirtied).toBe(1);
    expect(lightmapsInactive(scene)).toBe(true);
    expect(frame()).toBeGreaterThan(0);

    setLightmapsInactive(scene, false);
    expect(dirtied).toBe(2);
    expect(frame()).toBe(0);
  });
});
