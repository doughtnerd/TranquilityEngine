import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { flickerMap, flickerOf, parseArgs } from "./flicker.mjs";

/** A 4 x 2 picture of level 100 that stands still but where `moves` (`[x, y, low, high]`) say. */
function readings(moves) {
  const flat = () => new Float32Array(8).fill(100);
  const r = { width: 4, height: 2, mean: flat(), low: flat(), high: flat() };
  for (const [x, y, low, high] of moves) (r.low[y * 4 + x] = low), (r.high[y * 4 + x] = high);
  return r;
}

test("a picture that stands still has no flicker", () => {
  assert.deepEqual(flickerOf(readings([])).all, { pixels: 8, down: [0, 0], up: [0, 0], worstDown: 0, worstUp: 0, either: 0 });
});

test("sparks and dark specks are counted apart, by how far they go", () => {
  const { all } = flickerOf(readings([[0, 0, 94, 100], [1, 0, 100, 111], [2, 0, 80, 130], [3, 0, 95, 105]]));
  assert.deepEqual(all, { pixels: 8, down: [2, 1], up: [2, 2], worstDown: 20, worstUp: 30, either: 3 });
});

test("a region has its own pixels alone, and ends at the picture's edge", () => {
  const r = flickerOf(readings([[0, 0, 80, 100], [3, 1, 100, 150]]), [{ name: "left", rect: [0, 0, 2, 2] }, { name: "corner", rect: [3, 1, 99, 99] }]);
  assert.deepEqual([r.left.pixels, r.left.down, r.left.up], [4, [1, 1], [0, 0]]);
  assert.deepEqual([r.corner.pixels, r.corner.down, r.corner.up, r.corner.worstUp], [1, [0, 0], [1, 1], 50]);
  assert.equal(r.all.either, 2);
});

test("readings of another size are refused", () => {
  assert.throws(() => flickerOf({ ...readings([]), width: 5 }), /not 5x2/);
});

test("the map is red where a pixel goes dark, green where it sparks", () => {
  const png = flickerMap(readings([[0, 0, 90, 100], [1, 0, 100, 105]]));
  const rows = inflateSync(png.subarray(png.indexOf("IDAT") + 4, png.indexOf("IEND") - 8));
  assert.deepEqual([...rows.subarray(1, 13)], [120, 0, 25, 255, 0, 60, 25, 255, 0, 0, 25, 255]);
});

test("the options: regions, levels and what is refused", () => {
  const o = parseArgs(["--build", "x", "--region", "ball=1,2,3,4", "--region", "wall=0,0,9,9", "--gi", "high", "--turn", "-20", "--most", "0"]);
  assert.deepEqual(o.regions, [{ name: "ball", rect: [1, 2, 3, 4] }, { name: "wall", rect: [0, 0, 9, 9] }]);
  assert.deepEqual([o.gi, o.reflections, o.turn, o.most, o.frame], ["high", null, -20, 0, "core"]);
  for (const bad of [[], ["--build"], ["--build", "x", "--region", "all=0,0,1,1"], ["--build", "x", "--region", "a=3,0,1,1"], ["--build", "x", "--frames", "1.5"], ["--build", "x", "--frame", "three"], ["--build", "x", "--gi", "true"], ["--build", "x", "--nothing", "1"]]) {
    assert.throws(() => parseArgs(bad), Error, bad.join(" "));
  }
});
