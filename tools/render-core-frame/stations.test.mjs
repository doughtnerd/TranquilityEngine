import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATIONS, cameraOrder, cameraRect, cropImage, parseStation, parseStations } from "./stations.mjs";

test("stations: the scene's camera, a yaw, a pitch or both; anything else is refused", () => {
  assert.deepEqual(parseStation("scene"), { name: "scene", yaw: 0, pitch: 0 });
  assert.deepEqual(parseStation("yaw15"), { name: "yaw15", yaw: 15, pitch: 0 });
  assert.deepEqual(parseStation("pitch-7.5"), { name: "pitch-7.5", yaw: 0, pitch: -7.5 });
  assert.deepEqual(parseStation("yaw-30pitch10"), { name: "yaw-30pitch10", yaw: -30, pitch: 10 });
  for (const bad of ["", "yaw", "left", "pitch10yaw5", "yaw200", "pitch90"]) assert.throws(() => parseStation(bad), /station/, bad);
  assert.deepEqual(parseStations(DEFAULT_STATIONS.join(",")).map((s) => s.name), ["scene", "yaw15", "yaw-15"]);
  assert.throws(() => parseStations("scene,scene"), /twice/);
  assert.throws(() => parseStations(" , "), /no station/);
});

test("a camera's rectangle: the whole canvas, halves that share their edge exactly, origin bottom-left, clamped", () => {
  assert.deepEqual(cameraRect([0, 0], [1, 1], 1280, 720), { x: 0, y: 0, width: 1280, height: 720 });
  // Split screen on an odd width: present.rs rounds each edge, so the halves meet at one pixel column.
  const left = cameraRect([0, 0], [0.5, 1], 1281, 720), right = cameraRect([0.5, 0], [0.5, 1], 1281, 720);
  assert.equal(left.x + left.width, right.x);
  assert.equal(right.x + right.width, 1281);
  // The bottom half of the canvas is the lower rows: y counts from the top in pixels.
  assert.deepEqual(cameraRect([0, 0], [1, 0.5], 100, 100), { x: 0, y: 50, width: 100, height: 50 });
  assert.deepEqual(cameraRect([0, 0.5], [1, 0.5], 100, 100), { x: 0, y: 0, width: 100, height: 50 });
  assert.deepEqual(cameraRect([-1, 0.25], [5, 5], 100, 100), { x: 0, y: 0, width: 100, height: 75 }, "clamped into the canvas as viewportRect.ts clamps");
  assert.equal(cameraRect([0.999, 0], [0.001, 1], 100, 100), null, "covers no pixel");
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
