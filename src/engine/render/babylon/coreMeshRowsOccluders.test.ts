// Task B25: the mesh rows' `occluder` column. A `BabylonMeshes` feature on Babylon's NullEngine, driven as the
// renderer drives it, and a core host made with its scene's feeds, on the built module: once the occlusion stage is
// asked for and `extraction` is on, each renderer's occluder (`rendererOccluder`: what the TypeScript pass occludes
// with) is declared to the core and its first drawable row names it, the frame the renderer is made; a renderer gone
// gives its id back. Without the stage, or with `extraction` off, the column stays 0 (`coreRowsParity.test.ts` holds
// that for the default). Task B26: the view rows ask for the stage themselves, in a frame a view asks for occlusion
// (`CoreViewRows.prepare`), so the test lists a view that occludes or one that does not.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../index";
import { loadMeshes } from "../../scene/models";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { DRAWABLE, DRAWABLE_FLAGS } from "../core/abi";
import { CoreHost } from "../core/CoreHost";
import { renderCoreSwitches } from "../core/flags";
import type { SceneVisibilityTools } from "../renderPolicy";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import type { VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import { coreFeedsOf, coreMeshRowsOf } from "./coreFeeds";
import type { CoreMeshRows } from "./coreMeshRows";
import type { FeatureView } from "./feature";
import { viewFor } from "./featureIds.testSupport";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";

const CUBE = "builtin:cube";
const SPHERE = "builtin:sphere";
const NO_TOOLS: SceneVisibilityTools = { occlusion: false, freeze: false, validator: false, debug: "none", colors: { levels: [0xff0000, 0x00ff00, 0x0000ff], occluded: 0xff00ff, occluder: 0xffff00 } };
const viewOf = (occlusion: boolean): VisibilityView => makeView({ key: "a/camera", kind: "camera", position: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion });
/** A view that asks for occlusion, and one that does not. */
const OCCLUDING = viewOf(true);
const PLAIN = viewOf(false);

describe("the mesh rows' occluder column (task B25)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost;
  let rows: CoreMeshRows;
  let service: VisibilityService;
  let frames = 0;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(CUBE);
    await loadMeshes(SPHERE);
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null }, sceneVisibility: () => NO_TOOLS });
    host = await CoreHost.create(coreFeedsOf(scene));
    rows = coreMeshRowsOf(scene)!;
    service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    GameObject.create("eye").addComponent(Camera).projection = "perspective";
    frames = 0;
  });
  afterEach(() => {
    renderCoreSwitches.extraction = false;
    host.dispose();
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  /** A renderer group at z of `meshes` renderers. */
  const group = (name: string, z: number, meshes: readonly string[]): MeshRenderer[] => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    const g = node.addComponent(LODGroup);
    g.levels = [0.01];
    g.size = 1;
    return meshes.map((mesh, i) => GameObject.create(`${name}-${i}`, { parent: node }).addBehavior(MeshRenderer, { mesh }));
  };

  /** One frame as the renderer runs it; `occlude`: its view asks for occlusion, so the view rows ask for the stage. */
  const frame = (occlude: boolean): void => {
    engine.step(1 / 60);
    feature.sync(engine.world);
    const view = occlude ? OCCLUDING : PLAIN;
    const listed: FeatureView[] = [{ view: viewFor(null), camera: null, visibility: view, result: service.select(view) }];
    feature.prepareViews(listed, listed[0]!.result);
    frames++;
    expect(host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] }).refused).toBe(false);
  };

  const rowsOf = (r: MeshRenderer): number[] => {
    const d = host.table(DRAWABLE);
    const out: number[] = [];
    for (let row = 1; row < d.owner.length; row++) if (d.owner[row] === r.node.entity && d.flags[row]! & DRAWABLE_FLAGS.LIVE) out.push(row);
    return out;
  };
  const occluderOf = (row: number): number => host.table(DRAWABLE).occluder[row]!;

  it("names each renderer's occluder on its first row the frame it is made, once the stage is asked for with extraction on", () => {
    renderCoreSwitches.extraction = true;
    frame(true); // the stage asked for before any renderer: the declarations' room is asked for as they come
    const [a, b] = group("g", 5, [CUBE, CUBE]) as [MeshRenderer, MeshRenderer];
    frame(true);
    const [ra] = rowsOf(a), [rb] = rowsOf(b);
    expect(ra && rb).toBeTruthy();
    expect(occluderOf(ra!), "made this frame: named this frame").toBeGreaterThan(0);
    expect(occluderOf(rb!)).toBeGreaterThan(0);
    expect(occluderOf(ra!), "one occluder a renderer").not.toBe(occluderOf(rb!));
    expect(rows.occluders.pending).toBe(false);
    const idOfA = occluderOf(ra!);

    // A renderer gone gives its id back; the next renderer made takes it, named again on its row.
    GameObject.destroy(a.node);
    feature.release(a); // as the renderer's feature set does for a destroyed component
    frame(true);
    const [c] = group("h", 7, [SPHERE]) as [MeshRenderer];
    frame(true);
    expect(occluderOf(rowsOf(c)[0]!)).toBe(idOfA);
    expect(occluderOf(rb!), "the other renderer's row is as it was").toBeGreaterThan(0);
  });

  it("names none while the stage is not asked for or extraction is off, and names them the frame both hold", () => {
    const [a] = group("g", 5, [CUBE]) as [MeshRenderer];
    renderCoreSwitches.extraction = true;
    frame(false); // on, not asked for
    frame(false);
    const [ra] = rowsOf(a);
    expect(occluderOf(ra!)).toBe(0);
    expect(rows.occluders.pending).toBe(true);
    renderCoreSwitches.extraction = false;
    frame(true); // asked for, extraction off: not taken
    frame(true);
    expect(occluderOf(ra!)).toBe(0);
    expect(rows.occluders.pending).toBe(true);
    renderCoreSwitches.extraction = true;
    frame(true); // both: declared in the frame's write, and the row named by the declaration's callback
    expect(occluderOf(ra!)).toBeGreaterThan(0);
    expect(rows.occluders.pending).toBe(false);
  });
});
