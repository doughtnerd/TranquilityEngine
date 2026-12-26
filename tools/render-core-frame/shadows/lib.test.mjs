// shadows/lib.mjs: the layers' lights and places, their states, the cache sequence's steps, and the `shadows` set's
// comparison end to end through results.mjs (target files on disk) and the report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeTargetFile } from "../babylon/lib.mjs";
import { compareCaptures, pruneTargets } from "../results.mjs";
import { reportText } from "../report.mjs";
import {
  DEFAULT_SEQUENCE,
  DEPTH_STEP,
  POINT_STEP,
  SEQUENCE_STEPS,
  castingLights,
  compareShadowPair,
  describeState,
  layerState,
  parseSequence,
  planShadowComparisons,
  resolveLayers,
  sequenceSummary,
  shadowFileName,
  shadowTarget,
  stepAction,
  stepStation,
} from "./lib.mjs";

const scene = {
  lights: [
    { name: "Sun", type: "directional", castShadows: true, enabled: true },
    { name: "Ambient", type: "ambient", castShadows: false, enabled: true },
    { name: "Spot", type: "spot", castShadows: true, enabled: true },
    { name: "Lamp", type: "point", castShadows: false, enabled: true },
    { name: "Bulb", type: "point", castShadows: true, enabled: true },
  ],
  tier: { shadowCascades: 4, cascadedLights: 4 },
};
const layer = (map, n, layers, light = null) => ({ key: `${map}.layer${n}`, map, light, layer: n, layers, width: 4, height: 4, gpuFormat: map === "shadow.point" ? "rgba16float" : "depth32float", bytesPerRow: 256, textureLabel: "", events: [] });

test("a layer's row name says its map, light and cascade or face; its file name holds no character a path can't", () => {
  assert.equal(shadowTarget("shadow.cascades", "Sun", { cascade: 2 }), "shadow.cascades/Sun/cascade2");
  assert.equal(shadowTarget("shadow.spot", "Spot"), "shadow.spot/Spot");
  assert.equal(shadowTarget("shadow.point", "Bulb", { face: 5 }), "shadow.point/Bulb/-z");
  assert.throws(() => shadowTarget("shadow.cascades.saved", "Sun"), /not one of the shadow maps/);
  assert.equal(shadowFileName("shadow.point/Bulb Lamp/+x"), "shadow.point_Bulb_Lamp_+x.mtgt");
});

test("the casting lights by kind, cascaded suns the tier's first", () => {
  const two = { lights: [{ name: "A", type: "directional", castShadows: true, enabled: true }, { name: "B", type: "directional", castShadows: true, enabled: true }, { name: "C", type: "directional", castShadows: true, enabled: false }], tier: { cascadedLights: 1 } };
  const l = castingLights(two);
  assert.deepEqual([l.cascadedSuns.map((x) => x.name), l.plainSuns.map((x) => x.name)], [["A"], ["B"]]);
  assert.deepEqual(castingLights(scene).points.map((x) => x.name), ["Bulb"]);
});

test("the core's layers are numbered by light: cascades light-major, six faces a point light, a spot a layer", () => {
  const layers = [...[0, 1, 2, 3].map((n) => layer("shadow.cascades", n, 4)), layer("shadow.spot", 0, 1), ...[0, 1, 2, 3, 4, 5].map((n) => layer("shadow.point", n, 6))];
  const { layers: out, notes } = resolveLayers("core", layers, scene);
  assert.deepEqual(notes, []);
  assert.deepEqual(out.map((l) => l.target), [
    "shadow.cascades/Sun/cascade0", "shadow.cascades/Sun/cascade1", "shadow.cascades/Sun/cascade2", "shadow.cascades/Sun/cascade3",
    "shadow.spot/Spot",
    "shadow.point/Bulb/+x", "shadow.point/Bulb/-x", "shadow.point/Bulb/+y", "shadow.point/Bulb/-y", "shadow.point/Bulb/+z", "shadow.point/Bulb/-z",
  ]);
  const two = { lights: [scene.lights[0], { name: "Moon", type: "directional", castShadows: true, enabled: true }], tier: { shadowCascades: 2, cascadedLights: 4 } };
  assert.deepEqual(resolveLayers("core", [0, 1, 2, 3].map((n) => layer("shadow.cascades", n, 4)), two).layers.map((l) => l.target), ["shadow.cascades/Sun/cascade0", "shadow.cascades/Sun/cascade1", "shadow.cascades/Moon/cascade0", "shadow.cascades/Moon/cascade1"]);
});

test("a core layer that is no light's, or a layer count that disagrees with the tier, is said", () => {
  const none = { lights: [scene.lights[0]], tier: { shadowCascades: 4, cascadedLights: 4 } };
  const r = resolveLayers("core", [layer("shadow.spot", 0, 1), layer("shadow.point", 0, 1), ...[0, 1, 2].map((n) => layer("shadow.cascades", n, 3))], none);
  assert.deepEqual(r.layers.map((l) => l.target), ["shadow.cascades/Sun/cascade0", "shadow.cascades/Sun/cascade1", "shadow.cascades/Sun/cascade2"]);
  assert.equal(r.notes.length, 3);
  assert.match(r.notes.join("\n"), /shadow.spot holds no light's map/);
  assert.match(r.notes.join("\n"), /3 layer\(s\) for 1 cascaded sun\(s\) at 4 cascade\(s\) each/);
});

test("Babylon's layers carry their light's name; a directional light's plain map and a light the World doesn't list are said", () => {
  const plain = { ...scene, tier: { ...scene.tier, cascadedLights: 0 } };
  const r = resolveLayers("babylon", [layer("shadow.cascades", 1, 4, "Sun"), layer("shadow.spot", 0, 1, "Spot"), layer("shadow.point", 3, 6, "Bulb"), layer("shadow.spot", 0, 1, "Ghost")], scene);
  assert.deepEqual(r.layers.map((l) => l.target), ["shadow.cascades/Sun/cascade1", "shadow.spot/Spot", "shadow.point/Bulb/-y", "shadow.spot/Ghost"]);
  assert.match(r.notes[0], /"Ghost", a light the World doesn't list/);
  const p = resolveLayers("babylon", [layer("shadow.spot", 0, 1, "Sun")], plain);
  assert.deepEqual(p.layers, []);
  assert.match(p.notes[0], /plain map/);
});

test("a layer's state: its last frame's clear, restore or draws over; saved and movers beside", () => {
  const e = (op, extra = {}) => ({ frame: 3, op, clear: false, ...extra });
  assert.deepEqual(layerState([]), { state: "left", movers: false, saved: false, frames: [] });
  assert.deepEqual(layerState([e("save")]), { state: "left", movers: false, saved: true, frames: [3] });
  assert.deepEqual(layerState([e("draw", { clear: true })]), { state: "redrawn", movers: false, saved: false, frames: [3] });
  assert.deepEqual(layerState([e("draw", { clear: true }), e("save"), e("draw")]), { state: "redrawn", movers: true, saved: true, frames: [3] });
  assert.deepEqual(layerState([e("restore", { copy: true }), e("draw")]), { state: "restored", movers: true, saved: false, frames: [3] });
  assert.deepEqual(layerState([e("draw")]), { state: "drawn over", movers: true, saved: false, frames: [3] });
  // Two frames seen: the last one counts.
  const two = layerState([{ frame: 2, op: "draw", clear: true }, { frame: 3, op: "restore" }]);
  assert.deepEqual([two.state, two.frames], ["restored", [2, 3]]);
  assert.equal(describeState(two), "restored, 2 frames seen");
  assert.equal(describeState({ state: "redrawn", saved: true, movers: true, frames: [3] }), "redrawn, saved, movers drawn over it");
});

test("the cache sequence: its steps, the default, the parser, and what applyStep is given", () => {
  assert.deepEqual(DEFAULT_SEQUENCE, ["drawn", "enter", "restore", "settled"]);
  assert.deepEqual(parseSequence("none"), []);
  assert.deepEqual(parseSequence("restore, drawn"), ["restore", "drawn"]);
  assert.throws(() => parseSequence("drawn,drawn"), /twice/);
  assert.throws(() => parseSequence("bounce"), /--sequence wants none or some of drawn, enter, restore, settled/);
  // The mover rule's frames (casterMotion.ts: 30, doubled once it moves again) set the waits.
  assert.ok(SEQUENCE_STEPS.enter.wait > 30, "every mover still before it starts");
  assert.ok(SEQUENCE_STEPS.restore.wait < 30, "still moving when it steps again");
  assert.ok(SEQUENCE_STEPS.settled.wait > 60, "past its doubled settle frames");
  assert.ok(SEQUENCE_STEPS.drawn.prepareFrames >= 3, "away long enough that the cascades' boxes are not brief (cachedCascade.ts BRIEF)");
  assert.deepEqual(stepAction(SEQUENCE_STEPS.enter.act), { away: null, move: 1, delta: [0.15, 0, 0.1], movers: "mover", offsets: { camera: [0, 0, -60], light: [0, 30, 0] } });
  assert.equal(stepStation("scene", "drawn"), "scene@drawn");
});

const img = (data, channels = 1) => ({ width: 2, height: 2, channels, sample: "f32", data: Float32Array.from(data) });

test("a depth layer compares within one depth step; a point face by its red channel within one half-float step", () => {
  const job = { kind: "change" };
  const depth = { map: "shadow.cascades", target: "shadow.cascades/Sun/cascade0" };
  const a = img([0.5, 0.6, 1, 1]);
  const one = compareShadowPair(job, depth, a, img([0.5 + DEPTH_STEP, 0.6, 1, 1]));
  assert.ok(one.depth.steps <= 1.0001 && one.depth.different === 0);
  const two = compareShadowPair(job, depth, a, img([0.5 + 3 * DEPTH_STEP, 0.6, 1, 1]));
  assert.equal(two.depth.different, 1);
  assert.equal(two.gpuFormat, "depth32float");
  const point = { map: "shadow.point", target: "shadow.point/Bulb/+x" };
  const p = compareShadowPair(job, point, img([0.5, 0.7, 1, 1]), img([0.5 + POINT_STEP / 2, 0.7, 1, 1]));
  assert.equal(p.depth.different, 0);
  assert.equal(p.samples.tolerance, POINT_STEP);
  // A reversed depth reads far better inverted.
  const inv = compareShadowPair(job, depth, img([0.2, 0.3, 0.4, 0.5]), img([0.8, 0.7, 0.6, 0.5]));
  assert.ok(inv.invertedMeanAbs < 1e-6 && inv.samples.meanAbs > 0.1);
});

// --- End to end: captures on disk, compared by results.mjs, written by the report -------------------------------------

/** A layer file as run.mjs writes it: `rows` the picture's rows as the arm stores them. */
function writeLayer(dir, name, rows, channels = 1) {
  const data = Float32Array.from(rows.flat());
  const image = { width: rows[0].length / channels, height: rows.length, channels, sample: "f32", data };
  const file = join(dir, name);
  writeFileSync(file, encodeTargetFile(image, { gpuFormat: channels === 4 ? "rgba16float" : "depth32float" }));
  return file;
}

function shadowCapture(dir, arm, load, station, layers) {
  const folder = join(dir, arm, `load-${load}`, station);
  mkdirSync(folder, { recursive: true });
  return {
    arm, load, station, set: "shadows", capture: 0, held: null, targets: [], notes: [],
    shadowLayers: layers.map((l) => ({ key: l.target, target: l.target, map: l.map, light: l.light, cascade: l.cascade ?? null, face: l.face ?? null, gpuFormat: l.channels === 4 ? "rgba16float" : "depth32float", state: l.state, file: writeLayer(folder, shadowFileName(l.target), l.rows, l.channels ?? 1) })),
  };
}

test("the shadows set end to end: layers paired by light and layer, Babylon's turned, a point face's red alone, a layer one side lacks is a row, states reported", () => {
  const dir = mkdtempSync(join(tmpdir(), "h1-shadows-"));
  try {
    // Babylon stores its layers upside down: the same picture as the core's, rows reversed.
    const up = [[0.25, 0.5], [0.75, 1]], down = [...up].reverse();
    const redrawn = { state: "redrawn", movers: false, saved: false, frames: [9] }, restored = { state: "restored", movers: true, saved: false, frames: [40] };
    const faceCore = [[0.5, 9, 9, 9, 0.6, 9, 9, 9], [0.7, 9, 9, 9, 1, 9, 9, 9]]; // green, blue, alpha: whatever the core keeps
    const faceBabylon = [[0.7, 1, 1, 1, 1, 1, 1, 1], [0.5, 1, 1, 1, 0.6, 1, 1, 1]];
    const babylonLayers = [
      { target: "shadow.cascades/Sun/cascade0", map: "shadow.cascades", light: "Sun", cascade: 0, rows: down, state: redrawn },
      { target: "shadow.point/Bulb/+x", map: "shadow.point", light: "Bulb", face: 0, rows: faceBabylon, channels: 4, state: redrawn },
      { target: "shadow.spot/Spot", map: "shadow.spot", light: "Spot", rows: down, state: redrawn },
    ];
    const coreLayers = [
      { target: "shadow.cascades/Sun/cascade0", map: "shadow.cascades", light: "Sun", cascade: 0, rows: up, state: redrawn },
      { target: "shadow.point/Bulb/+x", map: "shadow.point", light: "Bulb", face: 0, rows: faceCore, channels: 4, state: redrawn },
    ];
    const caps = [
      shadowCapture(dir, "babylon", 0, "scene", babylonLayers),
      shadowCapture(dir, "core", 0, "scene", coreLayers),
      shadowCapture(dir, "babylon", 1, "scene", babylonLayers),
      shadowCapture(dir, "core", 1, "scene", coreLayers),
      shadowCapture(dir, "babylon", 0, "scene@restore", [{ ...babylonLayers[0], state: restored }]),
      shadowCapture(dir, "core", 0, "scene@restore", [{ ...coreLayers[0], rows: [[0.25, 0.5], [0.75, 0.9]], state: redrawn }]),
    ];
    const plan = planShadowComparisons(caps);
    assert.deepEqual(plan.map((r) => `${r.station} ${r.target}`), ["scene shadow.cascades/Sun/cascade0", "scene shadow.spot/Spot", "scene shadow.point/Bulb/+x", "scene@restore shadow.cascades/Sun/cascade0"]);
    const rows = compareCaptures(caps, join(dir, "out")).filter((r) => r.map);
    const by = (station, target) => rows.find((r) => r.station === station && r.target === target);
    assert.equal(by("scene", "shadow.cascades/Sun/cascade0").status, "equal within §10.2 (i)");
    assert.equal(by("scene", "shadow.point/Bulb/+x").status, "equal within §10.2 (i)", "the red channel alone; Babylon's turned");
    assert.equal(by("scene", "shadow.spot/Spot").status, "missing on the core's side");
    assert.equal(by("scene", "shadow.cascades/Sun/cascade0").floor.across.pairs, 1, "Babylon against itself across loads");
    const r = by("scene@restore", "shadow.cascades/Sun/cascade0");
    assert.equal(r.status, "above the noise floor");
    assert.ok(r.change.depthSteps > 1);
    assert.match(r.notes.join("\n"), /different things to the layer: Babylon restored, movers drawn over it; the core redrawn/);
    assert.equal(r.diff, "diff/scene@restore.shadows.shadow.cascades_Sun_cascade0.png");
    const summary = sequenceSummary(rows);
    assert.deepEqual(summary.exercised.restored, { babylon: true, core: false });
    const text = reportText({ when: "w", sample: "shadows3d", build: "b", browser: "msedge", headless: false, size: "1280x720", projectNotes: [], arms: [], stations: ["scene"], sets: ["shadows"], perStation: 1, hold: 1, between: 1, heldDifferences: [], rows, problems: [], shadowAssumptions: ["an assumption"] });
    assert.match(text, /scene \/ shadows \/ shadow maps:/);
    assert.match(text, /shadow.point\/Bulb\/\+x: EQUAL WITHIN §10.2 \(I\)/);
    assert.match(text, /the layer this frame: Babylon load 0: restored, movers drawn over it; the core load 0: redrawn/);
    assert.match(text, /cache sequence/);
    assert.match(text, /restored: babylon seen, core NOT SEEN/);
    assert.match(text, /assumed: an assumption/);
    // Pruning keeps each arm's first capture of a station: the second loads' layer files go.
    assert.equal(pruneTargets(caps), 5);
    assert.equal(caps[2].shadowLayers[0].file, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
