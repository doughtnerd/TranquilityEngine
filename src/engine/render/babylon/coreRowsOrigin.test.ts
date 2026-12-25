// ADR 0827, task B7 (with B12's `Transforms`): the mesh feature's drawable rows take the renderer's world matrix in
// doubles, as the World keeps it, and the host's transform part subtracts the frame's render origin there, in doubles,
// rounding once. So a row far from the world's origin is exact, and a move of the render origin (ADR 0786's rebase)
// leaves every row relative to the new origin, a hidden renderer's too, which the feature does not place again while
// it is hidden.
//
// A `BabylonMeshes` feature on Babylon's NullEngine, driven as the renderer drives it (the render space's origin
// chosen, `sync`, `prepareViews`, the core's frame with that origin), and a core host made with its scene's feeds, on
// the committed module. The host's own call of `Transforms.setOrigin` before `frame_begin` is the coordinator's line
// (`CoreHost.beginFrame`, at B7's merge): until it lands, a feed of the test's own makes the same call, from the same
// value, in its `prepare`.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../index";
import { loadMeshes } from "../../scene/models";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { DRAWABLE, DRAWABLE_FLAGS } from "../core/abi";
import { CoreHost } from "../core/CoreHost";
import { renderSpace } from "../renderOrigin";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { makeView } from "../visibility/views";
import { coreFeedsOf, offerCoreFeed } from "./coreFeeds";
import type { FeatureView } from "./feature";
import { viewFor } from "./featureIds.testSupport";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";

const CUBE = "builtin:cube";
/** A render origin far out: a multiple of the origin grid (1,024 m), as the render space chooses them. */
const FAR = 977 * 1024;

describe("the mesh feature's rows and the render origin (ADR 0827, tasks B7 and B12)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost;
  let service: VisibilityService;
  let frames = 0;
  let stop: () => void;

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
    host = await CoreHost.create(coreFeedsOf(scene));
    // the coordinator's line in `CoreHost.beginFrame`, until it lands: the frame's origin to the transform part
    stop = offerCoreFeed(scene, { part: null, prepare: (h, _c, settings) => h.transforms.setOrigin(settings.renderOrigin), write() {}, apply() {}, detach() {} });
    service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    GameObject.create("eye").addComponent(Camera).projection = "perspective";
    frames = 0;
  });
  afterEach(() => {
    stop();
    host.dispose();
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  /** One frame as the renderer runs it, with the render origin at (`ox`, 0, 0) and a view at the origin looking along +Z. */
  const frame = (ox: number): void => {
    renderSpace(engine.world).moveTo(ox, 0, 0);
    engine.step(1 / 60);
    feature.sync(engine.world);
    const visibility = makeView({ key: "a/camera", kind: "camera", position: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });
    const views: FeatureView[] = [{ view: viewFor(null), camera: null, visibility, result: service.select(visibility) }];
    feature.prepareViews(views, views[0]!.result);
    frames++;
    const o = renderSpace(engine.world).frame;
    host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [o.x, o.y, o.z] });
  };

  /** A cube in a LOD group (so the World runs the core's lists, gap G7) whose world position is (x, 0, z). */
  const cube = (name: string, x: number, z: number): MeshRenderer => {
    const node = GameObject.create(name);
    node.transform!.position.set(x, 0, z);
    const g = node.addComponent(LODGroup);
    g.levels = [0.01];
    g.size = 1;
    return GameObject.create(`${name}-mesh`, { parent: node }).addBehavior(MeshRenderer, { mesh: CUBE });
  };

  const rowOf = (r: MeshRenderer): number => {
    const d = host.table(DRAWABLE);
    for (let row = 1; row < d.owner.length; row++) if (d.owner[row] === r.node.entity && d.flags[row]! & DRAWABLE_FLAGS.LIVE) return row;
    return 0;
  };
  const translation = (row: number): number[] => {
    const w = host.table(DRAWABLE).world;
    return [w[row * 16 + 12]!, w[row * 16 + 13]!, w[row * 16 + 14]!];
  };

  it("holds a row far from the world's origin as its world position less the render origin, subtracted in doubles and rounded once; a rebase moves every row, a hidden renderer's too, and a renderer shown again is where it is", () => {
    const shown = cube("shown", FAR + 0.3, 5);
    const hidden = cube("hidden", FAR - 2.7, 7);
    frame(FAR);
    frame(FAR);
    const a = rowOf(shown), b = rowOf(hidden);
    expect(a).not.toBe(0);
    expect(b).not.toBe(0);
    // the doubles less the origin, rounded once: 0.3 is not 1,000,448.3 rounded to f32 less the origin (0.25)
    expect(translation(a)).toEqual([Math.fround(0.3), 0, 5]);
    expect(translation(b)).toEqual([Math.fround(-2.7), 0, 7]);

    hidden.enabled = false;
    frame(FAR);
    expect(rowOf(hidden), "a hidden renderer keeps its row").toBe(b);
    expect(host.table(DRAWABLE).flags[b]! & DRAWABLE_FLAGS.VISIBLE).toBe(0);

    // the camera went a grid step east: the origin moves, no renderer does
    frame(FAR + 1024);
    expect(translation(a)).toEqual([Math.fround(0.3 - 1024), 0, 5]);
    expect(translation(b), "the hidden renderer's row, which the feature does not place while it is hidden").toEqual([Math.fround(-2.7 - 1024), 0, 7]);
    frame(FAR + 1024);
    expect(translation(a)).toEqual([Math.fround(0.3 - 1024), 0, 5]);

    hidden.enabled = true;
    frame(FAR + 1024);
    expect(rowOf(hidden)).toBe(b);
    expect(translation(b)).toEqual([Math.fround(-2.7 - 1024), 0, 7]);
    expect(host.table(DRAWABLE).flags[b]! & DRAWABLE_FLAGS.VISIBLE).not.toBe(0);
    expect(host.diagnostics().staleWrites).toBe(0);
  });
});
