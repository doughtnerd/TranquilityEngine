// ADR 0827, gap G7 (task B7): a World with no `engine.LODGroup` has no visibility service, so the mesh feature never
// lists its views and the render core lists nothing in it. With `Graphics.renderCore.extraction` on there, the host
// said its feed was "not built (task P5)", which is false: the feature says once, in its own words, why nothing is
// listed, and changes nothing else (the frame's capacities are the ones it asks for with the switch off).
//
// A `BabylonMeshes` feature on Babylon's NullEngine, synced as the renderer syncs it (in such a World the renderer
// never calls `prepareViews`), and a core host made with its scene's feeds, on the committed module.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Graphics, Material, SceneManager } from "../../index";
import { loadMeshes } from "../../scene/models";
import { LODGroup, MeshRenderer } from "../components";
import { CoreHost, type FrameCapacities } from "../core/CoreHost";
import { VISIBILITY_SERVICE_ID } from "../visibility/service";
import { coreFeedsOf, offerCoreFeed } from "./coreFeeds";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";

const CUBE = "builtin:cube";

describe("a World with no LOD group and the render core's lists (ADR 0827, gap G7)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost | null = null;
  let frames = 0;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(CUBE);
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    GameObject.create("box").addBehavior(MeshRenderer, { mesh: CUBE });
    frames = 0;
  });
  afterEach(() => {
    host?.dispose();
    host = null;
    Graphics.renderCore.extraction = false;
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  /** One frame as the renderer runs it in a World with no visibility stage: the World stepped and synced, the core's frame. */
  const frame = (): void => {
    engine.step(1 / 60);
    feature.sync(engine.world);
    frames++;
    host?.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] });
  };

  /** The capacities every frame asks for, as the last feed sees them. */
  const asked = (into: string[]): (() => void) =>
    offerCoreFeed(scene, { part: null, prepare: (_h, c: FrameCapacities) => void into.push(JSON.stringify(c)), write() {}, apply() {}, detach() {} });

  it("says once that the World lists nothing in the core because it has no LOD group, never that a feed is not built, and asks for nothing more", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const off: string[] = [];
    let stop = asked(off);
    host = await CoreHost.create(coreFeedsOf(scene));
    for (let i = 0; i < 4; i++) frame();
    stop();

    Graphics.renderCore.extraction = true;
    const on: string[] = [];
    stop = asked(on);
    for (let i = 0; i < 6; i++) frame();
    stop();
    const said = warn.mock.calls.map((c) => String(c[0]));
    expect(said.filter((m) => m.includes("not built")), "the host's words, which are false here").toEqual([]);
    const ours = said.filter((m) => m.includes("Graphics.renderCore.extraction"));
    expect(ours).toHaveLength(1);
    expect(ours[0]).toContain("no LOD group");
    expect(ours[0]).toContain("lists nothing");
    expect(new Set(off.slice(1)).size, "a steady frame's capacities, switch off").toBe(1);
    expect(new Set(on), "every frame's capacities, switch on").toEqual(new Set([off.at(-1)]));
  });

  it("takes its word back once the World has a LOD group: the feature lists its views through the core again", async () => {
    Graphics.renderCore.extraction = true;
    host = await CoreHost.create(coreFeedsOf(scene));
    frame();
    const parts = (): (string | null)[] => coreFeedsOf(scene).map((f) => f.part);
    expect(parts().filter((p) => p === "extraction")).toHaveLength(1);
    GameObject.create("group").addComponent(LODGroup);
    await _startWorldService(engine.world, VISIBILITY_SERVICE_ID);
    frame();
    expect(parts().filter((p) => p === "extraction"), "no feed stands in once the World has a visibility service").toHaveLength(0);
  });
});
