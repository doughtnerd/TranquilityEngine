import assert from "node:assert/strict";
import { test } from "node:test";
import { compareFrame, matchDraws } from "./draws.mjs";
import { profileDraw } from "./fixtures.mjs";

const readings = (r) => Object.fromEntries(r.only.map((e) => [e.count, [e.reading, e.coreDraws, e.babylonDraws]]));

test("the same counts are the same draw, each once", () => {
  const r = matchDraws([[1, 36, 5, 3], [1, 90, 1, 1]], [[1, 90, 1, 1], [1, 36, 5, 1], [1, 36, 5, 1]]);
  assert.equal(r.matched, 3);
  assert.deepEqual(readings(r), { 36: ["core", 1, 0] });
});

test("an indexed draw is not a draw of as many vertices", () => {
  const r = matchDraws([[1, 36, 1, 1]], [[0, 36, 1, 1]]);
  assert.equal(r.matched, 0);
  assert.equal(r.only.length, 2);
});

test("what is left is read by mesh: cut differently, other instances, one side's alone, the GPU's", () => {
  const r = matchDraws(
    [[1, 36, 5, 1], [1, 60, 4, 1], [1, 90, null, 1], [1, 120, 1, 1], [1, null, null, 2]],
    [[1, 36, 2, 1], [1, 36, 3, 1], [1, 60, 7, 1], [1, 90, 8, 1], [1, 150, 1, 1]],
  );
  assert.equal(r.matched, 0);
  assert.deepEqual(readings(r), { 36: ["split", 1, 2], 60: ["instances", 1, 1], 90: ["gpu", 1, 1], 120: ["core", 1, 0], 150: ["babylon", 0, 1], null: ["unknown", 2, 0] });
});

test("draws whose instances the GPU counted are never called the same", () => {
  assert.equal(matchDraws([[1, 90, null, 1]], [[1, 90, null, 1]]).matched, 0);
  assert.equal(matchDraws([[1, null, null, 1]], [[1, null, null, 1]]).matched, 0);
});

test("a path frame: the leftovers of a group add up to its difference; a pass of one side alone is listed", () => {
  const f = compareFrame(profileDraw().passes, profileDraw({ babylon: true }).passes);
  for (const g of f.groups) assert.equal(g.only.reduce((n, e) => n + e.coreDraws - e.babylonDraws, 0), g.core.draws - g.babylon.draws, g.name);
  const geometry = f.groups.find((g) => g.name === "geometry");
  assert.deepEqual([geometry.core, geometry.babylon, geometry.matched], [{ draws: 4, indirect: 1 }, { draws: 4, indirect: 4 }, 1]);
  assert.deepEqual(readings(geometry), { 1200: ["core", 1, 0], 36: ["split", 1, 2], 90: ["gpu", 1, 1] });
  assert.deepEqual(f.alone.map((a) => [a.arm, a.name, a.draws, a.dispatches]), [["babylon", "bloomDown#_#", 1, 0], ["core", "instance cull", 0, 2]]);
  assert.deepEqual(f.unknown, []);
});

test("a core label with no group is named, its draws listed alone", () => {
  const f = compareFrame([{ label: "fog/draw/scene", kind: "render", count: 1, draws: 1, indirect: 0, dispatches: 0, list: [[0, 3, 1, 1]] }], []);
  assert.deepEqual(f.unknown, ["fog/draw/scene"]);
  assert.equal(f.alone[0].name, "(no group) fog/draw/scene");
});
