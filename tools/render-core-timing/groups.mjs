// What a pass label belongs to (task X2). Pure: a label in, a group out; groups.test.mjs drives it.
//
// The core labels a pass and its encoder `<pass>/<feature>/<what>` (render-core/src/gpu/label.rs), and a copy pass's
// encoder by the pass's name alone (`passes/mod.rs` `copy_pass`), so the part before the first `/` is the pass. Babylon
// labels a frame graph task's pass `[frame|count] - <task> - RenderPass` and the canvas's `[frame|count] - MainRenderPass`
// (webgpuEngine.pure.js); the engine names its tasks `geometry0`, `render0`, `finish0`... (render-core-frame/babylon/page.mjs)
// and its kernels' passes by a constant (`vsm raster`).

/** The core's passes by the group their encoding is reported under, in a frame's order. A name ending in `*` is a prefix. */
export const CORE_GROUPS = Object.freeze([
  ["skinning", ["skin", "skinFrame"]],
  ["instance cull", ["instanceCull", "instanceCullFrame"]],
  ["crowds", ["crowd*"]],
  ["clusters", ["clusters*", "lateFill"]],
  ["terrain", ["terrain*"]],
  ["shadow maps", ["shadows", "localShadows"]],
  ["geometry", ["gbuffer", "gbufferLate"]],
  ["depth pyramid", ["pyramid*"]],
  ["colour", ["colour"]],
  ["tone map", ["tonemap"]],
  ["present", ["present"]],
  ["texture mips", ["frame"]],
  ["readbacks and GPU timing", ["host", "device"]],
]);

/** The groups whose draws the two renderers both make, with the core's groups and Babylon's tasks in each. */
export const COMPARED = Object.freeze([
  { name: "shadow maps", core: ["shadow maps"], babylon: /^(shadow#|virtualShadows#|vsm raster|myco cascade restore|.*ShadowMap)/ },
  { name: "geometry", core: ["geometry"], babylon: /^(geometry#|geometryClear#|clusterLate#|depthWriteBack#)$/ },
  { name: "colour", core: ["colour"], babylon: /^(render#|renderTransparent#)$/ },
  { name: "finish and canvas", core: ["tone map", "present"], babylon: /^(finish#|canvas)$/ },
]);

/** Babylon's passes whose indirect draws take the GPU's arguments by design: the virtual shadow maps' and the clusters'. */
export const GPU_DRAWN = Object.freeze(["vsm raster", "clusterLate#"]);

/** The core group of a label, or null: a label this file does not know. */
export function coreGroup(label) {
  const pass = String(label).split("/")[0];
  for (const [name, passes] of CORE_GROUPS) if (passes.some((p) => (p.endsWith("*") ? pass.startsWith(p.slice(0, -1)) : pass === p))) return name;
  return null;
}

/**
 * A Babylon pass's task as this tool names it: the frame's counters and the camera's index taken out (`geometry#`), so a
 * name is the same in every frame; `canvas` for the main pass, `planar render#` for a planar reflection's own scene
 * render (task index 1000 and up, planarReflections.ts), `(unlabelled)` for a pass with no label.
 */
export function babylonTask(label) {
  const text = String(label ?? "");
  if (!text) return "(unlabelled)";
  const task = text.replace(/^\[\d+\|\d+\] - /, "").replace(/ - RenderPass$/, "");
  if (/^MainRenderPass$/.test(task)) return "canvas";
  const planar = /^(\D+)1\d{3}$/.exec(task);
  if (planar) return `planar ${planar[1]}#`;
  return task.replace(/\d+/g, "#");
}

/** The compared group a pass of `arm` is in: `{ group, name }`, `group` null when the other renderer has no such pass, `known` false for a core label with no group. */
export function drawGroup(arm, label) {
  if (arm === "core") {
    const name = coreGroup(label);
    return { group: COMPARED.find((c) => c.core.includes(name))?.name ?? null, name: name ?? `(no group) ${label || "unlabelled"}`, known: name !== null };
  }
  const task = babylonTask(label);
  return { group: COMPARED.find((c) => c.babylon.test(task))?.name ?? null, name: task, known: true };
}
