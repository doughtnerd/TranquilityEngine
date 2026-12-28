// What the occlusion pass takes as an occluder in a running World, through the visibility service: a group dissolving in
// from nothing has holes and hides nothing (C4), and a renderer of several materials hides with its opaque ones only,
// followed as a material changes (C1).
import { afterEach, describe, expect, it } from "vitest";
import type { Component } from "../../../core/Component";
import { _startWorldService } from "../../../core/worldServices";
import { Assets, Engine, GameObject, Graphics } from "../../../index";
import { DEFAULT_SLOT, loadModel, setModelImporter } from "../../../scene/models";
import { Camera, LODGroup, MeshRenderer } from "../../components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../service";
import { loadOcclusionCore } from "./core";

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Graphics.quality = Graphics.defaultQuality;
  Assets.clearSources();
  setModelImporter(null);
});

const place = (c: Component, x: number, y: number, z: number) => c.node.transform!.position.set(x, y, z);

/** A camera at the origin looking along +Z with a 90° view, a group 8 m ahead, on a tier that occludes and crossfades. */
async function setup(): Promise<{ engine: Engine; service: VisibilityService; behind: LODGroup; load: () => Promise<void> }> {
  const engine = await Engine.create({ headless: true });
  engines.push(engine);
  Graphics.quality = "High";
  const camera = GameObject.create("eye").addComponent(Camera);
  camera.projection = "perspective";
  camera.fieldOfView = 90;
  const behind = GameObject.create("behind").addComponent(LODGroup);
  behind.levels = [0.0001];
  behind.size = 1;
  GameObject.create("behind mesh", { parent: behind.node }).addComponent(MeshRenderer);
  place(behind, 0, 0, 8);
  const service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
  // the core loads the first time a view asks for it
  const load = async () => {
    engine.step(1 / 60);
    await loadOcclusionCore(256, 128);
    await Promise.resolve();
    engine.step(1 / 60);
  };
  return { engine, service, behind, load };
}

describe("the occlusion pass's occluders", () => {
  it("a group dissolving in from a culled level hides nothing until it is whole (C4)", async () => {
    const { engine, service, behind, load } = await setup();
    const wall = GameObject.create("wall").addComponent(LODGroup);
    wall.levels = [0.5];
    wall.size = 1;
    wall.fadeDuration = 0.3;
    const mesh = GameObject.create("wall mesh", { parent: wall.node }).addComponent(MeshRenderer);
    mesh.node.transform!.scale.set(20, 20, 0.5);
    place(wall, 0, 0, 4); // 0.125 of the view: culled
    await load();
    expect([wall.visibility, behind.visibility]).toEqual(["lodCulled", "drawn"]);
    wall.size = 8; // large enough from here: it dissolves in
    engine.step(0.1);
    const at = service.slotOf(mesh);
    expect(service.main!.fade[at]).not.toBe(0);
    expect([wall.visibility, behind.visibility]).toEqual(["drawn", "drawn"]);
    engine.step(0.15);
    expect(service.main!.fade[at]).not.toBe(0);
    expect(behind.visibility).toBe("drawn");
    engine.step(0.2);
    engine.step(0.1);
    expect(service.main!.fade[at]).toBe(0);
    expect(behind.visibility).toBe("occluded");
  });

  it("a wall whose second slot is glass hides through its wall only, followed as either slot's material changes (C1)", async () => {
    const { engine, behind, load } = await setup();
    Assets.addSource(Assets.fromObject({ "stone.material.json": { format: "myco.material@1", alphaMode: "opaque" }, "pane.material.json": { format: "myco.material@1", alphaMode: "blend" }, "panels.glb": "" }));
    // two panels side by side facing the camera, a slot each: left x < 0, right x > 0
    const data = {
      positions: new Float32Array([-9, -9, 0, 0, -9, 0, 0, 9, 0, -9, 9, 0, 9, -9, 0, 9, 9, 0]),
      normals: null,
      uvs: null,
      indices: new Uint32Array([0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2]),
      groups: [
        { start: 0, count: 6, materialIndex: 0 },
        { start: 6, count: 6, materialIndex: 1 },
      ],
    };
    const surfaces = ["left", "right"].map((name) => ({ ...DEFAULT_SLOT, name }));
    setModelImporter({ load: async () => ({ meshes: [{ name: "panels", data, surfaces }] }), dispose() {} });
    const wall = GameObject.create("wall").addComponent(MeshRenderer);
    wall.occlusion = "occluder";
    wall.mesh = "panels.glb";
    place(wall, 0, 0, 4);
    await loadModel("panels.glb");
    const seen = async (x: number) => {
      place(behind, x, 0, 8);
      engine.step(1 / 60);
      return behind.visibility;
    };
    wall.materials = ["stone.material.json", "pane.material.json"];
    await load();
    expect([await seen(-5), await seen(5)], "hidden behind the stone, seen through the glass").toEqual(["occluded", "drawn"]);
    wall.materials = ["pane.material.json", "pane.material.json"];
    expect([await seen(-5), await seen(5)]).toEqual(["drawn", "drawn"]);
    wall.materials = ["stone.material.json", "stone.material.json"];
    expect([await seen(-5), await seen(5)]).toEqual(["occluded", "occluded"]);
    wall.materials = ["stone.material.json", "pane.material.json"];
    expect([await seen(-5), await seen(5)], "its triangles are the new choice's though it did not move").toEqual(["occluded", "drawn"]);
  });
});
