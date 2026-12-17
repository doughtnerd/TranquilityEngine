// W2-A (CPU pass 3's open list): a steady frame of the renderer's per-view visibility (`ViewVisibility.apply`) allocates
// nothing in `viewVisibility.ts`, `viewObjects.ts` or `featureSet.ts`. Before, about 1.8 KB a frame here with two views (713 KB
// over 400 frames, sampled; inlined callees count as `apply`'s): a closure for
// the selection, the views' list and records (`map`, `forEach`), a cleared Map's table, two closures for the probes'
// exclusions, the feature set's drawing list, and `cascadesOf`'s lists and its object of four closures. (The visibility
// stage itself, views, selection and occlusion, is the second test below.) Measured with V8's
// sampling heap profiler on Babylon's NullEngine with the mesh feature as the renderer registers it; the lists are the same.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MESHES_SPEC } from "../../../plugins/meshes/runtime";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Graphics, Material, SceneManager } from "../../index";
import { allocationsIn } from "../../tests/allocationProfile";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { SCENE_VISIBILITY_OFF } from "../renderPolicy";
import { loadOcclusionCore } from "../visibility/occlusion/core";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import type { CameraView } from "./cameraView";
import { eagerFeature, type BabylonFeatureHost } from "./feature";
import { RenderFeatureSet } from "./featureSet";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";
import type { ProbeCaptureView } from "./probes";
import { ViewVisibility } from "./viewVisibility";
import { provideFramePasses, type PlanarFramePasses, type PlanarView } from "./framePasses";
import { makeView } from "../visibility/views";

const FILES = /render\/babylon\/(viewVisibility|viewObjects|featureSet)\.ts/;
/** The visibility stage under it: views, selection, occlusion, membership, and the camera's pixel size. */
const STAGE = /core\/sortIndices\.ts|render\/(visibility\/(views|service|select|membership|bounds|occlusion\/(pass|core|occluders|role))|camera|viewportRect)\.ts/;

/**
 * Sampled bytes a frame the stage's residues may come to (two views: two selections, two occlusion runs): about 170
 * measured, against about 15 KB before.
 */
const RESIDUE_BYTES = 256;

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
    Graphics.quality = Graphics.defaultQuality;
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
  it("selects each planar view as a view of its own and hands it its list (ADR 0785 T25)", async () => {
    const eye = GameObject.create("eye").addComponent(Camera);
    eye.projection = "perspective";
    for (let i = 0; i < 6; i++) {
      // Three in front of the camera (+Z), three behind it.
      const node = GameObject.create(`g${i}`);
      node.transform!.position.set(0, 0, i < 3 ? 5 + i : -5 - i);
      node.addComponent(LODGroup).fade = "none";
      GameObject.create(`r${i}`, { parent: node }).addBehavior(MeshRenderer, { mesh: "builtin:cube" });
    }
    await _startWorldService(engine.world, VISIBILITY_SERVICE_ID);
    const features = new RenderFeatureSet([eagerFeature(MESHES_SPEC, meshes)], [], null as unknown as BabylonFeatureHost);
    const noCaptures: ProbeCaptureView[] = [];
    const visibility = new ViewVisibility({
      engine: nullEngine,
      scene,
      frame: { cascades: null } as { cascades: null },
      probes: { captures: () => noCaptures },
      features,
      policy: () => ({ sceneView: false, sceneVisibility: SCENE_VISIBILITY_OFF }),
      refillCasters: () => {},
    });
    const main: CameraView = { camera: new TargetCamera("eye", new Vector3(0, 0, -1), scene), viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: null, effects: null, toneMapping: "neutral", exposure: 1 };
    // A planar view of the main camera looking the other way (a mirror behind it): it sees what the camera doesn't.
    const planarView: PlanarView = {
      camera: new TargetCamera("planar", new Vector3(0, 0, 0), scene),
      visibility: makeView({ key: "planar:test:0", kind: "texture", position: [0, 0, 0], right: [-1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1], projection: "perspective", fovY: 1, orthoHalfHeight: 0, near: 0.1, far: 100, widthPx: 320, heightPx: 180, persistent: true, occlusion: false }),
      objects: null,
    };
    const asked: unknown[] = [];
    const planar = { request: () => null, add: () => ({ reads: [] }), views: (camera: unknown) => (asked.push(camera), camera === main.camera ? [planarView] : []) } as unknown as PlanarFramePasses;
    const unprovide = provideFramePasses(scene, "planar", planar);
    const rect = { x: 0, y: 0, width: 1, height: 1 };
    const planned = [{ camera: eye, output: { kind: "canvas" as const, rect }, editorContent: false }];
    for (let i = 0; i < 3; i++) {
      engine.step(1 / 60);
      meshes.sync(engine.world);
      visibility.apply(engine.world, planned, [main]);
    }
    unprovide();
    expect(asked).toContain(main.camera);
    expect(planarView.objects).not.toBeNull();
    // Each view draws its own pass source (its key in the name), holding the instances its own selection kept: the
    // camera the three in front, the planar view the three behind.
    const zs = (list: readonly unknown[] | null | undefined) =>
      (list as Mesh[]).flatMap((m) => m.thinInstanceGetWorldMatrices().slice(0, m.thinInstanceCount).map((w) => Math.sign(w.m[14]!)));
    expect((main.objects as Mesh[]).map((m) => m.name)).toEqual(["batch:cube:/camera"].map((n) => n.replace("/", `${eye.gameObject.id}/`)));
    expect((planarView.objects as Mesh[]).map((m) => m.name)).toEqual(["batch:cube:planar:test:0"]);
    expect(zs(main.objects)).toEqual([1, 1, 1]);
    expect(zs(planarView.objects)).toEqual([-1, -1, -1]);
  });

  // The open part of the note above: the visibility stage itself (`visibility/views.ts`'s `cameraView`, the service's
  // `run`, `select` and `gather`, occlusion's `occlude`, the camera's pixel size). Before, with the main camera, a second
  // camera and occlusion on (the High tier), sampled over these 400 frames: see the commit that made this pass.
  it("allocates nothing in the visibility stage: views, selection and occlusion", async () => {
    Graphics.quality = "High"; // occlusion on, a 256×128 buffer
    const eye = GameObject.create("eye").addComponent(Camera);
    eye.projection = "perspective";
    eye.fieldOfView = 90;
    const second = GameObject.create("second").addComponent(Camera);
    second.projection = "perspective";
    second.node.transform!.position.set(1, 0, 0);
    for (let i = 0; i < 20; i++) {
      const node = GameObject.create(`g${i}`);
      node.transform!.position.set((i % 5) - 2, 0, 8 + i);
      const g = node.addComponent(LODGroup);
      g.fade = "crossfade";
      g.levels = [0.5, 0.2, 0.05];
      g.size = 1;
      GameObject.create(`r${i}`, { parent: node }).addBehavior(MeshRenderer, { mesh: "builtin:cube" });
    }
    // A wall in front of most of them, so occlusion culls enough to run every frame (no back-off).
    const wall = GameObject.create("wall").addBehavior(MeshRenderer, { mesh: "builtin:cube" });
    wall.node.transform!.scale.set(20, 20, 0.5);
    wall.node.transform!.position.set(0, 0, 5);
    const service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    engine.step(1 / 60);
    await loadOcclusionCore(256, 128);
    await Promise.resolve();
    const features = new RenderFeatureSet([eagerFeature(MESHES_SPEC, meshes)], [], null as unknown as BabylonFeatureHost);
    const noCaptures: ProbeCaptureView[] = [];
    const visibility = new ViewVisibility({
      engine: nullEngine,
      scene,
      frame: { cascades: null } as { cascades: null },
      probes: { captures: () => noCaptures },
      features,
      policy: () => ({ sceneView: false, sceneVisibility: SCENE_VISIBILITY_OFF }),
      refillCasters: () => {},
    });
    const view = (name: string, width: number): CameraView => ({ camera: new TargetCamera(name, new Vector3(0, 0, -1), scene), viewport: { x: 0, y: 0, width, height: 1 }, clear: null, effects: null, toneMapping: "neutral", exposure: 1 });
    const views = [view("eye", 1), view("second", 0.5)];
    const rect = { x: 0, y: 0, width: 1, height: 1 };
    const planned = [
      { camera: eye, output: { kind: "canvas" as const, rect }, editorContent: false },
      { camera: second, output: { kind: "canvas" as const, rect }, editorContent: false },
    ];
    let t = 0;
    const step = (): void => {
      // The second camera turns a little each frame, so its view is worked out anew (the main one stands still).
      second.node.transform!.position.set(1 + Math.sin(t++ * 0.01) * 0.1, 0, 0);
      engine.step(1 / 60);
      meshes.sync(engine.world);
      visibility.apply(engine.world, planned, views);
    };
    for (let i = 0; i < 20000; i++) step();
    const main = service.stats(service.main!.view.key)!;
    expect(main.occlusion?.culled).toBeGreaterThan(0);
    expect(main.groups).toBe(20);
    const levels = () => [...service.main!.levels].join(",") + " " + [...service.main!.hidden].join(",");
    const before = levels();

    const measure = () => allocationsIn(STAGE, () => {
      for (let i = 0; i < 400; i++) step();
    });
    // Two residues are allowed, a small bounded amount: in `occlude`, the run's two clock reads (`performance.now`, its
    // number boxed here) and its call to the imported sort (Vitest's module runner: not under native ES modules); in
    // `selectLevels`, about one number a selection (not found). Everything else: nothing.
    const residue = (e: [string, number]) => /^(pass\.ts:occlude|select\.ts:selectLevels):/.test(e[0]);
    const excess = (all: [string, number][]) => all.filter((e) => !residue(e)).length > 0 || all.filter(residue).reduce((t, e) => t + e[1], 0) > 400 * RESIDUE_BYTES;
    let found = await measure();
    for (let i = 0; i < 4 && excess(found); i++) {
      await new Promise((r) => setTimeout(r, 50));
      for (let j = 0; j < 2000; j++) step();
      found = await measure();
    }
    expect(found.filter((e) => !residue(e))).toEqual([]);
    expect(found.filter(residue).reduce((t, e) => t + e[1], 0)).toBeLessThanOrEqual(400 * RESIDUE_BYTES);
    expect(levels()).toBe(before);
    expect(service.stats(service.main!.view.key)!.occlusion?.culled).toBeGreaterThan(0);
    expect(visibility.of(views[1])?.result?.view.key).toBe(`${second.gameObject.id}/camera`);
  }, 120_000);
});
