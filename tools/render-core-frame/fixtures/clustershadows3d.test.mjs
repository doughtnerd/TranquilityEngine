// The clustershadows3d fixture (CM3 task D8b4): its committed files are the script's, its layout holds (two balls in
// every station's frame, one out of it with its shadow in it, one mirrored), and the cluster mesh the export builds
// from its model has more than one level, so a shadow's cut has something to refine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shadowTip, stations, viewAt } from "./instances3d.mjs";
import { BALL, FIXTURE_DIR, IMPORT, MODEL, UNSEEN_SHADOW, above, ball, builtBall, differences, layoutProblems, objects } from "./clustershadows3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");

test("clustershadows3d: the committed files are the script's (node tools/render-core-frame/fixtures/clustershadows3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("clustershadows3d: the layout holds; a ball moved, the unseen one lowered into the frame, or none mirrored, does not", () => {
  assert.deepEqual(layoutProblems(), []);
  const list = objects(), [seen, mirrored, unseen] = list;
  assert.deepEqual([seen.seen, mirrored.seen, unseen.seen], [true, true, false]);
  // the unseen ball's shadow is where the script aims it, in every station's frame
  const tip = shadowTip(unseen);
  assert.ok(Math.hypot(tip[0] - UNSEEN_SHADOW[0], tip[2] - UNSEEN_SHADOW[2]) < 0.01 && Math.abs(tip[1]) < 1e-9, `${tip}`);
  for (const s of stations()) assert.ok(viewAt(s).inFrame(tip), s.name);
  const moved = layoutProblems([{ ...seen, position: [-30, 0.8, 0] }, mirrored, unseen]);
  assert.ok(moved.some((p) => /ball-seen leaves the frame/.test(p)), moved.join("; "));
  // 1 m up it stands in view over its shadow
  const lowered = layoutProblems([seen, mirrored, { ...unseen, position: above(UNSEEN_SHADOW, 1, 1.5) }]);
  assert.ok(lowered.some((p) => /ball-unseen is in the frame/.test(p)), lowered.join("; "));
  const plain = layoutProblems([seen, { ...mirrored, scale: [1.4, 1.4, 1.4] }, unseen]);
  assert.ok(plain.includes("no ball is mirrored"), plain.join("; "));
  assert.ok(layoutProblems([seen, mirrored]).includes("no ball is out of the frame"));
});

test("clustershadows3d: the model is the ball the script describes, and every ball casts", () => {
  const doc = JSON.parse(read(MODEL)), g = ball();
  assert.deepEqual(Object.keys(doc.meshes[0].primitives[0].attributes), ["POSITION", "NORMAL", "TEXCOORD_0"]);
  assert.equal(g.idx.length / 3, 2 * BALL.round * (BALL.down - 1));
  assert.equal(doc.accessors.at(-1).count, g.idx.length);
  const scene = JSON.parse(read("scenes/main.scene.json"));
  for (const o of objects()) {
    const node = scene.nodes.find((n) => n.id === o.id);
    const renderer = node.components.find((c) => c.type === "engine.MeshRenderer").data;
    assert.deepEqual([renderer.mesh, renderer.castShadows], [`asset:${MODEL}`, true], o.id);
  }
});

test("clustershadows3d: the export builds a cluster mesh of several levels", async () => {
  assert.deepEqual(JSON.parse(read(`${MODEL}.meta.json`)), IMPORT);
  const mesh = await builtBall();
  assert.ok(mesh.levels >= 3, `${mesh.levels} levels: a shadow's cut has nothing to refine`);
  assert.ok(mesh.pages.count >= 2, `${mesh.pages.count} pages: nothing streams`);
  assert.ok(mesh.pageBytes.length > 0, "no page");
}, 120_000);

test("clustershadows3d: the README names every ball and gives the harness's commands", () => {
  const readme = read("README.md");
  assert.deepEqual(objects().filter((o) => !readme.includes(`\`${o.id}\``)).map((o) => o.id), []);
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/clustershadows3d/);
});
