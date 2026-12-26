// The scene reference's judgement (task H6): the comparison's tolerance, inside a caster and at its silhouette.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEPTH_TOLERANCE, judgeLayer, toleranceAt } from "./judge.mjs";

/** A `w × w` reference with a square caster (id 0, depth `d`) over columns and rows `a` to `b`, the rest clear. */
function square(w, a, b, d = 0.4) {
  const depth = new Float64Array(w * w).fill(1), id = new Int32Array(w * w).fill(-1);
  for (let y = a; y <= b; y++) for (let x = a; x <= b; x++) {
    depth[y * w + x] = d;
    id[y * w + x] = 0;
  }
  return { depth, id };
}

test("equal within the tolerance, a texel off beyond it", () => {
  const ref = square(8, 2, 5);
  const near = Float32Array.from(ref.depth, (v) => (v < 1 ? v + DEPTH_TOLERANCE / 2 : v));
  assert.equal(judgeLayer(near, ref, 8, 8, "cascade", ["box"]).verdict, "equal to the scene");
  const far = Float32Array.from(ref.depth);
  far[3 * 8 + 3] += 4 * DEPTH_TOLERANCE; // inside the caster: no silhouette to excuse it
  const j = judgeLayer(far, ref, 8, 8, "cascade", ["box"]);
  assert.equal(j.verdict, "1 texel(s) off");
  assert.deepEqual(j.offBy, { box: 1 });
  assert.ok(Math.abs(j.largest - 4 * DEPTH_TOLERANCE) < 1e-7);
});

test("a silhouette a texel either way is equal; two texels is off", () => {
  const ref = square(10, 3, 6);
  const grown = Float32Array.from(square(10, 2, 7).depth); // one texel wider on every side
  const one = judgeLayer(grown, ref, 10, 10, "spot", ["box"]);
  assert.equal(one.off, 0);
  assert.ok(one.acceptedAtSilhouette > 0);
  const shrunk = Float32Array.from(square(10, 4, 5).depth); // one texel narrower
  assert.equal(judgeLayer(shrunk, ref, 10, 10, "spot", ["box"]).off, 0);
  const two = judgeLayer(Float32Array.from(square(10, 1, 8).depth), ref, 10, 10, "spot", ["box"]);
  assert.ok(two.off > 0, "two texels wider");
  assert.equal(two.extra, two.off, "every texel off holds a caster where the scene has none");
  const gone = judgeLayer(new Float32Array(100).fill(1), ref, 10, 10, "spot", ["box"]);
  assert.equal(gone.missing, 4, "the caster missing: its inside texels off (its edge excused)");
});

test("a point face's tolerance is one half-float step at the reference's value", () => {
  assert.equal(toleranceAt("point", 0.3), 2 ** -12);
  assert.equal(toleranceAt("point", 0.75), 2 ** -11);
  assert.equal(toleranceAt("cascade", 0.75), DEPTH_TOLERANCE);
  const ref = square(6, 1, 4, 0.298828125); // a half float (153 / 512), as a point face's value is
  const ok = Float32Array.from(ref.depth, (v) => (v < 1 ? v + 2 ** -12 : v));
  assert.equal(judgeLayer(ok, ref, 6, 6, "point").off, 0);
  const off = Float32Array.from(ref.depth, (v) => (v < 1 ? v + 2 ** -11 : v));
  // every caster texel off, its edge too: no neighbour's reference holds the value either
  assert.equal(judgeLayer(off, ref, 6, 6, "point").off, 16);
});

test("the row order is checked: a reference upside down to the capture counts fewer texels off mirrored", () => {
  const ref = square(8, 0, 2);
  const flipped = Float32Array.from(square(8, 0, 2).depth);
  // the caster at the top rows instead of the bottom ones: rows reversed
  const up = new Float32Array(64).fill(1);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) up[(7 - y) * 8 + x] = flipped[y * 8 + x];
  const j = judgeLayer(up, ref, 8, 8, "cascade");
  assert.ok(j.off > 0 && j.mirroredOff === 0, `${j.off} off, ${j.mirroredOff} mirrored`);
});

test("within what the rasteriser's snap allows a texel is equal (counted as snapped), outside it off", () => {
  const ref = square(6, 1, 4);
  // as castMap gives them: the texel (2, 2) may hold anything from 0.39 to the clear, the rest exactly its own value
  const low = Float64Array.from(ref.depth), high = Float64Array.from(ref.depth);
  low[2 * 6 + 2] = 0.39;
  high[2 * 6 + 2] = 1;
  const at = (v) => {
    const c = Float32Array.from(ref.depth);
    c[2 * 6 + 2] = v;
    return judgeLayer(c, { ...ref, low, high }, 6, 6, "spot");
  };
  assert.deepEqual([at(1).off, at(1).snapped], [0, 1], "left clear: the edge may miss the centre");
  assert.deepEqual([at(0.395).off, at(0.395).snapped], [0, 1]);
  assert.equal(at(0.38).off, 1, "nearer than any triangle that may cover it");
  assert.equal(judgeLayer(Float32Array.from(ref.depth, (v) => (v < 1 ? v + 0.001 : v)), { ...ref, low, high }, 6, 6, "spot").off, 15, "everywhere else the exact value");
});

test("a box's crease is a silhouette: two surfaces of one caster", () => {
  // one caster (id 0), two surfaces split down the middle: a texel at the crease may hold the other surface's value
  const w = 6, depth = new Float64Array(36), id = new Int32Array(36).fill(0), surface = new Int32Array(36);
  for (let k = 0; k < 36; k++) {
    surface[k] = k % w < 3 ? 0 : 1;
    depth[k] = k % w < 3 ? 0.4 : 0.6;
  }
  const c = Float32Array.from(depth);
  c[2 * w + 2] = 0.6; // the crease texel holds the face beside it
  assert.equal(judgeLayer(c, { depth, id }, w, w, "spot").off, 1, "by caster alone: no silhouette");
  const j = judgeLayer(c, { depth, id, surface }, w, w, "spot");
  assert.deepEqual([j.off, j.acceptedAtSilhouette], [0, 1]);
});

test("sizes must agree", () => {
  assert.throws(() => judgeLayer(new Float32Array(10), square(4, 0, 1), 4, 4, "cascade"), /16 values/);
});
