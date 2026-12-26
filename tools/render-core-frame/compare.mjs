// The reference harness (task F6; core-frame.md §4.1): what is compared with what, and the verdict of each target. Pure:
// capture records in, the pairs to compare out; the pairs' numbers in, the rows of the report out. run.mjs loads the
// images (the target files babylon/lib.mjs encodes) and runs the pairs; it never decides anything this file decides.
//
// THE PAIRS, for each station, set, camera and target:
// - **change**: the core frame against Babylon's frame. Core load k's first capture against Babylon load k's (paired in
//   load order; Babylon's first when it has fewer loads). The figure is the median over the pairs (picture.mjs's rule).
// - **floor**: Babylon against Babylon, the noise floor every figure is read beside. Babylon's first capture against each
//   of its others, split within a load and across loads; the floor is the largest over the pairs.
// - **core floor**: the core against itself the same way (a deterministic core reads 0).
// The core's targets are the surface's size, shared by the canvas's views; a camera's part is cut out at its rectangle
// (stations.mjs `cameraRect`). Babylon's are the camera's own size. The canvas is compared whole on both sides. Babylon
// draws its finish straight into the canvas when nothing follows it (`postChain.ts`: `finishToLdr` only with FXAA or
// SMAA), so the core's `finish` is compared with Babylon's `finish` where Babylon made one and else with its canvas at
// the camera's rectangle; the row says which.
//
// ORIENTATION: both sides are compared as the canvas shows them, row 0 the top of the picture (`storedUpsideDown`).
// - Babylon on WebGPU draws every render target upside down and the canvas upright: its draw binds the internals UBO
//   with `yFactor_ = -1` whenever a render target is bound (`@babylonjs/core/Engines/webgpuEngine.pure.js` 2879-2883,
//   `gl_Position.y *= yFactor_`, webgpuShaderProcessorsWGSL.pure.js 418) and turns the front face round to match (2847-
//   2852), so an RTT sampled later reads as in WebGL's bottom-up texture space. Its read-back target files therefore
//   hold the picture's bottom row first; its canvas, top row first. The first run's data say the same: Babylon's
//   `scene_colour` against its own canvas correlates 0.12 straight and 0.89 flipped, its geometry targets against its
//   canvas screenshot likewise (depth 0.09 straight, 0.73 flipped).
// - The core draws every target upright: its geometry pass projects straight into its targets (WebGPU's NDC, y up, row 0
//   at the top), and its tone map and present read a texel at the pixel's own position (`shaders/tonemap.wgsl`
//   `fs_tonemap`, `shaders/present.wgsl` `finish_at`), so `finish` row 0 is the canvas's top row. Its geometry targets
//   against Babylon's canvas screenshot correlate straight (depth 0.69 straight, 0.09 flipped).
// So every Babylon target but its canvas is flipped before it is compared (and before a camera's part is cut out, a
// rectangle being in the canvas's rows); the core's are taken as they are. `flippedMeanAbs` stays as the check that the
// rule holds: a change pair that still reads better flipped is noted.
import { compareCapture } from "./babylon/lib.mjs";
import { median, round } from "../render-core-proof/stats.mjs";
import { cameraOrder, cameraRect } from "./stations.mjs";

/** The geometry targets f1 makes (`graph/names.rs`), compared in the `geometry` set. */
export const GEOMETRY_TARGETS = Object.freeze(["depth", "gbuffer.view_depth", "gbuffer.normal", "gbuffer.velocity", "gbuffer.reflectivity", "gbuffer.albedo"]);
/** The colour targets, compared in the `colour` set. */
export const COLOUR_TARGETS = Object.freeze(["scene_colour", "finish", "canvas"]);

/**
 * The sets each station is captured in, with the post preset Babylon's cameras get (babylon/page.mjs `configureEngine`):
 * `geometry` asks for AO, SSR and SSGI, which is what makes Babylon's geometry pass write normals, reflectivity and
 * albedo (their effects change the colour, so its colour targets are not compared); `colour` keeps the tone mapping
 * alone (the core frame's CM1 picture), and its geometry targets are not compared.
 */
export const SETS = Object.freeze({
  geometry: Object.freeze({ post: "targets", targets: GEOMETRY_TARGETS }),
  colour: Object.freeze({ post: "flat", targets: COLOUR_TARGETS }),
  // Task H1: the shadow maps, layer by layer (shadows/lib.mjs plans and judges them), on the harness's shadow tier
  // (project.mjs `HARNESS_SHADOW_TIER`), each capture one armed engine frame; the colour targets beside them are the
  // lit picture with the sun's shadows (the core receives no spot or point light before CM4: ruling R78).
  shadows: Object.freeze({ post: "flat", targets: COLOUR_TARGETS, shadows: true }),
});

/** The sets a run captures when `--sets` names none. */
export const DEFAULT_SETS = Object.freeze(["geometry", "colour"]);

/** The key a capture files a target under: Babylon's `cam<i>.<target>` (its canvas `cam0.canvas`), the core's `surface.<target>`. */
export function targetKey(arm, camera, target) {
  if (arm === "core") return `surface.${target}`;
  return target === "canvas" ? "cam0.canvas" : `cam${camera}.${target}`;
}

/**
 * Whether an arm's target file holds the picture's bottom row first (see ORIENTATION above): Babylon's render targets
 * do, its canvas does not; none of the core's do.
 */
export function storedUpsideDown(arm, target) {
  return arm === "babylon" && target !== "canvas";
}

/** The camera rectangles of a capture, in the renderers' camera order: `[{ index, rect }]` (stations.mjs). */
export function cameraRects(held) {
  if (!held?.canvas || !held.cameras?.length) return [];
  return cameraOrder(held.cameras).map((i) => ({ index: i, rect: cameraRect(held.cameras[i].viewportPosition, held.cameras[i].viewportSize, held.canvas.width, held.canvas.height) }));
}

const by = (list, f) => {
  const m = new Map();
  for (const x of list) {
    const k = f(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
};
const order = (a, b) => a.load - b.load || a.capture - b.capture;

/**
 * The comparisons to make for a run's captures (`{ arm, load, station, set, capture, held, targets }`, `targets`
 * holding `{ key, target, camera, file, width, height, gpuFormat }`), as rows: one a station, set, camera and target, each
 * with its `jobs` (`{ kind: "change" | "floor" | "coreFloor", sameLoad, a, b }`, `a` and `b` being `{ capture, key, file,
 * crop, flip }` with `capture` the capture's place in the list, `crop` a rectangle or null, and `flip` whether the image
 * is turned the right way up before it is cut and compared: `storedUpsideDown`) and what is missing.
 */
export function planComparisons(captures) {
  const indexed = captures.map((c, i) => ({ ...c, i }));
  const rows = [];
  for (const [stationSet, group] of by(indexed, (c) => `${c.station}\n${c.set}`)) {
    const [station, set] = stationSet.split("\n");
    const targets = SETS[set]?.targets ?? [];
    const babylon = group.filter((c) => c.arm === "babylon").sort(order);
    const core = group.filter((c) => c.arm === "core").sort(order);
    const rects = cameraRects((core[0] ?? babylon[0])?.held);
    const cameras = rects.length ? rects : [{ index: 0, rect: null }];
    cameras.forEach((cam, camera) => {
      for (const target of targets) {
        const row = { station, set, camera, target, babylonTarget: target, jobs: [], missing: [] };
        const find = (c, key) => c.targets.find((t) => t.key === key) ?? null;
        // Babylon's finish is its canvas at the camera's rectangle when it drew no finish texture.
        if (target === "finish" && babylon.length && !babylon.some((c) => find(c, targetKey("babylon", camera, "finish"))) && babylon.some((c) => find(c, "cam0.canvas"))) row.babylonTarget = "canvas";
        const coreRef = (c) => {
          const t = find(c, targetKey("core", camera, target));
          if (!t) return null;
          const rect = target === "canvas" ? null : cameraRects(c.held)[camera]?.rect ?? null;
          return { capture: c.i, key: t.key, file: t.file, crop: rect, flip: storedUpsideDown("core", target) };
        };
        const babylonRef = (c) => {
          const t = find(c, targetKey("babylon", camera, row.babylonTarget));
          if (!t) return null;
          const rect = row.babylonTarget === "canvas" && target !== "canvas" ? cameraRects(c.held)[camera]?.rect ?? null : null;
          return { capture: c.i, key: t.key, file: t.file, crop: rect, flip: storedUpsideDown("babylon", row.babylonTarget) };
        };
        const b = babylon.map((c) => ({ c, ref: babylonRef(c) }));
        const k = core.map((c) => ({ c, ref: coreRef(c) }));
        if (!b.some((x) => x.ref)) row.missing.push("babylon");
        if (!k.some((x) => x.ref)) row.missing.push("core");
        const firsts = (list) => [...by(list.filter((x) => x.ref), (x) => x.c.load).values()].map((l) => l.sort((p, q) => order(p.c, q.c))[0]);
        const bFirst = firsts(b), kFirst = firsts(k);
        kFirst.forEach((x, n) => {
          const y = bFirst[n] ?? bFirst[0];
          if (y) row.jobs.push({ kind: "change", sameLoad: false, a: y.ref, b: x.ref });
        });
        for (const [kind, list] of [["floor", b], ["coreFloor", k]]) {
          const present = list.filter((x) => x.ref).sort((p, q) => order(p.c, q.c));
          for (const x of present.slice(1)) row.jobs.push({ kind, sameLoad: x.c.load === present[0].c.load, a: present[0].ref, b: x.ref });
        }
        rows.push(row);
      }
    });
  }
  return rows;
}

/** `image` with its rows in the other order (a picture drawn upside down). */
export function flipRows(image) {
  const c = image.channels, row = image.width * c;
  const data = new image.data.constructor(image.data.length);
  for (let y = 0; y < image.height; y++) data.set(image.data.subarray(y * row, (y + 1) * row), (image.height - 1 - y) * row);
  return { ...image, data };
}

/**
 * One pair compared: babylon/lib.mjs `compareCapture` (the samples, the depth rule for depth, the picture rule for the
 * 8-bit colour targets), with `flippedMeanAbs` for a change pair (the mean difference with Babylon's image upside down:
 * well under the straight one says the two are drawn in opposite row orders). Throws when the images differ in shape.
 */
export function comparePair(job, target, gpuFormat, a, b) {
  const out = compareCapture(target, gpuFormat, a, b);
  if (job.kind === "change") {
    const f = compareCapture(target, gpuFormat, flipRows(a), b);
    out.flippedMeanAbs = f.samples.meanAbs;
  }
  return out;
}

const pick = (c) => ({ maxAbs: c.samples.maxAbs, meanAbs: c.samples.meanAbs, share: c.samples.share, over: c.samples.over, tolerance: c.samples.tolerance, depthSteps: c.depth ? c.depth.steps : null, depthDifferent: c.depth ? c.depth.different : null, pictureMae: c.picture ? c.picture.mae : null, pictureShare: c.picture ? c.picture.share : null });
/** The pairs' numbers folded by `f` (Math.max for a floor, the median for a change); a number some pair lacks is null. */
const fold = (comparisons, f) => {
  if (!comparisons.length) return null;
  const p = comparisons.map(pick);
  const of = (k) => (p.some((c) => c[k] === null) ? null : f(p.map((c) => c[k])));
  return { pairs: p.length, maxAbs: of("maxAbs"), meanAbs: of("meanAbs"), share: of("share"), tolerance: p[0].tolerance, depthSteps: of("depthSteps"), pictureMae: of("pictureMae"), pictureShare: of("pictureShare") };
};
const largest = (comparisons) => fold(comparisons, (v) => Math.max(...v));
const middle = (comparisons) => fold(comparisons, median);

/** Whether a floor is near zero: no texel over §10.2 (i)'s tolerance (and no depth texel over one step), in every pair. */
export const floorNearZero = (f) => !!f && f.share === 0 && (f.depthSteps === null || f.depthSteps <= 1);

/**
 * A row's verdict from its pairs' results (`results`: `{ job, comparison }` for the jobs that ran, `errors`: lines for
 * those that could not): `{ ...row, status, change, floor: { within, across }, coreFloor, notes }`. `prior` (`{ floor,
 * coreFloor }`, a row of an earlier report of the same captures) stands for a floor no pair measured here: comparing a
 * run's kept captures again, once the later captures' files are pruned, leaves no floor pair. `status` is
 * `missing on the core's side`, `missing on Babylon's side`, `missing on both sides`, `not comparable` (every change pair
 * failed: a size or format that differs), `equal within §10.2 (i)` (no texel over the tolerance in the median pair),
 * `within the noise floor` (the median change no higher than the largest floor in mean difference and in share) or
 * `above the noise floor`. Not a gate: CM1 records, and the exit check is judged at wave 4.
 */
export function rowVerdict(row, results, errors = [], prior = null) {
  const of = (kind, sameLoad) => results.filter((r) => r.job.kind === kind && (sameLoad === undefined || r.job.sameLoad === sameLoad)).map((r) => r.comparison);
  const changes = of("change");
  const notes = [...errors];
  let floor = { within: largest(of("floor", true)), across: largest(of("floor", false)) };
  let coreFloor = largest(of("coreFloor"));
  if (prior && !floor.within && !floor.across && (prior.floor?.within || prior.floor?.across)) {
    floor = { within: prior.floor.within ?? null, across: prior.floor.across ?? null };
    notes.push("the noise floor is the earlier report's (no floor pair was compared here)");
  }
  if (prior && !coreFloor && prior.coreFloor) coreFloor = prior.coreFloor;
  const change = middle(changes);
  if (row.babylonTarget !== row.target) notes.push(`Babylon drew no ${row.target} texture: its ${row.babylonTarget} at the camera's rectangle stands for it`);
  if (changes.length && changes.every((c) => c.flippedMeanAbs !== undefined && c.flippedMeanAbs < 0.5 * c.samples.meanAbs)) notes.push("the images look upside down to each other even after the orientation rule (the mean difference halves or better with one flipped)");
  let status;
  if (row.missing.includes("core") && row.missing.includes("babylon")) status = "missing on both sides";
  else if (row.missing.includes("core")) status = "missing on the core's side";
  else if (row.missing.includes("babylon")) status = "missing on Babylon's side";
  else if (!change) status = "not comparable";
  else if (change.share === 0 && (change.depthSteps === null || change.depthSteps <= 1)) status = "equal within §10.2 (i)";
  else {
    const fl = [floor.within, floor.across].filter(Boolean);
    const top = (f) => (fl.length ? Math.max(...fl.map(f)) : null);
    const ok = fl.length && change.meanAbs <= top((f) => f.meanAbs) && change.share <= top((f) => f.share);
    status = ok ? "within the noise floor" : "above the noise floor";
  }
  return { station: row.station, set: row.set, camera: row.camera, target: row.target, babylonTarget: row.babylonTarget, status, change, floor, coreFloor, notes };
}

/**
 * What differs between the scenes the captures held (`held` of each capture: holdStation's answer), as lines: the clock
 * (`Time.time`, which the paused start keeps at 0), the camera poses at a station, and the mesh renderers' world poses.
 * Empty when every capture of a station held the same scene, which is what makes the floor near zero possible.
 */
export function heldDifferences(captures) {
  const lines = [];
  for (const [station, group] of by(captures, (c) => c.station)) {
    const first = group[0];
    for (const c of group.slice(1)) {
      const where = `${c.arm} load ${c.load} ${c.set} capture ${c.capture} at ${station}`;
      if (c.held?.time !== first.held?.time) lines.push(`${where}: Time.time ${c.held?.time} (the first capture's ${first.held?.time})`);
      if (JSON.stringify(c.held?.cameras?.map((x) => [x.position, x.rotation])) !== JSON.stringify(first.held?.cameras?.map((x) => [x.position, x.rotation]))) lines.push(`${where}: a camera's pose differs from the first capture's`);
      const a = new Set(first.held?.scene ?? []), b = c.held?.scene ?? [];
      const moved = b.filter((s) => !a.has(s)).length + [...a].filter((s) => !b.includes(s)).length;
      if (moved) lines.push(`${where}: ${moved} mesh renderer pose(s) differ from the first capture's`);
    }
  }
  return lines;
}

/** A number for the report: 4 significant places, exponent form outside 0.01 to 10⁴. */
export const fmt = (v) => (v === null || v === undefined ? "-" : v === 0 ? "0" : Math.abs(v) >= 0.01 && Math.abs(v) < 1e4 ? String(round(v, 4)) : v.toExponential(2));
