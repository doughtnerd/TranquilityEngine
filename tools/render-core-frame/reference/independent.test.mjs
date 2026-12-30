// The scene reference's independent check (task H7): the design's bias and fit formulas, the copied ones run, and the
// comparison over the fixtures' lights. The differences are the check's findings and are pinned here as found, not
// reconciled: a change to either side changes these lists and the report's header line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { HARNESS_SHADOW_TIER_VALUES } from "../project.mjs";
import { reportText } from "../report.mjs";
import { CAMERA, yawPitch } from "../fixtures/basic3d.mjs";
import { DESIGN, compareScene, copiedDepthOffset, copiedNormalOffset, depthStep, designCascadeHalfWidth, designCascadeStays, designCheckLine, designDepthOffset, designKernelTexels, designNormalBias, designNormalOffset, designPlainReach, designPlainTexel, rowText, sliceOf, sliceRadius, structuralRows } from "./independent.mjs";
import { loadScene } from "./scene.mjs";

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));

test("the design's formulas, as its text states them", () => {
  // ADR 0688 line 58: below 0.15 low, up to 0.6 medium, above high; PCSS as medium (line 78)
  assert.deepEqual([0, 0.149, 0.15, 0.3, 0.6, 0.6001, 1].map((s) => designKernelTexels(s)), [1, 1, 1.5, 1.5, 1.5, 2, 2]);
  assert.equal(designKernelTexels(0.9, true), 1.5);
  // ADR 0688 lines 75 to 80, ADR 0719 line 42: the Light's plus the kernel's texels; R162: a local light's map none
  assert.equal(designNormalBias({ kind: "cascade", normalBias: 0.02, softness: 0.3, texel: 0.01 }), 0.02 + 1.5 * 0.01);
  assert.equal(designNormalBias({ kind: "plain", normalBias: 0.02, softness: 0.1, texel: 0.04 }), 0.06);
  assert.equal(designNormalBias({ kind: "spot", normalBias: 0.02, softness: 0.9, texel: 1 }), 0);
  assert.deepEqual(["spot", "point"].map((e) => designDepthOffset(0.0005, e)), [0, 0]);
  // proof-layouts.md line 302, read literally; line 303 as task C22 corrected it: against the normal, times the sine
  assert.equal(designDepthOffset(0.0005), 0.0005);
  assert.deepEqual(designNormalOffset([0, -1, 0], [0, 1, 0], 0.02).map((v) => v + 0), [0, 0, 0], "a face looking at the sun does not move");
  const leaning = designNormalOffset([0, -1, 0], [Math.SQRT1_2, Math.SQRT1_2, 0], 0.02);
  assert.ok(Math.abs(leaning[0] + 0.01) < 1e-9 && Math.abs(leaning[1] + 0.01) < 1e-9 && leaning[2] === -0, `${leaning}`);
  // ADR 0741 line 21: 10 % wider, kept until the slice's sphere leaves the kept box
  assert.ok(Math.abs(designCascadeHalfWidth(10) - 11) < 1e-12);
  assert.equal(designCascadeStays([0, 0], 11, [0.99, -0.99], 10), true);
  assert.equal(designCascadeStays([0, 0], 11, [1.01, 0], 10), false);
  assert.equal(designCascadeStays([0, 0], 11, [1.5, 0], 9.5), true, "a smaller slice that still fits stays");
  // ADR 0719 lines 37 to 39
  assert.equal(designPlainTexel(10, 1024), 20 / 1024);
  assert.equal(designPlainReach(20, 4), 10);
  assert.equal(designPlainReach(4, 3), 6, "at least the box's width");
  // the slice and its sphere
  const corners = [[-1, 1, 0], [1, 1, 0], [1, -1, 0], [-1, -1, 0], [-3, 3, 4], [3, 3, 4], [3, -3, 4], [-3, -3, 4]];
  assert.deepEqual(sliceOf(corners, { prev: 0, brk: 0.5 }).slice(4), [[-2, 2, 2], [2, 2, 2], [2, -2, 2], [-2, -2, 2]]);
  assert.ok(Math.abs(sliceRadius(corners) - Math.hypot(3, 3, 2)) < 1e-12);
  assert.equal(depthStep(0.5), 2 ** -24);
  assert.equal(depthStep(0.75), 2 ** -24);
  // every formula says where it stands, and the ones with no written source say so
  for (const [k, d] of Object.entries(DESIGN)) assert.ok(d.stated || d.unstated, k);
  assert.equal(DESIGN.localNear.source, null);
});

test("the copied encodings, run (rays.mjs castMap): a cascade moves the stored depth by 1.5 depth biases, a plain map by 0.5, a local light's map by none", () => {
  assert.equal(copiedDepthOffset("cascade", 0.0005).factor, 1.5);
  assert.equal(copiedDepthOffset("plain", 0.0005).factor, 0.5);
  assert.equal(copiedDepthOffset("spot", 0.0005).factor, 0);
  assert.equal(copiedDepthOffset("point", 0.0005).factor, 0);
  // the copied normal bias (rays.mjs biasedVertices): against the normal, times the sine
  const m = copiedNormalOffset(Math.PI / 4, 0.02);
  assert.ok(Math.abs(m[0] + 0.01) < 1e-9 && Math.abs(m[1] + 0.01) < 1e-9 && m[2] === 0, `${m}`);
  assert.deepEqual(copiedNormalOffset(0, 0.02).map((v) => v + 0), [0, 0, 0], "a face looking at the sun does not move");
});

const held = { cameras: [{ position: CAMERA.position, rotation: yawPitch(0, CAMERA.pitch) }], scene: [], canvas: { width: 1280, height: 720 } };
const capture = { held, shadowScene: { tier: HARNESS_SHADOW_TIER_VALUES } };

test("the comparison over the fixtures' lights (shadows3d, shadowplane3d at the scene station): what is equal, what differs, what the design does not state", async (t) => {
  const rows = [];
  for (const f of ["shadows3d", "shadowplane3d"]) rows.push(...compareScene(await loadScene(`${FIXTURES}${f}`, "scenes/main.scene.json"), capture, { prefix: `${f} ` }));
  for (const r of rows) t.diagnostic(rowText(r));
  const pick = (re) => rows.filter((r) => re.test(`${r.light}: ${r.formula}`));
  // equal: the kernel at the fixtures' softness, every cascade's normal bias, the local maps' biases, the plain map's reach
  for (const r of pick(/kernel|normal bias \(cascade\)|(?:normal|depth) bias \((?:spot|point)\)|reach/)) assert.ok(r.equal, rowText(r));
  // the depth bias with the shadows3d lights' 0.0005: the copy's 1.5 and 0.5 against a factor the design does not state; a local light's map none
  const bias = pick(/^shadows3d .*depth bias/);
  assert.deepEqual(bias.map((r) => [r.formula, r.equal, r.stated, r.steps]), [
    ["depth bias (cascade)", false, false, -4194],
    ["depth bias (plain)", false, false, 4194],
    ["depth bias (spot)", true, true, 0],
    ["depth bias (point)", true, true, 0],
  ]);
  // the plain map's normal bias and snap on the drawn map's texel (ADR 0719 lines 37 and 42; task C22: they were a
  // quarter of a drawn texel short and 0.833 of a texel a step)
  const plain = pick(/normal bias \(plain\)|plain map snap/);
  assert.equal(plain.length, 4);
  for (const r of plain) assert.ok(r.equal && r.stated, rowText(r));
  // the cascades' half-width: the radius's rounding up to 1/16 m, which the design does not state: never narrower than
  // the design's, and up to 9 texels at the map's edge
  const fit = pick(/cascade half-width/);
  assert.equal(fit.length, 8);
  for (const r of fit) assert.ok(!r.stated && r.texels > -1e-3 && r.texels < 9, rowText(r));
  // the zero-bias fixture: every depth bias row equal (nothing to move)
  for (const r of pick(/^shadowplane3d .*depth bias/)) assert.ok(r.equal, rowText(r));
});

test("the light-independent rows and the report's header line", () => {
  const rows = structuralRows();
  const differ = rows.filter((r) => r.stated && !r.equal).map((r) => r.formula);
  // task C22 made the kernel at 0.15 and 0.6, the plain map's snap (both suns) and its normal bias, and the normal
  // bias's direction (the design's sentence corrected) equal
  for (const r of rows.filter((r) => /kernel|plain map snap|normal bias/.test(r.formula))) assert.ok(r.equal, rowText(r));
  assert.equal(rows.filter((r) => r.formula === "plain map snap step").length, 2);
  assert.deepEqual(differ, ["a kept cascade's stay (the slice 1/16 m smaller)"]);
  const unstated = rows.filter((r) => !r.stated && !r.equal).map((r) => r.formula);
  assert.deepEqual(unstated, ["depth bias (cascade)", "depth bias (plain)", "cascade half-width (cascade 0)", "local near plane"]);
  const line = designCheckLine(rows);
  assert.match(line, /^the reference's bias and fit checked against the design: NO: differs from the design's text in a kept cascade's stay; not stated by the design: depth bias, cascade half-width, local near plane/);
  assert.equal(designCheckLine(rows.map((r) => ({ ...r, equal: true }))), "the reference's bias and fit checked against the design: yes");
  // the report prints it in its header when the run has a scene reference
  const run = { when: "2026-12-26T00:00:00.000Z", sample: "shadowplane3d", build: "b", browser: "msedge", size: "1280x720", projectNotes: [], arms: [], stations: ["scene"], sets: ["shadows"], perStation: 1, hold: 1, between: 1, heldDifferences: [], rows: [], problems: [], reference: { scene: "scenes/main.scene.json", notes: [] } };
  const header = reportText(run).split("\n\n")[0];
  assert.ok(header.includes(line), header);
});
