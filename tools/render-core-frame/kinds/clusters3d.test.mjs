// The clusters3d kind's own station against its fixture (task D8b″): `low` is where the kind says it is, and does what
// it says, by the fixture's own formulas (the camera, the strip's height, the frame).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CAMERA } from "../fixtures/basic3d.mjs";
import { RIDGE, add, inFrame, instances, place, ridgeHeight, view } from "../fixtures/clusters3d.mjs";
import { parseStations } from "../stations.mjs";
import { KIND } from "./clusters3d.mjs";

test("the station low is named beside the built-in ones, and stands on ridge-near's axis above its crests", () => {
  const stations = parseStations("scene,yaw15,low", KIND.stations);
  assert.deepEqual(stations.map((s) => s.name), ["scene", "yaw15", "low"]);
  const low = stations[2];
  assert.ok(low.says.includes("ridge-near"));
  const eye = add(CAMERA.position, low.move);
  const near = instances().find((o) => o.id === "ridge-near");
  assert.equal(eye[0], near.position[0], "on the strip's axis");
  assert.ok(eye[1] > near.position[1] + RIDGE.amplitude * 1.25, "above the strip's highest point");
  assert.ok(eye[1] < near.position[1] + RIDGE.amplitude * 1.25 + 0.5, "and not far above it");
  assert.ok(CAMERA.pitch + low.pitch > 0 && CAMERA.pitch + low.pitch <= 5, "nearly level, still looking down");
});

test("at low, the strip hides part of itself: points of its axis in the frame behind a crest, and points in plain sight", () => {
  const [low] = parseStations("low", KIND.stations);
  const v = view(low, { ...CAMERA, position: add(CAMERA.position, low.move) });
  const near = instances().find((o) => o.id === "ridge-near");
  const surface = (z) => place(near, [0, ridgeHeight(0, z), z]);
  let hidden = 0, seen = 0;
  for (let z = 0.5; z < RIDGE.length; z += 0.25) {
    const p = surface(z);
    if (p[2] <= v.eye[2] || !inFrame(v, p)) continue;
    // the sight line from the eye to `p` runs over the axis: hidden when it passes under the strip on the way
    let covered = false;
    for (let s = 0.05; s < z && !covered; s += 0.05) {
      const q = surface(s);
      const t = (q[2] - v.eye[2]) / (p[2] - v.eye[2]);
      if (t <= 0 || t >= 1) continue;
      covered = v.eye[1] + (p[1] - v.eye[1]) * t < q[1] - 0.01;
    }
    if (covered) hidden++;
    else seen++;
  }
  assert.ok(hidden >= 10, `${hidden} of the axis's points are hidden`);
  assert.ok(seen >= 10, `${seen} of the axis's points are seen`);
});
