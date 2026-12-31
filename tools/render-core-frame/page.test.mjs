// page.mjs on stand-ins for the page: the player publishing the engine as `__myco`, and the public API holdStation
// reads (GameObject.findObjectsOfType, Transform, Time, Graphics).
import { test } from "node:test";
import assert from "node:assert/strict";
import { holdStation, installFrameSwitch, installPipelineLog, pipelinesQuiet } from "./page.mjs";
import { parseStation } from "./stations.mjs";

test("the frame switch is set when the player publishes the engine, before any World; the engine stays readable", () => {
  const g = {};
  installFrameSwitch(g, true);
  assert.deepEqual(g.__mycoHarnessSwitch, { frame: true, set: false, error: null });
  const engine = { Graphics: { renderCore: { extraction: false, cascades: false, frame: false } } };
  g.__myco = engine; // src/player/main.ts: `globalThis.__myco = engine`
  assert.equal(engine.Graphics.renderCore.frame, true);
  assert.equal(g.__myco, engine);
  assert.equal(g.__mycoHarnessSwitch.set, true);
  const off = {};
  installFrameSwitch(off, false);
  const babylon = { Graphics: { renderCore: { frame: true } } };
  off.__myco = babylon;
  assert.equal(babylon.Graphics.renderCore.frame, false);
});

test("an engine without the frame switch is said, not thrown", () => {
  const g = {};
  installFrameSwitch(g, true);
  g.__myco = { Graphics: { renderCore: { cascades: false } } };
  assert.equal(g.__mycoHarnessSwitch.set, false);
  assert.match(g.__mycoHarnessSwitch.error, /no frame switch/);
  installFrameSwitch(g, true);
  g.__myco = {};
  assert.match(g.__mycoHarnessSwitch.error, /no frame switch/);
});

test("the switch installer works from its source text alone", () => {
  const g = {};
  new Function("g", `(${installFrameSwitch.toString()})(g, true);`)(g);
  const engine = { Graphics: { renderCore: { frame: false } } };
  g.__myco = engine;
  assert.equal(engine.Graphics.renderCore.frame, true);
});

/** A World's public face: a camera on a node with a Transform, two mesh renderers, the clock. */
function fakeEngine() {
  class Quaternion {
    constructor(x = 0, y = 0, z = 0, w = 1) {
      Object.assign(this, { x, y, z, w });
    }
  }
  const turns = [];
  const transform = (p, q) => {
    const t = {
      position: { x: p[0], y: p[1], z: p[2] },
      rotation: new Quaternion(...q),
      rotateY(angle, space) {
        turns.push(["y", angle, space]);
        this.rotation = new Quaternion(0, Math.sin(angle / 2), 0, Math.cos(angle / 2));
      },
      rotateX(angle, space) {
        turns.push(["x", angle, space]);
      },
    };
    return new Proxy(t, {
      set(target, key, value) {
        if (key === "position") target.position = { x: value[0] ?? value.x, y: value[1] ?? value.y, z: value[2] ?? value.z };
        else if (key === "rotation") target.rotation = new Quaternion(value.x, value.y, value.z, value.w);
        else target[key] = value;
        return true;
      },
    });
  };
  class Camera {}
  class MeshRenderer {}
  const camera = Object.assign(new Camera(), { depth: 0, viewportPosition: { x: 0, y: 0 }, viewportSize: { x: 1, y: 1 }, targetTexture: "", gameObject: { name: "Camera", transform: transform([0, 2, -6], [0, 0, 0, 1]) } });
  const mesh = (name, p) => Object.assign(new MeshRenderer(), { gameObject: { name, transform: { worldPosition: { x: p[0], y: p[1], z: p[2] }, worldRotation: new Quaternion() } } });
  const renderers = [mesh("Sphere", [1, 0.5, 0]), mesh("Cube", [0, 0.5, 0.1234567891])];
  const engine = {
    Quaternion,
    Camera,
    MeshRenderer,
    GameObject: { findObjectsOfType: (type) => (type === Camera ? [camera] : type === MeshRenderer ? renderers : []) },
    Time: { time: 0, timeScale: 0, frameCount: 42 },
    Graphics: { quality: "Harness", renderCore: { extraction: false, cascades: false, frame: true, note: "x" } },
  };
  return { engine, camera, turns, renderers };
}

test("a station turns the camera from the pose the scene gave it, every time from that pose, and records what the page holds", () => {
  const { engine, camera, turns } = fakeEngine();
  delete globalThis.__mycoHarnessPoses;
  const a = holdStation(engine, { name: "yaw15", yaw: 15, pitch: 0 });
  assert.deepEqual(turns, [["y", (15 * Math.PI) / 180, "parent"]]);
  assert.equal(a.station, "yaw15");
  assert.deepEqual([a.time, a.timeScale, a.frameCount, a.quality], [0, 0, 42, "Harness"]);
  assert.deepEqual(a.switches, { extraction: false, cascades: false, frame: true });
  assert.deepEqual(a.cameras[0].viewportSize, [1, 1]);
  assert.equal(a.cameras[0].target, null);
  assert.deepEqual(a.scene, ["Cube:0,0.5,0.123457,0,0,0,1", "Sphere:1,0.5,0,0,0,0,1"], "sorted, rounded to a millionth");
  // Back at the scene's station: the authored pose, not the turned one, and no turn.
  camera.gameObject.transform.position = [9, 9, 9];
  const b = holdStation(engine, { name: "scene", yaw: 0, pitch: 0 });
  assert.equal(turns.length, 1);
  assert.deepEqual(b.cameras[0].position, [0, 2, -6]);
  assert.deepEqual(b.cameras[0].rotation, [0, 0, 0, 1]);
  holdStation(engine, { name: "yaw-15pitch5", yaw: -15, pitch: 5 });
  assert.deepEqual(turns.slice(1), [["y", (-15 * Math.PI) / 180, "parent"], ["x", (5 * Math.PI) / 180, "self"]]);
  delete globalThis.__mycoHarnessPoses;
});

test("a kind's own station moves the authored camera in world axes, then turns it; the next station starts from the authored pose", () => {
  const { engine, turns } = fakeEngine();
  delete globalThis.__mycoHarnessPoses;
  const near = holdStation(engine, parseStation("near", { near: { move: [0, -1, 4], yaw: 10, says: "the LOD's first level" } }));
  assert.deepEqual(near.cameras[0].position, [0, 1, -2]);
  assert.deepEqual(turns, [["y", (10 * Math.PI) / 180, "parent"]]);
  const back = holdStation(engine, parseStation("scene"));
  assert.deepEqual(back.cameras[0].position, [0, 2, -6], "the move is not kept");
  delete globalThis.__mycoHarnessPoses;
});

test("a World without cameras or a published MeshRenderer is said in the notes", () => {
  const { engine } = fakeEngine();
  delete globalThis.__mycoHarnessPoses;
  engine.GameObject.findObjectsOfType = () => [];
  delete engine.MeshRenderer;
  const r = holdStation(engine, { name: "scene", yaw: 0, pitch: 0 });
  assert.deepEqual(r.cameras, []);
  assert.deepEqual(r.notes, ["the World has no camera", "the MeshRenderer component's class is not published: the scene's state is not recorded"]);
  delete globalThis.__mycoHarnessPoses;
});

test("the pipelines a page makes are timed, and it is quiet only after frames with none to make", async () => {
  const frames = [], answers = [];
  let now = 0;
  class GPUDevice {
    createRenderPipelineAsync() {
      return new Promise((resolve, reject) => answers.push({ resolve, reject }));
    }
    createComputePipeline() {
      return "made at once";
    }
  }
  const g = { GPUDevice, performance: { now: () => now }, requestAnimationFrame: (f) => frames.push(f) };
  const frame = () => frames.splice(0).forEach((f) => f());
  new Function("globalThis", `(${installPipelineLog})(globalThis)`)(g); // from its source text, as the page has it
  const quiet = (n) => new Function("globalThis", "n", `return (${pipelinesQuiet})(n)`)(g, n);
  frame();
  frame();
  assert.equal(quiet(2), true);
  const device = new GPUDevice(), module = {};
  assert.equal(device.createComputePipeline({}), "made at once");
  assert.equal(quiet(1), false);
  const refused = device.createRenderPipelineAsync({ label: "slow" }).catch(() => "refused"), made = device.createRenderPipelineAsync({ label: "quick", fragment: { module } });
  now = 40;
  answers[1].resolve("pipeline");
  assert.equal(await made, "pipeline");
  frame();
  frame();
  assert.equal(quiet(1), false); // one is still being made
  now = 7000;
  answers[0].reject(new Error("no"));
  assert.equal(await refused, "refused");
  frame();
  assert.deepEqual([quiet(1), quiet(2)], [true, false]);
  const log = g.__mycoHarnessPipelines;
  assert.deepEqual([log.asked, log.pending, log.ms], [3, 0, 7000]);
  assert.deepEqual(log.slowest, [{ label: "slow", ms: 7000 }, { label: "quick", ms: 40 }]);
  const again = device.createRenderPipelineAsync({ label: "quick", vertex: {}, fragment: { module } });
  now = 7010;
  answers[2].resolve("pipeline");
  await again;
  assert.deepEqual(log.labels, { slow: { count: 1, modules: 0, ms: 7000 }, quick: { count: 2, modules: 1, ms: 50 } });
});

test("a page without WebGPU has no pipelines to wait for", () => {
  const g = {};
  installPipelineLog(g);
  assert.equal(g.__mycoHarnessPipelines.asked, 0);
});
