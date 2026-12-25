// ADR 0796: renderers reflecting a probe through a plain copy are steady (Unreal caches a primitive's reflection
// capture until it moves or the captures change): a quiet sync skips them and keeps their copies drawn, and the
// renderer is still told how many meshes reflect a probe each sync. One moving out of the probe, or into a blend, is
// synced again.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../index";
import { Camera, MeshRenderer } from "../components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { cameraView } from "../visibility/views";
import type { FeatureView } from "./feature";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";
import type { ProbeHit } from "./probes";
import { Refill } from "./refill";
import { meshesInto } from "./featureIds.testSupport";

describe("probe-reflecting renderers between quiet syncs (ADR 0796)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let counted: number[];

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "materials/wet.material.json": { format: "myco.material@1", color: "#808080", roughness: 0.2 } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    // One probe over x < 100, blending towards a neighbour over 50 ≤ x < 100.
    const capture = new Texture("probe.png", scene), neighbour = new Texture("next.png", scene);
    const lookup = (x: number): ProbeHit | null => (x >= 100 ? null : { texture: capture, intensity: 0.75, blend: x >= 50 ? { texture: neighbour, intensity: 1, weight: 0.5, box: null } : null });
    counted = [];
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: true, version: 0, lookup }, reflected: (n) => void counted.push(n) });
  });
  afterEach(() => {
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  it("keeps them drawn with their copy, counts them each sync, and syncs one that moves out of the probe or into a blend", async () => {
    const camera = GameObject.create("eye").addComponent(Camera);
    camera.projection = "perspective";
    const rocks: MeshRenderer[] = [];
    for (let i = 0; i < 6; i++) {
      const r = GameObject.create(`rock${i}`).addBehavior(MeshRenderer, { mesh: "builtin:cube", material: "asset:materials/wet.material.json" });
      r.node.transform!.position.set(i - 3, 0, 4);
      rocks.push(r);
    }
    const s = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    const main = cameraView(camera, 1080, 1080);
    const views: { view: null; visibility: typeof main; result: FeatureView["result"] }[] = [{ view: null, visibility: main, result: null }];
    const fill = new Refill<AbstractMesh>();
    const frame = (): void => {
      counted.length = 0;
      engine.step(1 / 60);
      feature.sync(engine.world);
      views[0]!.result = s.select(main);
      const drawing = feature.prepareViews(views, s.main)!;
      fill.begin();
      drawing.meshes(0, meshesInto(fill));
      fill.end();
    };
    const probeCopies = () => scene.materials.filter((m) => m.name.endsWith(":probe")) as PBRMaterial[];
    const drawnMaterials = () => [...new Set(fill.items.map((m) => m.material?.name))].sort();
    for (let i = 0; i < 10; i++) frame();
    expect(counted).toEqual([6]);
    expect(probeCopies()).toHaveLength(1);
    const before = drawnMaterials();
    expect(before.some((n) => n?.endsWith(":probe"))).toBe(true);
    for (let i = 0; i < 10; i++) frame();
    expect(counted).toEqual([6]); // quiet syncs: still told
    expect(drawnMaterials()).toEqual(before);
    // One moves out of the probe, one into the blend: synced, counted as they now draw.
    rocks[0]!.node.transform!.position.set(200, 0, 4);
    rocks[1]!.node.transform!.position.set(60, 0, 4);
    frame();
    expect(counted).toEqual([5]);
    expect(probeCopies().length).toBeGreaterThan(1); // the blended copy
    rocks[1]!.node.transform!.position.set(-2, 0, 4);
    for (let i = 0; i < 3; i++) frame();
    expect(counted).toEqual([5]);
  });
});
