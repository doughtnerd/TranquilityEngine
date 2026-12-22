// ADR 0616 §3: play records what the warm-up missed, and loads warm it. The variant report hands a miss's warm
// item to the World's recorder (a script-built MeshRenderer, on Babylon's NullEngine with the real mesh feature),
// recorded items merge into the scene's warm file, `warmSet` warms the file, and `render.recordWarmUp` turns it off.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 as BVector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Color, Engine, GameObject, Material, SceneManager } from "../index";
import { MeshRenderer } from "../render/components";
import { describeDrawn } from "../render/babylon/feature";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import { BabylonMeshes } from "../render/babylon/meshes";
import { VariantReport } from "../render/babylon/warmUp";
import { _takeWarmRecords, _warmRecorder } from "../scene/warmRecorder";
import { mergeWarmFile, readWarmFile, warmFileOf, WARM_FILE_FORMAT, type WarmFile } from "../scene/warmRecording";
import { warmSet } from "../scene/warmUp";

const RED = "asset:materials/red.material.json";
const SCENE = "scenes/bay.scene.json";
const OTHER = "scenes/cove.scene.json";
const HUD = "scenes/hud.scene.json";
const files = (extra: Record<string, unknown> = {}) =>
  Assets.fromObject({
    [SCENE]: { format: "myco.scene@1", nodes: [] },
    [OTHER]: { format: "myco.scene@1", nodes: [] },
    [HUD]: { format: "myco.scene@1", nodes: [] },
    "materials/red.material.json": { format: "myco.material@1", color: "#ff0000" },
    "models/flag.obj": "o Buoy\n",
    "effects/spray.particles.json": { format: "myco.particles@1" },
    ...extra,
  });

describe("recording what the warm-up missed (ADR 0616 §3)", () => {
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let meshes: BabylonMeshes;
  let world: World;
  let now = 0;

  beforeEach(async () => {
    now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    Assets.clearSources();
    Assets.addSource(files());
    await Engine.create({ headless: true });
    await SceneManager.load(SCENE);
    world = World.require();
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    const camera = new TargetCamera("view", new BVector3(0, 2, 10), scene);
    camera.setTarget(BVector3.Zero());
    scene.activeCamera = camera;
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => true });
    meshes = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Material._resetShared();
    meshes.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
  });

  const frame = (report: VariantReport) => {
    meshes.sync(world);
    scene.render();
    report.afterRender();
  };

  it("records a script-built MeshRenderer's warm item under the scene the World loaded, blended when its material blended", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const report = new VariantReport(nullEngine, scene, (m) => describeDrawn([meshes], m), () => _warmRecorder(world));
    frame(report); // the load's own first draws: quiet
    now = 5000;
    // A script builds content from inline data (no prefab, no warm set finds it): the pirates' buoys.
    GameObject.create("Buoy").addBehavior(MeshRenderer, { mesh: "builtin:cube", material: RED, castShadows: false });
    const faded = GameObject.create("Float").addBehavior(MeshRenderer, { mesh: "builtin:sphere", material: RED });
    faded.setMaterialProperty("color", new Color(1, 1, 1, 0.5)); // a fade: the material blends
    frame(report);
    report.dispose();
    expect(_takeWarmRecords(world)).toEqual([
      {
        scene: SCENE,
        record: {
          meshes: expect.arrayContaining([
            { mesh: "builtin:cube", material: RED, castShadows: false, receiveShadows: true, blended: false },
            { mesh: "builtin:sphere", material: RED, castShadows: true, receiveShadows: true, blended: true },
          ]),
          effects: [],
          worldUI: false,
        },
      },
    ]);
    expect(_takeWarmRecords(world)).toEqual([]); // taken
  });

  it("records a missed skinned mesh's warm item under the scene, once per distinct draw (ADR 0816 §4)", () => {
    const body = { mesh: "asset:models/flag.obj#Buoy", material: RED, castShadows: true, receiveShadows: true };
    const recorder = _warmRecorder(world)!;
    recorder.miss({ skinned: body });
    recorder.miss({ skinned: { ...body } });
    recorder.miss({ skinned: { ...body, castShadows: false } });
    expect(_takeWarmRecords(world)).toEqual([{ scene: SCENE, record: { meshes: [], effects: [], worldUI: false, skinned: [body, { ...body, castShadows: false }] } }]);
  });

  it("records the last load's phase times with its scene", async () => {
    const recorder = _warmRecorder(world)!;
    const loading = SceneManager.load(SCENE);
    recorder.frame(); // the load started at 0 (the lifecycle's change also calls it)
    now = 40;
    await loading;
    now = 60;
    recorder.frame();
    const [taken] = _takeWarmRecords(world);
    expect(taken!.scene).toBe(SCENE);
    expect(Object.keys(taken!.record.phases ?? {}).length).toBeGreaterThan(0);
  });

  it("times each load under its own scene: overlapping replacing and additive loads both get theirs", async () => {
    const recorder = _warmRecorder(world)!;
    const replacing = SceneManager.load(OTHER);
    const additive = SceneManager.load(HUD, { additive: true });
    recorder.frame(); // both loads started at 0
    now = 40;
    await Promise.all([replacing, additive]);
    const taken = _takeWarmRecords(world);
    expect(taken.map((r) => r.scene).sort()).toEqual([HUD, OTHER].sort());
    for (const r of taken) expect(Object.keys(r.record.phases ?? {}).length).toBeGreaterThan(0);
  });

  it("drops a cancelled load's partial times instead of saving them under the scene still loaded", async () => {
    const recorder = _warmRecorder(world)!;
    const controller = new AbortController();
    const loading = SceneManager.load(OTHER, { signal: controller.signal });
    recorder.frame();
    now = 40;
    controller.abort();
    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    now = 60;
    recorder.frame();
    expect(_takeWarmRecords(world)).toEqual([]);
  });

  it("records nothing when the project's render.recordWarmUp is false", async () => {
    await Engine.create({ headless: true, project: { render: { recordWarmUp: false } } });
    await SceneManager.load(SCENE);
    expect(World.require().settings.render.recordWarmUp).toBe(false);
    expect(_warmRecorder(World.require())).toBeNull();
    expect(_takeWarmRecords(World.require())).toEqual([]);
  });
});

describe("the warm file (ADR 0616 §3)", () => {
  const cube = { mesh: "builtin:cube", material: RED, castShadows: true, receiveShadows: true, blended: false };
  const buoy = { mesh: "asset:models/flag.obj#Buoy", material: "", castShadows: true, receiveShadows: true, blended: false };

  it("sits beside its scene", () => {
    expect(warmFileOf("scenes/bay.scene.json")).toBe("scenes/bay.warm.json");
    expect(warmFileOf("asset:scenes/bay.scene.json")).toBe("scenes/bay.warm.json");
  });

  it("merges new items, deduped by the warm set's mesh key, and drops items whose files are gone", () => {
    const previous: WarmFile = {
      format: WARM_FILE_FORMAT,
      meshes: [cube, { ...buoy, mesh: "asset:models/gone.obj#Buoy" }, { ...cube, material: "asset:materials/gone.material.json" }],
      effects: ["effects/spray.particles.json", "effects/gone.particles.json"],
      worldUI: false,
      phases: { assets: 100 },
    };
    const present = new Set(["materials/red.material.json", "models/flag.obj", "effects/spray.particles.json"]);
    const merged = mergeWarmFile(previous, { meshes: [{ ...cube, blended: true }, buoy, buoy], effects: ["asset:effects/spray.particles.json"], worldUI: true, phases: { assets: 80, shaders: 300 } }, (f) => present.has(f));
    expect(merged).toEqual({
      format: WARM_FILE_FORMAT,
      meshes: [{ ...cube, blended: true }, buoy], // the blended cube covers the plain one
      effects: ["effects/spray.particles.json"],
      worldUI: true,
      phases: { assets: 80, shaders: 300 },
    });
    expect(readWarmFile(JSON.parse(JSON.stringify(merged)))).toEqual(merged);
    expect(readWarmFile({ format: "something@1" })).toBeNull();
  });

  it("keeps skinned meshes as items of their own: merged, deduped, read back, dropped when their files are gone (ADR 0816 §4)", () => {
    const body = { mesh: "asset:models/flag.obj#Buoy", material: RED, castShadows: true, receiveShadows: true };
    const present = new Set(["materials/red.material.json", "models/flag.obj"]);
    const previous: WarmFile = { format: WARM_FILE_FORMAT, meshes: [], effects: [], worldUI: false, skinned: [body, { ...body, mesh: "asset:models/gone.glb#Body" }] };
    const merged = mergeWarmFile(previous, { meshes: [], effects: [], worldUI: false, skinned: [{ ...body }, { ...body, materials: ["", RED] }] }, (f) => present.has(f));
    expect(merged).toEqual({ format: WARM_FILE_FORMAT, meshes: [], effects: [], worldUI: false, skinned: [body, { ...body, materials: ["", RED] }] });
    expect(readWarmFile(JSON.parse(JSON.stringify(merged)))).toEqual(merged);
    // Entries that aren't skinned meshes are dropped; a file without any has no list.
    expect(readWarmFile({ format: WARM_FILE_FORMAT, skinned: [{ material: RED }, 3, { mesh: "asset:models/flag.obj#Buoy", castShadows: false }] })!.skinned).toEqual([{ mesh: "asset:models/flag.obj#Buoy", material: "", castShadows: false, receiveShadows: true }]);
    expect(readWarmFile({ format: WARM_FILE_FORMAT })).toEqual({ format: WARM_FILE_FORMAT, meshes: [], effects: [], worldUI: false });
  });

  it("has warmSet warm a file's skinned meshes with the scene's own, skipping those whose files are missing (ADR 0816 §4)", () => {
    const body = { mesh: "asset:models/flag.obj#Buoy", material: RED, castShadows: true, receiveShadows: true };
    Assets.clearSources();
    Assets.addSource(
      files({
        [SCENE]: { format: "myco.scene@1", nodes: [{ id: "a", name: "A", components: [{ type: "engine.SkinnedMeshRenderer", data: { mesh: body.mesh, material: RED } }] }] },
        "scenes/bay.warm.json": { format: WARM_FILE_FORMAT, meshes: [], effects: [], worldUI: false, skinned: [body, { ...body, receiveShadows: false }, { ...body, material: "asset:materials/gone.material.json" }] },
      }),
    );
    expect(warmSet(SCENE).skinned).toEqual([body, { ...body, receiveShadows: false }]);
  });

  it("is warmed by warmSet like settings.preload, skipping items whose files are missing", () => {
    Assets.clearSources();
    Assets.addSource(
      files({
        "scenes/bay.warm.json": {
          format: WARM_FILE_FORMAT,
          meshes: [buoy, { ...cube, castShadows: false }, { ...cube, material: "asset:materials/gone.material.json" }],
          effects: ["effects/spray.particles.json", "effects/gone.particles.json"],
          worldUI: true,
          phases: { assets: 120, shaders: 900 },
        },
      }),
    );
    const set = warmSet(SCENE);
    expect(set.meshes).toEqual([buoy, { ...cube, castShadows: false }]);
    expect(set.effects).toEqual(["effects/spray.particles.json"]);
    expect(set.worldUI).toBe(true);
    expect(set.phases).toEqual({ assets: 120, shaders: 900 });
    // No file: nothing recorded, no phases.
    Assets.clearSources();
    Assets.addSource(files());
    expect(warmSet(SCENE)).toMatchObject({ meshes: [], effects: [], worldUI: false });
    expect(warmSet(SCENE).phases).toBeUndefined();
  });
});
