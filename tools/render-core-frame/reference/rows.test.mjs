// The scene reference in the harness's rows (task H6, R107), through results.mjs `compareCaptures` as run.mjs calls it:
// a "not the reference" target's verdict against the scene, both renderers judged on every row, the proof, the report.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { encodeTargetFile } from "../babylon/lib.mjs";
import { CAMERA, yawPitch } from "../fixtures/basic3d.mjs";
import { objects } from "../fixtures/shadows3d.mjs";
import { reportText } from "../report.mjs";
import { compareCaptures } from "../results.mjs";
import { referenceProblems, referenceProof } from "./rows.mjs";
import { cascadeHistory, layerReference, loadScene } from "./scene.mjs";

const scene = await loadScene(fileURLToPath(new URL("../fixtures/shadows3d/", import.meta.url)), "scenes/main.scene.json");
const TIER = { shadowCascades: 4, shadowDistance: 40, shadows: "medium", cascadedLights: 4 };
const LIGHTS = [{ name: "Sun", type: "directional", castShadows: true, enabled: true, intensity: 1.4 }, { name: "Spot", type: "spot", castShadows: true, enabled: true }, { name: "Bulb", type: "point", castShadows: true, enabled: true }];
const held = { cameras: [{ position: CAMERA.position, rotation: yawPitch(0, CAMERA.pitch), viewportPosition: [0, 0], viewportSize: [1, 1], priority: 0 }], canvas: { width: 1280, height: 720 }, scene: objects().filter((o) => o.casts).map((o) => `${o.name}:${[...o.position, ...yawPitch(o.rotation[0], o.rotation[1])].join(",")}`) };

const LAYERS = [
  { target: "shadow.cascades/Sun/cascade1", map: "shadow.cascades", light: "Sun", cascade: 1, face: null, width: 1024, height: 1024, gpuFormat: "depth32float" },
  { target: "shadow.spot/Spot", map: "shadow.spot", light: "Spot", cascade: null, face: null, width: 512, height: 512, gpuFormat: "depth32float" },
  { target: "shadow.point/Bulb/face0(+x)", map: "shadow.point", light: "Bulb", cascade: null, face: 0, width: 256, height: 256, gpuFormat: "rgba16float" },
];

/**
 * A run of two captures (Babylon's and the core's, one load, station `scene@drawn`), each layer's file the scene's own
 * reference unless `spoil(arm, layer, data)` changes it.
 */
function run(dir, spoil = () => {}) {
  const base = { load: 0, station: "scene@drawn", set: "shadows", capture: 0, step: "drawn", held, targets: [], shadowScene: { lights: LIGHTS, tier: TIER } };
  const captures = ["babylon", "core"].map((arm) => ({ ...base, arm, shadowLayers: [] }));
  const history = cascadeHistory(scene, captures);
  for (const c of captures) {
    for (const l of LAYERS) {
      const made = layerReference(scene, c, l, history);
      const point = l.map === "shadow.point";
      const n = l.width * l.height;
      const data = new Float32Array(n * (point ? 4 : 1)).fill(1);
      for (let k = 0; k < n; k++) data[point ? k * 4 : k] = made.reference.depth[k];
      spoil(c.arm, l, data);
      const file = join(dir, `${c.arm}.${l.target.replace(/[^A-Za-z0-9]/g, "_")}.mtgt`);
      writeFileSync(file, encodeTargetFile({ width: l.width, height: l.height, channels: point ? 4 : 1, sample: "f32", data }));
      c.shadowLayers.push({ key: l.target, ...l, layer: 0, state: { state: "redrawn", movers: false, saved: false, frames: [1] }, events: [], file });
    }
  }
  return { captures, rows: compareCaptures(captures, join(dir, "out"), [], { scene, sample: "shadows3d" }) };
}

test("equal to the scene on both sides: the point face and the spot map take the scene's verdict, not Babylon's", () => {
  const dir = mkdtempSync(join(tmpdir(), "h6-rows-"));
  try {
    const { rows } = run(dir);
    const by = (t) => rows.find((r) => r.target === t);
    const cascade = by("shadow.cascades/Sun/cascade1");
    assert.equal(cascade.notReference, undefined, "the cascades are still core vs Babylon");
    assert.equal(cascade.scene.babylon[0].verdict, "equal to the scene");
    assert.equal(cascade.scene.core[0].verdict, "equal to the scene");
    for (const t of ["shadow.spot/Spot", "shadow.point/Bulb/face0(+x)"]) {
      const r = by(t);
      assert.ok(r.notReference, `${t}: Babylon is not the reference`);
      assert.equal(r.status, "equal to the scene");
      assert.equal(r.change, null, "no core-against-Babylon figures");
      assert.ok(r.babylonChange, "Babylon's kept for the record");
    }
    assert.deepEqual(referenceProof(rows), { checked: 2, babylonOff: 0, coreOff: 0, proven: true });
    assert.deepEqual(referenceProblems(rows), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a core point face missing its mover is texels off the scene, whatever Babylon holds", () => {
  const dir = mkdtempSync(join(tmpdir(), "h6-rows-"));
  try {
    const face = LAYERS[2];
    // the core's face without mover-local: every texel the mover holds cleared to 1
    const mover = (() => {
      const c = { arm: "core", load: 0, set: "shadows", step: "drawn", held, shadowScene: { tier: TIER }, shadowLayers: [] };
      const r = layerReference(scene, c, face, null);
      return r.reference.id.map((i, k) => (i >= 0 && r.names[i] === "mover-local" ? k : -1)).filter((k) => k >= 0);
    })();
    const { rows } = run(dir, (arm, l, data) => {
      if (arm === "core" && l === face) for (const k of mover) data[k * 4] = 1;
      if (arm === "babylon" && l === face) data.fill(1); // Babylon's face empty: it does not matter
    });
    const r = rows.find((x) => x.target === face.target);
    assert.match(r.status, /^\d+ texel\(s\) off the scene$/);
    const s = r.scene.core[0];
    assert.ok(s.off > 0 && s.offBy["mover-local"] === s.off && s.missing === s.off, JSON.stringify(s.offBy));
    assert.ok(s.off < mover.length, "the mover's edge texels are within the silhouette tolerance");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Babylon off the scene on a cascade: the reference is not proven, a problem of the run, and the report says so", () => {
  const dir = mkdtempSync(join(tmpdir(), "h6-rows-"));
  try {
    const { rows, captures } = run(dir, (arm, l, data) => {
      if (arm === "babylon" && l === LAYERS[0]) for (let k = 0; k < data.length; k++) if (data[k] < 1) data[k] += 0.001;
    });
    const p = referenceProof(rows);
    assert.equal(p.proven, false);
    assert.equal(p.babylonOff, 1);
    assert.match(referenceProblems(rows)[0], /not proven/);
    const text = reportText({ when: "now", sample: "shadows3d", build: "b", browser: "msedge", size: "1280x720", projectNotes: [], arms: [], stations: ["scene"], sets: ["shadows"], perStation: 1, hold: 0, between: 0, rows, captures, problems: referenceProblems(rows), reference: { scene: "scenes/main.scene.json", sample: "shadows3d", notes: [] } });
    assert.match(text, /Babylon is not the reference \(R107\)/);
    assert.match(text, /\^shadow\\\.point\/, 2026-12-26: a point light's faces/);
    assert.match(text, /proven on the cascades and plain map .*: NO/);
    assert.match(text, /Babylon vs the scene: load 0: \d+ texel\(s\) off/);
    assert.match(text, /the core vs the scene: load 0: equal to the scene/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
