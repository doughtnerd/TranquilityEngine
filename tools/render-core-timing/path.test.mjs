import assert from "node:assert/strict";
import { test } from "node:test";
import { PATH, catmullRom, forwardOfQuaternion, orbitOf, poseAt } from "./path.mjs";

const standalone = (f) => new Function(`return (${f.toString()})`)();
const near = (a, b, eps = 1e-9) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < eps, `${a} against ${b}`));

const points = [
  [0, 2, 0],
  [0, 2, 10],
  [10, 4, 20],
  [20, 4, 20],
];

test("the bench's constants", () => {
  assert.deepEqual({ ...PATH }, { node: "BenchPath", lookAhead: 0.01, orbitRadius: 30 });
});

test("the spline passes through its control points at their places", () => {
  near(catmullRom(points, 0), points[0]);
  near(catmullRom(points, 1 / 3), points[1]);
  near(catmullRom(points, 2 / 3), points[2]);
  near(catmullRom(points, 1), points[3]);
  near(catmullRom(points, -1), points[0]);
  near(catmullRom(points, 2), points[3]);
});

test("the pose looks along the path, a little ahead", () => {
  const p = poseAt({ points }, 0, PATH.lookAhead);
  near(p.at, points[0]);
  assert.ok(Math.abs(p.yaw) < 0.05, `the first stretch runs along +Z: yaw ${p.yaw}`);
  assert.ok(Math.abs(p.pitch) < 0.05, `about level: pitch ${p.pitch}`);
});

test("at the end of the path it keeps looking the way the path went (benchCamera.ts splinePose)", () => {
  const p = poseAt({ points }, 1, PATH.lookAhead);
  near(p.at, points[3]);
  assert.ok(Math.abs(p.yaw - Math.PI / 2) < 0.05, `the last stretch runs along +X: yaw ${p.yaw}`);
});

test("a pose that looks up pitches negative (positive pitch looks down, as aimCamera)", () => {
  const up = poseAt({ points: [[0, 0, 0], [0, 10, 10]] }, 0, 0.5);
  assert.ok(up.pitch < 0);
});

test("the fallback orbit: centred the radius ahead of the camera, starting where the camera is", () => {
  const forward = forwardOfQuaternion([0, 0, 0, 1]);
  near(forward, [0, 0, 1]);
  const o = orbitOf([5, 3, 0], forward, 30);
  near(o.centre, [5, 3, 30]);
  assert.equal(o.height, 3);
  const start = poseAt({ orbit: o }, 0, PATH.lookAhead);
  near(start.at, [5, 3, 0]);
  assert.ok(Math.abs(start.yaw) < 1e-9, "looking at the centre, along +Z");
  const half = poseAt({ orbit: o }, 0.5, PATH.lookAhead);
  near(half.at, [5, 3, 60], 1e-9);
});

test("the path's functions run as source text (the page gets them so)", () => {
  assert.deepEqual(standalone(poseAt)({ points }, 0.4, 0.01), poseAt({ points }, 0.4, 0.01));
  assert.deepEqual(standalone(orbitOf)([1, 2, 3], [1, 0, 0], 30), orbitOf([1, 2, 3], [1, 0, 0], 30));
  assert.deepEqual(standalone(forwardOfQuaternion)([0, 0.7071, 0, 0.7071]), forwardOfQuaternion([0, 0.7071, 0, 0.7071]));
  assert.deepEqual(standalone(catmullRom)(points, 0.3), catmullRom(points, 0.3));
});
