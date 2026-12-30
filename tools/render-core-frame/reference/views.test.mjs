// The scene reference's projections (task H6) against the views Babylon's generators make for the seeded cases the
// core's own plan is pinned to (`native/render/testdata/shadows/vectors.txt`, render-plan's `tests/shadow_plan.rs`):
// the perspective spot map and the cube face to the bit; the orthographic cascade within the differences the core
// states (render-plan's `tests/babylon_tie/mod.rs`, whose bounds these are: the ball from the lens and the splits, S4,
// and the room at both ends of the depth range, S3); and the cascade cache's placement.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CascadePlacement, bigEnough, boxInPlanes, cascade, cascadeNormalBias, casterBox, fitDirectionalShadow, kernelTexels, lightDirection, plainView, pointFace, shadowMaxZ, splits, spotView, LOCAL_SHADOW_NEAR } from "./views.mjs";
import { transformCoordinates, worldMatrix } from "./matrix.mjs";

const VECTORS = readFileSync(fileURLToPath(new URL("../../../native/render/testdata/shadows/vectors.txt", import.meta.url)), "utf8");
const lines = VECTORS.split(/\r?\n/).filter((l) => l && !l.startsWith("#"));

const bits = (hex) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(parseInt(hex, 16) >>> 0);
  return b.readFloatBE(0);
};
/** The shortest decimal that rounds to the f32 `x` (the core's `decimal`: the number the host wrote). */
const decimal = (x) => {
  for (let p = 1; p <= 9; p++) {
    const d = Number(x.toPrecision(p));
    if (Math.fround(d) === x) return d;
  }
  return x;
};
const same = (got, want, what) => {
  for (let i = 0; i < 16; i++) assert.equal(got[i], want[i], `${what}: element ${i} is ${got[i]}, Babylon's ${want[i]}`);
};

/** An orthographic light view's box: along each of the light's axes, that axis and the box's two ends in metres. */
const ends = (m) => [0, 1, 2].map((a) => {
  const row = [m[a], m[4 + a], m[8 + a]], s = Math.hypot(...row);
  return { axis: row.map((v) => v / s), lo: ((a < 2 ? -1 : 0) - m[12 + a]) / s, hi: (1 - m[12 + a]) / s };
});

/** Asserts that cascade `got` is Babylon's `want` within the stated differences (`off_babylon` of `babylon_tie/mod.rs`). */
function nearBabylon(got, want, far, size, what) {
  const g = ends(got), w = ends(want);
  const wide = (e) => (e.hi - e.lo) / 2, middle = (e) => (e.hi + e.lo) / 2;
  const radius = wide(w[0]) / 1.1, error = 0.002 * far, fit = 1.1 * (1 / 16 + 0.002 * radius), texel = (2 * wide(w[0])) / size;
  for (let a = 0; a < 3; a++) for (let k = 0; k < 3; k++) assert.ok(Math.abs(g[a].axis[k] - w[a].axis[k]) <= 1e-6, `${what}: axis ${a}`);
  for (let a = 0; a < 2; a++) {
    assert.ok(Math.abs(wide(g[a]) - wide(w[a])) <= fit, `${what}: half-width ${wide(g[a])}, Babylon's ${wide(w[a])}`);
    assert.ok(Math.abs(middle(g[a]) - middle(w[a])) <= error + texel, `${what}: middle ${middle(g[a])}, Babylon's ${middle(w[a])}`);
  }
  for (const out of [w[2].lo - g[2].lo, g[2].hi - w[2].hi]) {
    assert.ok(out >= -(error + fit) && out <= 0.1 * radius + error + fit, `${what}: the depth range ends ${out} m past Babylon's, radius ${radius}`);
  }
}

test("each cascade is Babylon's cascaded generator's within the stated differences (orthographic projection)", () => {
  let cases = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("cascade_case")) continue;
    const cam = lines[++i].split(" ").slice(1).map(bits);
    const sun = lines[++i].split(" ").slice(1);
    const box = lines[++i].split(" ").slice(1).map(bits);
    const view = Float32Array.from(cam.slice(0, 16));
    const e = (k) => view[k];
    const eye = [-(e(12) * e(0) + e(13) * e(1) + e(14) * e(2)), -(e(12) * e(4) + e(13) * e(5) + e(14) * e(6)), -(e(12) * e(8) + e(13) * e(9) + e(14) * e(10))];
    const followed = { view, eye, near: decimal(cam[18]), far: decimal(cam[19]), sx: cam[16], sy: cam[17], orthographic: false };
    const dir = sun.slice(0, 3).map(bits);
    const size = 2 ** Number(sun[3]), count = Number(sun[4]), lambda = decimal(bits(sun[5])), distance = bits(sun[6]), pcss = sun[7] === "1";
    const maxZ = shadowMaxZ(distance, followed.near, followed.far);
    const parts = splits(followed.near, followed.far, maxZ, lambda, count);
    for (let k = 0; k < count; k++) {
      const want = lines[++i].split(" ").slice(2).map(bits);
      const got = cascade(followed, { split: parts[k], lightDir: lightDirection(dir), mapSize: size, casters: [box.slice(0, 3), box.slice(3, 6)], pcss, guard: true });
      nearBabylon(got.transform, want.slice(0, 16), parts[k].farZ, size, `cascade ${k} (case ${cases})`);
      // the normal bias the core writes for the cascade (mod.rs `cascade_normal_bias`, PCF at softness 0.3 or PCSS)
      assert.ok(cascadeNormalBias(Math.fround(0.02), got.projection[0], size, kernelTexels(0.3, pcss)) > 0.02);
    }
    cases++;
  }
  assert.ok(cases >= 20, `${cases} cases`);
});

test("each spot map and point face is Babylon's shadow generator's, to the bit (perspective, cube faces); the cube's layers in WebGPU's order", () => {
  // Babylon numbers its faces +X, -X, -Y, +Y, +Z, -Z and leans its two poles off the world's axis by a hair
  const ofBabylon = [0, 1, 3, 2, 4, 5];
  let spots = 0, points = 0;
  for (let i = 0; i < lines.length; i++) {
    const spot = lines[i].startsWith("spot_case");
    if (!spot && !lines[i].startsWith("point_case")) continue;
    const w = lines[i].split(" ").slice(2);
    const pos = w.slice(0, 3).map(bits), range = bits(w[3]);
    const faces = spot ? 1 : 6;
    for (let f = 0; f < faces; f++) {
      const want = lines[++i].split(" ").slice(2).map(bits);
      const got = spot ? spotView(pos, w.slice(4, 7).map(bits), bits(w[7]), LOCAL_SHADOW_NEAR, range) : pointFace(pos, ofBabylon[f], LOCAL_SHADOW_NEAR, range);
      if (spot || (f !== 2 && f !== 3)) same(got.transform, want, `${spot ? "spot" : "point"} case, face ${f}`);
      else got.transform.forEach((v, k) => assert.ok(Math.abs(v - want[k]) <= 2e-6 * Math.max(1, Math.abs(want[k])), `point case, face ${f}, ${k}: ${v} against ${want[k]}`));
    }
    if (spot) spots++;
    else points++;
  }
  assert.ok(spots >= 5 && points >= 5, `${spots} spot and ${points} point cases`);
});

test("a cube face looks along +X, -X, +Y, -Y, +Z, -Z, and is laid out as a cube lookup reads it", () => {
  const light = [1, 2, 3];
  // each face's axis, and the axes WebGPU's cube lookup calls s (to the right) and t (down)
  const faces = [
    [[1, 0, 0], [0, 0, -1], [0, -1, 0]],
    [[-1, 0, 0], [0, 0, 1], [0, -1, 0]],
    [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, -1, 0], [1, 0, 0], [0, 0, -1]],
    [[0, 0, 1], [1, 0, 0], [0, -1, 0]],
    [[0, 0, -1], [-1, 0, 0], [0, -1, 0]],
  ];
  faces.forEach(([axis, s, t], f) => {
    for (const [u, v] of [[0, 0], [0.5, 0], [0, 0.5], [-0.9, 0.3]]) {
      const at = [0, 1, 2].map((a) => light[a] + axis[a] + u * s[a] + v * t[a]);
      const p = transformCoordinates(at, pointFace(light, f, 0.05, 5).transform);
      assert.ok(Math.abs(p[0] - u) < 1e-6 && Math.abs(p[1] + v) < 1e-6 && p[2] > 0 && p[2] < 1, `face ${f}: ${p}`);
    }
  });
});

test("the plain map's box is centred on the camera's frustum out to the distance, snapped to whole texels", () => {
  const fit = fitDirectionalShadow({ eye: [0, 2, 0], forward: [0, 0, 1], tanV: Math.tan(Math.PI / 6), aspect: 16 / 9, distance: 40, maxWidth: 20, direction: [-0.6, -0.55, 0.35], mapSize: 1024 });
  assert.equal(fit.half, 10);
  const view = plainView(fit.centre, fit.half, 20, [-0.6, -0.55, 0.35]);
  // the centre lands in the middle of the map, a whole number of texels from the world's origin
  const c = transformCoordinates(fit.centre, view.transform);
  assert.ok(Math.abs(c[0]) < 1e-5 && Math.abs(c[1]) < 1e-5, `${c}`);
  // the snap's texel is the drawn map's: the map spans the box exactly (task C22: no widening), so the world's origin
  // falls on a whole texel of it
  const o = transformCoordinates([0, 0, 0], view.transform).map((v) => (v * 1024) / 2);
  assert.ok(Math.abs(o[0] - Math.round(o[0])) < 1e-3 && Math.abs(o[1] - Math.round(o[1])) < 1e-3, `${o}`);
});

test("the cascade cache keeps its view while the camera moves within the guard, and takes a new one past it", () => {
  const cam = (x) => ({ view: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -2, 0, 1]), eye: [x, 2, 0], near: 0.1, far: 1000, sx: Math.fround(0.6), sy: Math.fround(1.07), orthographic: false });
  const want = (x, top = 5) => {
    const c = cam(x);
    const s = splits(c.near, c.far, 40, 0.8, 4)[1];
    const v = cascade(c, { split: s, lightDir: lightDirection([0, -1, 0]), mapSize: 1024, casters: [[-30, 0, -30], [30, top, 60]] });
    return { view: v.view, centre: v.centre, radius: v.max[0] / 1.1, near: v.min[2], far: v.max[2], casters: v.casters, clamped: true };
  };
  const p = new CascadePlacement();
  assert.equal(p.place(want(0)), false, "the first frame draws");
  assert.equal(p.place(want(0)), true, "the same pose keeps it");
  assert.equal(p.place(want(0.05)), true, "a step inside the slack keeps it");
  assert.equal(p.place(want(0, 5.05)), true, "a caster that rises within the depth range's room keeps it");
  assert.equal(p.place(want(0, 9)), false, "one that rises past it: a new range (S3)");
  assert.equal(p.place(want(60)), false, "far away: a new view");
});

test("the casters' box, the plane test and the small-caster rule", () => {
  const world = worldMatrix([1, 2, 3], [0, 0, 0, 1], [2, 2, 2]);
  const [lo, hi] = casterBox([{ local: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5], world }]);
  assert.deepEqual([...lo, ...hi], [0, 1, 2, 2, 3, 4]);
  const b = [...lo, ...hi];
  assert.equal(boxInPlanes(b, [[1, 0, 0, 0]]), true);
  assert.equal(boxInPlanes(b, [[-1, 0, 0, -3]]), false, "wholly on the plane's outside");
  assert.equal(bigEnough(b, [1, 2, 3 - 10], 0.1), true, "radius 1.73 at 10 m: over 0.1");
  assert.equal(bigEnough(b, [1, 2, 3 - 30], 0.1), false, "at 30 m: under");
  assert.equal(bigEnough(b, [1, 2, -1000], 0), true, "no threshold: every caster");
});
