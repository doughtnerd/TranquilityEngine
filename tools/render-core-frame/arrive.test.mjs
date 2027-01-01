import { test } from "node:test";
import assert from "node:assert/strict";
import { apart, parseArgs } from "./arrive.mjs";

const picture = (...pixels) => Uint8Array.from(pixels.flatMap((level) => [level, level, level, 255]));

test("two pictures of one place are the same but for a few levels", () => {
  const { mean, worst, over } = apart(picture(10, 20, 30, 40), picture(10, 24, 30, 32));
  assert.deepEqual([mean, worst, over], [3, 8, 0]);
});

test("a square of false shadow is counted, by the colour that differs most", () => {
  const a = picture(100, 100, 100, 100), b = picture(100, 100, 100, 100);
  b[4] = 40;
  const { over, worst, levels } = apart(a, b);
  assert.deepEqual([over, worst, [...levels]], [25, 60, [0, 60, 0, 0]]);
});

test("pictures of two sizes are refused", () => {
  assert.throws(() => apart(picture(1), picture(1, 2)), /one size/);
});

test("the options and what is refused", () => {
  const o = parseArgs(["--build", "x", "--view", "clusters-fly", "--most", "0", "--settle", "2.5"]);
  assert.deepEqual([o.build, o.view, o.most, o.settle, o.frame], ["x", "clusters-fly", 0, 2.5, "core"]);
  for (const bad of [[], ["--build", "x"], ["--build", "x", "--view", "nothing"], ["--build", "x", "--view"], ["--build", "x", "--view", "clusters-fly", "--most", "few"], ["--build", "x", "--view", "clusters-fly", "--frame", "three"], ["--build", "x", "--view", "clusters-fly", "--nothing", "1"]]) {
    assert.throws(() => parseArgs(bad), Error, bad.join(" "));
  }
});
