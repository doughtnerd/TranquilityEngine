// ADR 0784 §4 (T26): while GI runs, the lighting rig hands it the lights it lights, as it made them for the
// materials: points and spots as rows of GI's light table (colour times intensity, linear; range; cone), the sun as the
// frame's sun (toward the light). With no GI the rig hands nothing.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, Light, SceneManager } from "../../index";
import { GI_LIGHT, GI_LIGHT_FLAGS, GI_LIGHT_KIND, GiLightTable } from "../gi/lights";
import { setGiLights, type GiSun } from "./giLightFeed";
import { BabylonLighting } from "./lighting";

describe("GI's lights from the lighting rig (ADR 0784 §4, T26)", () => {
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

  const light = (props: Record<string, unknown>, pos: [number, number, number], euler?: [number, number, number]) => {
    const node = GameObject.create(`light ${String(props.type)}`);
    node.transform!.position.set(...pos);
    if (euler) node.transform!.eulerAngles = euler.map((d) => (d * Math.PI) / 180);
    return node.addBehavior(Light, props);
  };

  it("adds the lit points and spots as rows and the sun as the frame's sun, and nothing once GI stops", () => {
    const camera = new TargetCamera("view", new Vector3(0, 2, -10), scene);
    light({ type: "directional", sun: true, intensity: 3 }, [0, 10, 0], [90, 0, 0]);
    light({ type: "point", intensity: 2, range: 8, castShadows: true }, [1, 2, 3]);
    light({ type: "spot", intensity: 5, range: 12 }, [0, 5, 0], [90, 0, 0]);
    const off = light({ type: "point", intensity: 9 }, [9, 9, 9]);
    off.enabled = false;
    const table = new GiLightTable();
    const sun: GiSun = { on: false, direction: [0, 0, 0], irradiance: [0, 0, 0] };
    setGiLights(scene, table, sun);
    const world = World.require();
    lighting.sync(world, camera, 1000);
    expect(table.count).toBe(2);
    const row = (r: number, word: number) => table.f32[r * GI_LIGHT.WORDS + word]!;
    expect(table.u32[GI_LIGHT.KIND]).toBe(GI_LIGHT_KIND.POINT);
    expect([row(0, GI_LIGHT.POSITION), row(0, GI_LIGHT.POSITION + 1), row(0, GI_LIGHT.POSITION + 2)]).toEqual([1, 2, 3]);
    expect(row(0, GI_LIGHT.RANGE)).toBe(8);
    expect(row(0, GI_LIGHT.COLOR)).toBeGreaterThan(0);
    expect(table.u32[GI_LIGHT.FLAGS]).toBe(GI_LIGHT_FLAGS.SHADOWS);
    expect(table.u32[GI_LIGHT.WORDS + GI_LIGHT.KIND]).toBe(GI_LIGHT_KIND.SPOT);
    expect(row(1, GI_LIGHT.DIRECTION + 1)).toBeCloseTo(-1); // pitched 90°: shining down
    expect(row(1, GI_LIGHT.COS_OUTER)).toBeLessThan(1);
    expect(sun.on).toBe(true);
    expect(sun.direction[1]).toBeCloseTo(1); // toward the light: up
    expect(sun.irradiance[0]).toBeGreaterThan(0);
    const version = table.version;
    lighting.sync(world, camera, 1000);
    expect(table.version).toBe(version); // a steady frame changes no row

    setGiLights(scene, null, null);
    table.begin();
    lighting.sync(world, camera, 1000);
    expect(table.count).toBe(0);
  });
});
