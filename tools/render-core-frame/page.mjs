// The reference harness (task F6): the code the page runs for both arms, besides the target captures (babylon/page.mjs
// for Babylon's frame, core/page.mjs for the core's). run.mjs injects `installFrameSwitch` as an init script and calls
// `holdStation` through `page.evaluate`. Each function is self-contained (sent to the page as its source text): no
// import, no outer name. Everything goes through the public `myco` API the player publishes as `__myco`
// (src/player/main.ts: published before the project's files load, so before any World exists).

/**
 * Sets `Graphics.renderCore.frame` (ADR 0834's switch, read once when a World's renderer is made) to `frame` the moment
 * the player publishes the engine module as `g.__myco`, before its first World: the arm's renderer is chosen by the
 * public switch, with nothing of the engine reached by name. What happened is left in `g.__mycoHarnessSwitch`:
 * `{ frame, set, error }`.
 */
export function installFrameSwitch(g, frame) {
  const report = { frame, set: false, error: null };
  g.__mycoHarnessSwitch = report;
  let engine;
  Object.defineProperty(g, "__myco", {
    configurable: true,
    enumerable: true,
    get: () => engine,
    set(value) {
      engine = value;
      try {
        const switches = value?.Graphics?.renderCore;
        if (!switches || !("frame" in switches)) throw new Error("Graphics.renderCore has no frame switch");
        switches.frame = frame;
        report.set = switches.frame === frame;
      } catch (err) {
        report.error = String(err?.message ?? err);
      }
    },
  });
}

/**
 * Times the pipelines the page asks its device to make (`GPUDevice.create*PipelineAsync`, wrapped on the prototype), into
 * `g.__mycoHarnessPipelines`: `{ asked, pending, idleFrames, slowest: [{ label, ms }], labels, ms }`. `idleFrames` counts
 * the animation frames since one was last asked for or pending; `ms` is the time in which any was; `labels` has, by
 * label, how many were asked for, of how many shader modules, and their times added up. A pipeline made at once
 * (`createRenderPipeline`) holds the thread and is only counted. A page without WebGPU is left as it is.
 */
export function installPipelineLog(g) {
  const proto = g.GPUDevice?.prototype;
  const log = { asked: 0, pending: 0, idleFrames: 0, slowest: [], labels: {}, ms: 0 };
  g.__mycoHarnessPipelines = log;
  if (!proto) return;
  const KEPT = 5;
  let since = 0;
  const seen = new WeakSet();
  for (const name of ["createRenderPipelineAsync", "createComputePipelineAsync"]) {
    const make = proto[name];
    if (typeof make !== "function") continue;
    proto[name] = function (descriptor) {
      const at = g.performance.now();
      log.asked++;
      log.idleFrames = 0;
      if (log.pending++ === 0) since = at;
      const of = (log.labels[descriptor?.label ?? ""] ??= { count: 0, modules: 0, ms: 0 });
      const module = descriptor?.fragment?.module ?? descriptor?.compute?.module ?? descriptor?.vertex?.module;
      of.count++;
      if (module && !seen.has(module)) {
        seen.add(module);
        of.modules++;
      }
      const done = () => {
        const now = g.performance.now();
        if (--log.pending === 0) log.ms += now - since;
        of.ms += Math.round(now - at);
        log.slowest.push({ label: descriptor?.label ?? "", ms: Math.round(now - at) });
        log.slowest.sort((a, b) => b.ms - a.ms);
        log.slowest.length = Math.min(log.slowest.length, KEPT);
      };
      const made = make.call(this, descriptor);
      made.then(done, done);
      return made;
    };
  }
  for (const name of ["createRenderPipeline", "createComputePipeline"]) {
    const make = proto[name];
    if (typeof make !== "function") continue;
    proto[name] = function (descriptor) {
      log.asked++;
      log.idleFrames = 0;
      return make.call(this, descriptor);
    };
  }
  const tick = () => {
    log.idleFrames = log.pending > 0 ? 0 : log.idleFrames + 1;
    g.requestAnimationFrame(tick);
  };
  g.requestAnimationFrame(tick);
}

/** Whether the page has had no pipeline to make for `frames` animation frames ({@link installPipelineLog}). */
export function pipelinesQuiet(frames) {
  const log = globalThis.__mycoHarnessPipelines;
  return !log || (log.pending === 0 && log.idleFrames >= frames);
}

/**
 * Puts every camera at station `s` (`{ name, yaw, pitch }`, stations.mjs): the pose the scene gave it (kept the first
 * time this is called in the page), turned by `yaw` degrees about the vertical and `pitch` about its own x axis, through
 * the public Transform API. Returns what the page holds, for the report and the check that both renderers held the same
 * scene: the clock (`Time.time`, `timeScale`, `frameCount`), the canvas's drawing-buffer size, each camera (in the
 * World's order) with its viewport fields, depth and pose, and the world position and rotation of every mesh renderer's
 * node, rounded, as `scene` (equal between loads when nothing moved).
 */
export function holdStation(engine, s) {
  const g = globalThis;
  const poses = (g.__mycoHarnessPoses ??= new Map());
  const notes = [];
  const cameras = engine.GameObject.findObjectsOfType(engine.Camera);
  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  const out = [];
  cameras.forEach((camera, i) => {
    const t = camera.gameObject.transform;
    if (!poses.has(camera)) poses.set(camera, { p: [t.position.x, t.position.y, t.position.z], q: [t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w] });
    const pose = poses.get(camera);
    // A kind's own station (stations.mjs `ownStation`) moves the authored camera first, in world axes.
    t.position = s.move ? pose.p.map((v, k) => v + s.move[k]) : pose.p;
    const q = t.rotation;
    if (typeof engine.Quaternion === "function") t.rotation = new engine.Quaternion(...pose.q);
    else {
      q.x = pose.q[0], q.y = pose.q[1], q.z = pose.q[2], q.w = pose.q[3];
      t.rotation = q;
    }
    if (s.yaw) t.rotateY((s.yaw * Math.PI) / 180, "parent");
    if (s.pitch) t.rotateX((s.pitch * Math.PI) / 180, "self");
    const vp = camera.viewportPosition ?? { x: 0, y: 0 }, vs = camera.viewportSize ?? { x: 1, y: 1 };
    out.push({
      index: i,
      depth: camera.depth ?? 0,
      target: camera.targetTexture || null,
      viewportPosition: [vp.x, vp.y],
      viewportSize: [vs.x, vs.y],
      position: [t.position.x, t.position.y, t.position.z].map(r6),
      rotation: [t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w].map(r6),
    });
  });
  if (!cameras.length) notes.push("the World has no camera");
  const scene = [];
  const MeshRenderer = engine.MeshRenderer ?? (typeof engine.getComponentClass === "function" ? engine.getComponentClass("engine.MeshRenderer") : null);
  if (MeshRenderer) {
    for (const r of engine.GameObject.findObjectsOfType(MeshRenderer)) {
      const t = r.gameObject.transform;
      const p = t.worldPosition, q = t.worldRotation;
      scene.push(`${r.gameObject.name ?? "?"}:${[p.x, p.y, p.z, q.x, q.y, q.z, q.w].map((v) => r6(v)).join(",")}`);
    }
    scene.sort();
  } else notes.push("the MeshRenderer component's class is not published: the scene's state is not recorded");
  const canvas = g.document?.querySelector?.("canvas");
  const T = engine.Time;
  return {
    station: s.name,
    time: T.time,
    timeScale: T.timeScale,
    frameCount: T.frameCount,
    canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
    cameras: out,
    scene,
    switches: Object.fromEntries(Object.entries(engine.Graphics.renderCore ?? {}).filter(([, v]) => typeof v === "boolean")),
    quality: engine.Graphics.quality,
    notes,
  };
}
