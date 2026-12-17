// W2-A (CPU pass 3's open list): a steady frame of the renderer's per-view visibility (`ViewVisibility.apply`) allocates
// nothing in `viewVisibility.ts`, `viewObjects.ts` or `featureSet.ts`. Before, about 1.8 KB a frame here with two views (713 KB
// over 400 frames, sampled; inlined callees count as `apply`'s): a closure for
// the selection, the views' list and records (`map`, `forEach`), a cleared Map's table, two closures for the probes'
// exclusions, the feature set's drawing list, and `cascadesOf`'s lists and its object of four closures. (The visibility
// views themselves, `visibility/views.ts`'s `cameraView`, still make their arrays each frame: open.) Measured with V8's
// sampling heap profiler on Babylon's NullEngine with the mesh feature as the renderer registers it; the lists are the same.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MESHES_SPEC } from "../../../plugins/meshes/runtime";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../index";
import { allocationsIn } from "../../tests/allocationProfile";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { SCENE_VISIBILITY_OFF } from "../renderPolicy";
import { VISIBILITY_SERVICE_ID } from "../visibility/service";
import type { CameraView } from "./cameraView";
import { eagerFeature, type BabylonFeatureHost } from "./feature";
import { RenderFeatureSet } from "./featureSet";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";
import type { ProbeCaptureView } from "./probes";
import { ViewVisibility } from "./viewVisibility";

const FILES = /render\/babylon\/(viewVisibility|viewObjects|featureSet)\.ts/;

describe("a steady frame of the per-view visibility (W2-A, zero allocation)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let meshes: BabylonMeshes;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "materials/thin.material.json": { format: "myco.material@1", color: "#00ff00", instancing: "thin" } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    meshes = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
  });
  afterEach(() => {
    Material._resetShared();
    meshes.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  it("allocates nothing in apply, and gives each view the same list", async () => {
    const eye = GameObject.create("eye").addComponent(Camera);
    eye.projection = "perspective";
    const second = GameObject.create("second").addComponent(Camera);
    second.projection = "perspective";
    for (let i = 0; i < 20; i++) {
      const node = GameObject.create(`g${i}`);
      node.transform!.position.set((i % 5) - 2, 0, 3 + i);
      node.addComponent(LODGroup).fade = "none";
      GameObject.create(`r${i}`, { parent: node }).addBehavior(MeshRenderer, { mesh: "builtin:cube", ...(i % 2 ? { material: "asset:materials/thin.material.json" } : {}) });
    }
    await _startWorldService(engine.world, VISIBILITY_SERVICE_ID);
    // The renderer's own feature set with the meshes feature, as its plugin registers it (no plugin features: the host
    // they're built from is never asked).
    const features = new RenderFeatureSet([eagerFeature(MESHES_SPEC, meshes)], [], null as unknown as BabylonFeatureHost);
    const frame = { cascades: null as unknown };
    const noCaptures: ProbeCaptureView[] = [];
    let refills = 0;
    const visibility = new ViewVisibility({
      engine: nullEngine,
      scene,
      frame: frame as { cascades: null },
      probes: { captures: () => noCaptures },
      features,
      policy: () => ({ sceneView: false, sceneVisibility: SCENE_VISIBILITY_OFF }),
      refillCasters: () => void refills++,
    });
    const view = (name: string, width: number): CameraView => ({ camera: new TargetCamera(name, new Vector3(0, 0, -1), scene), viewport: { x: 0, y: 0, width, height: 1 }, clear: null, effects: null, toneMapping: "neutral", exposure: 1 });
    const views = [view("eye", 1), view("second", 0.5)];
    const rect = { x: 0, y: 0, width: 1, height: 1 };
    const planned = [
      { camera: eye, output: { kind: "canvas" as const, rect }, editorContent: false },
      { camera: second, output: { kind: "canvas" as const, rect }, editorContent: false },
    ];
    const step = (): void => {
      engine.step(1 / 60);
      meshes.sync(engine.world);
      visibility.apply(engine.world, planned, views);
    };
    const listed = () => views.map((v) => v.objects?.map((m) => m.name).join(",")).join(" | ");
    for (let i = 0; i < 20000; i++) step(); // once-a-frame code reaches V8's optimising tier
    const before = listed();
    expect(views[0]!.objects!.length).toBeGreaterThan(0);
    expect(visibility.of(views[0])?.result).not.toBeNull();
    expect(visibility.of(views[1])?.visibility.key).toBe(`${second.gameObject.id}/camera`);

    const measure = () => allocationsIn(FILES, () => {
      for (let i = 0; i < 400; i++) step();
    });
    let found = await measure();
    for (let i = 0; i < 4 && found.length; i++) {
      await new Promise((r) => setTimeout(r, 50)); // a busy machine optimises later
      for (let j = 0; j < 2000; j++) step();
      found = await measure();
    }
    expect(found).toEqual([]);
    expect(listed()).toBe(before);
    expect(refills).toBeGreaterThan(20000);
    // A view not given in this frame has no visibility.
    visibility.apply(engine.world, planned.slice(0, 1), views.slice(0, 1));
    expect(visibility.of(views[1])).toBeUndefined();
    expect(visibility.of(views[0])?.visibility.key).toBe(`${eye.gameObject.id}/camera`);
  }, 120_000);
});
