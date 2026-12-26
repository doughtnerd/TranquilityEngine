// A stand-in page for the kinds' tests (no browser): a `myco` engine of public fields (Time, Graphics, WorldPartition,
// GameObject.findObjectsOfType, getComponentClass), animation frames run one engine frame at a time, and `evaluate`
// running source text in a vm context whose globalThis is that page, as Playwright's page.evaluate runs it.
import vm from "node:vm";

/**
 * A page: `engine` (the `__myco`), `frame()` (one engine frame: `onFrame` runs, the frame count steps, then the animation
 * frame callbacks asked for before it), `evaluate(source)` and `run(promise, max)` (frames until the promise settles).
 * `groups` are LOD groups `{ name, level, fade, fadeDuration, forceLevel }`, `crowds` crowd stats, `partition` the
 * partition's stats (null: no partition), `stats` the frame stats.
 */
export function fakePage({ groups = [], crowds = [], partition = null, stats = {}, realtimeStep = 1 / 60, onFrame = null } = {}) {
  class LODGroup {
    constructor(g) {
      Object.assign(this, { fade: "crossfade", fadeDuration: 0.3, forceLevel: -1, writes: [] }, g);
      this.gameObject = { name: g.name };
      this.visibility = g.visibility ?? "drawn";
    }
    get currentLevel() {
      return this.forceLevel >= 0 ? this.forceLevel : this.level;
    }
  }
  class Crowd {
    constructor(c) {
      Object.assign(this, c);
    }
  }
  const lods = groups.map((g) => new LODGroup(g));
  const crowdList = crowds.map((c) => new Crowd(c));
  const engine = {
    Time: { frameCount: 0, realtimeSinceStartup: 0, time: 0 },
    Graphics: { quality: "Harness", frameStats: { drawCalls: 10, triangles: 1000, clusters: 0, clusterTriangles: 0, clusterInstances: 0, backend: "webgpu", ...stats } },
    WorldPartition: partition ? { enabled: true, stats: partition } : { enabled: false, stats: {} },
    LODGroup,
    GameObject: { findObjectsOfType: (C) => (C === LODGroup ? lods : C === Crowd ? crowdList : []) },
    getComponentClass: (name) => (name === "engine.Crowd" && crowds.length ? Crowd : name === "engine.LODGroup" ? LODGroup : null),
  };
  let queue = [];
  const g = { __myco: engine, requestAnimationFrame: (f) => queue.push(f) };
  g.globalThis = g;
  const context = vm.createContext(g);
  const page = {
    engine,
    groups: lods,
    crowds: crowdList,
    frames: 0,
    frame() {
      page.frames++;
      onFrame?.(page);
      engine.Time.frameCount++;
      engine.Time.realtimeSinceStartup += realtimeStep;
      const due = queue;
      queue = [];
      for (const f of due) f();
    },
    // What comes back is serialized, as Playwright serializes it (and so in this realm).
    evaluate: (source) => {
      const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
      const r = vm.runInContext(source, context);
      return r && typeof r.then === "function" ? r.then(copy) : copy(r);
    },
    async run(promise, max = 10000) {
      let settled = false, value, error;
      Promise.resolve(promise).then((v) => ((settled = true), (value = v)), (e) => ((settled = true), (error = e)));
      for (let i = 0; i < max; i++) {
        await new Promise((r) => setImmediate(r));
        if (settled) break;
        page.frame();
      }
      await new Promise((r) => setImmediate(r));
      if (!settled) throw new Error(`the promise did not settle in ${max} frames`);
      if (error) throw error;
      return value;
    },
    global: g,
  };
  return page;
}
