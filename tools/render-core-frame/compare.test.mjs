// compare.mjs (the pairs and the verdicts) and results.mjs (the pairs run over target files on disk), on recorded
// captures written here in the harness's own file format.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { encodeTargetFile } from "./babylon/lib.mjs";
import { SETS, cameraRects, comparePair, coreSetWords, coreViews, flipRows, floorNearZero, heldDifferences, keepsTarget, ownSetOf, planComparisons, rowVerdict, storedUpsideDown, targetKey } from "./compare.mjs";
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

test("the core's geometry targets with its decals in them are compared where the frame made them", () => {
  const dir = scratch();
  try {
    const half = () => ["rgba16float", image("rgba16float", 4, 2)];
    const names = ["gbuffer.normal", "gbuffer.reflectivity", "gbuffer.albedo"];
    const babylon = () => Object.fromEntries(names.map((n) => [`cam0.${n}`, half()]));
    const core = Object.fromEntries(names.map((n) => [`surface.${n}`, half()]));
    const read = (targets) => {
      const caps = run(dir, "geometry", babylon, () => targets);
      return planComparisons(caps).filter((r) => names.includes(r.target)).map((r) => [r.jobs.find((j) => j.kind === "change").b.key, r.coreNotes.length]);
    };
    assert.deepEqual(read(core), names.map((n) => [`surface.${n}`, 0]));
    assert.deepEqual(read({ ...core, "surface.decals.normal": half(), "surface.decals.reflectivity": half(), "surface.decals.albedo": half() }), [["surface.decals.normal", 1], ["surface.decals.reflectivity", 1], ["surface.decals.albedo", 1]]);
    // a run keeps them for that set alone
    assert.deepEqual(["gbuffer.normal", "decals.normal", "decals.packed"].map((n) => keepsTarget("geometry", n)), [true, true, false]);
    assert.equal(keepsTarget("colour", "decals.normal"), false);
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

test("on disk: a target of another size is not cropped to fit: the row says the sizes differ and gives both", () => {
  const dir = scratch();
  try {
    const caps = run(dir, "colour", () => ({ "cam0.scene_colour": ["rgba16float", image("rgba16float", 4, 2)] }), () => ({ "surface.scene_colour": ["rgba16float", image("rgba16float", 2, 2)] }), { coreHeld: { ...fullCamera, canvas: { width: 2, height: 2 } } });
    const row = compareCaptures(caps, join(dir, "out")).find((r) => r.target === "scene_colour");
    assert.equal(row.status, "sizes differ");
    assert.equal(row.change, null);
    assert.match(row.notes.join("\n"), /sizes differ: Babylon's cam0.scene_colour is 4x2, the core's surface.scene_colour at the camera's rectangle is 2x2: not cropped to fit/);
    assert.ok(row.floor.across, "the floors are still measured");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Own targets (task V1b): which camera drew which of the core's sets, and what is compared for each.
// ---------------------------------------------------------------------------------------------------------------------

/** The cameras3d fixture's main scene as held on 1280 x 720: the main view, the inset (depth 1), the overlay (depth 2). */
const cameras3d = {
  ...fullCamera,
  canvas: { width: 1280, height: 720 },
  cameras: [
    { index: 0, depth: 0, viewportPosition: [0, 0], viewportSize: [1, 1] },
    { index: 1, depth: 1, viewportPosition: [0.66, 0.62], viewportSize: [0.32, 0.34] },
    { index: 2, depth: 2, viewportPosition: [0.02, 0.04], viewportSize: [0.3, 0.34] },
  ],
};
/** Present's draws for it (core/page.mjs `views`): each camera's finish at its rectangle, in the cameras' order. */
const cameras3dDraws = (pass = 0) => [
  { pass: "present/canvas/surface", canvasPass: pass, viewport: [0, 0, 1280, 720], reads: ["surface.finish"] },
  { pass: "present/canvas/surface", canvasPass: pass, viewport: [845, 29, 409, 245], reads: ["own1.finish"] },
  { pass: "present/canvas/surface", canvasPass: pass, viewport: [26, 446, 384, 245], reads: ["own2.finish"] },
];
const t = (key, width, height) => ({ key, target: key.slice(key.indexOf(".") + 1), width, height });
const cameras3dTargets = [t("surface.finish", 1280, 720), t("surface.canvas", 1280, 720), t("own1.finish", 409, 245), t("own1.depth", 409, 245), t("own2.finish", 384, 245)];

test("keys: an own set's targets are own<k>.<name>; the canvas is always the surface's", () => {
  assert.equal(targetKey("core", 1, "depth", 2), "own2.depth");
  assert.equal(targetKey("core", 1, "canvas", 2), "surface.canvas");
  assert.equal(targetKey("core", 0, "finish", 0), "surface.finish");
  assert.deepEqual(["surface.finish", "own1.finish", "own12.gbuffer.normal", "own0.depth", "cam1.depth"].map(ownSetOf), [0, 1, 12, null, null]);
});

test("pairing: a camera is the set whose finish present drew at its rectangle, checked against the core's rule and its texture's size", () => {
  const { cameras, notes } = coreViews({ held: cameras3d, targets: cameras3dTargets, views: cameras3dDraws() });
  assert.deepEqual(cameras.map((c) => [c.camera, c.set]), [[0, 0], [1, 1], [2, 2]]);
  assert.deepEqual(cameras.map((c) => c.size), [{ width: 1280, height: 720 }, { width: 409, height: 245 }, { width: 384, height: 245 }]);
  assert.deepEqual(cameras.map((c) => c.notes), [[], [], []], "the draws, the rule and the sizes agree");
  assert.match(cameras[1].how, /present drew own1.finish at its rectangle/);
  assert.equal(coreSetWords(1), "own targets (set 1)");
  assert.equal(coreSetWords(0), "shares the surface's targets");
  assert.deepEqual(notes, []);
});

test("pairing: what present drew wins over the order of the sets, and every disagreement is said", () => {
  // The core numbered the sets the other way round: the overlay's finish is own1, the inset's own2.
  const swapped = cameras3dDraws().map((d) => ({ ...d, reads: d.reads.map((k) => (k === "own1.finish" ? "own2.finish" : k === "own2.finish" ? "own1.finish" : k)) }));
  const targets = [t("surface.finish", 1280, 720), t("own1.finish", 384, 245), t("own2.finish", 409, 245)];
  const { cameras } = coreViews({ held: cameras3d, targets, views: swapped });
  assert.deepEqual(cameras.map((c) => c.set), [0, 2, 1], "each camera paired with the finish drawn at its rectangle");
  assert.deepEqual(cameras.map((c) => c.size), [{ width: 1280, height: 720 }, { width: 409, height: 245 }, { width: 384, height: 245 }]);
  assert.match(cameras[1].notes.join(), /the core's rule over the held rectangles gives own set 1, but present drew own2.finish/);
  // A set's texture of another size than the camera's rectangle is said (Babylon's size, here).
  const small = coreViews({ held: cameras3d, targets: [t("surface.finish", 1280, 720), t("own1.finish", 410, 245), t("own2.finish", 384, 245)], views: cameras3dDraws() });
  assert.match(small.cameras[1].notes.join(), /own set 1's targets are 410x245, the camera's rectangle 409x245/);
  // A draw at no camera's rectangle pairs nothing: that camera falls back to the rule, and says so.
  const off = cameras3dDraws().map((d, i) => (i === 1 ? { ...d, viewport: [844, 30, 409, 244] } : d));
  const fallback = coreViews({ held: cameras3d, targets: cameras3dTargets, views: off }).cameras[1];
  assert.equal(fallback.set, 1);
  assert.match(fallback.notes.join(), /present drew no finish at this camera's rectangle: paired by the core's rule over the held rectangles alone/);
  // Two cameras on one own set are neither paired.
  const twice = cameras3dDraws().map((d, i) => (i === 2 ? { ...d, reads: ["own1.finish"] } : d));
  const both = coreViews({ held: cameras3d, targets: cameras3dTargets, views: twice });
  assert.deepEqual(both.cameras.map((c) => c.set), [0, null, null]);
  assert.match(both.cameras[2].notes.join(), /own set 1 is paired with cameras 1 and 2: not paired/);
  assert.match(both.notes.join(), /own set 2's targets were captured, but no camera is paired with it/);
});

test("pairing: the last frame of a capture is read; equal rectangles take present's draws in order; an older capture uses the rule", () => {
  // Two frames in one capture: the second numbers the sets otherwise, and is the one the targets were left by.
  const frames = [...cameras3dDraws(0).map((d) => ({ ...d, reads: d.reads.map((k) => k.replace("own1", "ownX")) })), ...cameras3dDraws(1)];
  assert.deepEqual(coreViews({ held: cameras3d, targets: cameras3dTargets, views: frames }).cameras.map((c) => c.set), [0, 1, 2]);
  // Two whole-canvas cameras: the second is over the first.
  const stacked = { ...fullCamera, canvas: { width: 4, height: 2 }, cameras: [{ depth: 0, viewportPosition: [0, 0], viewportSize: [1, 1] }, { depth: 1, viewportPosition: [0, 0], viewportSize: [1, 1] }] };
  const draws = [{ canvasPass: 0, viewport: [0, 0, 4, 2], reads: ["surface.finish"] }, { canvasPass: 0, viewport: null, reads: ["own1.finish"] }];
  assert.deepEqual(coreViews({ held: stacked, targets: [t("surface.finish", 4, 2), t("own1.finish", 4, 2)], views: draws }).cameras.map((c) => [c.set, c.notes.length]), [[0, 0], [1, 0]]);
  // A capture made before the page recorded present's draws: the rule, said for every camera after the first.
  const old = coreViews({ held: cameras3d, targets: cameras3dTargets }).cameras;
  assert.deepEqual(old.map((c) => c.set), [0, 1, 2]);
  assert.deepEqual(old.map((c) => c.notes.length), [0, 1, 1]);
  assert.match(old[1].notes[0], /the capture recorded no draw into the canvas/);
});

test("the plan for a three-camera capture: the main view cut from the shared targets, the inset and the overlay whole from their own sets", () => {
  const indexed = (arm, load, capture, targets, extra = {}) => ({ arm, load, capture, station: "scene", set: "colour", held: cameras3d, targets: targets.map((x) => ({ ...x, file: `${arm}-${load}-${capture}-${x.key}` })), notes: [], ...extra });
  // (The inset's as if both sides had one size; as they are, Babylon's is 410 across: below.)
  const babylonTargets = [t("cam0.scene_colour", 1280, 720), t("cam1.scene_colour", 409, 245), t("cam2.scene_colour", 384, 245), t("cam0.canvas", 1280, 720)];
  const coreTargets = [t("surface.scene_colour", 1280, 720), t("own1.scene_colour", 409, 245), t("own2.scene_colour", 384, 245), ...cameras3dTargets];
  const caps = [indexed("babylon", 0, 0, babylonTargets), indexed("babylon", 0, 1, babylonTargets), indexed("core", 0, 0, coreTargets, { views: cameras3dDraws() }), indexed("core", 0, 1, coreTargets, { views: cameras3dDraws() })];
  const rows = planComparisons(caps);
  const at = (camera, target) => rows.find((r) => r.camera === camera && r.target === target);
  const change = (r) => r.jobs.find((j) => j.kind === "change");
  assert.deepEqual([0, 1, 2].map((c) => at(c, "scene_colour").coreSet), [0, 1, 2]);
  // Camera 0 shares: the core's target cut at its rectangle (all of the canvas), Babylon's whole.
  assert.deepEqual([change(at(0, "scene_colour")).b.key, change(at(0, "scene_colour")).b.crop], ["surface.scene_colour", { x: 0, y: 0, width: 1280, height: 720 }]);
  // The inset and the overlay: own set k's target whole against Babylon's camera target whole.
  for (const [camera, k, w] of [[1, 1, 409], [2, 2, 384]]) {
    const j = change(at(camera, "scene_colour"));
    assert.deepEqual([j.a.key, j.a.crop, j.b.key, j.b.crop, j.b.size], [`cam${camera}.scene_colour`, null, `own${k}.scene_colour`, null, { width: w, height: 245 }]);
    assert.equal(at(camera, "scene_colour").sizes, null);
  }
  // Babylon drew no finish texture: its canvas at the rectangle stands for it, and the core's canvas at the same rectangle for the own set's finish.
  const finish = change(at(1, "finish"));
  assert.deepEqual([finish.a.key, finish.a.crop, finish.b.key, finish.b.crop], ["cam0.canvas", { x: 845, y: 29, width: 409, height: 245 }, "surface.canvas", { x: 845, y: 29, width: 409, height: 245 }]);
  assert.match(at(1, "finish").coreNotes.join(), /the core's canvas at the camera's rectangle stands for own set 1's finish/);
  // The main view's finish: Babylon's canvas holds the inset and the overlay over it, the core's shared finish does not,
  // so the core's canvas stands for it too.
  assert.deepEqual([change(at(0, "finish")).b.key, change(at(0, "finish")).b.crop.width], ["surface.canvas", 1280]);
  assert.match(at(0, "finish").coreNotes.join(), /a later camera is drawn over it there/);
  // The canvas is compared whole.
  assert.deepEqual([change(at(2, "canvas")).a.crop, change(at(2, "canvas")).b.key, change(at(2, "canvas")).b.crop], [null, "surface.canvas", null]);
  // A Babylon target a pixel off the core's own set's, as the inset's is: a row that says so, no change pair, no crop.
  const off = babylonTargets.map((x) => (x.key === "cam1.scene_colour" ? t("cam1.scene_colour", 410, 245) : x));
  const offRows = planComparisons([indexed("babylon", 0, 0, off), indexed("babylon", 0, 1, off), ...caps.slice(2)]);
  const row = offRows.find((r) => r.camera === 1 && r.target === "scene_colour");
  assert.equal(row.jobs.filter((j) => j.kind === "change").length, 0);
  assert.equal(row.sizes, "Babylon's cam1.scene_colour is 410x245, the core's own1.scene_colour is 409x245: not cropped to fit");
  assert.equal(rowVerdict(row, []).status, "sizes differ");
});

test("the plan for split screen: both halves share the surface's targets and are cut at their rectangles", () => {
  const split = { ...fullCamera, canvas: { width: 1281, height: 720 }, cameras: [{ depth: 0, viewportPosition: [0, 0], viewportSize: [0.5, 1] }, { depth: 1, viewportPosition: [0.5, 0], viewportSize: [0.5, 1] }] };
  const draws = [{ canvasPass: 0, viewport: [0, 0, 641, 720], reads: ["surface.finish"] }, { canvasPass: 0, viewport: [641, 0, 640, 720], reads: ["surface.finish"] }];
  const mk = (arm, capture, targets, extra = {}) => ({ arm, load: 0, capture, station: "scene", set: "geometry", held: split, targets: targets.map((x) => ({ ...x, file: x.key })), notes: [], ...extra });
  // Babylon's halves: each its texture's size, 640.5 rounded half up to 641 across.
  const babylon = [t("cam0.depth", 641, 720), t("cam1.depth", 641, 720)];
  const core = [t("surface.depth", 1281, 720), t("surface.finish", 1281, 720)];
  const rows = planComparisons([mk("babylon", 0, babylon), mk("babylon", 1, babylon), mk("core", 0, core, { views: draws }), mk("core", 1, core, { views: draws })]).filter((r) => r.target === "depth");
  assert.deepEqual(rows.map((r) => r.coreSet), [0, 0]);
  assert.deepEqual(rows.map((r) => r.pairingNotes), [[], []]);
  // The core's halves are 641 and 640 (the edges rounded), Babylon's textures 641 each: the right one is said, not cropped.
  assert.deepEqual(rows.map((r) => r.sizes), [null, "Babylon's cam1.depth is 641x720, the core's surface.depth at the camera's rectangle is 640x720: not cropped to fit"]);
  // On an even width they agree and are compared, each half cut from the shared target.
  const even = { ...split, canvas: { width: 1280, height: 720 } };
  const evenDraws = [{ canvasPass: 0, viewport: [0, 0, 640, 720], reads: ["surface.finish"] }, { canvasPass: 0, viewport: [640, 0, 640, 720], reads: ["surface.finish"] }];
  const b2 = [t("cam0.depth", 640, 720), t("cam1.depth", 640, 720)], k2 = [t("surface.depth", 1280, 720)];
  const mk2 = (arm, capture, targets, extra) => ({ ...mk(arm, capture, targets, extra), held: even });
  const rows2 = planComparisons([mk2("babylon", 0, b2), mk2("babylon", 1, b2), mk2("core", 0, k2, { views: evenDraws }), mk2("core", 1, k2, { views: evenDraws })]).filter((r) => r.target === "depth");
  assert.deepEqual(rows2.map((r) => r.jobs.find((j) => j.kind === "change").b.crop), [{ x: 0, y: 0, width: 640, height: 720 }, { x: 640, y: 0, width: 640, height: 720 }]);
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
  // Like with like: a station's captures in one set (a set run after the shadows set's sequence is not compared with it).
  assert.deepEqual(heldDifferences([{ ...same, set: "shadows" }, moved]), []);
  assert.equal(heldDifferences([{ ...same, set: "shadows" }, same, moved]).length, 3);
});
