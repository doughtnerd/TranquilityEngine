/**
 * What the mesh feature's per-frame list work costs with `Graphics.renderCore.extraction` off and on (ADR 0827; the
 * proof's task P5). A plain Vitest file, never part of `npm test` (whose include is `*.test.ts`) or of
 * `npm run bench` (`bench/**`). Run it on an idle machine (the file's name first, the flag after):
 *
 *   npx vitest run --config tools/render-core-proof/writer.vitest.config.mts batchFeed.bench --disable-console-intercept
 *
 * **The scene.** N mesh renderers (cubes and spheres in three materials: six batches, a sixth of them not casting)
 * on a grid in front of one view, which sees most of them; the passes are the view's and the casters'. The feature is
 * a `BabylonMeshes` on Babylon's NullEngine, driven as the renderer drives it (`sync`, `prepareViews`); with the
 * switch on its batches draw from the core's lists (`coreBatchFeed.ts`), on the committed module.
 *
 * **The frames.** Each line is one kind of frame, run 80 times after 40 of warm-up: nothing moved; 1 % of the
 * renderers moved (spread over the batches, so every batch's buffers are uploaded); every renderer moved.
 *
 * **The figures.** The median time of `prepareViews` (where the feature lists its views and fills its batches'
 * buffers, and, with the switch on, where it runs the core's frame: the feeds' writes, `plan`, and this feed's
 * copies) and of `sync` (where a moved renderer is noticed, the same in both arms but for the mark its row gets), in
 * milliseconds. NullEngine's buffer upload is a no-op, in both arms. The file prints its table and asserts nothing
 * about time.
 */
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { test } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Graphics, Material, SceneManager } from "../../index";
import { coreFeedsOf, coreFramePlannedAt, offerCoreFeed } from "../babylon/coreFeeds";
import type { FeatureView } from "../babylon/feature";
import { BabylonMaterialLibrary } from "../babylon/materialLibrary";
import { BabylonMeshes } from "../babylon/meshes";
import { Camera, MeshRenderer } from "../components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { makeView } from "../visibility/views";
import { CoreHost } from "./CoreHost";

const SIZES = [2_000, 20_000];
const WARM_UP = 40;
const FRAMES = 80;
const KINDS = [
  { name: "nothing moved", share: 0 },
  { name: "1 % moved", share: 0.01 },
  { name: "100 % moved", share: 1 },
] as const;
const MATERIALS = ["asset:materials/a.material.json", "asset:materials/b.material.json", "asset:materials/c.material.json"];

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1]!;

interface Reading {
  /** The switch-on arm's `prepareViews`: before the rows are written, the writes, `plan`, the batch feed's copies, and what follows them. */
  split: number[];
  lists: number;
  sync: number;
  instances: number;
  coreFrames: number;
}

/** One arm: the scene of `count` renderers with the switch `on`, each kind of frame in turn. */
async function arm(count: number, on: boolean): Promise<Reading[]> {
  Graphics.renderCore.extraction = on;
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "scenes/empty.scene.json": { format: "myco.scene@5", nodes: [] },
      "materials/a.material.json": { format: "myco.material@1", color: "#00ff00" },
      "materials/b.material.json": { format: "myco.material@1", color: "#ff0000" },
      "materials/c.material.json": { format: "myco.material@1", color: "#0000ff" },
    }),
  );
  const engine = await Engine.create({ headless: true });
  await SceneManager.load("scenes/empty.scene.json");
  const nullEngine = new NullEngine();
  const scene = new BabylonScene(nullEngine);
  const lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
  const feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
  const service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
  GameObject.create("eye").addComponent(Camera).projection = "perspective";
  const side = Math.ceil(Math.sqrt(count));
  const nodes: GameObject[] = [];
  for (let i = 0; i < count; i++) {
    const node = GameObject.create(`r${i}`);
    node.transform!.position.set(((i % side) / side - 0.5) * 120, 0, 4 + (Math.floor(i / side) / side) * 120);
    node.addBehavior(MeshRenderer, { mesh: i % 2 ? "builtin:cube" : "builtin:sphere", material: MATERIALS[i % 3]!, castShadows: i % 6 !== 0 });
    nodes.push(node);
  }
  const visibility = makeView({ key: "a/camera", kind: "camera", position: [0, 30, -20], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });
  const views: { camera: null; visibility: typeof visibility; result: FeatureView["result"] }[] = [{ camera: null, visibility, result: null }];
  let host: CoreHost | null = null;
  let coreFrames = 0, listsMs = 0, syncMs = 0, frames = 0;
  // Where the switch-on arm's time goes: a feed of the bench's own, run after the feature's rows' feed and before the
  // batch feed, notes the time at each of its three calls.
  const at = { prepare: 0, write: 0, apply: 0, copied: 0 };
  offerCoreFeed(scene, { part: null, prepare: () => void (at.prepare = performance.now()), write: () => void (at.write = performance.now()), apply: () => void (at.apply = performance.now()), detach() {} });
  const parts = { before: 0, write: 0, plan: 0, copies: 0, after: 0 };
  const frame = (share: number): void => {
    frames++;
    if (share > 0) {
      const step = Math.round(1 / share);
      for (let i = frames % step; i < count; i += step) nodes[i]!.transform!.position.y = (frames % 7) * 0.01;
    }
    engine.step(1 / 60);
    let t = performance.now();
    feature.sync(engine.world);
    syncMs = performance.now() - t;
    views[0]!.result = service.select(visibility);
    t = performance.now();
    feature.prepareViews(views, views[0]!.result);
    const end = performance.now();
    listsMs = end - t;
    if (host === null) return;
    const time = engine.world.time;
    if (coreFramePlannedAt(scene) === time.frameCount) {
      coreFrames++;
      parts.before = at.prepare - t;
      parts.write = at.write - at.prepare;
      parts.plan = at.apply - at.write;
      parts.copies = at.copied - at.apply;
      parts.after = end - at.copied;
    } else host.frame({ frame: time.frameCount, dt: time.deltaTime, time: time.time, origin: [0, 0, 0] });
  };
  frame(0);
  // offered after the batch feed (which the feature offered in the first frame): the time its copies end
  offerCoreFeed(scene, { part: null, prepare() {}, write() {}, apply: () => void (at.copied = performance.now()), detach() {} });
  if (on) host =await CoreHost.create(coreFeedsOf(scene)); // as the renderer: after the first frame's views are listed
  const readings: Reading[] = [];
  for (const kind of KINDS) {
    for (let f = 0; f < WARM_UP; f++) frame(kind.share);
    const lists: number[] = [], sync: number[] = [], split: number[][] = [[], [], [], [], []];
    const before = coreFrames;
    for (let f = 0; f < FRAMES; f++) {
      frame(kind.share);
      lists.push(listsMs);
      sync.push(syncMs);
      [parts.before, parts.write, parts.plan, parts.copies, parts.after].forEach((ms, i) => split[i]!.push(ms));
    }
    const drawn: { thinInstanceCount?: number; name: string }[] = [];
    feature.casters(drawn as never[]);
    readings.push({ split: split.map(median), lists: median(lists), sync: median(sync), instances: drawn.reduce((n, mesh) => n + (mesh.thinInstanceCount ?? 0), 0), coreFrames: coreFrames - before });
  }
  host?.dispose();
  Graphics.renderCore.extraction = false;
  Material._resetShared();
  feature.dispose();
  lib.dispose();
  scene.dispose();
  nullEngine.dispose();
  engine.dispose();
  Assets.clearSources();
  return readings;
}

test("the mesh feature's list work, switch off and on (a reading, not a gate)", async () => {
  const lines: string[] = [];
  for (const count of SIZES) {
    const off = await arm(count, false);
    const on = await arm(count, true);
    KINDS.forEach((kind, k) => {
      const a = off[k]!, b = on[k]!;
      lines.push(
        `${String(count).padStart(6)}  ${kind.name.padEnd(14)}  off: lists ${a.lists.toFixed(3)} ms, sync ${a.sync.toFixed(3)} ms   on: lists ${b.lists.toFixed(3)} ms, sync ${b.sync.toFixed(3)} ms   (casters drawn: ${a.instances} off, ${b.instances} on; core frames ${b.coreFrames}/${FRAMES})`,
        `${"".padStart(24)}on, by part: before the writes ${b.split[0]!.toFixed(3)}, frame_begin and the rows' writes ${b.split[1]!.toFixed(3)}, plan ${b.split[2]!.toFixed(3)}, the batch feed's copies ${b.split[3]!.toFixed(3)}, the rest of prepareViews ${b.split[4]!.toFixed(3)}`,
      );
    });
  }
  console.log(`\nprepareViews ("lists") and sync, median of ${FRAMES} frames, one view and the casters:\n${lines.join("\n")}\n`);
});
