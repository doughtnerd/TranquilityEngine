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
  comparedFormat,
  compareShadowPair,
  describeState,
  idleShadowLayers,
  layerState,
  mainLight,
  parseSequence,
  passList,
  planShadowComparisons,
  resolveLayers,
  shadowVerdict,
  sequencePlan,
  sequenceSummary,
  sequenceTimeline,
  shadowFileName,
  shadowTarget,
  stepAction,
  stepFrames,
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
  // A point face by its layer and the direction Babylon draws that layer looking along (its ±Y swapped).
  assert.equal(shadowTarget("shadow.point", "Bulb", { face: 2 }), "shadow.point/Bulb/face2(-y)");
  assert.equal(shadowTarget("shadow.point", "Bulb", { face: 5 }), "shadow.point/Bulb/face5(-z)");
  assert.throws(() => shadowTarget("shadow.cascades.saved", "Sun"), /not one of the shadow maps/);
  assert.equal(shadowFileName("shadow.point/Bulb Lamp/face0(+x)"), "shadow.point_Bulb_Lamp_face0_+x_.mtgt");
});

test("the casting lights by kind, cascaded suns the tier's first", () => {
  const two = { lights: [{ name: "A", type: "directional", castShadows: true, enabled: true }, { name: "B", type: "directional", castShadows: true, enabled: true }, { name: "C", type: "directional", castShadows: true, enabled: false }], tier: { cascadedLights: 1 } };
  const l = castingLights(two);
  assert.deepEqual([l.cascadedSuns.map((x) => x.name), l.plainSuns.map((x) => x.name)], [["A"], ["B"]]);
  assert.deepEqual(castingLights(scene).points.map((x) => x.name), ["Bulb"]);
});

test("the cascaded lights take the core's slots: the World's sun first (flagged, else the brightest), then the World's order", () => {
  const sun = (name, extra = {}) => ({ name, type: "directional", castShadows: true, enabled: true, intensity: 1, color: { r: 1, g: 1, b: 1 }, ...extra });
  const tier = { shadowCascades: 2, cascadedLights: 3 };
  // The brightest is the sun when none is flagged.
  assert.deepEqual(castingLights({ lights: [sun("A"), sun("B", { intensity: 3 }), sun("C")], tier }).cascadedSuns.map((l) => l.name), ["B", "A", "C"]);
  // Colours rank as the core's rows do, by the sRGB curve: grey 0.1 is 0.01002 of light, over 0.008 (a 2.2 power: 0.0063).
  assert.equal(mainLight({ lights: [sun("Faint", { intensity: 0.008 }), sun("Dusk", { color: { r: 0.1, g: 0.1, b: 0.1 } })] }).name, "Dusk");
  // A flagged sun wins over a brighter one.
  const flagged = { lights: [sun("A", { intensity: 5 }), sun("B"), sun("C", { sun: true })], tier };
  assert.equal(mainLight(flagged).name, "C");
  assert.deepEqual(castingLights(flagged).cascadedSuns.map((l) => l.name), ["C", "A", "B"]);
  // A sun past the tier's cascaded lights (or casting nothing) takes no slot; the rest keep the World's order.
  const past = { lights: [sun("A"), sun("B"), sun("C", { sun: true })], tier: { shadowCascades: 2, cascadedLights: 2 } };
  assert.deepEqual(castingLights(past).cascadedSuns.map((l) => l.name), ["A", "B"]);
  const layers = [0, 1, 2, 3].map((n) => ({ key: `k${n}`, map: "shadow.cascades", light: null, layer: n, layers: 6, events: [] }));
  assert.deepEqual(resolveLayers("core", layers, flagged).layers.map((l) => l.target), ["shadow.cascades/C/cascade0", "shadow.cascades/C/cascade1", "shadow.cascades/A/cascade0", "shadow.cascades/A/cascade1"]);
});

test("the core's layers are numbered by light: cascades light-major, six faces a point light, a spot a layer", () => {
  const scene1 = { ...scene, tier: { shadowCascades: 4, cascadedLights: 1 } };
  const layers = [...[0, 1, 2, 3].map((n) => layer("shadow.cascades", n, 4)), layer("shadow.spot", 0, 1), ...[0, 1, 2, 3, 4, 5].map((n) => layer("shadow.point", n, 6))];
  const { layers: out, notes } = resolveLayers("core", layers, scene1);
  assert.deepEqual(notes, []);
  assert.deepEqual(out.map((l) => l.target), [
    "shadow.cascades/Sun/cascade0", "shadow.cascades/Sun/cascade1", "shadow.cascades/Sun/cascade2", "shadow.cascades/Sun/cascade3",
    "shadow.spot/Spot",
    "shadow.point/Bulb/face0(+x)", "shadow.point/Bulb/face1(-x)", "shadow.point/Bulb/face2(-y)", "shadow.point/Bulb/face3(+y)", "shadow.point/Bulb/face4(+z)", "shadow.point/Bulb/face5(-z)",
  ]);
  const two = { lights: [scene.lights[0], { name: "Moon", type: "directional", castShadows: true, enabled: true, intensity: 0.2 }], tier: { shadowCascades: 2, cascadedLights: 2 } };
  assert.deepEqual(resolveLayers("core", [0, 1, 2, 3].map((n) => layer("shadow.cascades", n, 4)), two).layers.map((l) => l.target), ["shadow.cascades/Sun/cascade0", "shadow.cascades/Sun/cascade1", "shadow.cascades/Moon/cascade0", "shadow.cascades/Moon/cascade1"]);
});

test("the core's cascade array has a slot's room for every cascaded light the tier allows: a slot no light takes is slot<s>, unlit", () => {
  // The GPU run's case: one sun, a tier of 4 cascaded lights × 4 cascades, 16 layers.
  const r = resolveLayers("core", Array.from({ length: 16 }, (_, n) => layer("shadow.cascades", n, 16)), scene);
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.layers.slice(0, 5).map((l) => [l.target, l.slot, l.cascade, l.unlit]), [
    ["shadow.cascades/Sun/cascade0", 0, 0, false], ["shadow.cascades/Sun/cascade1", 0, 1, false], ["shadow.cascades/Sun/cascade2", 0, 2, false], ["shadow.cascades/Sun/cascade3", 0, 3, false],
    ["shadow.cascades/slot1/cascade0", 1, 0, true],
  ]);
  assert.equal(r.layers[15].target, "shadow.cascades/slot3/cascade3");
  assert.equal(r.layers.filter((l) => l.unlit).length, 12);
  // A second point light's room past the World's point lights is unlit too.
  const p = resolveLayers("core", Array.from({ length: 12 }, (_, n) => layer("shadow.point", n, 12)), scene);
  assert.deepEqual([p.layers[6].target, p.layers[6].unlit, p.layers[5].target], ["shadow.point/slot1/face0(+x)", true, "shadow.point/Bulb/face5(-z)"]);
});

test("C20's size classes: a class's array holds its lights in light row order; arrays of two classes of a kind are said", () => {
  const sized = (map, n, layers, sizeClass) => ({ ...layer(map, n, layers), key: `${map}.${sizeClass}.layer${n}`, sizeClass, width: sizeClass, height: sizeClass });
  const two = { lights: [...scene.lights, { name: "Spot2", type: "spot", castShadows: true, enabled: true }], tier: scene.tier };
  // shadows3d at its tier: spot 512, point 256; the class's k-th layer (k-th six) is the kind's k-th light
  const r = resolveLayers("core", [sized("shadow.spot", 0, 2, 512), sized("shadow.spot", 1, 2, 512), ...[0, 5].map((n) => sized("shadow.point", n, 6, 256))], two);
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.layers.map((l) => [l.target, l.sizeClass]), [["shadow.spot/Spot", 512], ["shadow.spot/Spot2", 512], ["shadow.point/Bulb/face0(+x)", 256], ["shadow.point/Bulb/face5(-z)", 256]]);
  // two spot arrays at once (no light asks for a size of its own today): the harness can't say which light is where
  const m = resolveLayers("core", [sized("shadow.spot", 0, 1, 512), sized("shadow.spot", 0, 1, 1024)], two);
  assert.match(m.notes.join("\n"), /shadow.spot has arrays of 512, 1024 texels/);
  assert.deepEqual(m.layers.map((l) => [l.target, l.unlit]), [["shadow.spot/512:slot0", true], ["shadow.spot/1024:slot0", true]]);
});

test("a core layer that is no light's, or a layer count that disagrees with the tier, is said", () => {
  const none = { lights: [scene.lights[0]], tier: { shadowCascades: 4, cascadedLights: 4 } };
  const r = resolveLayers("core", [layer("shadow.spot", 0, 1), layer("shadow.point", 0, 1), ...[0, 1, 2].map((n) => layer("shadow.cascades", n, 3))], none);
  assert.deepEqual(r.layers.map((l) => l.target), ["shadow.cascades/Sun/cascade0", "shadow.cascades/Sun/cascade1", "shadow.cascades/Sun/cascade2"]);
  assert.equal(r.notes.length, 3);
  assert.match(r.notes.join("\n"), /shadow.spot holds no light's map/);
  assert.match(r.notes.join("\n"), /shadow.cascades has 3 layer\(s\), fewer than its 4 cascaded light\(s\) × 4 cascade\(s\)/);
});

test("a plain map is a layer of the cascade array after the cascade layers; on a tier of one cascade the first sun's is layer 0", () => {
  const sun = (name, extra = {}) => ({ name, type: "directional", castShadows: true, enabled: true, intensity: 1, color: { r: 1, g: 1, b: 1 }, ...extra });
  // One cascaded light × 4 cascades, two casting suns: the first is cascaded (layers 0 to 3), the second's plain map is layer 4.
  const mixed = { lights: [sun("A"), sun("B")], tier: { shadowCascades: 4, cascadedLights: 1 } };
  const cast = castingLights(mixed);
  assert.deepEqual([cast.cascadedSuns.map((l) => l.name), cast.plainSuns.map((l) => l.name)], [["A"], ["B"]]);
  const r = resolveLayers("core", Array.from({ length: 5 }, (_, n) => layer("shadow.cascades", n, 5)), mixed);
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.layers.map((l) => [l.map, l.target, l.slot, l.cascade, l.unlit]), [
    ["shadow.cascades", "shadow.cascades/A/cascade0", 0, 0, false], ["shadow.cascades", "shadow.cascades/A/cascade1", 0, 1, false], ["shadow.cascades", "shadow.cascades/A/cascade2", 0, 2, false], ["shadow.cascades", "shadow.cascades/A/cascade3", 0, 3, false],
    ["shadow.plain", "shadow.plain/B", 0, null, false],
  ]);
  // A layer file of a plain map is the layer's capture key, not its map's name: the capture key says it is the array's layer 4.
  assert.equal(r.layers[4].key, "shadow.cascades.layer4");
  // The main light takes the first plain map: a flagged sun past the cascaded lights is plain map 0, the others follow in the World's order.
  const three = { lights: [sun("A"), sun("B"), sun("C", { sun: true }), sun("D")], tier: { shadowCascades: 2, cascadedLights: 1 } };
  const t = resolveLayers("core", Array.from({ length: 5 }, (_, n) => layer("shadow.cascades", n, 5)), three);
  assert.deepEqual(t.notes, []);
  assert.deepEqual(t.layers.slice(2).map((l) => l.target), ["shadow.plain/C", "shadow.plain/B", "shadow.plain/D"]);
  // A tier of one cascade cascades no light: the sun's plain map is layer 0, the second sun's layer 1.
  const low = { lights: [sun("A"), sun("B")], tier: { shadowCascades: 1, cascadedLights: 4 } };
  assert.deepEqual(castingLights(low).cascadedSuns, []);
  const l = resolveLayers("core", [layer("shadow.cascades", 0, 2), layer("shadow.cascades", 1, 2)], low);
  assert.deepEqual([l.notes, l.layers.map((x) => x.target)], [[], ["shadow.plain/A", "shadow.plain/B"]]);
  // A plain layer no light takes (the harness knows fewer casting suns) is slot-named and said; with no sun at all, an array of one layer holds nothing.
  const fewer = resolveLayers("core", [layer("shadow.cascades", 0, 2), layer("shadow.cascades", 1, 2)], { lights: [sun("A")], tier: { shadowCascades: 1, cascadedLights: 4 } });
  assert.deepEqual(fewer.layers.map((x) => [x.target, x.unlit]), [["shadow.plain/A", false], ["shadow.plain/slot1", true]]);
  assert.match(fewer.notes.join("\n"), /2 plain layer\(s\)/);
  const none = resolveLayers("core", [layer("shadow.cascades", 0, 1)], { lights: [], tier: { shadowCascades: 1, cascadedLights: 4 } });
  assert.deepEqual([none.layers, none.notes.length], [[], 1]);
  // The shadow tier's full array (4 cascaded lights × 4 cascades) holds one more layer for each plain map after them: with
  // one sun, which the cascades take, the array of 16 holds no plain map and says nothing.
  const full = resolveLayers("core", Array.from({ length: 16 }, (_, n) => layer("shadow.cascades", n, 16)), scene);
  assert.deepEqual([full.notes, full.layers.some((x) => x.map === "shadow.plain")], [[], false]);
  // More plain layers than the core makes are said.
  const many = resolveLayers("core", Array.from({ length: 6 }, (_, n) => layer("shadow.cascades", n, 6)), { lights: [sun("A")], tier: { shadowCascades: 1, cascadedLights: 4 } });
  assert.match(many.notes.join("\n"), /6 layer\(s\) after its cascade layers, more than the 4 plain maps/);
});

test("Babylon's plain map is told by its light's type: the depth labelled as a spot light's, of a directional light not cascaded", () => {
  const sun = (name) => ({ name, type: "directional", castShadows: true, enabled: true, intensity: 1, color: { r: 1, g: 1, b: 1 } });
  const world = { lights: [sun("A"), sun("B"), scene.lights[2]], tier: { shadowCascades: 4, cascadedLights: 1 } };
  const r = resolveLayers("babylon", [layer("shadow.cascades", 2, 4, "A"), layer("shadow.spot", 0, 1, "B"), layer("shadow.spot", 0, 1, "Spot")], world);
  assert.deepEqual(r.layers.map((l) => [l.map, l.target, l.slot]), [["shadow.cascades", "shadow.cascades/A/cascade2", 0], ["shadow.plain", "shadow.plain/B", 0], ["shadow.spot", "shadow.spot/Spot", 0]]);
  // The pairing is by name: the core's plain map k of the same World is "B" too.
  const core = resolveLayers("core", Array.from({ length: 5 }, (_, n) => layer("shadow.cascades", n, 5)), world);
  assert.equal(core.layers[4].target, r.layers[1].target);
  // On a tier of one cascade the sun has a plain map and no cascade layer.
  const low = { ...world, tier: { shadowCascades: 1, cascadedLights: 4 } };
  assert.deepEqual(resolveLayers("babylon", [layer("shadow.spot", 0, 1, "A")], low).layers.map((l) => l.target), ["shadow.plain/A"]);
  // A sun the harness takes as cascaded that Babylon gave a plain map is said.
  const odd = resolveLayers("babylon", [layer("shadow.spot", 0, 1, "A")], world);
  assert.match(odd.notes.join("\n"), /plain map, but the harness takes it as cascaded/);
});

test("Babylon's layers carry their light's name; a light the World doesn't list is said", () => {
  const r = resolveLayers("babylon", [layer("shadow.cascades", 1, 4, "Sun"), layer("shadow.spot", 0, 1, "Spot"), layer("shadow.point", 3, 6, "Bulb"), layer("shadow.spot", 0, 1, "Ghost")], scene);
  assert.deepEqual(r.layers.map((l) => l.target), ["shadow.cascades/Sun/cascade1", "shadow.spot/Spot", "shadow.point/Bulb/face3(+y)", "shadow.spot/Ghost"]);
  assert.match(r.notes[0], /"Ghost", a light the World doesn't list/);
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
  const two = layerState([{ frame: 2, op: "draw", clear: true }, { frame: 3, op: "restore", copy: true }]);
  assert.deepEqual([two.state, two.frames], ["restored", [2, 3]]);
  assert.equal(describeState(two), "restored, 2 frames seen");
  assert.equal(describeState({ state: "redrawn", saved: true, movers: true, frames: [3] }), "redrawn, saved, movers drawn over it");
});

test("a kept layer's third step is the movers drawn over it, not a restore: the kept report's core point face at enter, and its later steps, read by one rule on both sides", () => {
  const f = 9;
  // The kept report (cm2-data/report-shadows3d.txt, scene@enter, the core's face +X): `clear, draw "localShadows/casters/point" >
  // copy out to localShadows/target/shadow.point.saved (cache) > load, restore by "localShadows/casters/point"`, as the page
  // then recorded the last pass (a pass that sampled the cache: op restore, not a copy).
  const enter = [
    { frame: f, op: "draw", clear: true, pass: "localShadows/casters/point" },
    { frame: f, op: "save", into: "localShadows/target/shadow.point.saved", intoCache: true },
    { frame: f, op: "restore", clear: false, pass: "localShadows/casters/point" },
  ];
  assert.equal(describeState(layerState(enter)), "redrawn, saved, movers drawn over it");
  assert.deepEqual(passList(enter), ['clear, draw "localShadows/casters/point"', "copy out to localShadows/target/shadow.point.saved (cache)", 'load, draw "localShadows/casters/point" (reads the cache)']);
  // The page now records that pass as a draw that reads the cache: the same words.
  const now = [enter[0], enter[1], { frame: f, op: "draw", clear: false, pass: "localShadows/casters/point", readsCache: true }];
  assert.deepEqual([layerState(now), passList(now)], [layerState(enter), passList(enter)]);
  // Its later steps: a copy in from the saved array restores the face, the movers pass draws over it.
  const later = [{ frame: f, op: "restore", copy: true, from: "localShadows/target/shadow.point.saved", fromCache: true }, ...now.slice(2)];
  assert.equal(describeState(layerState(later)), "restored, movers drawn over it");
  assert.deepEqual(passList(later), ["copy in from localShadows/target/shadow.point.saved (cache)", 'load, draw "localShadows/casters/point" (reads the cache)']);
  // Babylon's face the same way: the static casters redrawn, the cache filled by a pass (a save), the movers' pass over it.
  const babylon = [
    { frame: f, op: "draw", clear: true, pass: "[785|7] - light:Bulb_shadowMap - RenderPass", draws: 4 },
    { frame: f, op: "save", pass: "[785|8] - light:Bulb_shadowMap_static - RenderPass", into: "BabylonWebGPUDevice0_TextureCube_InternalUniqueId32_8x8x6", intoCache: true },
    { frame: f, op: "draw", clear: false, pass: "[785|9] - light:Bulb_shadowMap - RenderPass", readsCache: true, draws: 2 },
  ];
  assert.equal(describeState(layerState(babylon)), "redrawn, saved, movers drawn over it");
  assert.match(passList(babylon)[2], /^load, draw "\[785\|9\] - light:Bulb_shadowMap - RenderPass" \(reads the cache\) \[2 draws\]$/);
  // A spot map the same: cleared and drawn (the light moved), then nothing: left.
  assert.equal(describeState(layerState([{ frame: f, op: "draw", clear: true, pass: "local_shadows/spot0" }])), "redrawn");
  // Babylon's cascade restore pass stays a restore (it does nothing else).
  assert.equal(describeState(layerState([{ frame: f, op: "restore", clear: false, pass: "myco cascade restore" }, { frame: f, op: "draw", clear: false, pass: "[3|4] - light:Sun_CSMShadowMap - RenderPass" }])), "restored, movers drawn over it");
});

test("the cache sequence: its steps, the default, the parser, and what applyStep is given", () => {
  assert.deepEqual(DEFAULT_SEQUENCE, ["drawn", "enter", "restore", "settled"]);
  assert.deepEqual(parseSequence("none"), []);
  assert.deepEqual(parseSequence("restore, drawn"), ["restore", "drawn"]);
  // A step may be repeated; each time after the first is labelled, and each step that advances moves the movers one more.
  assert.deepEqual(parseSequence("drawn,enter,restore,restore,restore,settled"), ["drawn", "enter", "restore", "restore", "restore", "settled"]);
  assert.deepEqual(sequencePlan(["drawn", "enter", "restore", "restore", "next", "still", "settled"]).map((s) => [s.label, s.move]), [["drawn", null], ["enter", 1], ["restore", 2], ["restore#2", 3], ["next", 4], ["still", null], ["settled", null]]);
  assert.throws(() => parseSequence("bounce"), /--sequence wants none or some of drawn, enter, restore, next, still, settled/);
  // The mover rule's frames (casterMotion.ts: 30, doubled once it moves again) set the waits.
  assert.ok(SEQUENCE_STEPS.enter.wait > 30, "every mover still before it starts");
  assert.ok(SEQUENCE_STEPS.restore.wait < 30, "still moving when it steps again");
  assert.ok(SEQUENCE_STEPS.settled.wait > 60, "past its doubled settle frames");
  assert.ok(SEQUENCE_STEPS.drawn.prepareFrames >= 3, "away long enough that the cascades' boxes are not brief (cachedCascade.ts BRIEF)");
  assert.equal(SEQUENCE_STEPS.next.wait, 0);
  assert.equal(SEQUENCE_STEPS.still.act, null);
  assert.deepEqual(stepAction(SEQUENCE_STEPS.enter.act, 1), { away: null, move: 1, delta: [0.15, 0, 0.1], movers: "mover", offsets: { camera: [0, 0, -60], light: [0, 30, 0] } });
  assert.equal(stepAction(SEQUENCE_STEPS.restore.act, 3).move, 3);
  assert.equal(stepAction({ home: true }).move, 0, "the movers put back where they stood");
  assert.equal(stepAction(SEQUENCE_STEPS.drawn.act, 7).move, null);
  assert.equal(stepStation("scene", "restore#2"), "scene@restore#2");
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
  const point = { map: "shadow.point", target: "shadow.point/Bulb/face0(+x)" };
  const p = compareShadowPair(job, point, img([0.5, 0.7, 1, 1]), img([0.5 + POINT_STEP / 2, 0.7, 1, 1]));
  assert.equal(p.depth.different, 0);
  assert.equal(p.samples.tolerance, POINT_STEP);
  // A reversed depth reads far better inverted.
  const inv = compareShadowPair(job, depth, img([0.2, 0.3, 0.4, 0.5]), img([0.8, 0.7, 0.6, 0.5]));
  assert.ok(inv.invertedMeanAbs < 1e-6 && inv.samples.meanAbs > 0.1);
});

// --- End to end: captures on disk, compared by results.mjs, written by the report -------------------------------------

/** A layer file as run.mjs writes it: `rows` the picture's rows as the arm stores them. */
function writeLayer(dir, name, rows, channels = 1, gpuFormat = channels === 4 ? "rgba16float" : "depth32float") {
  const data = Float32Array.from(rows.flat());
  const image = { width: rows[0].length / channels, height: rows.length, channels, sample: "f32", data };
  const file = join(dir, name);
  writeFileSync(file, encodeTargetFile(image, { gpuFormat }));
  return file;
}

/** A capture record of the set as run.mjs writes it; a layer without `rows` is listed and not read (`file: null`). */
function shadowCapture(dir, arm, load, station, layers, extra = {}) {
  const folder = join(dir, arm, `load-${load}`, station);
  mkdirSync(folder, { recursive: true });
  return {
    arm, load, station, set: "shadows", capture: 0, held: null, targets: [], notes: [], ...extra,
    shadowLayers: layers.map((l) => {
      const gpuFormat = l.gpuFormat ?? (l.channels === 4 ? "rgba16float" : "depth32float");
      return { key: l.target, target: l.target, map: l.map, light: l.light, cascade: l.cascade ?? null, face: l.face ?? null, gpuFormat, state: l.state ?? layerState(l.events ?? []), events: l.events ?? [], file: l.rows ? writeLayer(folder, shadowFileName(l.target), l.rows, l.channels ?? 1, gpuFormat) : null };
    }),
  };
}

test("a layer's passes in order, in words; the pair's compared format; a frame's figures between two steps", () => {
  const e = (op, extra = {}) => ({ frame: 5, op, clear: false, ...extra });
  assert.deepEqual(passList([e("draw", { clear: true, pass: "shadows/cascade0" }), e("save", { into: "shadows/target/shadow.cascades.saved", intoCache: true }), e("draw", { pass: "moving" })]), ['clear, draw "shadows/cascade0"', "copy out to shadows/target/shadow.cascades.saved (cache)", 'load, draw "moving"']);
  // Babylon's pass that only copies a cascade's cache back is a restore; any other pass that loads the layer draws over it.
  assert.deepEqual(passList([e("restore", { copy: true, from: "BabylonWebGPUDevice0_Texture2D_myco cascade 1 depth_InternalUniqueId9_8x8x1_womips", fromCache: true }), { frame: 6, op: "restore", clear: false, pass: "myco cascade restore" }]), ["frame 5: copy in from myco cascade 1 depth (cache)", 'frame 6: load, restore by "myco cascade restore"']);
  assert.deepEqual(passList([e("draw", { pass: "movers", readsCache: true, draws: 3 }), e("draw", { clear: true, pass: "statics", draws: 1 })]), ['load, draw "movers" (reads the cache) [3 draws]', 'clear, draw "statics" [1 draw]']);
  assert.deepEqual(passList([e("save", { into: "", intoCache: true, pass: "copy" })]), ['sampled into ? by "copy" (cache)']);
  assert.deepEqual(passList([]), []);
  assert.equal(comparedFormat("shadow.point", "r16float"), comparedFormat("shadow.point", "rgba16float"));
  assert.notEqual(comparedFormat("shadow.point", "rgba32float"), comparedFormat("shadow.point", "rgba16float"));
  assert.equal(comparedFormat("shadow.spot", "depth32float"), "depth32float");
  const log = (frames, warnings = []) => ({ frames: frames.map(([frame, p, s]) => ({ frame, pipelinesMade: p, shadersMade: s, drawCalls: 3 + frame, triangles: 12 * frame, deviceState: "ready" })), warnings });
  const first = { frame: { before: 99, after: 100 }, frameLog: log([[98, 0, 0], [99, 0, 0], [100, 2, 1]]) };
  const second = { frame: { before: 104, after: 105 }, frameLog: log([[101, 0, 0], [102, 1, 0], [103, 0, 0], [104, 0, 0], [105, 0, 0]], [{ text: "[myco] cannot draw yet: x", frame: 102 }, { text: "[myco] cannot draw yet: x", frame: 103 }]) };
  // the armed frame's draws are the logged frame's own (task H5: the frame log follows the draws, indirect ones counted)
  assert.deepEqual(stepFrames(first), { framesBefore: null, armed: 1, logged: 3, pipelinesMade: 2, shadersMade: 1, framesWithPipelines: 1, armedPipelines: 2, armedShaders: 1, armedDrawCalls: 103, armedTriangles: 1200, deviceStates: ["ready"], warnings: [] });
  const f = stepFrames(second, first);
  assert.deepEqual([f.framesBefore, f.armed, f.pipelinesMade, f.framesWithPipelines, f.armedPipelines, f.warnings], [4, 1, 1, 1, 0, ["[myco] cannot draw yet: x"]]);
  const caps = [
    { ...second, arm: "core", load: 0, set: "shadows", step: "restore", stepLabel: "restore", stepIndex: 1 },
    { ...first, arm: "core", load: 0, set: "shadows", step: "enter", stepLabel: "enter", stepIndex: 0 },
    { ...first, arm: "core", load: 1, set: "shadows", step: "enter", stepLabel: "enter", stepIndex: 0 },
    { arm: "core", load: 0, set: "shadows", step: null },
  ];
  assert.deepEqual(sequenceTimeline(caps).map((t) => [t.load, t.label, t.frames.framesBefore]), [[0, "enter", null], [0, "restore", 4], [1, "enter", null]]);
});


test("the shadows set end to end: layers paired by light and layer as both sides store them, a point face's red alone, a layer one side lacks is a row, idle slots left out, states and passes reported", () => {
  const dir = mkdtempSync(join(tmpdir(), "h3-shadows-"));
  try {
    // Both sides store a map's rows alike: no side is turned.
    const rows = [[0.25, 0.5], [0.75, 1]];
    const draw = (pass, clear = true) => ({ frame: 9, op: "draw", clear, pass });
    const faceCore = [[0.5, 9, 9, 9, 0.6, 9, 9, 9], [0.7, 9, 9, 9, 1, 9, 9, 9]]; // green, blue, alpha: whatever the core keeps
    const faceBabylon = [[0.5, 0.6], [0.7, 1]]; // Babylon's cube read as red alone (r16float)
    const babylonLayers = [
      { target: "shadow.cascades/Sun/cascade0", map: "shadow.cascades", light: "Sun", cascade: 0, rows, events: [draw("light:Sun_CSMShadowMap")] },
      { target: "shadow.point/Bulb/face0(+x)", map: "shadow.point", light: "Bulb", face: 0, rows: faceBabylon, gpuFormat: "r16float", events: [{ frame: 9, op: "draw", clear: true, pass: "light:Bulb_shadowMap" }] },
      { target: "shadow.spot/Spot", map: "shadow.spot", light: "Spot", rows, events: [draw("light:Spot_shadowMap")] },
    ];
    const coreLayers = [
      { target: "shadow.cascades/Sun/cascade0", map: "shadow.cascades", light: "Sun", cascade: 0, rows, events: [draw("shadows/cascade0")] },
      { target: "shadow.point/Bulb/face0(+x)", map: "shadow.point", light: "Bulb", face: 0, rows: faceCore, channels: 4, events: [draw("local_shadows")] },
      // A slot no light takes: listed, unread, touched by nothing in any capture.
      { target: "shadow.cascades/slot1/cascade0", map: "shadow.cascades", light: "slot1", cascade: 0 },
    ];
    const restored = [{ frame: 40, op: "restore", copy: true, from: "myco cascade 0 depth", fromCache: true }, { frame: 40, op: "draw", clear: false, pass: "movers" }];
    const caps = [
      shadowCapture(dir, "babylon", 0, "scene", babylonLayers),
      shadowCapture(dir, "core", 0, "scene", coreLayers),
      shadowCapture(dir, "babylon", 1, "scene", babylonLayers),
      shadowCapture(dir, "core", 1, "scene", coreLayers),
      shadowCapture(dir, "babylon", 0, "scene@restore", [{ ...babylonLayers[0], events: restored }]),
      shadowCapture(dir, "core", 0, "scene@restore", [{ ...coreLayers[0], rows: [[0.25, 0.5], [0.75, 0.9]], events: [draw("shadows/cascade0")] }, coreLayers[2]]),
    ];
    assert.deepEqual(idleShadowLayers(caps), { count: 1, targets: ["shadow.cascades/slot1/cascade0"] });
    const plan = planShadowComparisons(caps);
    assert.deepEqual(plan.map((r) => `${r.station} ${r.target}`), ["scene shadow.cascades/Sun/cascade0", "scene shadow.spot/Spot", "scene shadow.point/Bulb/face0(+x)", "scene@restore shadow.cascades/Sun/cascade0"]);
    assert.ok(plan.every((r) => r.jobs.every((j) => !j.a.flip && !j.b.flip)), "neither side is turned");
    const out = compareCaptures(caps, join(dir, "out"));
    const shadowRows = out.filter((r) => r.map);
    const by = (station, target) => shadowRows.find((r) => r.station === station && r.target === target);
    assert.equal(by("scene", "shadow.cascades/Sun/cascade0").status, "equal within §10.2 (i)");
    const point = by("scene", "shadow.point/Bulb/face0(+x)");
    assert.equal(point.status, "equal within §10.2 (i)", "the red channel alone, as stored");
    assert.deepEqual(point.notes, [], "r16float against rgba16float: the same red");
    assert.equal(by("scene", "shadow.spot/Spot").status, "missing on the core's side");
    assert.equal(by("scene", "shadow.cascades/Sun/cascade0").floor.across.pairs, 1, "Babylon against itself across loads");
    const r = by("scene@restore", "shadow.cascades/Sun/cascade0");
    assert.equal(r.status, "above the noise floor");
    assert.match(r.notes.join("\n"), /different things to the layer: Babylon restored, movers drawn over it; the core redrawn/);
    assert.deepEqual(r.states.babylon[0].passes, ["copy in from myco cascade 0 depth (cache)", 'load, draw "movers"']);
    assert.equal(r.diff, "diff/scene@restore.shadows.shadow.cascades_Sun_cascade0.png");
    assert.deepEqual(sequenceSummary(shadowRows).exercised.restored, { babylon: true, core: false });
    const text = reportText({ when: "w", sample: "shadows3d", build: "b", browser: "msedge", headless: false, size: "1280x720", projectNotes: [], arms: [{ arm: "babylon", loads: 2, warnings: [] }, { arm: "core", loads: 2, warnings: [{ text: "[myco] cannot draw yet: spot shadows", count: 3, loads: [0, 1] }] }], stations: ["scene"], sets: ["shadows"], perStation: 1, hold: 1, between: 1, heldDifferences: [], rows: out, captures: caps, shadowIdle: idleShadowLayers(caps), problems: [], shadowAssumptions: ["an assumption"] });
    assert.match(text, /\[myco\] warnings, Babylon's side: none/);
    assert.match(text, /\[myco\] warnings, the core's side: "\[myco\] cannot draw yet: spot shadows" \(3x, load 0, 1\)/);
    assert.match(text, /scene \/ shadows \/ shadow maps:\n  \(every layer is read after its armed frame/);
    assert.equal(text.match(/every layer is read after its armed frame/g).length, 1, "said once");
    assert.match(text, /shadow.point\/Bulb\/face0\(\+x\): EQUAL WITHIN §10.2 \(I\)/);
    assert.match(text, /passes: Babylon load 0: copy in from myco cascade 0 depth \(cache\) > load, draw "movers"\n {12}the core load 0: clear, draw "shadows\/cascade0"/);
    assert.doesNotMatch(text, /^  shadow.cascades\/slot1/m, "an idle slot is no row");
    assert.match(text, /1 core layer\(s\) not listed: no captured frame drew, restored or saved them/);
    assert.match(text, /restored: babylon seen, core NOT SEEN/);
    assert.match(text, /assumed: an assumption/);
    // Pruning keeps each arm's first capture of a station: the second loads' layer files go.
    assert.equal(pruneTargets(caps), 5, "three of Babylon's, two of the core's (the unread slot has no file)");
    assert.equal(caps[2].shadowLayers[0].file, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the plain set end to end: the sun's plain map paired and named shadow.plain/<light>, beside the local maps, each set's layers on their own", () => {
  const dir = mkdtempSync(join(tmpdir(), "h4-plain-"));
  try {
    const rows = [[0.25, 0.5], [0.75, 1]];
    const draw = (pass, clear = true) => ({ frame: 9, op: "draw", clear, pass });
    // Babylon: the sun's own generator's depth (a 2D map labelled as a spot light's); the core: layer 0 of shadow.cascades.
    const babylon = [
      { target: "shadow.plain/Sun", map: "shadow.plain", light: "Sun", rows, events: [draw("light:Sun_shadowMap")] },
      { target: "shadow.spot/Spot", map: "shadow.spot", light: "Spot", rows, events: [draw("light:Spot_shadowMap")] },
    ];
    const core = [
      { target: "shadow.plain/Sun", map: "shadow.plain", light: "Sun", rows, events: [draw("shadows/casters/plain")] },
      { target: "shadow.spot/Spot", map: "shadow.spot", light: "Spot", rows, events: [draw("local_shadows/spot0")] },
    ];
    const caps = [
      shadowCapture(join(dir, "plain"), "babylon", 0, "scene", babylon, { set: "plain" }),
      shadowCapture(join(dir, "plain"), "core", 0, "scene", core, { set: "plain" }),
      // The shadows set at the same station holds the cascaded sun: its layers are its own rows.
      shadowCapture(join(dir, "shadows"), "babylon", 0, "scene", [{ target: "shadow.cascades/Sun/cascade0", map: "shadow.cascades", light: "Sun", cascade: 0, rows, events: [draw("light:Sun_CSMShadowMap")] }]),
      shadowCapture(join(dir, "shadows"), "core", 0, "scene", [{ target: "shadow.cascades/Sun/cascade0", map: "shadow.cascades", light: "Sun", cascade: 0, rows, events: [draw("shadows/cascade0")] }]),
      // A step of the plain set: a plain map is drawn every frame, on both sides, as it is on every other frame.
      shadowCapture(join(dir, "plain"), "babylon", 0, "scene@enter", [babylon[0]], { set: "plain", step: "enter", stepLabel: "enter", stepIndex: 0 }),
      shadowCapture(join(dir, "plain"), "core", 0, "scene@enter", [core[0]], { set: "plain", step: "enter", stepLabel: "enter", stepIndex: 0 }),
    ];
    const plan = planShadowComparisons(caps);
    assert.deepEqual(plan.map((r) => `${r.set} ${r.station} ${r.target}`), ["plain scene shadow.plain/Sun", "plain scene shadow.spot/Spot", "shadows scene shadow.cascades/Sun/cascade0", "plain scene@enter shadow.plain/Sun"]);
    const out = compareCaptures(caps, join(dir, "out"));
    const row = out.find((r) => r.set === "plain" && r.station === "scene" && r.target === "shadow.plain/Sun");
    assert.equal(row.status, "equal within §10.2 (i)", "within one depth step of depth32float");
    assert.deepEqual([row.map, row.light], ["shadow.plain", "Sun"]);
    assert.deepEqual(row.states.babylon.map((s) => s.state), ["redrawn"]);
    assert.deepEqual(row.states.core.map((s) => s.state), ["redrawn"]);
    assert.equal(out.find((r) => r.set === "plain" && r.station === "scene@enter" && r.target === "shadow.plain/Sun").notes.length, 0, "redrawn on both sides at a step: nothing said");
    assert.equal(out.find((r) => r.set === "shadows" && r.target === "shadow.cascades/Sun/cascade0").status, "equal within §10.2 (i)");
    // The sequence's summary and frames name a step by its set once a run has two shadow sets.
    const summary = sequenceSummary(out.filter((r) => r.map));
    assert.deepEqual(summary.steps.map((s) => [s.set, s.step, s.arm]), [["plain", "enter", "babylon"], ["plain", "enter", "core"]]);
    const text = reportText({ when: "w", sample: "shadows3d", build: "b", browser: "msedge", headless: false, size: "1280x720", projectNotes: [], arms: [{ arm: "babylon", loads: 1 }, { arm: "core", loads: 1 }], stations: ["scene"], sets: ["shadows", "plain"], perStation: 1, hold: 1, between: 1, heldDifferences: [], rows: out, captures: caps, shadowIdle: idleShadowLayers(caps), problems: [], shadowAssumptions: [] });
    assert.match(text, /scene \/ plain \/ shadow maps:/);
    assert.match(text, /shadow.plain\/Sun: EQUAL WITHIN §10.2 \(I\)/);
    assert.match(text, /\n {2}plain enter babylon: 1 redrawn/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pair that reads better with one side's rows reversed is noted: one side no longer stores a map as Babylon does", () => {
  const job = { kind: "change" };
  const row = { map: "shadow.cascades", target: "shadow.cascades/Sun/cascade0", station: "scene", set: "shadows", camera: 0, babylonTarget: "shadow.cascades/Sun/cascade0", missing: [], states: { babylon: [], core: [] } };
  const a = img([0.1, 0.2, 0.8, 0.9]);
  const mirrored = img([0.8, 0.9, 0.1, 0.2]);
  const c = compareShadowPair(job, row, a, mirrored);
  assert.ok(c.mirroredMeanAbs < 1e-6 && c.samples.meanAbs > 0.5);
  const v = shadowVerdict(row, [{ job, comparison: c }]);
  assert.match(v.notes.join("\n"), /mirrored top to bottom/);
  assert.doesNotMatch(v.notes.join("\n"), /upside down/, "not compare.mjs's note for the other targets");
  assert.equal(shadowVerdict(row, [{ job, comparison: compareShadowPair(job, row, a, a) }]).notes.length, 0);
});
