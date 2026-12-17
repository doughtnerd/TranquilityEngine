// ADR 0786 §3.2 (T16): the renderer draws in render space, `world − O`, O snapped to 1,024 m near the main camera. A
// thumbnail renderer on Babylon's NullEngine with the real features: the camera, meshes, lights and world-space lines
// land at their world position less the origin, a rebase re-places what didn't move, and a world near its origin draws
// exactly as before.
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Camera, Engine, GameObject, Light, SceneManager } from "../index";
import { MeshRenderer } from "../render/components";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import { loadPluginFeatures } from "../render/babylon/featureSet";
import { renderSpace } from "../render/renderOrigin";
import { LineRenderer } from "../../plugins/lines/runtime/LineRenderer";

describe("the renderer in render space (ADR 0786 §3.2, T16)", () => {
  let nullEngine: NullEngine;
  let renderer: BabylonRenderer;
  let world: World;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    nullEngine = new NullEngine();
  });
  afterEach(() => {
    renderer?.dispose();
    nullEngine.dispose();
    Assets.clearSources();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      renderer.sync(world);
      if (renderer.contentReady()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  /** A camera, a crate, a lamp and a world-space line, all near `x`. */
  async function city(x: number) {
    const camera = GameObject.create("Eye").addBehavior(Camera, { projection: "perspective" });
    camera.node.transform!.position.set(x, 2, 10);
    const crate = GameObject.create("Crate").addBehavior(MeshRenderer, { mesh: "builtin:cube" });
    crate.node.transform!.position.set(x + 3, 2, 0);
    const lamp = GameObject.create("Lamp").addBehavior(Light, { type: "point", range: 10 });
    lamp.node.transform!.position.set(x + 10, 3, 0);
    GameObject.create("Wire").addBehavior(LineRenderer, { useWorldSpace: true }).setPositions([[x + 1, 0, 0], [x + 2, 0, 0]]);
    renderer = BabylonRenderer.forThumbnail(nullEngine, world.settings, await loadPluginFeatures(world), { studio: null });
    renderer.setPolicy({ drawPolicy: "perObject" });
    await settle();
    return { camera, crate, lamp };
  }

  const eye = () => (renderer.scene.getCameraByName("camera:Eye") as TargetCamera).position;
  const lampAt = () => (renderer.scene.getLightByName("light:Lamp") as PointLight).position;
  const crateCentre = async (crate: MeshRenderer) => {
    const b = (await renderer.loadEditorTools())!.drawnBounds(crate.node)!;
    return [0, 1, 2].map((i) => (b.min[i]! + b.max[i]!) / 2);
  };
  const wireX = () => {
    const mesh = renderer.scene.meshes.find((m) => m.name.includes("Wire"))!;
    const box = mesh.getBoundingInfo().boundingBox;
    return box.centerWorld.x;
  };

  it("draws a world at its origin in world space", async () => {
    const { crate } = await city(10);
    expect(renderSpace(world).atWorldOrigin).toBe(true);
    expect([eye().x, eye().y, eye().z]).toEqual([10, 2, 10]);
    expect(await crateCentre(crate)).toEqual([expect.closeTo(13), expect.closeTo(2), expect.closeTo(0)]);
    expect(lampAt().x).toBeCloseTo(20);
    expect(wireX()).toBeCloseTo(11.5);
  });

  it("draws a far world less the origin nearest its camera, and re-places what didn't move on a rebase", async () => {
    const { camera, crate } = await city(5000.25);
    const space = renderSpace(world);
    expect([space.frame.x, space.frame.y, space.frame.z]).toEqual([5120, 0, 0]);
    expect([eye().x, eye().y, eye().z]).toEqual([5000.25 - 5120, 2, 10]);
    expect(await crateCentre(crate)).toEqual([expect.closeTo(5003.25 - 5120), expect.closeTo(2), expect.closeTo(0)]);
    expect(lampAt().x).toBeCloseTo(5010.25 - 5120);
    expect(wireX()).toBeCloseTo(5001.75 - 5120);

    // 780 m further: a rebase to 6,144. Only the camera moved.
    camera.node.transform!.position.set(5900.25, 2, 10);
    renderer.sync(world);
    expect([space.frame.x, space.frame.rebased]).toEqual([6144, true]);
    expect(eye().x).toBe(5900.25 - 6144);
    expect(await crateCentre(crate)).toEqual([expect.closeTo(5003.25 - 6144), expect.closeTo(2), expect.closeTo(0)]);
    expect(lampAt().x).toBeCloseTo(5010.25 - 6144);
    expect(wireX()).toBeCloseTo(5001.75 - 6144);
    renderer.sync(world);
    expect(space.frame.rebased).toBe(false);
  });
});
