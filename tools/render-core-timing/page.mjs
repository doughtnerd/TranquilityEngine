// The timing station's page (task F9; core-frame.md §4.4 option A; ruling R84): the code run.mjs runs in the exported
// player. `startTimingStation` is sent through `page.evaluate` as its source text with the schedule's and the path's
// functions (schedule.mjs `planFrame`, `warmSlot`; path.mjs `poseAt`, `orbitOf`, `forwardOfQuaternion`) as `lib`, so it
// is self-contained: no import, no outer name.
//
// HOW ONE PAGE HOLDS TWO WORLDS, ONE A RENDERER. Nothing is added to the engine; the station uses what the player
// publishes (src/player/main.ts: the engine module as `__myco`, before any World; the running Engine as `window.engine`)
// and these entry points:
// - `Graphics.renderCore.frame` (public; read once, when a World's surface is made: src/engine/render/
//   createRenderSurface.ts `createRenderSurface`). run.mjs sets it for slot 0 before the player's first World
//   (render-core-frame/page.mjs `installFrameSwitch`); this page sets it for slot 1 just before slot 1's surface is made.
// - `engine.createWorld(config)` (public, src/engine/boot/Engine.ts): slot 1, a World with slot 0's tags (so the same
//   systems) loading the same scenes. With the main view taken it has no surface yet (boot/viewAllocator.ts `assign`).
// - `engine._attachView(name, element)` (@internal, the editor's tiled game view): slot 1's surface, made now, in an
//   element laid out as the player's `#game`, so both canvases are the same size.
// - `engine._freezeWorld(name, frozen)` (@internal, the game view's per-World Pause): the slot not drawn this block is
//   neither stepped nor drawn; its canvas is hidden (`visibility`, so its layout and size stay).
// - `engine._addFrameHook({ begin, end })` (@internal, the debug link's): before any World steps, the station records the
//   previous frame's `Graphics.frameStats` (only one World drew it), chooses this frame's slot and camera place, and sets
//   the stepped World's clock; after the last World, the frame's main-thread time.
// - `engine._viewStates()`, `engine._worldConfig(name)`, `engine._world(name)` (@internal): which World has the main
//   view, its config, and its clock (`World.time`) and surface (`World.render.diagnostics()`, once at the end: whether
//   the surface is the core frame's and what it said it cannot draw).
// - `defineSystem` (public): the camera driver, a system after every script's lateUpdate (as the bench's BenchPath.ts),
//   in both slots, placing each World's main camera at the frame's place on the path.
// With one arm (`cfg.arms` of length 1: option C, one World a page) no second World is made and nothing is frozen.
//
// THE CLOCK. Animated content advances by a fixed step a frame, as in the bench, but a World is stepped only in its own
// blocks, so its clock is set each frame it steps to where the run's clock is (`T0 + (k + 1) · fixedDt` after frame k):
// on the first frame after a swap it jumps the frames it missed (that frame is in the block's unsampled settle), then
// moves a step a frame. `clock: "held"` stops both clocks instead (time scale 0: a still scene, as the harness holds it).
//
// A PROFILE (`cfg.profile`, task X2: `{ drawFrames, clockStart }`). One arm a page, with the recorder (recorder.mjs) put in
// before any page script. Two pages are compared path frame by path frame, so what moves must be in the same place in
// both: the warm-up steps the content clock to `clockStart` and waits there, and path frame j of the first pass is at
// the same time in both pages whatever each took to load. Every measured frame is recorded; a sampled one is cut into the
// parts of its CPU time (`lib.frameParts`) and reads the core frame's own times and counters from the surface's
// diagnostics (`features.coreFrame`: `stagesUs`, `passUs`, `counters`; what is absent makes no column); the `drawFrames`
// of the first measured pass list their draws instead, and are not sampled. One entry point more is used:
// - `engine._setTiming({ frame, world })` (@internal, the editor's Stats): when each World's render phase ended and how
//   long it took, the one moment that lays the surface's own durations over the recorder's clock (frameParts.mjs).

/**
 * Sets the station up and starts it; resolves once slot 1 (if any) has its surface, with `{ names, switchAtCreation }`.
 * The run goes on in the frame hook; its state is `g.__mycoTiming` (`phase`, `progress`, `done`, `failed`, `result`).
 */
export function startTimingStation(g, cfg, lib) {
  const st = { phase: "setup", progress: "setting up", done: false, failed: null, result: null, notes: [], problems: [] };
  g.__mycoTiming = st;
  const m = g.__myco, engine = g.engine;
  const fail = (msg) => {
    st.failed = msg;
    st.phase = "failed";
    st.done = true;
    throw new Error(msg);
  };
  if (!m) fail("the player never published the engine module (__myco)");
  if (!engine) fail("the player never published its Engine (window.engine)");
  for (const name of ["createWorld", "findWorld", "_attachView", "_freezeWorld", "_addFrameHook", "_viewStates", "_world", "_worldConfig"]) {
    if (typeof engine[name] !== "function") fail(`this build's Engine has no ${name}(): the station needs it (page.mjs's header lists what it uses)`);
  }
  if (typeof m.defineSystem !== "function" || !m.PresentationSystemGroup) fail("this build's engine module has no defineSystem or PresentationSystemGroup");
  const single = cfg.arms.length === 1;
  const recorder = cfg.profile ? g.__mycoProfile : null;
  if (cfg.profile) {
    if (!single) fail("a profile has one World a page");
    if (!recorder) fail("the recorder was not put in before the page's scripts (recorder.mjs)");
    if (!recorder.supported) fail("this page has no WebGPU (no GPUDevice): there is nothing to wrap, so no profile");
    if (typeof engine._setTiming !== "function") fail("this build's Engine has no _setTiming(): without it the plan's end is not known, so the passes cannot be cut");
  }
  const plan = cfg.plan;
  const main = engine._viewStates().find((v) => v.mainView);
  if (!main) fail("no World has the main view: the project draws nothing");
  const names = [main.name];
  const containers = [g.document.getElementById("game") ?? engine._world(main.name)?.render?.surface?.parentElement ?? null];
  const switchAtCreation = [g.__mycoHarnessSwitch?.set ? g.__mycoHarnessSwitch.frame : null];
  let route = null;
  let routeKind = null;
  st.t = 0;
  st.driving = false;

  // --- The camera driver: each slot's main camera at the frame's place, after every script's lateUpdate. ------------------
  const findNode = (nodes, name) => {
    for (const n of nodes ?? []) {
      if (n.name === name) return n;
      const inner = findNode(n.children, name);
      if (inner) return inner;
    }
    return null;
  };
  const makeRoute = (world, camera) => {
    const node = findNode(world.sceneNodes, cfg.pathNode);
    const points = node ? node.children.filter((c) => c.transform).map((c) => {
      const p = c.transform.worldPosition;
      return [p.x, p.y, p.z];
    }) : [];
    if (points.length >= 2) {
      routeKind = `the scene's ${cfg.pathNode} (${points.length} points)`;
      return { points };
    }
    const t = camera.node.transform;
    const p = t.worldPosition, q = t.worldRotation;
    routeKind = `the bench's fallback orbit (no ${cfg.pathNode} node): radius ${cfg.orbitRadius} m around the point ahead of the camera's start`;
    return { orbit: lib.orbitOf([p.x, p.y, p.z], lib.forwardOfQuaternion([q.x, q.y, q.z, q.w]), cfg.orbitRadius) };
  };
  let noCamera = false;
  m.defineSystem({
    name: "renderCoreTiming.Camera",
    group: m.PresentationSystemGroup,
    after: ["engine.LateUpdateScripts"],
    worlds: ["*"],
    onUpdate(_query, state) {
      if (!st.driving || !names.includes(state.world.name)) return;
      const camera = m.Camera.main;
      if (!camera) {
        if (!noCamera) st.problems.push(`World "${state.world.name}" has no main camera to drive`);
        noCamera = true;
        return;
      }
      route ??= makeRoute(state.world, camera); // one route for both slots: the first driven World's, before it moves
      const pose = lib.poseAt(route, st.t, cfg.lookAhead);
      const t = camera.node.transform;
      t.worldPosition = new m.Vector3(pose.at[0], pose.at[1], pose.at[2]);
      t.worldRotation = t.worldRotation.setFromEuler(pose.pitch, pose.yaw, 0);
    },
  });

  // --- Per-slot columns ----------------------------------------------------------------------------------------------------
  const STATS = ["frameMs", "cpuMs", "gpuMs", "syncMs", "prepareMs", "passesMs", "submitMs", "drawListsMs", "coreSeamMs", "drawCalls", "triangles", "scale", "outputWidth", "outputHeight"];
  const capacity = single ? plan.passes * plan.frames : (plan.passes * plan.frames) / 2 + plan.block;
  const makeColumns = () => {
    const cols = new Map(), passes = new Map();
    const unit = new Int32Array(capacity), pass = new Int32Array(capacity);
    let n = 0;
    const column = (map, name) => {
      let c = map.get(name);
      if (!c) map.set(name, (c = new Float64Array(capacity).fill(Number.NaN)));
      return c;
    };
    return {
      excluded: 0,
      get count() {
        return n;
      },
      add(s, own, u, p) {
        if (n >= capacity) return;
        for (const k of STATS) {
          const v = s[k];
          if (typeof v === "number") column(cols, k)[n] = v;
        }
        for (const k in own) column(cols, k)[n] = own[k];
        for (const k of Object.keys(s)) if (/^core/i.test(k) && !STATS.includes(k) && typeof s[k] === "number") column(cols, k)[n] = s[k];
        const pm = s.passMs;
        if (pm) for (const name in pm) if (Number.isFinite(pm[name])) column(passes, name)[n] = pm[name];
        unit[n] = u;
        pass[n] = p;
        n++;
      },
      report() {
        const plain = (a) => Array.from(a.subarray(0, n), (v) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null));
        return {
          frames: n,
          excluded: this.excluded,
          unit: Array.from(unit.subarray(0, n)),
          pass: Array.from(pass.subarray(0, n)),
          columns: Object.fromEntries([...cols].map(([k, v]) => [k, plain(v)])),
          passMs: Object.fromEntries([...passes].map(([k, v]) => [k, plain(v)])),
        };
      },
    };
  };
  const cols = (single ? [0] : [0, 1]).map(makeColumns);

  // --- The run, in the frame hook ------------------------------------------------------------------------------------------
  const total = (plan.cold + plan.passes) * plan.frames;
  const quiet = [0, 0], peakTriangles = [0, 0];
  let ready = single ? [false] : [false, false];
  let loadFrames = 0, k = 0, i = 0, shown = -1, warmupFrames = 0, settled = false, T0 = 0, beganAt = 0;
  let pending = null, removeHook = null;
  const drawn = []; // a profile's draw frames
  const worldOf = (slot) => engine._world(names[slot]);
  const show = (slot) => {
    if (slot === shown) return;
    for (let s = 0; s < names.length; s++) {
      if (s !== slot) engine._freezeWorld(names[s], true);
      if (containers[s]) containers[s].style.visibility = s === slot ? "" : "hidden";
    }
    engine._freezeWorld(names[slot], false);
    shown = slot;
  };
  const setClock = (slot, dt) => {
    const w = worldOf(slot);
    if (!w) return;
    if (cfg.clock === "held" && !cfg.profile) {
      w.time.timeScale = 0;
      return;
    }
    const real = Math.min(Math.max(dt, 0), w.settings.time.maxFrameTime);
    let target = T0 + (k + 1) * cfg.fixedDt;
    if (cfg.profile) {
      const start = cfg.profile.clockStart;
      if (st.phase === "warm") target = Math.min(start, w.time.time + cfg.fixedDt);
      else target = cfg.clock === "held" ? start : start + i * cfg.fixedDt; // `i` is past this frame already
    }
    w.time.timeScale = real > 1e-4 ? Math.max(0, Math.min(1000, (target - w.time.time) / real)) : 1;
  };
  const record = (p, dt) => {
    const s = m.Graphics.frameStats;
    const made = s.shadersMade + s.pipelinesMade;
    if (p.kind === "warm") {
      quiet[p.slot] = made > 0 ? 0 : quiet[p.slot] + 1;
      peakTriangles[p.slot] = Math.max(peakTriangles[p.slot], s.triangles);
      return;
    }
    if (p.full) {
      const { draws, indirect, dispatches, passes } = p.raw;
      drawn.push({ at: p.at, clock: worldOf(p.slot)?.time.time ?? null, made, drawCalls: s.drawCalls, draws, indirect, dispatches, submits: p.raw.submits.length, passes });
      return;
    }
    if (!p.sampled) return;
    const c = cols[p.slot];
    if (made > 0 || !Number.isFinite(s.cpuMs)) {
      c.excluded++;
      return;
    }
    c.add(s, { pageMs: dt * 1000, stepMs: p.stepMs, ...(recorder ? profiled(p, s) : null) }, p.unit, p.pass);
  };
  /** A sampled frame's columns of a profile: its parts, and what the core frame's diagnostics say of it. */
  const profiled = (p, s) => {
    const own = lib.frameParts(p.raw, s, { renderEnd: p.renderEnd, renderMs: p.renderMs });
    const core = worldOf(p.slot)?.render?.diagnostics?.()?.features?.coreFrame;
    for (const k in core?.stagesUs) if (Number.isFinite(core.stagesUs[k])) own[`profile.stage:${k}`] = core.stagesUs[k];
    if (Number.isFinite(core?.passUs)) own["profile.passUs"] = core.passUs;
    for (const k in core?.counters) if (Number.isFinite(core.counters[k])) own[`profile.counter:${k}`] = core.counters[k];
    return own;
  };
  const surfaceOf = (slot) => {
    try {
      const d = worldOf(slot)?.render?.diagnostics?.();
      const core = d?.features?.coreFrame;
      return { kind: core ? "core" : d ? "babylon" : "none", started: d?.started ?? null, tier: d?.quality?.tier ?? null, cannotDraw: core?.cannotDraw ? [...core.cannotDraw] : null };
    } catch (err) {
      return { kind: "unknown", started: null, tier: null, cannotDraw: null, error: String(err?.message ?? err) };
    }
  };
  const finish = () => {
    st.driving = false;
    removeHook?.();
    if (recorder) engine._setTiming(null);
    for (let s = 0; s < names.length; s++) {
      const w = worldOf(s);
      if (w) w.time.timeScale = 1;
    }
    st.result = {
      version: 1,
      single,
      names,
      arms: cfg.arms,
      switchAtCreation,
      surfaces: names.map((_, s) => surfaceOf(s)),
      route: routeKind,
      settled,
      warmupFrames,
      peakTriangles: peakTriangles.slice(0, names.length),
      plan,
      clock: cfg.clock,
      quality: m.Graphics.quality,
      statKeys: Object.keys(m.Graphics.frameStats).sort(),
      crossOriginIsolated: g.crossOriginIsolated === true,
      notes: st.notes,
      problems: st.problems,
      slots: cols.map((c) => c.report()),
      ...(recorder ? { profile: { wrapped: recorder.wrapped, draws: drawn } } : null),
    };
    st.phase = "done";
    st.progress = "done";
    st.done = true;
  };
  const begin = (dt) => {
    const now = performance.now();
    if (pending) record(pending, dt);
    pending = null;
    if (st.phase === "load") {
      loadFrames++;
      st.progress = `loading: ${loadFrames} frames`;
      if (!(ready.every(Boolean) && loadFrames >= 30) && loadFrames < cfg.maxLoadFrames) return;
      if (!ready.every(Boolean)) st.problems.push(`a World was not ready after ${cfg.maxLoadFrames} frames: warming up anyway`);
      st.phase = "warm";
      T0 = Math.max(...names.map((_, s) => worldOf(s)?.time.time ?? 0));
      st.driving = true;
      k = 0;
      if (cfg.profile && T0 > cfg.profile.clockStart) st.problems.push(`the content clock was already at ${T0.toFixed(1)} s when the World was loaded, past --clock-start ${cfg.profile.clockStart}: raise it for both arms`);
    }
    let slot = 0;
    if (st.phase === "warm") {
      const clockReady = !cfg.profile || (worldOf(0)?.time.time ?? 0) >= cfg.profile.clockStart - 1e-6;
      const enough = k >= plan.warmup && quiet.slice(0, names.length).every((q) => q >= plan.quiet) && clockReady;
      if (enough || k >= plan.maxWarm) {
        settled = enough;
        warmupFrames = k;
        if (!clockReady) st.problems.push(`the content clock had not reached ${cfg.profile.clockStart} s after ${plan.maxWarm} warm-up frames`);
        else if (!enough) st.problems.push(`the warm-up did not settle: shaders or pipelines were still being made after ${plan.maxWarm} frames`);
        st.phase = "measure";
        i = 0;
      } else {
        slot = single ? 0 : lib.warmSlot(k, plan.block);
        st.t = 0;
        pending = { kind: "warm", slot };
        st.progress = `warming up: ${k} frames, quiet ${quiet.slice(0, names.length).join(" / ")}`;
      }
    }
    if (st.phase === "measure") {
      if (i >= total) return finish();
      const f = lib.planFrame(i, plan);
      slot = single ? 0 : f.slot;
      st.t = f.t;
      pending = { kind: "measure", slot, unit: f.unit, pass: f.measuredPass, sampled: f.sampled, stepMs: NaN };
      if (recorder) {
        pending.at = Math.round(f.t * plan.frames);
        pending.full = f.measuredPass === 0 && cfg.profile.drawFrames.includes(pending.at);
        pending.renderEnd = pending.renderMs = NaN;
      }
      if (i % 60 === 0) st.progress = `${f.measuredPass < 0 ? "cold pass" : `pass ${f.measuredPass + 1} of ${plan.passes}`}: frame ${i} of ${total}`;
      i++;
    }
    show(slot);
    setClock(slot, dt);
    k++;
    if (recorder && pending?.kind === "measure") recorder.begin(pending.full);
    beganAt = now;
  };
  const end = () => {
    if (!pending) return;
    pending.stepMs = performance.now() - beganAt;
    if (recorder) pending.raw = recorder.end();
  };

  return (async () => {
    if (!single) {
      const config0 = engine._worldConfig(main.name) ?? {};
      let scenes = config0.scenes;
      if (scenes === undefined) {
        // A start-up World that names no scenes was filled with the build's main scene (src/engine/launch.ts).
        const game = await fetch("game.json").then((r) => r.json());
        scenes = game.mainScene ? [game.mainScene] : [];
      }
      if (!scenes.length) fail(`World "${main.name}" names no scene and the build has no main scene: slot 1 would be empty`);
      const div = g.document.createElement("div");
      div.style.cssText = "position:fixed;inset:0;display:flex;align-items:center;justify-content:center;";
      g.document.body.appendChild(div);
      const name1 = `${main.name} (timing slot 1)`;
      const tags = config0.tags ?? engine.findWorld(main.name)?.tags ?? ["default", "local"];
      const config = { name: name1, tags: [...tags], scenes: [...scenes], renders: true, input: false };
      if (config0.systems) config.systems = config0.systems;
      if (config0.tickRate !== undefined) config.tickRate = config0.tickRate;
      const switches = m.Graphics.renderCore;
      // The switch is read when slot 1's surface is made, in `_attachView` below, and nowhere else.
      switches.frame = cfg.arms[1] === "core";
      if ("worker" in switches) switches.worker = cfg.arms[1] === "core" && cfg.worker === true;
      engine.createWorld(config);
      engine._attachView(name1, div);
      switchAtCreation.push(switches.frame);
      names.push(name1);
      containers.push(div);
      if (Array.isArray(config0.links) || engine._worldConfig(main.name)?.listen) st.notes.push(`World "${main.name}" has links or listens; its copy has neither`);
    }
    for (let s = 0; s < names.length; s++) {
      const h = engine.findWorld(names[s]);
      h.whenReady().then(
        () => (ready[s] = true),
        (err) => {
          ready[s] = true;
          st.problems.push(`World "${names[s]}" failed to load its scenes: ${String(err?.message ?? err)}`);
        },
      );
    }
    st.notes.push("autoloads (game-wide nodes) are in slot 0's World only: the engine puts them in the default World");
    st.phase = "load";
    if (recorder) {
      engine._setTiming({
        frame() {},
        world(name, _fixedMs, _updateMs, renderMs) {
          if (pending && name === names[0]) {
            pending.renderEnd = performance.now();
            pending.renderMs = renderMs;
          }
        },
      });
    }
    removeHook = engine._addFrameHook({
      begin(dt) {
        try {
          begin(dt);
        } catch (err) {
          st.failed = `the station's frame threw: ${String(err?.stack ?? err)}`;
          st.done = true;
          removeHook?.();
        }
      },
      end,
    });
    return { names: [...names], switchAtCreation: [...switchAtCreation] };
  })();
}

/**
 * The station's progress for the runner: `{ phase, progress, done, failed }` (no columns). Self-contained.
 */
export function stationProgress(g) {
  const st = g.__mycoTiming;
  return st ? { phase: st.phase, progress: st.progress, done: st.done, failed: st.failed } : null;
}

/** Whether the player has started (its Engine published and its first World drawing frames). Self-contained. */
export function playerStarted(g, frames) {
  try {
    const e = g.engine, m = g.__myco;
    return !!e && typeof e.worlds === "function" && e.worlds().length > 0 && m.Time.frameCount >= frames;
  } catch {
    return false;
  }
}
