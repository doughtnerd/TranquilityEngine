// Tests for depthCompare.mjs: what counts as equal, and what is said of a difference.
// Run: node --test tools/render-core-proof/depthCompare.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { depthCompare, depthStep, describeDepthCompare } from "./depthCompare.mjs";

const image = (width, height, fill = 1) => new Float32Array(width * height).fill(fill);

test("two images that hold the same depths are equal", () => {
  const a = image(4, 3, 0.25);
  const verdict = depthCompare({ format: "depth32float", width: 4, height: 3, a, b: a.slice() });
  assert.equal(verdict.equal, true);
  assert.equal(verdict.texels, 12);
  assert.equal(verdict.different, 0);
  assert.equal(verdict.largest, 0);
  assert.equal(verdict.largestAt, null);
  assert.deepEqual(verdict.first, []);
});

test("one step of depth32float is 2^-24, and a texel one step apart is still equal", () => {
  assert.equal(depthStep("depth32float"), 2 ** -24);
  const a = image(2, 2, 0.75);
  const b = a.slice();
  b[3] = 0.75 + 2 ** -24; // the next float after 0.75
  assert.notEqual(b[3], a[3]);
  const verdict = depthCompare({ format: "depth32float", width: 2, height: 2, a, b });
  assert.equal(verdict.equal, true);
  assert.equal(verdict.largest, 2 ** -24);
  assert.deepEqual(verdict.largestAt, { x: 1, y: 1, a: 0.75, b: 0.75 + 2 ** -24 });
});

test("a texel two steps apart differs, and is placed by column and row", () => {
  const a = image(4, 3, 0.5);
  const b = a.slice();
  b[2 * 4 + 1] = 0.5 + 2 ** -23;
  const verdict = depthCompare({ format: "depth32float", width: 4, height: 3, a, b });
  assert.equal(verdict.equal, false);
  assert.equal(verdict.different, 1);
  assert.deepEqual(verdict.first, [{ x: 1, y: 2, a: 0.5, b: 0.5 + 2 ** -23, difference: 2 ** -23 }]);
  assert.match(describeDepthCompare(verdict), /1 texels differ.*first at \(1, 2\)/);
});

test("every difference is counted, and only the first places are listed, in row order", () => {
  const a = image(8, 8, 1);
  const b = image(8, 8, 0);
  const verdict = depthCompare({ format: "depth32float", width: 8, height: 8, a, b, places: 3 });
  assert.equal(verdict.different, 64);
  assert.deepEqual(
    verdict.first.map((place) => [place.x, place.y]),
    [
      [0, 0],
      [1, 0],
      [2, 0],
    ],
  );
  assert.equal(verdict.largest, 1);
});

test("a stated step replaces the format's", () => {
  const a = image(1, 1, 0.5);
  const b = image(1, 1, 0.51);
  assert.equal(depthCompare({ format: "depth32float", width: 1, height: 1, a, b }).equal, false);
  assert.equal(depthCompare({ format: "depth32float", width: 1, height: 1, a, b, step: 0.02 }).equal, true);
  assert.equal(depthCompare({ format: "depth32float", width: 1, height: 1, a, b: a, step: 0 }).equal, true);
});

test("a texel that is not a number differs, whatever the other holds", () => {
  const a = image(2, 1, 1);
  const b = image(2, 1, 1);
  a[1] = NaN;
  b[1] = NaN;
  const verdict = depthCompare({ format: "depth32float", width: 2, height: 1, a, b });
  assert.equal(verdict.equal, false);
  assert.equal(verdict.different, 1);
  assert.equal(verdict.first[0].x, 1);
});

test("depth16unorm is compared as depth: one unit of 65535 is a step", () => {
  const a = Uint16Array.of(0, 1000, 65535);
  const near = Uint16Array.of(1, 999, 65534);
  const far = Uint16Array.of(0, 1002, 65535);
  assert.equal(depthCompare({ format: "depth16unorm", width: 3, height: 1, a, b: near }).equal, true);
  const verdict = depthCompare({ format: "depth16unorm", width: 3, height: 1, a, b: far });
  assert.equal(verdict.equal, false);
  assert.equal(verdict.first[0].x, 1);
  assert.equal(verdict.first[0].a, 1000 / 65535);
});

test("input that cannot be compared throws instead of answering", () => {
  const a = image(2, 2);
  assert.throws(() => depthCompare({ format: "depth32float", width: 2, height: 2, a, b: image(2, 1) }), /4 texels/);
  assert.throws(() => depthCompare({ format: "depth32float", width: 2, height: 3, a, b: a }), /6 texels/);
  assert.throws(() => depthCompare({ format: "rgba8unorm", width: 2, height: 2, a, b: a }), /unknown depth format/);
  assert.throws(() => depthCompare({ format: "depth32float", width: 2, height: 2, a, b: a, step: -1 }), /step/);
  assert.throws(() => depthCompare({ format: "depth32float", width: 0, height: 2, a, b: a }), /size/);
});

test("a verdict reads as one line", () => {
  const a = image(2, 2, 0.5);
  assert.match(describeDepthCompare(depthCompare({ format: "depth32float", width: 2, height: 2, a, b: a })), /^2 x 2 depth32float, 4 texels, step 5\.960e-8: equal/);
});
