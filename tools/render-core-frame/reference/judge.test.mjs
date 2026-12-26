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

test("sizes must agree", () => {
  assert.throws(() => judgeLayer(new Float32Array(10), square(4, 0, 1), 4, 4, "cascade"), /16 values/);
});
