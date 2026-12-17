// ADR 0783 §2 (T18): the many-lights feed — which Lights the pass holds, their table descriptions, rewritten in place,
// and when the pass runs at all. Headless on Babylon's NullEngine (WebGL-like: the pass never runs there).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { RectAreaLight } from "@babylonjs/core/Lights/rectAreaLight.js";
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

  it("holds points and spots without IES profile, and area lights of every shape (T23), cookies or not (ADR 0785 T20)", () => {
    expect(feedsLight(light({ type: "point" }))).toBe(true);
    expect(feedsLight(light({ type: "spot" }))).toBe(true);
    expect(feedsLight(light({ type: "directional" }))).toBe(false);
    for (const areaShape of ["rectangle", "disc", "tube"]) expect(feedsLight(light({ type: "area", areaShape }))).toBe(true);
    expect(feedsLight({ type: "area", iesProfile: null, cookie: "window.png" } as never)).toBe(true);
    expect(feedsLight({ type: "spot", iesProfile: "lamp.ies", cookie: null } as never)).toBe(false);
    expect(feedsLight({ type: "point", iesProfile: null, cookie: "c.png" } as never)).toBe(true);
    expect(feedsLight({ type: "spot", iesProfile: null, cookie: "c.png" } as never)).toBe(true);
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

  it("describes an area light from the rig's pose: its axes, size and emitting side, no range, its shape (T23)", () => {
    const feed = new ManyLightsFeed();
    // As the rig poses one (`lighting.ts`'s `poseArea`): the width edge along the node's −X, the height edge along +Y.
    const a = new RectAreaLight("a", new Vector3(1, 3, 0), 2, 0.5, scene);
    const edges = a as unknown as { _width: Vector3; _height: Vector3 };
    edges._width.set(0, 0, -2); // the node's X is world +Z
    edges._height.set(0, 0.5, 0);
    a.diffuse = new Color3(1, 1, 1);
    a.intensity = 3;
    const tube = light({ type: "area", areaShape: "tube", range: 5 });
    feed.begin();
    feed.add(tube, a, true);
    expect(feed.areas).toBe(1);
    const d = feed.lights[0]!;
    expect(d).toMatchObject({ type: "area", areaShape: "tube", position: [1, 3, 0], width: 2, height: 0.5, range: 0, castShadows: true });
    const close = (v: ArrayLike<number>, to: number[]) => to.forEach((x, i) => expect(v[i]).toBeCloseTo(x, 9));
    close(d.axisX, [0, 0, 1]);
    close(d.axisY, [0, 1, 0]);
    // It emits along X × Y, the side Babylon lights: −(edgeW × edgeH).
    close(d.direction, [-1, 0, 0]);
    const w = edges._width, h = edges._height;
    const lit = w.cross(h).scale(-1).normalize();
    close([lit.x, lit.y, lit.z], [-1, 0, 0]);
    expect(d.color[0]).toBeCloseTo(a.getScaledIntensity(), 6);
    feed.begin();
    expect(feed.areas).toBe(0);
  });

  it("keeps each fed light's Babylon id and its virtual map row, a change reported once (ADR 0783 T22)", () => {
    const feed = new ManyLightsFeed();
    const p = new PointLight("p", new Vector3(1, 2, 3), scene);
    const s = new SpotLight("s", new Vector3(0, 5, 0), new Vector3(0, -1, 0), 1, 1, scene);
    feed.begin();
    feed.add(light({ type: "point" }), p, true);
    feed.add(light({ type: "spot" }), s, true);
    expect(feed.ids.slice(0, 2)).toEqual([p.uniqueId, s.uniqueId]);
    expect(feed.lights[1]!.virtualMap).toBe(-1);
    expect(feed.setVirtualMap(1, 14)).toBe(true);
    expect(feed.lights[1]!.virtualMap).toBe(14);
    expect(feed.setVirtualMap(1, 14)).toBe(false);
    feed.begin();
    feed.add(light({ type: "spot" }), s, true);
    expect(feed.ids[0]).toBe(s.uniqueId);
  });

  it("takes a fed light's cookie for the frame: its rectangle, and a point light's axes as its pose (ADR 0785 T20)", () => {
    const feed = new ManyLightsFeed();
    const p = new PointLight("p", new Vector3(1, 2, 3), scene);
    const s = new SpotLight("s", new Vector3(0, 5, 0), new Vector3(0, -1, 0), 1, 1, scene);
    const point = light({ type: "point", cookie: "glass.png" });
    const spot = light({ type: "spot", cookie: "blinds.png" });
    const rect = { x: 64, y: 128, width: 32, height: 16, mips: 3 };
    feed.begin();
    feed.add(point, p, false);
    feed.add(spot, s, false);
    expect(feed.lights[0]!.cookie ?? null).toBeNull(); // none until the rig's cookie selection gives it one
    feed.setCookie(0, rect, [0, 0, 1], [0, 1, 0], [-1, 0, 0]);
    feed.setCookie(1, rect, [1, 0, 0], [0, 0, 1], [0, 1, 0]);
    expect(feed.lights[0]).toMatchObject({ cookie: rect, axisX: [0, 0, 1], axisY: [0, 1, 0], direction: [-1, 0, 0] });
    expect(feed.lights[1]).toMatchObject({ cookie: rect, axisX: [1, 0, 0], axisY: [0, 0, 1], direction: [0, -1, 0] }); // a spot keeps its own direction
    // The next frame starts without: a light whose cookie went (or left the atlas) loses it.
    feed.begin();
    feed.add(point, p, false);
    expect(feed.lights[0]!.cookie).toBeNull();
  });

  it("keeps one feed per scene", () => {
    expect(manyLightsFeed(scene)).toBe(manyLightsFeed(scene));
    const other = new Scene(babylon);
    expect(manyLightsFeed(other)).not.toBe(manyLightsFeed(scene));
    other.dispose();
  });
});
