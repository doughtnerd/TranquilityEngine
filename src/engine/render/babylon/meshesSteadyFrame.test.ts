// The owner's zero-allocation goal (CPU pass 2): a steady frame of the mesh feature, nothing moving and every view choosing
// what it chose last frame, allocates nothing in `meshes.ts` or `meshBatches.ts` (the night city's profile: `prepareViews`
// about 0.8 MB and `unchanged` 0.5 MB a frame, from the views' lists, closures, Map entries and iterators). Measured with
// V8's sampling heap profiler; the same frames still draw what they drew. Before the fix these 240 frames allocated about
// 4.9 MB here (prepareViews 3.6 MB, unchanged 0.95 MB, passMeshes, endPasses, sync, flush). Rules it found: no `for…of`
// over a Map or Set in code run once a frame (V8's earlier tiers keep the iterator; `forEach` with a callback made once
// doesn't), no `length = 0` then refill (the backing store goes; `Refill` keeps it), no Map `clear` a frame (a new table).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../index";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { loadMeshes } from "../../scene/models";
import { allocationsIn } from "../../tests/allocationProfile";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { cameraView, makeView } from "../visibility/views";
import type { FeatureView } from "./feature";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";
import { Refill } from "./refill";
import { meshesInto } from "./featureIds.testSupport";

/** A small sphere as an OBJ (latitude-longitude grid), so the import makes LOD levels. */
function sphereObj(rows = 12, columns = 16): string {
  const lines = ["o Rock"];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const theta = (r / rows) * Math.PI, phi = (c / columns) * 2 * Math.PI;
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      lines.push(`v ${(x * 0.5).toFixed(5)} ${(y * 0.5).toFixed(5)} ${(z * 0.5).toFixed(5)}`, `vn ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`, `vt ${(c / columns).toFixed(5)} ${(1 - r / rows).toFixed(5)}`);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * (columns + 1) + c + 1;
      const f = (...v: number[]) => `f ${v.map((x) => `${x}/${x}/${x}`).join(" ")}`;
      if (r > 0) lines.push(f(i, i + columns + 1, i + 1));
      if (r < rows - 1) lines.push(f(i + 1, i + columns + 1, i + columns + 2));
    }
  }
  return `${lines.join("\n")}\n`;
}

const ROCK = "asset:models/rock.obj";
const THIN = "asset:materials/thin.material.json";
/** Files whose functions a steady frame must not allocate in. */
const MESH_FEATURE = /render\/babylon\/(meshes|meshBatches|viewChoices|refill)\.ts/;

describe("a steady frame of the mesh feature (CPU pass 2, zero allocation)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(sphereObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "materials/thin.material.json": { format: "myco.material@1", color: "#00ff00", instancing: "thin" },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(ROCK);
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
  });
  afterEach(() => {
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
  });

  it("allocates nothing in meshes.ts and meshBatches.ts, and draws the same", async () => {
    const camera = GameObject.create("eye").addComponent(Camera);
    camera.projection = "perspective";
    camera.fieldOfView = 90;
    // Auto-batched (thin per pass in a game, ADR 0544) and thin-batched renderers at several levels, some out of view.
    for (let i = 0; i < 60; i++) {
      const node = GameObject.create(`g${i}`);
      node.transform!.position.set((i % 10) - 5, 0, 2 + (i % 7) * 1.5 - (i % 13 === 0 ? 20 : 0));
      const g = node.addComponent(LODGroup);
      g.levels = [0.5, 0.2, 0.05];
      g.size = 1;
      g.fade = "none";
      GameObject.create(`r${i}`, { parent: node }).addBehavior(MeshRenderer, { mesh: ROCK, ...(i % 3 === 0 ? { material: THIN } : {}) });
    }
    const s = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    const main = cameraView(camera, 1080, 1080);
    const side = makeView({ key: "side/camera", kind: "camera", position: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 540, heightPx: 540, persistent: true, occlusion: false });
    const views: { view: null; visibility: typeof main; result: FeatureView["result"] }[] = [
      { view: null, visibility: main, result: null },
      { view: null, visibility: side, result: null },
    ];
    // Filled the way the renderer fills its lists (`Refill`, as `ViewObjectLists` does): kept, never truncated and regrown.
    const casterFill = new Refill<AbstractMesh>();
    const fills = [new Refill<AbstractMesh>(), new Refill<AbstractMesh>()];
    const lists = fills.map((f) => f.items);
    const casters = casterFill.items;
    /** One frame as the renderer runs it: the World, the sync, each view's visibility, the lists, the casters. */
    const frame = (): void => {
      engine.step(1 / 60);
      feature.sync(engine.world);
      views[0]!.result = s.select(main);
      views[1]!.result = s.select(side);
      const drawing = feature.prepareViews(views, s.main)!;
      for (let k = 0; k < 2; k++) {
        fills[k]!.begin();
        drawing.meshes(k, meshesInto(fills[k]!));
        fills[k]!.end();
      }
      casterFill.begin();
      feature.casters(meshesInto(casterFill));
      casterFill.end();
    };
    const drawn = () => lists.map((l) => l.map((m) => (m as Mesh).thinInstanceCount).sort((a, b) => a - b).join(",")).join(" | ") + ` | casters ${casters.length}`;
    for (let i = 0; i < 6000; i++) frame(); // levels apply, pools and lists grow; once-a-frame code reaches V8's optimising tier (earlier tiers box values and iterators)
    const before = drawn();
    expect(lists[0]!.length).toBeGreaterThan(0);
    expect(casters.length).toBeGreaterThan(0);

    const allocated = await allocationsIn(MESH_FEATURE, () => {
      for (let i = 0; i < 240; i++) frame();
    });
    expect(allocated).toEqual([]);
    expect(drawn()).toBe(before);
  });
});
