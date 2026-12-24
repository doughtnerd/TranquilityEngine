// Renderer CPU per pass, from a CPU profile's call tree (the profiled run's part of seam S5).
//
// The frame graph runs its tasks in one loop: `FrameGraph.execute()` calls each task's `_execute()`, which calls each of its
// passes' `_execute()`, which calls the pass's function (a closure in the engine's `src/engine/render/babylon/*.ts`, or a
// Babylon module's own for a pass Babylon wrote). The profiler merges calls of one function from one place into one node,
// so every task shares one `_execute` node and tasks are told apart by what they call: the pass function's own source file
// and place. So a "task" here is the first frame under `execute` outside the frame graph's own files
// (`node_modules/@babylonjs/core/FrameGraph/`), labelled by its file and function (`shadowPasses.ts: (anonymous):118`), with
// its inclusive time (itself and all it calls). That is a task's CODE, not the name Babylon gives the task in `passMs`
// (the GPU's per-pass names): two tasks built from one function show as one entry, and one task whose passes live in
// several files as several. The sum over entries, plus the loop's own overhead, is the frame graph's `execute`.
//
// A profile must have its positions mapped back to sources (profile.mjs: a player built with MYCO_PLAYER_PROFILE=1 and its
// source maps); in a minified build the frame graph's loop is not found and the result says so.
import { cleanSource } from "../nightcity-bench/profile.mjs";

/** How the loop and its own frames are recognised, and how an entry is labelled (also written into the profile file). */
export const PASS_METHOD = "inclusive time of each first frame outside node_modules/@babylonjs/core/FrameGraph/ under FrameGraph.execute, labelled file: function:line; one profile of both arms' frames, one arm a run (arms=aa or cc)";

const IS_ROOT_FN = /^execute$/;
const IS_GRAPH_FILE = /(^|\/)FrameGraph\//;

/** Self time (ms) of every node of a `.cpuprofile`: a sample lasts until the next one, the last one the mean (profile.mjs's rule). */
export function selfTimes(profile) {
  const samples = profile.samples ?? [], deltas = profile.timeDeltas ?? [];
  const span = (profile.endTime - profile.startTime) / 1000;
  const mean = samples.length ? span / samples.length : 0;
  const self = new Map();
  for (let i = 0; i < samples.length; i++) {
    const d = i + 1 < deltas.length ? Math.max(0, deltas[i + 1]) / 1000 : mean;
    self.set(samples[i], (self.get(samples[i]) ?? 0) + d);
  }
  return self;
}

/** The label and file of an entry's call frame: `shadowPasses.ts: name:line`, and its clean source path. */
export function entryLabel(frame) {
  const file = cleanSource(frame.url || "");
  const base = file.split("/").pop() || "(native)";
  return { task: `${base}: ${frame.functionName || "(anonymous)"}:${(frame.lineNumber ?? 0) + 1}`, file: file || null };
}

/**
 * The profile's time per frame-graph entry. `frames`: the measured frames the profile covers. Returns
 * `{ perPass: [{ task, file, msPerFrame, share }] (largest first), frameGraphMsPerFrame, outsideMsPerFrame, overheadMsPerFrame,
 * roots }`; `roots` is how many `FrameGraph.execute` nodes were found (0: the loop was not found, every number null).
 */
export function attributePasses(profile, frames) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = selfTimes(profile);
  // Inclusive time of every node, children before parents.
  const incl = new Map();
  const order = [];
  const stack = [profile.nodes[0].id];
  while (stack.length) {
    const id = stack.pop();
    order.push(id);
    for (const c of byId.get(id).children ?? []) stack.push(c);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    let t = self.get(id) ?? 0;
    for (const c of byId.get(id).children ?? []) t += incl.get(c) ?? 0;
    incl.set(id, t);
  }
  let busy = 0;
  for (const [id, ms] of self) {
    const f = byId.get(id).callFrame;
    if (!(f.functionName === "(idle)" && !f.url)) busy += ms;
  }
  const isGraph = (f) => IS_GRAPH_FILE.test(cleanSource(f.url || "").replace(/\\/g, "/"));
  const roots = profile.nodes.filter((n) => IS_ROOT_FN.test(n.callFrame.functionName) && isGraph(n.callFrame) && /frameGraph\.[jt]s$/.test(cleanSource(n.callFrame.url || "")));
  if (!roots.length) return { perPass: [], frameGraphMsPerFrame: null, outsideMsPerFrame: null, overheadMsPerFrame: null, roots: 0 };
  const entries = new Map();
  let overhead = 0, graph = 0;
  const walk = (id) => {
    const node = byId.get(id);
    if (isGraph(node.callFrame)) {
      overhead += self.get(id) ?? 0;
      for (const c of node.children ?? []) walk(c);
      return;
    }
    const { task, file } = entryLabel(node.callFrame);
    const e = entries.get(task) ?? (entries.set(task, { task, file, ms: 0 }), entries.get(task));
    e.ms += incl.get(id) ?? 0;
  };
  for (const root of roots) {
    graph += incl.get(root.id) ?? 0;
    overhead += self.get(root.id) ?? 0;
    for (const c of root.children ?? []) walk(c);
  }
  const per = (ms) => (frames > 0 ? ms / frames : null);
  const perPass = [...entries.values()]
    .sort((a, b) => b.ms - a.ms)
    .map((e) => ({ task: e.task, file: e.file, msPerFrame: per(e.ms), share: graph > 0 ? e.ms / graph : 0 }));
  return { perPass, frameGraphMsPerFrame: per(graph), outsideMsPerFrame: per(Math.max(0, busy - graph)), overheadMsPerFrame: per(overhead), roots: roots.length };
}
