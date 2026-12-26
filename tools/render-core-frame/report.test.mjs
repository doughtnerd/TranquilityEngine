import { test } from "node:test";
import assert from "node:assert/strict";
import { expectedDifference } from "./expected.mjs";
import { figures, floorsNotNearZero, reportText, stepFramesText } from "./report.mjs";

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

/** The cameras3d fixture's main scene as held on 1280 x 720. */
const cameras3dHeld = {
  canvas: { width: 1280, height: 720 },
  cameras: [
    { index: 0, depth: 0, viewportPosition: [0, 0], viewportSize: [1, 1] },
    { index: 1, depth: 1, viewportPosition: [0.66, 0.62], viewportSize: [0.32, 0.34] },
    { index: 2, depth: 2, viewportPosition: [0.02, 0.04], viewportSize: [0.3, 0.34] },
  ],
};

test("the report says per camera whether the core gave it targets of its own or it shares the surface's", () => {
  const rows = [row("scene_colour", "x", { camera: 0, coreSet: 0 }), row("scene_colour", "x", { camera: 1, coreSet: 1 }), row("scene_colour", "x", { camera: 2, coreSet: null })];
  const text = reportText(run(rows));
  assert.match(text, /scene \/ colour \/ camera 0 \(the core: shares the surface's targets\):/);
  assert.match(text, /scene \/ colour \/ camera 1 \(the core: own targets \(set 1\)\):/);
  assert.match(text, /scene \/ colour \/ camera 2 \(the core: not paired with the core's targets\):/);
  assert.doesNotMatch(text, /expected \(/, "no expected difference outside cameras3d");
});

test("cameras3d: the README's expected difference is printed beside the small views' rows and the canvas's", () => {
  const rows = [
    row("scene_colour", "above the noise floor", { camera: 0, coreSet: 0 }),
    row("finish", "above the noise floor", { camera: 0, coreSet: 0, babylonTarget: "canvas" }),
    row("scene_colour", "above the noise floor", { camera: 1, coreSet: 1 }),
    row("scene_colour", "above the noise floor", { camera: 2, coreSet: 2 }),
    row("canvas", "above the noise floor", { camera: 2, coreSet: 2 }),
  ];
  const captures = [{ arm: "core", station: "scene", set: "colour", held: cameras3dHeld }];
  const text = reportText(run(rows, { sample: "cameras3d", captures }));
  const block = (camera, target) => text.split(`/ camera ${camera} (the core`)[1].split(`  ${target}:`)[1].split(/\n {2}(?=\S)|\n\n/)[0];
  assert.doesNotMatch(block(0, "scene_colour"), /expected/, "the main view's own targets are not affected");
  assert.match(block(0, "finish"), /the canvas at this camera's rectangle holds camera 1 \(1.68, its contents about 6 % narrower on Babylon's side\) and camera 2 \(1.57, its contents about 13 % narrower/);
  assert.match(block(1, "scene_colour"), /expected \(fixtures\/cameras3d\/README.md\): Babylon's path projects every camera after the first with the canvas's aspect \(1.78\), the core with the camera's rectangle's \(1.68\): this camera's contents differ in width by about 6 %; a Babylon defect, not the core's/);
  assert.match(block(2, "scene_colour"), /\(1.57\): this camera's contents differ in width by about 13 %/);
  assert.match(text.split("  canvas:")[1], /the canvas holds camera 1 .* and camera 2 /);
});

test("expected differences: none for another sample, a camera whose rectangle has the canvas's aspect, or no held scene", () => {
  const r = { camera: 1, target: "scene_colour", babylonTarget: "scene_colour" };
  assert.equal(expectedDifference("basic3d", r, cameras3dHeld), null);
  assert.equal(expectedDifference("cameras3d", r, null), null);
  const quarter = { canvas: { width: 1280, height: 720 }, cameras: [cameras3dHeld.cameras[0], { index: 1, depth: 1, viewportPosition: [0.5, 0.5], viewportSize: [0.5, 0.5] }] };
  assert.equal(expectedDifference("cameras3d", r, quarter), null, "640 x 360 has the canvas's aspect");
  assert.equal(expectedDifference("cameras3d", { ...r, camera: 0 }, cameras3dHeld), null, "the first camera projects right on both paths");
});

test("the kind's lines (kinds/lib.mjs): its waits and each station's draws, before the targets' count; none for a run without", () => {
  const kinds = { fixture: "clusters3d", what: "cluster meshes", dither: null, waits: [{ line: "babylon load 1 warm: idle after 44 frame(s)" }], fades: [], stations: [{ arm: "babylon", load: 0, set: "colour", station: "scene", values: { "frame.drawCalls": 12, "frame.triangles": 300 }, checks: [{ key: "frame.clusterTriangles", op: ">", value: 0, was: 0, ok: false }] }] };
  const text = reportText(run([row("canvas", "equal within §10.2 (i)")], { kinds, problems: ["clusters3d: Babylon did not draw cluster meshes as expected: load 1 colour scene: frame.clusterTriangles reads 0, wanted > 0"] }));
  assert.match(text, /\nKind: clusters3d \(cluster meshes\)\n {2}wait: babylon load 1 warm: idle after 44 frame\(s\)\n {2}babylon load 1 colour scene: 12 draw calls, 300 triangles; FAILED frame.clusterTriangles 0 > 0\n\ntargets:/);
  assert.match(text, /PROBLEM: clusters3d: Babylon did not draw cluster meshes as expected/);
  assert.doesNotMatch(reportText(run([row("canvas", "x")])), /Kind:|Draws/);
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

test("the cache sequence's frames: each step on each side, the frames between, what the public figures said, the warnings", () => {
  const f = { framesBefore: 4, armed: 1, logged: 5, pipelinesMade: 3, shadersMade: 1, framesWithPipelines: 2, armedPipelines: 0, armedShaders: 0, deviceStates: ["ready"], warnings: ["[myco] cannot draw yet: x"] };
  assert.equal(stepFramesText(f), "4 engine frame(s) since the previous step; armed 1 frame(s); 3 pipeline(s) and 1 shader(s) made over 5 logged frame(s) (2 making pipelines; the armed frame 0); warnings: [myco] cannot draw yet: x");
  assert.match(stepFramesText({ ...f, framesBefore: null, deviceStates: ["ready", "lost"], warnings: [] }), /^\? engine frame\(s\) since the previous step; .*; device ready, lost$/);
  const shadowRow = { ...row("shadow.cascades/Sun/cascade0", "equal within §10.2 (i)"), station: "scene@enter", set: "shadows", map: "shadow.cascades", states: { babylon: [], core: [] } };
  const step = (arm, label, index, before) => ({ arm, load: 0, set: "shadows", station: `scene@${label}`, step: label.split("#")[0], stepLabel: label, stepIndex: index, frame: { before, after: before + 1 }, frameLog: { frames: [{ frame: before + 1, pipelinesMade: 0, shadersMade: 0, deviceState: "ready" }], warnings: [] } });
  const text = reportText(run([shadowRow], { captures: [step("core", "enter", 0, 10), step("core", "restore#2", 1, 20)] }));
  assert.match(text, /cache sequence frames \(Graphics.frameStats after each engine frame; nothing public says pipelines pending or a frame not ready\):\n  enter core load 0: \? engine frame/);
  assert.match(text, /  restore#2 core load 0: 9 engine frame\(s\) since the previous step/);
});
