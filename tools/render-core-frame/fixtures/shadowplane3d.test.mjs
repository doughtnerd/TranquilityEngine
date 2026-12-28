// The shadowplane3d fixture (task H7): its committed files are the script's, its layout holds, and the scene reference
// with zero bias gives the depths its README writes down by hand: a check of the reference's projection, depth encoding
// and rasteriser against arithmetic, not against the core.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_SHADOW_TIER_VALUES } from "../project.mjs";
import { DEPTH_TOLERANCE } from "../reference/judge.mjs";
import { halfStep, toHalf } from "../reference/rays.mjs";
import { cascadeHistory, layerReference, loadScene } from "../reference/scene.mjs";
import { LOCAL_SHADOW_NEAR } from "../reference/views.mjs";
import { yawPitch } from "./basic3d.mjs";
import { BULB, CAMERA, FIXTURE_DIR, LOCAL_NEAR, POINT_BOX_NDC, SIZES, SPOT, SPOT_BOX_NDC, SUN_DEPTH, differences, layoutProblems, ndc, objects, pointRed, spotDepth } from "./shadowplane3d.mjs";

const readme = readFileSync(join(FIXTURE_DIR, "README.md"), "utf8");

test("shadowplane3d: the committed files are the script's (node tools/render-core-frame/fixtures/shadowplane3d.mjs writes them)", () => {
  assert.deepEqual(differences(), []);
});

test("shadowplane3d: the layout holds: each light straight over its box, the local lights' ranges hold their own bay alone, the casters span 0 to 0.5 m", () => {
  assert.deepEqual(layoutProblems(), []);
  const moved = objects().map((o) => (o.id === "sun-bay-box" ? { ...o, position: [-6, 0.25, -27] } : o));
  const problems = layoutProblems(moved);
  assert.ok(problems.some((p) => /Sun is not straight over a box/.test(p)), problems.join("; "));
  assert.ok(problems.some((p) => /sun-bay-box is within the Spot light's range/.test(p)), problems.join("; "));
  assert.equal(LOCAL_NEAR, LOCAL_SHADOW_NEAR, "the hand numbers take the reference's local near plane");
});

test("shadowplane3d: the hand arithmetic, as the README writes it", () => {
  assert.equal(Math.round(spotDepth(4) * 1e10) / 1e10, 0.9946043165);
  assert.equal(Math.round(spotDepth(3.5) * 1e10) / 1e10, 0.9928057554);
  assert.equal(toHalf(pointRed(1 / 256, 1 / 256, 1.5)), 0.4365234375);
  assert.equal(toHalf(pointRed(-255 / 256, -255 / 256, 2)), 0.9873046875);
  for (const s of ["0.9946043165", "0.9928057554", "0.4365234375", "0.9873046875", ...SUN_DEPTH.flatMap((d) => [d.margin.toFixed(5), d.plane.toFixed(7), d.boxTop.toFixed(7)]), "219 to 292", "85 to 170"]) assert.ok(readme.includes(s), `the README gives ${s}`);
});

// The reference's maps of the fixture at the scene station, with the scene file's zero biases.
const scene = await loadScene(FIXTURE_DIR, "scenes/main.scene.json");
const held = { cameras: [{ position: CAMERA.position, rotation: yawPitch(0, CAMERA.pitch) }], scene: [], canvas: { width: 1280, height: 720 } };
const capture = { arm: "core", load: 0, set: "shadows", station: "scene", step: null, held, shadowLayers: [], shadowScene: { tier: HARNESS_SHADOW_TIER_VALUES } };
const cascades = cascadeHistory(scene, [capture]);
const name = (id) => (id < 0 ? "clear" : scene.casters[id].name);

test("shadowplane3d: every light has zero depth bias and zero normal bias", () => {
  assert.deepEqual(scene.lights.map((l) => [l.name, l.depthBias, l.normalBias]), [["Sun", 0, 0], [SPOT.name, 0, 0], [BULB.name, 0, 0]]);
});

test("shadowplane3d: the reference's sun cascades hold each cascade's hand number where a plane is seen and where a box's top is", () => {
  for (let k = 0; k < 4; k++) {
    const { reference: r, encoding } = layerReference(scene, capture, { map: "shadow.cascades", light: "Sun", cascade: k, width: SIZES.cascade, height: SIZES.cascade }, cascades);
    assert.equal(encoding, "cascade");
    const seen = { plane: 0, box: 0 };
    for (let i = 0; i < r.depth.length; i++) {
      const who = name(r.id[i]);
      if (who === "clear") assert.equal(r.depth[i], 1);
      else if (who.endsWith("-plane")) {
        seen.plane++;
        assert.ok(Math.abs(r.depth[i] - SUN_DEPTH[k].plane) <= DEPTH_TOLERANCE, `cascade ${k} texel ${i} (${who}): ${r.depth[i]}`);
      } else {
        seen.box++;
        assert.ok(Math.abs(r.depth[i] - SUN_DEPTH[k].boxTop) <= DEPTH_TOLERANCE, `cascade ${k} texel ${i} (${who}): ${r.depth[i]}`);
      }
    }
    assert.ok(seen.plane > 1000, `cascade ${k}: ${seen.plane} plane texels`);
    if (k > 0) assert.ok(seen.box > 50, `cascade ${k}: ${seen.box} box texels`);
  }
});

test("shadowplane3d: the reference's spot map holds z / w of v 3.5 over the box's top (74 × 74 texels) and of v 4 everywhere else", () => {
  const n = SIZES.spot;
  const { reference: r } = layerReference(scene, capture, { map: "shadow.spot", light: SPOT.name, width: n, height: n }, cascades);
  let top = 0;
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const k = row * n + col, x = ndc(col, n), y = ndc(row, n);
      const onTop = Math.abs(x) < SPOT_BOX_NDC && Math.abs(y) < SPOT_BOX_NDC;
      if (onTop) top++;
      const want = onTop ? spotDepth(3.5) : spotDepth(4);
      assert.equal(name(r.id[k]), onTop ? "spot-bay-box" : "spot-bay-plane", `texel (${col}, ${row})`);
      assert.ok(Math.abs(r.depth[k] - want) <= 1e-7, `texel (${col}, ${row}): ${r.depth[k]} against ${want}`);
    }
  }
  assert.equal(top, 74 * 74);
});

test("shadowplane3d: the reference's point face 2 (−Y) holds half((h √(1 + x² + y²) + 0.05) / 3.55): h 1.5 over the box's top (86 × 86), h 2 elsewhere", () => {
  const n = SIZES.point;
  const { reference: r } = layerReference(scene, capture, { map: "shadow.point", light: BULB.name, face: 2, width: n, height: n }, cascades);
  let top = 0, exact = 0;
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const k = row * n + col, x = ndc(col, n), y = ndc(row, n);
      const onTop = Math.abs(x) < POINT_BOX_NDC && Math.abs(y) < POINT_BOX_NDC;
      if (onTop) top++;
      const want = toHalf(pointRed(x, y, onTop ? 1.5 : 2));
      assert.equal(name(r.id[k]), onTop ? "point-bay-box" : "point-bay-plane", `texel (${col}, ${row})`);
      // one half-float step where the f32 view puts the value across a rounding midpoint (the judge's tolerance)
      assert.ok(Math.abs(r.depth[k] - want) <= halfStep(want), `texel (${col}, ${row}): ${r.depth[k]} against ${want}`);
      if (r.depth[k] === want) exact++;
    }
  }
  assert.equal(top, 86 * 86);
  assert.ok(exact >= 0.99 * n * n, `${exact} of ${n * n} texels the nearest half float`);
  assert.equal(r.depth[128 * n + 128], 0.4365234375);
  assert.equal(r.depth[0], 0.9873046875);
});
