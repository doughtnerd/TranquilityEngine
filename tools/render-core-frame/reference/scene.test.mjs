// The scene reference over shadows3d (task H6): the scene file read, the poses a capture held, the cascades placed
// capture by capture, and each kind of layer's reference holding the casters the fixture's README puts in it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CAMERA, yawPitch } from "../fixtures/basic3d.mjs";
import { BULB, objects } from "../fixtures/shadows3d.mjs";
import { cascadeHistory, heldPoses, layerReference, lightRow, loadScene, movingAt } from "./scene.mjs";
import { spotView } from "./views.mjs";

const DIR = fileURLToPath(new URL("../fixtures/shadows3d/", import.meta.url));
const scene = await loadScene(DIR, "scenes/main.scene.json");
const TIER = { shadowCascades: 4, shadowDistance: 40, shadows: "medium" };

/** A capture record as run.mjs writes it, at a station turned by `yaw`, the movers `moved` steps on. */
function capture({ yaw = 0, moved = 0, step = null, load = 0, arm = "core", set = "shadows", tier = TIER } = {}) {
  const lines = objects().filter((o) => o.casts).map((o) => {
    const p = o.name.startsWith("mover") ? [o.position[0] + 0.15 * moved, o.position[1], o.position[2] + 0.1 * moved] : o.position;
    return `${o.name}:${[...p, ...yawPitch(o.rotation[0], o.rotation[1])].join(",")}`;
  });
  return { arm, load, set, station: step ? `scene@${step}` : yaw ? `yaw${yaw}` : "scene", step, capture: 0, held: { cameras: [{ position: CAMERA.position, rotation: yawPitch(yaw, CAMERA.pitch) }], canvas: { width: 1280, height: 720 }, scene: lines }, shadowScene: { tier }, shadowLayers: [] };
}

const count = (r, name) => r.reference.id.filter((i) => i >= 0 && r.names[i] === name).length;

test("the scene file's casters, materials and lights", () => {
  const names = scene.casters.map((c) => c.name);
  assert.ok(!names.includes("floor") && !names.includes("non-caster") && !names.includes("receiver-wall"), "what casts nothing is no caster");
  assert.equal(names.length, objects().filter((o) => o.casts).length);
  const cut = scene.casters.find((c) => c.name === "cutout-caster");
  assert.ok(cut.cutout && cut.cutout.cutoff === 0.5 && cut.twoSided && cut.cutout.image.width === 128);
  assert.equal(scene.casters.find((c) => c.name === "two-sided-caster").twoSided, true);
  assert.deepEqual(scene.lights.map((l) => [l.name, l.type]), [["Sun", "directional"], ["Spot", "spot"], ["Bulb", "point"]]);
  const spot = scene.lights[1];
  assert.equal(spot.depthBias, 0.0005);
  assert.equal(spot.normalBias, 0.02);
  assert.ok(Math.abs(spot.angle - Math.PI / 2) < 1e-12);
  // the spot points straight down (its node pitched 90°)
  const row = lightRow(spot);
  assert.ok(Math.abs(row.direction[1] + 1) < 1e-6, `${row.direction}`);
  assert.equal(scene.camera.fieldOfView, 55);
});

test("a light pitched straight down looks as the World turns it: the file's rotation normalised, stored as f32", () => {
  // H6's GPU run: every spot texel off, the map turned half a turn, until the reference read the rotation as the
  // scene loader and the World do (SceneLoader `rotationFromFile` normalises; World stores it as f32). The file's
  // (0.7071068, 0, 0, 0.7071068) gives the node's +Z a z of -5e-8, the World's +6e-8, and that sign picks the view's
  // up for a forward parallel to +Y.
  const spot = scene.lights.find((l) => l.name === "Spot");
  const row = lightRow(spot);
  assert.ok(row.direction[2] > 0 && row.direction[2] < 1e-7, `${row.direction}`);
  const view = spotView(row.position, row.direction, row.angle, 0.05, row.range).view;
  assert.deepEqual([view[0], view[6], view[9]], [1, -1, 1], "x to the world's +X; looking down; the map's up toward +Z");
});

test("held poses are read back from the capture's lines", () => {
  const p = heldPoses(["a:b:1,2,3,0,0,0,1"]);
  assert.deepEqual(p.get("a:b"), { p: [1, 2, 3], q: [0, 0, 0, 1] });
});

test("a drawn step's capture places its cascades afresh (the away pose cannot hold), whatever came before", () => {
  const first = capture();
  const turned = capture({ yaw: 40 });
  const drawn = capture({ step: "drawn" });
  const history = cascadeHistory(scene, [first, turned, drawn]);
  const same = (a, b) => Array.from(a.transform).every((v, i) => v === b.transform[i]);
  history.get(first).forEach((c, i) => assert.ok(same(c, history.get(drawn)[i]), `cascade ${i}: the drawn step's view is the first frame's`));
  assert.ok(history.get(turned).some((c, i) => !same(c, history.get(first)[i])), "a 40° turn moves some cascade");
  // without the away pose, a capture back at the station after the turn may keep the turned view: the history decides
  assert.equal(history.get(drawn).length, 4);
});

test("a tier of one cascade places no cascade (its sun has a plain map)", () => {
  assert.equal(cascadeHistory(scene, [capture({ tier: { ...TIER, shadowCascades: 1 } })]).size, 0);
});

test("each layer kind holds the casters the README puts in it", () => {
  const c = capture();
  const history = cascadeHistory(scene, [c]);
  const at = (layer) => layerReference(scene, c, layer, history);
  const c0 = at({ map: "shadow.cascades", light: "Sun", cascade: 0, width: 1024, height: 1024 });
  assert.ok(count(c0, "near-caster") > 0 && count(c0, "straddle-0-1") > 0);
  const c3 = at({ map: "shadow.cascades", light: "Sun", cascade: 3, width: 1024, height: 1024 });
  assert.ok(count(c3, "far-caster-2") > 0 && count(c3, "offscreen-pillar") > 0);
  const spot = at({ map: "shadow.spot", light: "Spot", width: 512, height: 512 });
  assert.ok(count(spot, "spot-caster") > 0 && count(spot, "spot-caster-2") > 0 && count(spot, "mover-local") > 0);
  const faces = [0, 1, 2, 3, 4, 5].map((face) => at({ map: "shadow.point", light: "Bulb", face, width: 256, height: 256 }));
  assert.ok(count(faces[0], "point-caster-px") > 0 && count(faces[0], "mover-local") > 0, "+X: its caster and the mover");
  assert.ok(count(faces[1], "point-caster-nx") > 0);
  assert.equal(faces[3].reference.id.filter((i) => i >= 0).length, 0, "-Y: the floor casts nothing, a cleared face");
  assert.ok(count(faces[2], "point-caster-py") > 0 && count(faces[4], "point-caster-pz") > 0 && count(faces[5], "point-caster-nz") > 0);
  // a point face's value: z / w of the +X cube's near face, 1 m from the bulb (it is 0.4 m wide), with no bias though
  // the light asks for the defaults
  const t = faces[0].reference.depth[128 * 256 + 128];
  const d = 1.2 - 0.2, near = 0.05, far = BULB.range;
  assert.ok(Math.abs(t - (far * (d - near)) / (d * (far - near))) < 1e-6, `${t}`);
  const plain = at({ map: "shadow.plain", light: "Sun", width: 1024, height: 1024 });
  assert.ok(plain.reference.id.some((i) => i >= 0));
});

test("R113: cascade 3 holds the local bays' casters its box holds, though the camera's shadowed sides leave them out", () => {
  // H6's GPU run: the core's cascade 3 was 2 texels off with them and 1,147 off without them, by cache history; the
  // reference expects the one map, whatever drew it, and says nothing of two lists
  const c = capture();
  const history = cascadeHistory(scene, [c]);
  const c3 = layerReference(scene, c, { map: "shadow.cascades", light: "Sun", cascade: 3, width: 1024, height: 1024 }, history);
  assert.ok(count(c3, "spot-caster") > 0, "spot-caster in cascade 3");
  assert.deepEqual(c3.notes, []);
  assert.equal("alternate" in c3, false);
});

test("R113a: a kept cascade's small-caster rule is held at its near split, not at the camera's eye", () => {
  const c = capture();
  const history = cascadeHistory(scene, [c]);
  const at = (cascade) => layerReference(scene, c, { map: "shadow.cascades", light: "Sun", cascade, width: 1024, height: 1024 }, history);
  // cascade 3 begins 13.16 m out: Medium's 0.04 asks a radius of 0.53 m; the bay's 0.5 m sphere and 0.4 m cubes (0.35
  // m radius), 8 m from the camera, are under it though the eye-based rule (0.04 × 8 m) keeps them
  const c3 = at(3);
  for (const name of ["spot-caster-2", "point-caster-px"]) assert.equal(count(c3, name), 0, `${name} not in cascade 3`);
  // cascade 2 begins 5.61 m out (0.22 m): the 0.35 m mover, which the eye-based rule drops at 8 m, is kept
  assert.ok(count(at(2), "mover-local") > 0, "mover-local in cascade 2");
  // and the camera's place within the guard changes nothing: a camera turned 2° holds the same cascade 3 casters
  const turned = capture({ yaw: 2 });
  const t3 = layerReference(scene, turned, { map: "shadow.cascades", light: "Sun", cascade: 3, width: 1024, height: 1024 }, cascadeHistory(scene, [c, turned]));
  const names = (r) => [...new Set(r.reference.id.filter((i) => i >= 0).map((i) => r.names[i]))].sort();
  assert.deepEqual(names(t3), names(c3));
});

test("a mover at a moving step is drawn by the moving pass (the box and the camera's shadowed sides), else as a still caster", () => {
  const mover = { name: "mover-sun" };
  for (const step of ["enter", "restore", "next", "still"]) assert.equal(movingAt({ step }, mover), true, step);
  for (const step of [null, "drawn", "settled"]) assert.equal(movingAt({ step }, mover), false, String(step));
  assert.equal(movingAt({ step: "restore" }, { name: "spot-caster" }), false, "only the sequence's movers move");
  // the sun's mover, in view, is inside the sides: in cascade 2 while it moves and once it has settled
  const layer = { map: "shadow.cascades", light: "Sun", cascade: 2, width: 1024, height: 1024 };
  for (const step of ["restore", "settled"]) {
    const c = capture({ step, moved: 1 });
    assert.ok(count(layerReference(scene, c, layer, cascadeHistory(scene, [c])), "mover-sun") > 0, step);
  }
});

test("R113a, corrected: a moving mover by the layer's small-caster rule, and by the sides only when the moving pass drew it", () => {
  // C21's GPU run (fx-shadows3d-w1e): cascades 2 and 3 redrawn whole at every step of the cache sequence (cleared, no
  // movers drawn over them); the reference had judged their movers as the moving pass draws them, by the eye's rule
  // and the camera's shadowed sides: the core's cascade 3 "missing" mover-sun (19 texels), its cascade 2 "extra"
  // mover-local (160 texels, outside the sides)
  const whole = { state: "redrawn", movers: false, saved: false, frames: [1] };
  const over = { state: "restored", movers: true, saved: false, frames: [1] };
  const c = capture({ step: "enter", moved: 1 });
  const history = cascadeHistory(scene, [c]);
  const at = (cascade, state) => layerReference(scene, c, { map: "shadow.cascades", light: "Sun", cascade, width: 1024, height: 1024, state }, history);
  // cascade 3 (0.04 × its 13.16 m near split: 0.53 m) holds no mover-sun (0.4 m cube) whichever pass drew it
  assert.equal(count(at(3, whole), "mover-sun"), 0);
  assert.equal(count(at(3, over), "mover-sun"), 0);
  // cascade 2: mover-local, behind the camera, is in the layer drawn whole (the box alone) and not in the moving pass
  // (outside the camera's shadowed sides)
  assert.ok(count(at(2, whole), "mover-local") > 0, "drawn whole");
  assert.equal(count(at(2, over), "mover-local"), 0, "the moving pass");
});

test("the movers are where the capture held them: the point face's mover texels move", () => {
  const still = capture(), moved = capture({ moved: 3 });
  const layer = { map: "shadow.point", light: "Bulb", face: 0, width: 256, height: 256 };
  const a = layerReference(scene, still, layer, null), b = layerReference(scene, moved, layer, null);
  const where = (r) => r.reference.id.map((i, k) => (i >= 0 && r.names[i] === "mover-local" ? k : -1)).filter((k) => k >= 0);
  assert.notDeepEqual(where(a), where(b));
  assert.equal(count(a, "point-caster-px"), count(b, "point-caster-px"), "the still caster stays");
});

test("K126: a sun's casters stand where they are in the core's map, and are moved along their normals in Babylon's", () => {
  const layer = { map: "shadow.cascades", light: "Sun", cascade: 0, width: 64, height: 64 };
  const biasOf = (arm) => {
    const c = capture({ arm });
    return layerReference(scene, c, layer, cascadeHistory(scene, [c])).view.normalBias;
  };
  assert.equal(biasOf("core"), 0);
  assert.ok(biasOf("babylon") > 0.02);
});
