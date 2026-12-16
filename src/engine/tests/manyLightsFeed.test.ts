// ADR 0783 §2 (T18): the many-lights feed — which Lights the pass holds, their table descriptions, rewritten in place,
// and when the pass runs at all. Headless on Babylon's NullEngine (WebGL-like: the pass never runs there).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultGraphics } from "../core/graphics";
import { Assets, Engine, GameObject, Light, SceneManager } from "../index";
import { feedsLight, ManyLightsFeed, manyLightsFeed, manyLightsRunning } from "../render/babylon/manyLightsFeed";

describe("the many-lights feed (ADR 0783 §2)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
  });

  afterEach(() => {
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const light = (props: Record<string, unknown>) => GameObject.create(`light ${String(props.type)}`).addBehavior(Light, props);

  it("never runs off WebGPU, whatever the tier", () => {
    for (const t of defaultGraphics().tiers) expect(manyLightsRunning(babylon, t)).toBeNull();
    expect(manyLightsRunning(babylon, { manyLights: "high", antialias: "taa" })).toBeNull();
  });

  it("holds points and spots without IES profile or cookie", () => {
    expect(feedsLight(light({ type: "point" }))).toBe(true);
    expect(feedsLight(light({ type: "spot" }))).toBe(true);
    expect(feedsLight(light({ type: "directional" }))).toBe(false);
    expect(feedsLight(light({ type: "area" }))).toBe(false);
    expect(feedsLight({ type: "spot", iesProfile: "lamp.ies", cookie: null } as never)).toBe(false);
    expect(feedsLight({ type: "point", iesProfile: null, cookie: "c.png" } as never)).toBe(false);
  });

  it("describes each fed light from the posed Babylon light, rewriting its slot in place", () => {
    const feed = new ManyLightsFeed();
    const p = new PointLight("p", new Vector3(1, 2, 3), scene);
    p.diffuse = new Color3(1, 0.5, 0.25);
    p.intensity = 4;
    const s = new SpotLight("s", new Vector3(0, 5, 0), new Vector3(0, -2, 0), 1, 1, scene);
    const point = light({ type: "point", range: 7, sourceRadius: 0.1 });
    const spot = light({ type: "spot", range: 0, spotAngle: 40 });

    feed.begin();
    feed.add(point, p, true);
    feed.add(spot, s, false);
    expect(feed.count).toBe(2);
    expect(feed.frame).toBe(1);
    const [a, b] = feed.lights;
    expect(a).toMatchObject({ type: "point", position: [1, 2, 3], range: 7, color: [4, 2, 1], castShadows: true, sourceRadius: 0.1, iesRow: -1 });
    expect(b).toMatchObject({ type: "spot", direction: [0, -1, 0], range: 0, spotAngle: 40, castShadows: false });

    // The next frame reuses both slots: same objects, same arrays, new values.
    const before = [a, a.position, a.color, b, b.direction];
    p.position.set(9, 9, 9);
    feed.begin();
    feed.add(spot, s, true);
    feed.add(point, p, false);
    expect(feed.count).toBe(2);
    expect(feed.frame).toBe(2);
    expect(feed.lights[0]).toBe(a);
    const after = [feed.lights[0], feed.lights[0].position, feed.lights[0].color, feed.lights[1], feed.lights[1].direction];
    after.forEach((o, i) => expect(o).toBe(before[i]));
    expect(feed.lights[0]).toMatchObject({ type: "spot", castShadows: true });
    expect(feed.lights[1]).toMatchObject({ type: "point", position: [9, 9, 9] });

    feed.begin();
    expect(feed.count).toBe(0);
    expect(feed.lights.length).toBe(2); // slots stay for the next frame
  });

  it("keeps one feed per scene", () => {
    expect(manyLightsFeed(scene)).toBe(manyLightsFeed(scene));
    const other = new Scene(babylon);
    expect(manyLightsFeed(other)).not.toBe(manyLightsFeed(scene));
    other.dispose();
  });
});
