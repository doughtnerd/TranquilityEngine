// The owner's zero-allocation rule for the render core's drawable writer (ADR 0827, task B2): a frame of the mesh
// feature with a core host running allocates nothing in the drawable writer, its parts, the table writer or the mesh
// feature's rows (`DrawableWriter.ts`, `DrawableParts.ts`, `MeshWriter.ts`, `coreMeshRows.ts`), whether nothing moves
// or a few renderers move every frame (the transform writes' hot path). Measured with V8's sampling heap profiler, in a
// file of its own so no other test has shaped the code's feedback first.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../index";
import { loadMeshes } from "../../scene/models";
import { allocationsIn } from "../../tests/allocationProfile";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { DRAWABLE } from "../core/abi";
import { CoreHost } from "../core/CoreHost";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { makeView } from "../visibility/views";
import { coreFeedsOf } from "./coreFeeds";
import type { FeatureView } from "./feature";
import { viewFor } from "./featureIds.testSupport";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";

const CUBE = "builtin:cube";
const THIN = "asset:materials/thin.material.json";
/**
 * Files whose functions a frame must not allocate in. `meshes.ts` with them: V8 names the outermost function of an
 * optimised frame, and the writer's calls are inlined into the mesh feature's change tracking (`unchanged`), so an
 * allocation in the writer is reported there.
 */
const WRITER = /render\/core\/(DrawableWriter|DrawableParts|MeshWriter)\.ts|render\/babylon\/(coreMeshRows|meshes)\.ts/;

describe("the drawable writer allocates nothing in a frame (ADR 0827, task B2)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "materials/thin.material.json": { format: "myco.material@1", color: "#00ff00", instancing: "thin" },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(CUBE);
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    host = await CoreHost.create(coreFeedsOf(scene));
  });
  afterEach(() => {
    host.dispose();
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  it("in a steady frame and in frames that move a few renderers, and writes the moves", async () => {
    GameObject.create("eye").addComponent(Camera).projection = "perspective";
    const movers: GameObject[] = [];
    for (let i = 0; i < 60; i++) {
      const node = GameObject.create(`g${i}`);
      node.transform!.position.set((i % 10) - 5, 0, 2 + (i % 7) * 1.5);
      const g = node.addComponent(LODGroup);
      g.levels = [0.5, 0.2, 0.05];
      g.size = 1;
      GameObject.create(`r${i}`, { parent: node }).addBehavior(MeshRenderer, { mesh: CUBE, ...(i % 3 === 0 ? { material: THIN } : {}) });
      if (i % 12 === 0) movers.push(node);
    }
    const service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    const visibility = makeView({ key: "a/camera", kind: "camera", position: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });
    const listed: FeatureView[] = [{ view: viewFor(null), camera: null, visibility, result: null }];
    const clock = { frame: 0, dt: 1 / 60, time: 0, origin: [0, 0, 0] };
    let moving = false;
    let step = 0;
    const frame = (): void => {
      if (moving) {
        step++;
        for (let i = 0; i < movers.length; i++) movers[i]!.transform!.position.y = (step & 7) * 0.25;
      }
      engine.step(1 / 60);
      feature.sync(engine.world);
      (listed[0] as { result: FeatureView["result"] }).result = service.select(visibility);
      feature.prepareViews(listed, listed[0]!.result);
      clock.frame++;
      clock.time = clock.frame / 60;
      host.frame(clock);
    };
    for (let i = 0; i < 3000; i++) frame(); // rows made; once-a-frame code reaches V8's optimising tier
    expect(host.diagnostics().rowsLive[DRAWABLE.id]).toBe(60);

    const steady = await allocationsIn(WRITER, () => {
      for (let i = 0; i < 200; i++) frame();
    }, { tries: 40 });
    expect(steady).toEqual([]);

    moving = true;
    for (let i = 0; i < 3000; i++) frame();
    const moves = await allocationsIn(WRITER, () => {
      for (let i = 0; i < 200; i++) frame();
    }, { tries: 40 });
    expect(moves).toEqual([]);
    // the moves were written: the movers' rows hold this frame's height
    const world = host.table(DRAWABLE).world, owner = host.table(DRAWABLE).owner;
    const y = (step & 7) * 0.25;
    let seen = 0;
    for (let row = 1; row < owner.length; row++) {
      for (let m = 0; m < movers.length; m++) {
        if (owner[row] === movers[m]!.children[0]!.entity) {
          expect(world[row * 16 + 13]).toBe(y);
          seen++;
        }
      }
    }
    expect(seen).toBe(movers.length);
    expect(host.diagnostics().staleWrites).toBe(0);
  }, 240_000);
});
