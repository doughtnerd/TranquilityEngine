// compare.mjs (the pairs and the verdicts) and results.mjs (the pairs run over target files on disk), on recorded
// captures written here in the harness's own file format.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { encodeTargetFile } from "./babylon/lib.mjs";
import { SETS, cameraRects, comparePair, flipRows, floorNearZero, heldDifferences, planComparisons, rowVerdict, storedUpsideDown, targetKey } from "./compare.mjs";
import { compareCaptures, pruneTargets, recompareRun } from "./results.mjs";

const SAMPLE = { r32float: ["f32", 1], rgba16float: ["f32", 4], depth32float: ["f32", 1], rgba8unorm: ["u8", 4], bgra8unorm: ["u8", 4] };
const image = (format, width, height, f = () => 0.5) => {
  const [sample, channels] = SAMPLE[format];
  const data = sample === "f32" ? new Float32Array(width * height * channels) : new Uint8Array(width * height * channels);
  for (let i = 0; i < data.length; i++) data[i] = f(i);
  return { width, height, channels, sample, data };
};
const fullCamera = { canvas: { width: 4, height: 2 }, cameras: [{ index: 0, depth: 0, viewportPosition: [0, 0], viewportSize: [1, 1], position: [0, 1, -5], rotation: [0, 0, 0, 1] }], time: 0, scene: ["Cube:0,0.5,0,0,0,0,1"] };

/** Writes a capture's targets (`{ key: [format, image] }`) under `dir` and returns its record, as run.mjs makes it. */
function recorded(dir, at, targets, held = fullCamera) {
  const out = [];
  for (const [key, [format, img]] of Object.entries(targets)) {
    const [owner, ...rest] = key.split(".");
    const target = rest.join(".");
    const file = join(dir, `${at.arm}-${at.load}-${at.set}-${at.station}-${at.capture}-${key}.mtgt`);
    writeFileSync(file, encodeTargetFile(img, { target, gpuFormat: format, renderer: at.arm }));
    out.push({ key, camera: owner === "surface" ? null : Number(owner.slice(3)), target, gpuFormat: format, width: img.width, height: img.height, file });
  }
  return { ...at, held, targets: out, notes: [] };
}

/** Two loads of each arm, two captures each, at one station and set. */
function run(dir, set, babylon, core, { station = "scene", held = fullCamera, coreHeld = held } = {}) {
  const captures = [];
  for (let load = 0; load < 2; load++) {
    for (let capture = 0; capture < 2; capture++) captures.push(recorded(dir, { arm: "babylon", load, station, set, capture }, babylon(load, capture), held));
    for (let capture = 0; capture < 2; capture++) captures.push(recorded(dir, { arm: "core", load, station, set, capture }, core(load, capture), coreHeld));
  }
  return captures;
}

const scratch = () => mkdtempSync(join(tmpdir(), "f6-compare-"));

test("keys: Babylon's are a camera's, its canvas camera 0's; the core's are the surface's", () => {
  assert.equal(targetKey("babylon", 1, "gbuffer.normal"), "cam1.gbuffer.normal");
  assert.equal(targetKey("babylon", 1, "canvas"), "cam0.canvas");
  assert.equal(targetKey("core", 1, "depth"), "surface.depth");
  assert.deepEqual(SETS.colour.targets, ["scene_colour", "finish", "canvas"]);
});

test("the plan: the core against Babylon load by load, Babylon against its first capture within and across loads, the core against itself", () => {
  const dir = scratch();
  try {
    const caps = run(dir, "colour", () => ({ "cam0.scene_colour": ["rgba16float", image("rgba16float", 4, 2)] }), () => ({ "surface.scene_colour": ["rgba16float", image("rgba16float", 4, 2)] }));
    const row = planComparisons(caps).find((r) => r.target === "scene_colour");
    const kinds = (k) => row.jobs.filter((j) => j.kind === k);
    assert.equal(kinds("change").length, 2);
    assert.deepEqual(kinds("change").map((j) => [caps[j.a.capture].load, caps[j.b.capture].load]), [[0, 0], [1, 1]]);
    assert.deepEqual(kinds("change").map((j) => [caps[j.a.capture].capture, caps[j.b.capture].capture]), [[0, 0], [0, 0]], "each load's first capture");
    assert.deepEqual(kinds("floor").map((j) => j.sameLoad), [true, false, false]);
    assert.equal(kinds("coreFloor").length, 3);
    assert.ok(kinds("change").every((j) => caps[j.a.capture].arm === "babylon" && caps[j.b.capture].arm === "core"));
    assert.deepEqual(row.missing, []);
    // The other colour targets are rows too, missing on both sides here.
    assert.deepEqual(planComparisons(caps).map((r) => [r.target, r.missing.join("+")]), [["scene_colour", ""], ["finish", "babylon+core"], ["canvas", "babylon+core"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on disk: a target the core does not make yet is a row, not a failure; equal, within-floor and above-floor targets are told apart", () => {
  const dir = scratch();
  try {
    const out = join(dir, "out");
    // Geometry: Babylon makes depth and normals; the core (before C7b) makes neither.
    const geometry = run(dir, "geometry", () => ({ "cam0.depth": ["depth32float", image("depth32float", 4, 2, (i) => 0.25 + i / 100)], "cam0.gbuffer.normal": ["rgba16float", image("rgba16float", 4, 2)] }), () => ({}));
    // Colour: the scene colour differs in one texel; the core's finish equals Babylon's canvas; the canvases are equal.
    const colour = run(
      dir,
      "colour",
      () => ({ "cam0.scene_colour": ["rgba16float", image("rgba16float", 4, 2)], "cam0.canvas": ["bgra8unorm", image("bgra8unorm", 4, 2, (i) => i % 251)] }),
      () => ({ "surface.scene_colour": ["rgba16float", image("rgba16float", 4, 2, (i) => (i === 5 ? 0.75 : 0.5))], "surface.finish": ["rgba8unorm", image("rgba8unorm", 4, 2, (i) => i % 251)], "surface.canvas": ["bgra8unorm", image("bgra8unorm", 4, 2, (i) => i % 251)] }),
    );
    const rows = compareCaptures([...geometry, ...colour], out);
    const status = Object.fromEntries(rows.map((r) => [`${r.set}.${r.target}`, r.status]));
    assert.deepEqual(status, {
      "geometry.depth": "missing on the core's side",
      "geometry.gbuffer.view_depth": "missing on both sides",
      "geometry.gbuffer.normal": "missing on the core's side",
      "geometry.gbuffer.velocity": "missing on both sides",
      "geometry.gbuffer.reflectivity": "missing on both sides",
      "geometry.gbuffer.albedo": "missing on both sides",
      "colour.scene_colour": "above the noise floor",
      "colour.finish": "equal within §10.2 (i)",
      "colour.canvas": "equal within §10.2 (i)",
    });
    const depth = rows.find((r) => r.target === "depth");
    assert.ok(floorNearZero(depth.floor.within) && floorNearZero(depth.floor.across), "Babylon's floor is measured even where the core has nothing");
    assert.equal(depth.floor.across.depthSteps, 0);
    const scene = rows.find((r) => r.target === "scene_colour");
    assert.equal(scene.change.share, 1 / 8);
    assert.equal(scene.change.maxAbs, 0.25);
    assert.equal(scene.change.pairs, 2);
    assert.equal(scene.floor.across.maxAbs, 0);
    assert.equal(scene.coreFloor.maxAbs, 0, "the core against itself");
    assert.equal(scene.diff, "diff/scene.colour.cam0.scene_colour.png");
    assert.ok(existsSync(join(out, scene.diff)));
    assert.equal(readFileSync(join(out, scene.diff)).toString("latin1", 1, 4), "PNG");
    const finish = rows.find((r) => r.target === "finish");
    assert.equal(finish.babylonTarget, "canvas");
    assert.match(finish.notes.join("\n"), /Babylon drew no finish texture: its canvas at the camera's rectangle stands for it/);
    assert.match(finish.notes.join("\n"), /Babylon's is bgra8unorm, the core's rgba8unorm/);
    assert.equal(finish.change.pictureMae, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on disk: split screen, each camera's part of the core's shared target is compared with that camera's own target", () => {
  const dir = scratch();
  try {
    const held = { ...fullCamera, cameras: [{ depth: 0, viewportPosition: [0, 0], viewportSize: [0.5, 1] }, { depth: 1, viewportPosition: [0.5, 0], viewportSize: [0.5, 1] }] };
    assert.deepEqual(cameraRects(held).map((c) => c.rect), [{ x: 0, y: 0, width: 2, height: 2 }, { x: 2, y: 0, width: 2, height: 2 }]);
    // The surface: the left half is 0.25, the right half 0.75 (one channel); each camera's own target holds its half's value.
    const surface = image("r32float", 4, 2, (i) => (i % 4 < 2 ? 0.25 : 0.75));
    const caps = run(dir, "geometry", () => ({ "cam0.gbuffer.view_depth": ["r32float", image("r32float", 2, 2, () => 0.25)], "cam1.gbuffer.view_depth": ["r32float", image("r32float", 2, 2, () => 0.75)] }), () => ({ "surface.gbuffer.view_depth": ["r32float", surface] }), { held });
    const rows = compareCaptures(caps, join(dir, "out")).filter((r) => r.target === "gbuffer.view_depth");
    assert.deepEqual(rows.map((r) => [r.camera, r.status]), [[0, "equal within §10.2 (i)"], [1, "equal within §10.2 (i)"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on disk: a target of another size is not comparable, said in the row", () => {
  const dir = scratch();
  try {
    const caps = run(dir, "colour", () => ({ "cam0.scene_colour": ["rgba16float", image("rgba16float", 4, 2)] }), () => ({ "surface.scene_colour": ["rgba16float", image("rgba16float", 2, 2)] }), { coreHeld: { ...fullCamera, canvas: { width: 2, height: 2 } } });
    const row = compareCaptures(caps, join(dir, "out")).find((r) => r.target === "scene_colour");
    assert.equal(row.status, "not comparable");
    assert.match(row.notes[0], /core-against-Babylon pair can't be compared: a 4x2x4 f32 image and a 2x2x4 f32 one/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("once compared, only each arm's first capture at a station and set keeps its target files", () => {
  const dir = scratch();
  try {
    const caps = run(dir, "colour", () => ({ "cam0.scene_colour": ["rgba16float", image("rgba16float", 4, 2)] }), () => ({ "surface.scene_colour": ["rgba16float", image("rgba16float", 4, 2)] }));
    compareCaptures(caps, join(dir, "out"));
    assert.equal(pruneTargets(caps), 6);
    const kept = caps.filter((c) => c.targets[0].file);
    assert.deepEqual(kept.map((c) => [c.arm, c.load, c.capture]), [["babylon", 0, 0], ["core", 0, 0]]);
    assert.ok(kept.every((c) => existsSync(c.targets[0].file)));
    assert.ok(caps.filter((c) => !c.targets[0].file).every((c) => c.targets[0].pruned === true));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a picture drawn upside down is noticed; flipping twice is the image", () => {
  const a = image("r32float", 2, 3, (i) => Math.floor(i / 2));
  const flipped = flipRows(a);
  assert.deepEqual([...flipped.data], [2, 2, 1, 1, 0, 0]);
  assert.deepEqual([...flipRows(flipped).data], [...a.data]);
  const c = comparePair({ kind: "change" }, "gbuffer.view_depth", "r32float", a, flipped);
  assert.equal(c.flippedMeanAbs, 0);
  const row = { station: "scene", set: "geometry", camera: 0, target: "gbuffer.view_depth", babylonTarget: "gbuffer.view_depth", missing: [] };
  const v = rowVerdict(row, [{ job: { kind: "change" }, comparison: c }]);
  assert.equal(v.status, "above the noise floor", "no floor measured: nothing to be within");
  assert.match(v.notes.join(), /upside down/);
  assert.equal(comparePair({ kind: "floor" }, "gbuffer.view_depth", "r32float", a, a).flippedMeanAbs, undefined);
});

test("orientation: Babylon's render targets are stored bottom row first, its canvas and the core's targets top row first", () => {
  assert.equal(storedUpsideDown("babylon", "gbuffer.albedo"), true);
  assert.equal(storedUpsideDown("babylon", "depth"), true);
  assert.equal(storedUpsideDown("babylon", "scene_colour"), true);
  assert.equal(storedUpsideDown("babylon", "finish"), true, "an FXAA or SMAA finish is a render target too");
  assert.equal(storedUpsideDown("babylon", "canvas"), false);
  for (const t of ["depth", "gbuffer.albedo", "scene_colour", "finish", "canvas"]) assert.equal(storedUpsideDown("core", t), false);
});

test("on disk: Babylon's render targets are turned the right way up before they are compared; its canvas is not", () => {
  const dir = scratch();
  try {
    // The picture: row 0 (the top) 0.25, row 1 0.75. The core stores it top row first; Babylon's targets bottom row
    // first, its canvas top row first. Compared the canvas's way up, every row is equal, with no upside-down note.
    const top = image("r32float", 4, 2, (i) => (i < 4 ? 0.25 : 0.75)), bottomFirst = flipRows(top);
    const canvas = image("rgba8unorm", 4, 2, (i) => (i < 16 ? 10 : 200)), canvasBottomFirst = flipRows(canvas);
    const geometry = run(dir, "geometry", () => ({ "cam0.gbuffer.view_depth": ["r32float", bottomFirst] }), () => ({ "surface.gbuffer.view_depth": ["r32float", top] }));
    const colour = run(dir, "colour", () => ({ "cam0.canvas": ["rgba8unorm", canvas] }), () => ({ "surface.finish": ["rgba8unorm", canvas], "surface.canvas": ["rgba8unorm", canvas] }));
    const rows = compareCaptures([...geometry, ...colour], join(dir, "out"));
    const at = (t) => rows.find((r) => r.target === t);
    assert.equal(at("gbuffer.view_depth").status, "equal within §10.2 (i)");
    assert.doesNotMatch(at("gbuffer.view_depth").notes.join(), /upside down/);
    assert.equal(at("canvas").status, "equal within §10.2 (i)", "the canvas is compared as it is");
    assert.equal(at("finish").status, "equal within §10.2 (i)", "the canvas standing for the finish is compared as it is");
    // A Babylon canvas stored bottom row first would break the rule: it is not turned, and the row says so.
    const wrong = run(dir, "colour", () => ({ "cam0.canvas": ["rgba8unorm", canvasBottomFirst] }), () => ({ "surface.canvas": ["rgba8unorm", canvas] }), { station: "s2" });
    const row = compareCaptures(wrong, join(dir, "out2")).find((r) => r.target === "canvas");
    assert.equal(row.status, "above the noise floor");
    assert.match(row.notes.join(), /upside down to each other even after the orientation rule/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on disk: a split-screen camera's part is cut from Babylon's canvas after nothing is turned, and from the core's target as stored", () => {
  const dir = scratch();
  try {
    // Two cameras side by side; Babylon draws no finish texture, so its canvas at each camera's rectangle stands for it.
    const held = { ...fullCamera, cameras: [{ depth: 0, viewportPosition: [0, 0], viewportSize: [0.5, 1] }, { depth: 1, viewportPosition: [0.5, 0], viewportSize: [0.5, 1] }] };
    const canvas = image("rgba8unorm", 4, 2, (i) => (Math.floor(i / 16) === 0 ? 20 : 220) + (i % 16 < 8 ? 0 : 5));
    const caps = run(dir, "colour", () => ({ "cam0.canvas": ["rgba8unorm", canvas] }), () => ({ "surface.finish": ["rgba8unorm", canvas] }), { held });
    const rows = compareCaptures(caps, join(dir, "out")).filter((r) => r.target === "finish");
    assert.deepEqual(rows.map((r) => [r.camera, r.status]), [[0, "equal within §10.2 (i)"], [1, "equal within §10.2 (i)"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("offline: a pruned run's kept captures compared again, the floor taken from its report", () => {
  const dir = scratch();
  try {
    const runDir = join(dir, "run");
    mkdirSync(runDir);
    const top = image("r32float", 4, 2, (i) => (i < 4 ? 0.25 : 0.75));
    const caps = run(runDir, "geometry", () => ({ "cam0.gbuffer.view_depth": ["r32float", flipRows(top)] }), () => ({ "surface.gbuffer.view_depth": ["r32float", top] }));
    const rows = compareCaptures(caps, runDir);
    pruneTargets(caps);
    const report = { sample: "t", rows, captures: caps.map((c) => ({ ...c, targets: c.targets.map((t) => ({ ...t, file: t.file && relative(runDir, t.file) })) })), problems: [] };
    const again = recompareRun(report, runDir, join(dir, "again"));
    const row = again.rows.find((r) => r.target === "gbuffer.view_depth");
    assert.equal(row.status, "equal within §10.2 (i)");
    assert.equal(row.change.pairs, 1, "one kept capture of each arm");
    assert.deepEqual(row.floor, rows.find((r) => r.target === "gbuffer.view_depth").floor, "the floor is the report's");
    assert.match(row.notes.join(), /the noise floor is the earlier report's/);
    assert.ok(again.recompared.from.endsWith("run"));
    assert.ok(existsSync(join(dir, "again", row.diff)));
    assert.ok(again.captures.flatMap((c) => c.targets).every((t) => !t.file.startsWith("/") && !/^[A-Za-z]:/.test(t.file)), "files relative to the new folder");
    // A file the report names that is gone is said, not skipped.
    rmSync(join(runDir, report.captures.find((c) => c.arm === "core" && c.targets[0].file).targets[0].file));
    assert.throws(() => recompareRun(report, runDir, join(dir, "again2")), /1 target file\(s\) the report names are not in/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("within the noise floor: a change no larger than Babylon against itself", () => {
  const row = { station: "s", set: "colour", camera: 0, target: "scene_colour", babylonTarget: "scene_colour", missing: [] };
  const base = image("rgba16float", 4, 2), noisy = image("rgba16float", 4, 2, (i) => (i === 0 ? 0.6 : 0.5)), slight = image("rgba16float", 4, 2, (i) => (i === 0 ? 0.55 : 0.5));
  const results = [
    { job: { kind: "floor", sameLoad: false }, comparison: comparePair({ kind: "floor" }, "scene_colour", "rgba16float", base, noisy) },
    { job: { kind: "change" }, comparison: comparePair({ kind: "change" }, "scene_colour", "rgba16float", base, slight) },
  ];
  assert.equal(rowVerdict(row, results).status, "within the noise floor");
  assert.equal(floorNearZero(rowVerdict(row, results).floor.across), false);
});

test("what differs between the scenes held: the clock, a camera's pose, a mesh renderer's pose", () => {
  const same = { arm: "core", load: 0, set: "colour", capture: 0, station: "scene", held: fullCamera };
  assert.deepEqual(heldDifferences([same, { ...same, arm: "babylon" }]), []);
  const moved = { ...same, load: 1, held: { ...fullCamera, time: 0.5, scene: ["Cube:0,0.4,0,0,0,0,1"], cameras: [{ ...fullCamera.cameras[0], position: [0, 1, -4] }] } };
  const lines = heldDifferences([same, moved]);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /core load 1 colour capture 0 at scene: Time.time 0.5 \(the first capture's 0\)/);
  assert.match(lines[1], /a camera's pose differs/);
  assert.match(lines[2], /2 mesh renderer pose\(s\) differ/);
  // Stations are compared each with its own captures only.
  assert.deepEqual(heldDifferences([same, { ...moved, station: "yaw15" }]), []);
});
