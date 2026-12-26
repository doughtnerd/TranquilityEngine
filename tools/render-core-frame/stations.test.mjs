import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATIONS, MAX_OWN_SETS, cameraOrder, cameraRect, cameraTextureSize, cropImage, ownSets, parseStation, parseStations, rectsOverlap } from "./stations.mjs";

test("stations: the scene's camera, a yaw, a pitch or both; anything else is refused", () => {
  assert.deepEqual(parseStation("scene"), { name: "scene", yaw: 0, pitch: 0 });
  assert.deepEqual(parseStation("yaw15"), { name: "yaw15", yaw: 15, pitch: 0 });
  assert.deepEqual(parseStation("pitch-7.5"), { name: "pitch-7.5", yaw: 0, pitch: -7.5 });
  assert.deepEqual(parseStation("yaw-30pitch10"), { name: "yaw-30pitch10", yaw: -30, pitch: 10 });
  for (const bad of ["", "yaw", "left", "pitch10yaw5", "yaw200", "pitch90"]) assert.throws(() => parseStation(bad), /station/, bad);
  assert.deepEqual(parseStations(DEFAULT_STATIONS.join(",")).map((s) => s.name), ["scene", "yaw15"]);
  assert.throws(() => parseStations("scene,scene"), /twice/);
  assert.throws(() => parseStations(" , "), /no station/);
  assert.throws(() => parseStation("constructor"), /not a station/, "an own station is the kind's own key, not an object's");
});

test("a kind's own stations: named in its file, listed beside the built-in ones, checked", () => {
  const own = { near: { move: [0, 0, 12], says: "the LOD group's first level" }, high: { move: [0, 20, 0], pitch: 30, says: "the cells from above" } };
  assert.deepEqual(parseStation("near", own), { name: "near", yaw: 0, pitch: 0, move: [0, 0, 12], says: "the LOD group's first level" });
  assert.deepEqual(parseStations("scene,near,high,yaw15", own).map((s) => [s.name, s.pitch, s.move ?? null]), [["scene", 0, null], ["near", 0, [0, 0, 12]], ["high", 30, [0, 20, 0]], ["yaw15", 0, null]]);
  assert.throws(() => parseStations("near"), /not a station/, "another kind's station is no station here");
  assert.throws(() => parseStation("yaw15", { yaw15: { says: "x" } }), /built-in/);
  assert.throws(() => parseStation("scene", { scene: { says: "x" } }), /built-in/);
  assert.throws(() => parseStation("far", { far: { move: [0, 0], says: "x" } }), /move/);
  assert.throws(() => parseStation("far", { far: { pitch: 95, says: "x" } }), /pitch/);
  assert.throws(() => parseStation("far", { far: { move: [0, 0, 1] } }), /says nothing/);
});

test("a camera's rectangle: the whole canvas, origin bottom-left, clamped", () => {
  assert.deepEqual(cameraRect([0, 0], [1, 1], 1280, 720), { x: 0, y: 0, width: 1280, height: 720 });
  // The bottom half of the canvas is the lower rows: y counts from the top in pixels.
  assert.deepEqual(cameraRect([0, 0], [1, 0.5], 100, 100), { x: 0, y: 50, width: 100, height: 50 });
  assert.deepEqual(cameraRect([0, 0.5], [1, 0.5], 100, 100), { x: 0, y: 0, width: 100, height: 50 });
  assert.deepEqual(cameraRect([-1, 0.25], [5, 5], 100, 100), { x: 0, y: 0, width: 100, height: 75 }, "clamped into the canvas as viewportRect.ts clamps");
  assert.equal(cameraRect([0.999, 0], [0.001, 1], 100, 100), null, "covers no pixel");
  assert.equal(cameraRect([0.2, 0.2], [0, 0.5], 100, 100), null, "0.001 of 100 pixels floors to none");
});

test("a camera's rectangle is Babylon's: x, y, width and height each floored on its own (rect.rs view_pixels)", () => {
  // The cameras3d fixture's inset on 1280 x 720: 844.8 + 409.6 across, 446.4 + 244.8 up from the bottom.
  assert.deepEqual(cameraRect([0.66, 0.62], [0.32, 0.34], 1280, 720), { x: 844, y: 30, width: 409, height: 244 });
  // Its overlay: 25.6 + 384 across, 28.8 + 244.8 up.
  assert.deepEqual(cameraRect([0.02, 0.04], [0.3, 0.34], 1280, 720), { x: 25, y: 448, width: 384, height: 244 });
  // Split screen on an odd width: 640.5 floored on both sides, so the halves never overlap and the last column is drawn by neither.
  const left = cameraRect([0, 0], [0.5, 1], 1281, 720), right = cameraRect([0.5, 0], [0.5, 1], 1281, 720);
  assert.deepEqual(left, { x: 0, y: 0, width: 640, height: 720 });
  assert.deepEqual(right, { x: 640, y: 0, width: 640, height: 720 });
  // rect.rs's cases: halves of 641, the top half of a 101-row canvas (rows 1 to 51), a quarter.
  assert.deepEqual(cameraRect([0.5, 0], [0.5, 1], 641, 360), { x: 320, y: 0, width: 320, height: 360 });
  assert.deepEqual(cameraRect([0, 0.5], [1, 0.5], 10, 101), { x: 0, y: 1, width: 10, height: 50 });
  assert.deepEqual(cameraRect([0.75, 0], [0.25, 0.25], 400, 200), { x: 300, y: 150, width: 100, height: 50 });
  // An edge whole in doubles stays whole through the core's f32 rectangle (rect.rs SNAP): 0.7 as f32 times 1000 is 699.99999.
  assert.deepEqual(cameraRect([0.7, 0], [0.3, 1], 1000, 10), { x: 700, y: 0, width: 300, height: 10 });
  assert.deepEqual(cameraRect([0.1, 0.1], [0.7, 0.7], 1000, 1000), { x: 100, y: 200, width: 700, height: 700 });
  // A fraction a hair under a whole pixel by more than the snap is floored: 0.3333 x 300 = 99.99.
  assert.deepEqual(cameraRect([0, 0], [0.3333, 1], 300, 10), { x: 0, y: 0, width: 99, height: 10 });
});

test("a camera's own texture: each side of its rectangle rounded half up, at least a pixel (rect.rs view_target_size)", () => {
  assert.deepEqual(cameraTextureSize([0.66, 0.62], [0.32, 0.34], 1280, 720), { width: 410, height: 245 });
  assert.deepEqual(cameraTextureSize([0.02, 0.04], [0.3, 0.34], 1280, 720), { width: 384, height: 245 });
  assert.deepEqual(cameraTextureSize([0, 0], [0.5, 0.5], 641, 361), { width: 321, height: 181 });
  assert.deepEqual(cameraTextureSize([0, 0], [0.0015, 1], 1000, 10), { width: 2, height: 10 });
  assert.equal(cameraTextureSize([0.2, 0.2], [0, 0.5], 100, 100), null);
});

test("the core's own-target rule (scene.rs own_sets): a camera over an earlier one gets the next set; touching is no overlap", () => {
  const at = (p, s, w = 640, h = 360) => cameraRect(p, s, w, h);
  const WHOLE = at([0, 0], [1, 1]), LEFT = at([0, 0], [0.5, 1]), RIGHT = at([0.5, 0], [0.5, 1]), INSET = at([0.625, 0.5], [0.25, 0.25]);
  assert.deepEqual(ownSets([LEFT, RIGHT]), [0, 0]);
  assert.deepEqual(ownSets([cameraRect([0, 0], [0.5, 1], 641, 361), cameraRect([0.5, 0], [0.5, 1], 641, 361)]), [0, 0]);
  assert.deepEqual(ownSets([WHOLE, INSET]), [0, 1]);
  assert.deepEqual(ownSets([INSET, WHOLE]), [0, 1], "the order is the cameras'");
  assert.deepEqual(ownSets([LEFT, at([0.1, 0.1], [0.3, 0.3]), at([0.2, 0.2], [0.1, 0.1]), at([0.75, 0], [0.25, 0.25])]), [0, 1, 2, 0]);
  assert.deepEqual(ownSets([null, WHOLE, INSET]), [0, 0, 1], "a camera with no pixel is no camera");
  assert.deepEqual(ownSets(Array(MAX_OWN_SETS + 2).fill(WHOLE)), [0, 1, 2, 3, 4, 5, 6, 0], "past the sets a camera shares");
  // cameras3d: the main view, the inset over it, the overlay over it (the two small views do not overlap each other).
  const fixture = [[[0, 0], [1, 1]], [[0.66, 0.62], [0.32, 0.34]], [[0.02, 0.04], [0.3, 0.34]]].map(([p, s]) => cameraRect(p, s, 1280, 720));
  assert.deepEqual(ownSets(fixture), [0, 1, 2]);
  assert.equal(rectsOverlap(fixture[1], fixture[2]), false);
});

test("a camera's part of a shared target is cut out row by row; all of it is the image itself", () => {
  const image = { width: 4, height: 3, channels: 2, sample: "f32", data: Float32Array.from({ length: 24 }, (_, i) => i) };
  assert.equal(cropImage(image, { x: 0, y: 0, width: 4, height: 3 }), image);
  const part = cropImage(image, { x: 1, y: 1, width: 2, height: 2 });
  assert.deepEqual([part.width, part.height, part.channels, part.sample], [2, 2, 2, "f32"]);
  assert.deepEqual([...part.data], [10, 11, 12, 13, 18, 19, 20, 21]);
  assert.ok(part.data instanceof Float32Array);
  assert.throws(() => cropImage(image, { x: 3, y: 0, width: 2, height: 1 }), /not inside/);
});

test("the renderers' camera order: canvas cameras by depth, ties in the World's order; render-texture cameras left out", () => {
  assert.deepEqual(cameraOrder([{ depth: 1 }, { depth: 0 }, { depth: 0, target: "rt.rendertexture.json" }, { depth: 0 }]), [1, 3, 0]);
  assert.deepEqual(cameraOrder([{}]), [0]);
});
