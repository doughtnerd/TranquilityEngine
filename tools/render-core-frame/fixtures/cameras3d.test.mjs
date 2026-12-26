// The cameras3d fixture: its committed files are what fixtures/cameras3d.mjs makes; the main scene's cameras overlap
// the way task V1 needs (an inset with a background and an overlay without one, each over the main view, in depth
// order); the split scene's two halves only touch; the content is basic3d's; every asset it names is there; the README
// names every camera.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_DIR, cameras, differences, overlaps, splitCameras } from "./cameras3d.mjs";
import * as basic3d from "./basic3d.mjs";

const read = (path) => readFileSync(join(FIXTURE_DIR, path), "utf8");
const json = (path) => JSON.parse(read(path));
const assetPath = (ref) => ref.replace(/^asset:/, "");
const cameraData = (scene) => scene.nodes.flatMap((n) => n.components.filter((c) => c.type === "engine.Camera").map((c) => ({ node: n.id, ...c.data })));

test("cameras3d: the committed files are the script's (node tools/render-core-frame/fixtures/cameras3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
});

test("cameras3d: the main camera is basic3d's and its layout holds at the harness's stations", () => {
  assert.deepEqual(basic3d.layoutProblems(), []);
  const [main] = cameras();
  assert.deepEqual(main.position, basic3d.CAMERA.position);
  assert.equal(main.pitch, basic3d.CAMERA.pitch);
});

test("cameras3d: an inset with a background and an overlay without one, each over the main view, drawn after it", () => {
  const data = cameraData(json("scenes/main.scene.json"));
  assert.deepEqual(data.map((c) => c.node), ["camera", "inset-camera", "overlay-camera"]);
  // depth order is scene order, every one perspective on the canvas
  assert.deepEqual(data.map((c) => c.depth), [0, 1, 2]);
  assert.ok(data.every((c) => c.projection === "perspective" && (c.targetTexture ?? "") === ""));
  // the first camera's background is the project's; the inset's its own; the overlay has none (it does not clear)
  assert.deepEqual(data.map((c) => c.backgroundColor ?? null), [null, "#2b2f45", null]);
  const [main, inset, overlay] = cameras();
  assert.ok(overlaps(inset, main) && overlaps(overlay, main), "each over the main view: targets of its own");
  assert.ok(!overlaps(inset, overlay), "the two small views apart");
  for (const c of [inset, overlay]) {
    const [x, y] = c.viewportPosition, [w, h] = c.viewportSize;
    assert.ok(x >= 0 && y >= 0 && x + w <= 1 && y + h <= 1, `${c.name} inside the canvas`);
  }
});

test("cameras3d: the split scene's halves only touch, so they share the targets", () => {
  const data = cameraData(json("scenes/split.scene.json"));
  assert.equal(data.length, 2);
  const [left, right] = splitCameras();
  assert.ok(!overlaps(left, right));
  assert.equal(left.viewportPosition[0] + left.viewportSize[0], right.viewportPosition[0]);
});

test("cameras3d: basic3d's content, and every asset the scenes and their materials name is there", () => {
  const drawn = (scene) => scene.nodes.filter((n) => n.components.some((c) => c.type === "engine.MeshRenderer")).map((n) => n.id);
  const base = drawn(basic3d.scene());
  for (const path of ["scenes/main.scene.json", "scenes/split.scene.json"]) {
    assert.deepEqual(drawn(json(path)), base, path);
    const refs = new Set();
    const walk = (v) => {
      if (typeof v === "string" && v.startsWith("asset:")) refs.add(assetPath(v));
      else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
    };
    walk(json(path));
    for (const r of [...refs]) if (r.endsWith(".material.json")) walk(json(r));
    for (const r of refs) assert.ok(existsSync(join(FIXTURE_DIR, r)), r);
  }
});

test("cameras3d: the README names every camera", () => {
  const readme = read("README.md");
  assert.deepEqual([...cameras(), ...splitCameras()].filter((c) => !readme.includes(`\`${c.name}\``)).map((c) => c.name), []);
});
