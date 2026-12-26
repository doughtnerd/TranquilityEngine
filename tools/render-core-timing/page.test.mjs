// The station's page against a stand-in player: an object with the members of `window.engine` and `__myco` the page
// uses (page.mjs's header lists them), stepping its Worlds as Engine.step does (frame hooks around the Worlds; a frozen
// World neither stepped nor drawn; each drawn World writing Graphics.frameStats). It checks the page's own logic: the
// switch per slot at creation, the block schedule, the clock, the camera, the columns. Whether the real engine behaves as
// this stand-in does is what the first browser run checks (README.md, "Not yet run").
import assert from "node:assert/strict";
import { test } from "node:test";
import { startTimingStation, stationProgress, playerStarted } from "./page.mjs";
import { forwardOfQuaternion, orbitOf, poseAt } from "./path.mjs";
import { planFrame, warmSlot } from "./schedule.mjs";
import { unitDifferences } from "./stats.mjs";

const lib = { planFrame, warmSlot, poseAt, orbitOf, forwardOfQuaternion };
const plan = { frames: 40, passes: 2, cold: 1, block: 10, settle: 2, warmup: 5, quiet: 3, maxWarm: 200 };

class Vector3 {
  constructor(x = 0, y = 0, z = 0) {
    Object.assign(this, { x, y, z });
  }
}

/** A stand-in player whose slot-0 World was made with `frame` (the switch as installFrameSwitch set it). */
function player({ frame, cpu = { babylon: 10, core: 11 }, shadersUntil = 4 } = {}) {
  const renderCore = { frame, worker: false, extraction: false };
  const frameStats = { cpuMs: 0, gpuMs: 0, frameMs: 16, syncMs: 1, prepareMs: 1, passesMs: 1, submitMs: 1, drawListsMs: 0, coreSeamMs: 0, drawCalls: 10, triangles: 5000, scale: 1, outputWidth: 1920, outputHeight: 1080, shadersMade: 0, pipelinesMade: 0, passMs: { geometry: 2 } };
  const systems = [], hooks = [], worlds = [];
  let current = null;
  const camera = (w) => ({ node: { transform: { worldPosition: new Vector3(0, 2, 0), worldRotation: { x: 0, y: 0, z: 0, w: 1, setFromEuler(p, y) {
    w.aim = { pitch: p, yaw: y };
    return this;
  } }, set worldPosition(v) {} } } });
  const path = { name: "BenchPath", children: [0, 10, 20].map((z) => ({ transform: { worldPosition: new Vector3(0, 2, z) } })) };
  const makeWorld = (name, kind) => {
    const w = { name, kind, frozen: false, steps: 0, time: { time: 0, timeScale: 1 }, settings: { time: { maxFrameTime: 0.25 } }, sceneNodes: [{ name: "Root", children: [path] }], placed: [] };
    w.camera = camera(w);
    const t = w.camera.node.transform;
    Object.defineProperty(t, "worldPosition", { get: () => new Vector3(0, 2, 0), set: (v) => w.placed.push([v.x, v.y, v.z]) });
    w.render = kind ? { diagnostics: () => ({ started: true, quality: { tier: "High" }, features: kind === "core" ? { coreFrame: { cannotDraw: ["terrain"] } } : {} }) } : null;
    return w;
  };
  worlds.push(makeWorld("Default", frame ? "core" : "babylon"));
  let frames = 0;
  const engine = {
    worlds: () => worlds.map((w) => ({ name: w.name })),
    findWorld: (n) => ({ tags: ["default", "local"], whenReady: () => Promise.resolve(), name: n }),
    createWorld(config) {
      worlds.push(Object.assign(makeWorld(config.name, null), { config }));
    },
    _attachView(name) {
      const w = worlds.find((x) => x.name === name);
      w.kind = renderCore.frame ? "core" : "babylon";
      w.render = makeWorld(name, w.kind).render;
    },
    _freezeWorld(name, f) {
      worlds.find((x) => x.name === name).frozen = f;
    },
    _addFrameHook(h) {
      hooks.push(h);
      return () => hooks.splice(hooks.indexOf(h), 1);
    },
    _viewStates: () => worlds.map((w, i) => ({ name: w.name, mainView: i === 0 })),
    _world: (n) => worlds.find((w) => w.name === n) ?? null,
    _worldConfig: (n) => (n === "Default" ? { name: "Default", tags: ["default", "local"], scenes: ["scenes/main.scene.json"] } : null),
    /** Engine.step's shape: hooks' begin, each World not frozen stepped and drawn in creation order, hooks' end. */
    step(dt) {
      for (const h of [...hooks]) h.begin?.(dt);
      for (const w of worlds) {
        if (w.frozen) continue;
        w.steps++;
        w.time.time += dt * w.time.timeScale;
        current = w;
        for (const s of systems) s.onUpdate(null, { world: w });
        current = null;
        const i = worlds.indexOf(w);
        Object.assign(frameStats, { cpuMs: cpu[w.kind] + i * 0.25, shadersMade: frames < shadersUntil ? 1 : 0, gpuMs: 5 });
      }
      for (const h of [...hooks]) h.end?.(dt);
      frames++;
    },
  };
  const g = {
    engine,
    crossOriginIsolated: true,
    __mycoHarnessSwitch: { frame, set: true, error: null },
    document: { getElementById: () => ({ style: {} }), createElement: () => ({ style: {} }), body: { appendChild() {} } },
    __myco: {
      Graphics: { renderCore, frameStats, quality: "High" },
      Time: { frameCount: 100 },
      PresentationSystemGroup: "engine.PresentationSystemGroup",
      Vector3,
      defineSystem: (def) => systems.push(def),
      Camera: { get main() {
        return current?.camera ?? null;
      } },
    },
  };
  return { g, engine, worlds, renderCore, systems };
}

/** Steps the stand-in until the station is done (bounded), at 60 fps. */
async function runToEnd(p) {
  await new Promise((r) => setTimeout(r, 0)); // the Worlds' whenReady
  for (let n = 0; n < 5000 && !p.g.__mycoTiming.done; n++) p.engine.step(1 / 60);
  assert.equal(p.g.__mycoTiming.done, true, "the station finished");
  assert.equal(p.g.__mycoTiming.failed, null);
  return p.g.__mycoTiming.result;
}

const cfg = (arms) => ({ arms, plan, clock: "path", worker: false, fixedDt: 1 / 60, pathNode: "BenchPath", lookAhead: 0.01, orbitRadius: 30, maxLoadFrames: 600 });

test("ab: slot 1 is made with the frame switch on, after slot 0 with it off; each slot's frames are its own", async () => {
  const p = player({ frame: false });
  const setup = await startTimingStation(p.g, cfg(["babylon", "core"]), lib);
  assert.deepEqual(setup.switchAtCreation, [false, true]);
  assert.equal(p.worlds[1].config.name, "Default (timing slot 1)");
  assert.deepEqual(p.worlds[1].config.scenes, ["scenes/main.scene.json"]);
  assert.deepEqual(p.worlds[1].config.tags, ["default", "local"]);
  const r = await runToEnd(p);
  assert.deepEqual(r.surfaces.map((s) => s.kind), ["babylon", "core"]);
  assert.deepEqual(r.surfaces[1].cannotDraw, ["terrain"]);
  assert.equal(r.settled, true);
  // Measured frames: 2 passes × 40 frames, half a slot, less 2 settle frames a block of 10.
  for (const s of r.slots) {
    assert.equal(s.frames, 32);
    assert.ok(s.columns.cpuMs.every((v) => v === s.columns.cpuMs[0]), "every frame recorded is that slot's");
  }
  assert.equal(r.slots[0].columns.cpuMs[0], 10);
  assert.equal(r.slots[1].columns.cpuMs[0], 11.25);
  assert.deepEqual(unitDifferences(r, "cpuMs"), [1.25, 1.25, 1.25, 1.25]);
  assert.ok(r.slots[0].passMs.geometry.every((v) => v === 2));
  assert.ok(r.slots[0].columns.pageMs.every((v) => Math.abs(v - 1000 / 60) < 1e-3));
  assert.ok(r.slots[0].columns.stepMs.every((v) => v >= 0));
  assert.match(r.route, /BenchPath \(3 points\)/);
  assert.deepEqual(stationProgress(p.g), { phase: "done", progress: "done", done: true, failed: null });
});

test("ba: slot 0 is the core frame (switch on before the first World), slot 1 Babylon's", async () => {
  const p = player({ frame: true });
  const setup = await startTimingStation(p.g, cfg(["core", "babylon"]), lib);
  assert.deepEqual(setup.switchAtCreation, [true, false]);
  const r = await runToEnd(p);
  assert.deepEqual(r.surfaces.map((s) => s.kind), ["core", "babylon"]);
  assert.deepEqual(unitDifferences(r, "cpuMs"), [-0.75, -0.75, -0.75, -0.75]);
});

test("one World is stepped a frame once warming up, the slots taking turns block by block; the clocks keep the run's time", async () => {
  const p = player({ frame: false });
  await startTimingStation(p.g, cfg(["babylon", "babylon"]), lib);
  await new Promise((r) => setTimeout(r, 0));
  const turns = [];
  while (p.g.__mycoTiming.phase !== "warm" && !p.g.__mycoTiming.done) p.engine.step(1 / 60);
  const t0 = Math.max(...p.worlds.map((w) => w.time.time)) - 1 / 60;
  let k = 0;
  while (!p.g.__mycoTiming.done) {
    const before = p.worlds.map((w) => w.steps);
    p.engine.step(1 / 60);
    k++;
    const stepped = p.worlds.map((w, i) => w.steps - before[i]);
    if (!p.g.__mycoTiming.done) {
      assert.equal(stepped[0] + stepped[1], 1, `frame ${k}: one World stepped`);
      turns.push(stepped[1]);
      const w = p.worlds[stepped[1]];
      assert.ok(Math.abs(w.time.time - (t0 + (k + 1) / 60)) < 1e-6 || k < 2, `frame ${k}: the stepped World's clock is the run's (${w.time.time})`);
    }
  }
  assert.deepEqual(turns.slice(0, 12), [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1], "the rest of the warm-up's first block (its first frame ran as the load ended), then slot 1");
  // The camera was placed along the path in both Worlds.
  assert.ok(p.worlds[0].placed.length > 0 && p.worlds[1].placed.length > 0);
  assert.ok(p.worlds.every((w) => w.time.timeScale === 1), "the clocks are given back");
});

test("frames that made a shader are excluded, not recorded; a held clock stops both Worlds", async () => {
  const p = player({ frame: false, shadersUntil: 0 });
  await startTimingStation(p.g, { ...cfg(["babylon", "core"]), clock: "held" }, lib);
  const r = await runToEnd(p);
  assert.equal(r.clock, "held");
  assert.ok(p.worlds.every((w) => w.time.time < 1), "the clocks hardly moved");
  assert.deepEqual(r.slots.map((s) => s.excluded), [0, 0]);
});

test("one arm (option C): no second World, nothing frozen, every measured frame slot 0's", async () => {
  const p = player({ frame: true });
  const setup = await startTimingStation(p.g, cfg(["core"]), lib);
  assert.deepEqual(setup.names, ["Default"]);
  const r = await runToEnd(p);
  assert.equal(p.worlds.length, 1);
  assert.equal(r.slots.length, 1);
  assert.equal(r.slots[0].frames, 64);
});

test("a build whose Engine lacks an entry point the station uses fails with its name", () => {
  const p = player({ frame: false });
  delete p.engine._attachView;
  assert.throws(() => startTimingStation(p.g, cfg(["babylon", "core"]), lib), /has no _attachView\(\)/);
  assert.match(p.g.__mycoTiming.failed, /_attachView/);
});

test("the page's functions run as source text", async () => {
  const src = (f) => new Function(`return (${f.toString()})`)();
  assert.equal(src(playerStarted)({ engine: { worlds: () => [1] }, __myco: { Time: { frameCount: 40 } } }, 30), true);
  assert.equal(src(playerStarted)({}, 30), false);
  const p = player({ frame: false });
  const setup = await src(startTimingStation)(p.g, cfg(["babylon", "core"]), lib);
  assert.equal(setup.names.length, 2);
});
