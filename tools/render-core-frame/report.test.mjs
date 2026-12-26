import { test } from "node:test";
import assert from "node:assert/strict";
import { figures, floorsNotNearZero, reportText } from "./report.mjs";

const zero = { pairs: 1, maxAbs: 0, meanAbs: 0, share: 0, tolerance: 1e-5, depthSteps: null, pictureMae: null, pictureShare: null };
const row = (target, status, extra = {}) => ({ station: "scene", set: "colour", camera: 0, target, babylonTarget: target, status, change: null, floor: { within: zero, across: { ...zero, pairs: 2 } }, coreFloor: null, notes: [], diff: null, ...extra });

function run(rows, extra = {}) {
  return {
    when: "2026-12-25T12:00:00.000Z",
    sample: "playground3d",
    build: "C:/exports/playground3d",
    browser: "msedge",
    browserVersion: "159.0",
    headless: false,
    size: "1280x720",
    projectNotes: ["the default World starts paused (bootstrap.worlds[0].timeScale 0): Time.time is 0 in every frame"],
    arms: [{ arm: "babylon", loads: 2, quality: "Harness", switches: { frame: false } }, { arm: "core", loads: 2, quality: "Harness", switches: { frame: true } }],
    stations: ["scene", "yaw15"],
    sets: ["geometry", "colour"],
    perStation: 2,
    hold: 120,
    between: 30,
    heldDifferences: [],
    rows,
    problems: [],
    ...extra,
  };
}

test("figures: mean, max, the share over the tolerance, and the depth and picture rules where they apply", () => {
  assert.equal(figures(null), "none");
  assert.equal(figures({ ...zero, meanAbs: 0.00123, maxAbs: 0.5, share: 0.2 }), "mean 1.23e-3, max 0.5, 20 % over 1.00e-5 (1 pair)");
  assert.equal(figures({ ...zero, pairs: 2, depthSteps: 3 }), "mean 0, max 0, 0 % over 1.00e-5, depth 3 steps (2 pairs)");
  assert.equal(figures({ ...zero, tolerance: 1, pictureMae: 0.05, pictureShare: 0.001 }), "mean 0, max 0, 0 % over 1, picture MAE 0.05 levels and 0.1 % over 8 (1 pair)");
});

test("the report: the run's facts, the held scene, the floor's verdict, each target with all three figures and its difference image", () => {
  const change = { ...zero, pairs: 2, meanAbs: 0.02, maxAbs: 0.25, share: 0.125 };
  const text = reportText(run([row("depth", "missing on the core's side", { set: "geometry" }), row("scene_colour", "above the noise floor", { change, coreFloor: zero, diff: "diff/scene.colour.cam0.scene_colour.png", notes: ["a note"] })]));
  const lines = text.split("\n");
  assert.match(lines[0], /^The reference harness, the core frame against Babylon's \(task F6\): 2026-12-25/);
  assert.match(text, /browser msedge 159.0; page 1280x720/);
  assert.match(text, /held: the default World starts paused/);
  assert.match(text, /arms: babylon 2 load\(s\), Graphics.quality Harness, renderCore frame=false; core 2 load\(s\), Graphics.quality Harness, renderCore frame=true/);
  assert.match(text, /scene held: the same clock, camera poses and mesh renderer poses in every capture of a station/);
  assert.match(text, /noise floor near zero: yes/);
  assert.match(text, /scene \/ geometry \/ camera 0:\n {2}depth: MISSING ON THE CORE'S SIDE\n {4}Babylon vs Babylon: within a load mean 0, max 0, 0 % over 1.00e-5 \(1 pair\); across loads .*\(2 pairs\)\n\n/);
  assert.match(text, / {2}scene_colour: ABOVE THE NOISE FLOOR\n {4}core vs Babylon: {4}mean 0.02, max 0.25, 12.5 % over 1.00e-5 \(2 pairs\)\n/);
  assert.match(text, / {4}core vs core: {7}mean 0/);
  assert.match(text, / {4}difference image: {3}diff\/scene.colour.cam0.scene_colour.png\n {4}note: a note/);
  assert.match(text, /targets: 1 missing on the core's side, 1 above the noise floor/);
  assert.match(text, /DONE: every load ran; the rows above are recorded, not gated/);
});

test("a floor that is not near zero, a scene that moved and the problems are said", () => {
  const moving = row("scene_colour", "within the noise floor", { floor: { within: zero, across: { ...zero, share: 0.2, maxAbs: 993 } } });
  assert.deepEqual(floorsNotNearZero([moving, row("canvas", "equal within §10.2 (i)")]), ["scene/colour cam0.scene_colour"]);
  const depthOnly = row("depth", "x", { floor: { within: { ...zero, depthSteps: 2 }, across: null } });
  assert.deepEqual(floorsNotNearZero([depthOnly]), ["scene/colour cam0.depth"], "more than one depth step is not near zero");
  const noted = reportText(run([moving], { captureNotes: ["core colour: surface.finish: drawn in no render pass of the capture; read after the frame"], pruned: 12 }));
  assert.match(noted, /capture note: core colour: surface.finish: drawn in no render pass/);
  assert.match(noted, /12 target file\(s\) of later captures deleted once compared/);
  const text = reportText(run([moving], { heldDifferences: ["core load 1 colour capture 0 at scene: Time.time 0.5 (the first capture's 0)"], problems: ["the scene was not held"] }));
  assert.match(text, /scene held: NO, it differs between captures:\n {2}core load 1/);
  assert.match(text, /noise floor near zero: NO, Babylon against Babylon differs at scene\/colour cam0.scene_colour/);
  assert.match(text, /PROBLEM: the scene was not held\nDONE WITH 1 PROBLEM\(S\)\n$/);
});
