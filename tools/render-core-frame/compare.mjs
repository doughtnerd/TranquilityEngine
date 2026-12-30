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
// WHICH OF THE CORE'S TARGETS A CAMERA DREW (task V1b; `coreViews`). Babylon gives every camera targets of its own, the
// camera's texture's size (`cameraView.ts` `viewSize`). The core shares the surface's targets among the canvas's cameras
// but gives a camera whose rectangle shares a pixel with an earlier camera's a set of its own (`scene.rs` `own_sets`),
// its rectangle's size (edges rounded, `render-plan/src/rect.rs`: a pixel from Babylon's texture for some fractional
// rectangles, FX6). So, for each camera:
// - **shares the surface's targets**: its part is cut out of the core's target at its rectangle (stations.mjs
//   `cameraRect`) and compared with Babylon's whole;
// - **own targets (set k)**: the core's `own<k>.<target>` is compared whole with Babylon's whole. Where
//   their sizes differ (that pixel of rounding), the row says `sizes differ` and gives both sizes: it is never cropped
//   to fit.
// The canvas is compared whole on both sides. Babylon draws its finish straight into the canvas when nothing follows it
// (`postChain.ts`: `finishToLdr` only with FXAA or SMAA), so the core's `finish` is compared with Babylon's `finish` where
// Babylon made one and else with its canvas at the camera's rectangle (the core's, the same pixels of both canvases, of
// which Babylon's floored rectangle can leave a line at an edge to what is behind); the row says which. Against Babylon's
// canvas, a camera with its own set stands on the core's canvas at the same rectangle too (where present drew its
// finish); so does a camera a later camera draws over (Babylon's canvas holds the later camera there, the core's shared
// finish does not).
// Any size check that fails turns a row's change pairs into the `sizes differ` status, a shared camera's crop included.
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
import { cameraOrder, cameraRect, ownSets, rectsOverlap } from "./stations.mjs";

/** The geometry targets f1 makes (`graph/names.rs`), compared in the `geometry` set. */
export const GEOMETRY_TARGETS = Object.freeze(["depth", "gbuffer.view_depth", "gbuffer.normal", "gbuffer.velocity", "gbuffer.reflectivity", "gbuffer.albedo"]);
/**
 * The core's targets with its decals in them, by the geometry target each stands for (`passes/kinds/decals/`'s
 * `decalsPatch`): made in a frame that shows a decal and has a pass that reads them, and compared in the target's place
 * there, since Babylon patches its own geometry targets.
 */
export const DECAL_TARGETS = Object.freeze({ "gbuffer.normal": "decals.normal", "gbuffer.reflectivity": "decals.reflectivity", "gbuffer.albedo": "decals.albedo" });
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
  // The same on the harness's plain tier (`HARNESS_PLAIN_TIER`: one cascade, so a casting sun is not cascaded and has a
  // plain map of its own): the sun's plain map beside the local lights' maps.
  plain: Object.freeze({ post: "flat", targets: COLOUR_TARGETS, shadows: true, plain: true }),
});

/** Whether a capture of `set` keeps the target `name`: one it compares, or the core's stand-in for one with its decals. */
export function keepsTarget(set, name) {
  const { targets } = SETS[set];
  return targets.includes(name) || targets.some((target) => DECAL_TARGETS[target] === name);
}

/** The sets a run captures when `--sets` names none. */
export const DEFAULT_SETS = Object.freeze(["geometry", "colour"]);

/**
 * The key a capture files a target under: Babylon's `cam<i>.<target>` (its canvas `cam0.canvas`); the core's
 * `surface.<target>` for its shared set (`set` 0, and always its canvas) and `own<k>.<target>` for own set k.
 */
export function targetKey(arm, camera, target, set = 0) {
  if (arm === "core") return set && target !== "canvas" ? `own${set}.${target}` : `surface.${target}`;
  return target === "canvas" ? "cam0.canvas" : `cam${camera}.${target}`;
}

/** The own set a core target key is (`own<k>.<name>` → k), 0 for the shared set's, null for none. */
export function ownSetOf(key) {
  if (String(key).startsWith("surface.")) return 0;
  const m = /^own([1-9]\d*)\./.exec(String(key));
  return m ? Number(m[1]) : null;
}

const sameRect = (rect, viewport) => !!rect && rect.x === viewport[0] && rect.y === viewport[1] && rect.width === viewport[2] && rect.height === viewport[3];
const size = (s) => (s ? `${s.width}x${s.height}` : "?");

/**
 * Which of the core's targets each camera of a core capture drew into (`capture`: `{ held, targets, views }`, `views`
 * core/page.mjs's draws into the canvas), as `{ cameras, notes }`: one entry a camera in the renderers' order (`camera`,
 * its place, Babylon's `cam<i>`), `{ camera, index, rect, set, size, expectedSize, how, notes }` with `set` 0 (the
 * surface's shared targets), k (own set k) or null (not paired: the comparison compares nothing of the core's for it).
 *
 * THE PAIRING is what present drew: each draw into the canvas binds the finish its view reads and sets a viewport of the
 * view's rectangle in whole pixels (`passes/present.rs`), so a camera is the set whose finish was drawn at exactly its
 * rectangle (`cameraRect`, the same rounding as the core's `view_pixels`). Cameras with the same rectangle take the draws
 * at it in order (present draws in the cameras' order). It is checked against the core's rule applied to the held
 * rectangles (stations.mjs `ownSets`) and each own set's texture against the camera's rectangle's size;
 * a disagreement is a note on every row of the camera, never silent. Pairing by the order of own sets alone (the k-th
 * camera over an earlier one is set k) would take a different camera order, or a camera the rule skips, for a pairing
 * without a sign; matching the viewport to the rectangle cannot pair a camera with a set drawn elsewhere. Where the capture
 * recorded no draw at a camera's rectangle (an older capture, or present skipped a draw), the rule pairs it and says so.
 * Two cameras paired with one own set are both left unpaired.
 */
export function coreViews(capture) {
  const held = capture.held;
  const rects = cameraRects(held);
  if (!rects.length) return { cameras: [{ camera: 0, index: 0, rect: null, set: 0, size: null, expectedSize: null, how: "no camera was held: the surface's targets whole", notes: [] }], notes: [] };
  const W = held.canvas.width, H = held.canvas.height;
  const predicted = ownSets(rects.map((r) => r.rect));
  const finishes = (d) => (d.reads ?? []).filter((k) => k.endsWith(".finish") && ownSetOf(k) !== null);
  // The last render pass into the canvas that drew a finish: the frame the captured targets were left by (a capture
  // can hold more than one frame).
  const all = Array.isArray(capture.views) ? capture.views : null;
  const last = all ? Math.max(-1, ...all.filter((d) => finishes(d).length).map((d) => d.canvasPass ?? 0)) : -1;
  const draws = all ? all.filter((d) => (d.canvasPass ?? 0) === last) : null;
  const used = new Set();
  const notes = [];
  const cameras = rects.map((r, camera) => {
    const entry = { camera, index: r.index, rect: r.rect, set: null, size: null, expectedSize: r.rect ? { width: r.rect.width, height: r.rect.height } : null, how: "", notes: [] };
    const at = draws ? draws.findIndex((d, i) => !used.has(i) && sameRect(r.rect, d.viewport ?? [0, 0, W, H]) && finishes(d).length) : -1;
    if (at >= 0) {
      used.add(at);
      const read = finishes(draws[at]);
      if (read.length > 1) {
        entry.notes.push(`present drew at this camera's rectangle with ${read.join(" and ")} bound: not paired`);
        return entry;
      }
      entry.set = ownSetOf(read[0]);
      entry.how = `present drew ${read[0]} at its rectangle`;
      if (entry.set !== predicted[camera]) entry.notes.push(`the core's rule over the held rectangles gives ${predicted[camera] ? `own set ${predicted[camera]}` : "the shared targets"}, but present drew ${read[0]} at this camera's rectangle: paired by what present drew`);
    } else {
      entry.set = predicted[camera];
      entry.how = "the core's rule over the held rectangles";
      // The first camera always shares (the rule's first clause): nothing to pair.
      if (camera > 0) entry.notes.push(draws ? "present drew no finish at this camera's rectangle: paired by the core's rule over the held rectangles alone" : "the capture recorded no draw into the canvas: paired by the core's rule over the held rectangles alone");
    }
    return entry;
  });
  // One own set, one camera.
  for (const e of cameras) {
    if (!e.set) continue;
    const same = cameras.filter((o) => o.set === e.set);
    if (same.length > 1) {
      e.notes.push(`own set ${e.set} is paired with cameras ${same.map((o) => o.camera).join(" and ")}: not paired`);
      e.unpair = true;
    }
  }
  for (const e of cameras) {
    if (e.unpair) e.set = null;
    delete e.unpair;
    if (e.set) {
      const t = capture.targets.find((x) => ownSetOf(x.key) === e.set && x.target === "finish") ?? capture.targets.find((x) => ownSetOf(x.key) === e.set);
      e.size = t ? { width: t.width, height: t.height } : null;
      if (e.size && e.expectedSize && (e.size.width !== e.expectedSize.width || e.size.height !== e.expectedSize.height)) e.notes.push(`own set ${e.set}'s targets are ${size(e.size)}, the camera's rectangle ${size(e.expectedSize)} (rect.rs view_pixels)`);
    } else if (e.set === 0) e.size = e.rect ? { width: e.rect.width, height: e.rect.height } : null;
  }
  const paired = new Set(cameras.map((e) => e.set).filter(Boolean));
  const seen = [...new Set(capture.targets.map((t) => ownSetOf(t.key)).filter((k) => k > 0))].sort((a, b) => a - b);
  for (const k of seen) if (!paired.has(k)) notes.push(`own set ${k}'s targets were captured, but no camera is paired with it: they are not compared`);
  return { cameras, notes };
}

/** A camera's targets in words, for the report: "own targets (set k)", "shares the surface's targets" or "not paired". */
export const coreSetWords = (set) => (set === null || set === undefined ? "not paired with the core's targets" : set ? `own targets (set ${set})` : "shares the surface's targets");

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
 * The comparisons to make for a run's captures (`{ arm, load, station, set, capture, held, targets, views }`, `targets`
 * holding `{ key, target, camera, file, width, height, gpuFormat }`, `views` the core's draws into the canvas), as rows:
 * one a station, set, camera and target, each with its `jobs` (`{ kind: "change" | "floor" | "coreFloor", sameLoad, a, b
 * }`, `a` and `b` being `{ capture, key, file, crop, flip, size }` with `capture` the capture's place in the list, `crop`
 * a rectangle or null, `flip` whether the image is turned the right way up before it is cut and compared:
 * `storedUpsideDown`, and `size` what is compared, `{ width, height }`), what is missing, the camera's targets on the
 * core (`coreSet`: 0, k or null, `coreViews`), the notes of its pairing, and `sizes` (a line, when a change pair's two
 * sides differ in size: no change pair is made then).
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
    const views = new Map(core.map((c) => [c.i, coreViews(c)]));
    cameras.forEach((cam, camera) => {
      // Whether a later camera draws over part of this one's rectangle on the canvas.
      const overdrawn = !!cam.rect && cameras.slice(camera + 1).some((later) => later.rect && rectsOverlap(later.rect, cam.rect));
      const first = core.length ? views.get(core[0].i).cameras[camera] ?? null : null;
      const pairingNotes = [...new Set(core.flatMap((c) => views.get(c.i).cameras[camera]?.notes ?? []))];
      // A capture whose pairing differs from the first core capture's is said (the same scene was held).
      if (core.some((c) => (views.get(c.i).cameras[camera]?.set ?? null) !== (first?.set ?? null))) pairingNotes.push("the core's captures pair this camera with different sets");
      for (const target of targets) {
        const row = { station, set, camera, target, babylonTarget: target, coreSet: core.length ? (first?.set ?? null) : undefined, coreHow: first?.how ?? null, pairingNotes, jobs: [], missing: [], sizes: null, coreNotes: [] };
        const find = (c, key) => c.targets.find((t) => t.key === key) ?? null;
        // Babylon's finish is its canvas at the camera's rectangle when it drew no finish texture.
        if (target === "finish" && babylon.length && !babylon.some((c) => find(c, targetKey("babylon", camera, "finish"))) && babylon.some((c) => find(c, "cam0.canvas"))) row.babylonTarget = "canvas";
        const whole = (t) => (Number.isInteger(t.width) && Number.isInteger(t.height) ? { width: t.width, height: t.height } : null);
        const coreRef = (c) => {
          const pairing = views.get(c.i).cameras[camera];
          if (!pairing || pairing.set === null) return null;
          const rect = cameraRects(c.held)[camera]?.rect ?? null;
          let key = targetKey("core", camera, target, pairing.set), crop = null;
          if (target === "canvas") crop = null;
          else if (row.babylonTarget === "canvas" && (pairing.set || overdrawn)) {
            // Babylon's canvas at the rectangle stands for its finish, with the later cameras drawn over it: the core's
            // canvas at the same rectangle stands for its finish (an own set's is the texture's size; a shared finish under
            // a later camera with its own set lacks that camera).
            key = targetKey("core", camera, "canvas");
            crop = rect;
          } else if (pairing.set === 0) crop = rect;
          const patched = DECAL_TARGETS[target] && find(c, targetKey("core", camera, DECAL_TARGETS[target], pairing.set));
          if (patched) row.coreNotes.push(`the core's ${patched.key}, its decals in it, stands for its ${target}`);
          const t = patched || find(c, key);
          if (!t) {
            if (pairing.set) row.coreNotes.push(`own set ${pairing.set} has no ${target} (the core drew none, or into the shared one)`);
            return null;
          }
          return { capture: c.i, key: t.key, file: t.file, crop, flip: storedUpsideDown("core", t.target ?? target), size: crop ? { width: crop.width, height: crop.height } : whole(t) };
        };
        const babylonRef = (c) => {
          const t = find(c, targetKey("babylon", camera, row.babylonTarget));
          if (!t) return null;
          const rect = row.babylonTarget === "canvas" && target !== "canvas" ? cameraRects(c.held)[camera]?.rect ?? null : null;
          return { capture: c.i, key: t.key, file: t.file, crop: rect, flip: storedUpsideDown("babylon", row.babylonTarget), size: rect ? { width: rect.width, height: rect.height } : whole(t) };
        };
        const b = babylon.map((c) => ({ c, ref: babylonRef(c) }));
        const k = core.map((c) => ({ c, ref: coreRef(c) }));
        if (row.babylonTarget === "canvas" && target === "finish" && k.some((x) => x.ref?.key === "surface.canvas")) row.coreNotes.push(row.coreSet ? `the core's canvas at the camera's rectangle stands for own set ${row.coreSet}'s finish (the texture's size; Babylon's finish is its canvas there)` : "the core's canvas at the camera's rectangle stands for its finish (a later camera is drawn over it there, as on Babylon's canvas)");
        row.coreNotes = [...new Set(row.coreNotes)];
        if (!b.some((x) => x.ref)) row.missing.push("babylon");
        if (!k.some((x) => x.ref)) row.missing.push("core");
        const firsts = (list) => [...by(list.filter((x) => x.ref), (x) => x.c.load).values()].map((l) => l.sort((p, q) => order(p.c, q.c))[0]);
        const bFirst = firsts(b), kFirst = firsts(k);
        kFirst.forEach((x, n) => {
          const y = bFirst[n] ?? bFirst[0];
          if (!y) return;
          const [p, q] = [y.ref.size, x.ref.size];
          if (p && q && (p.width !== q.width || p.height !== q.height)) {
            const what = (ref, side) => `${side}'s ${ref.key}${ref.crop ? ` at the camera's rectangle` : ""} is ${size(ref.size)}`;
            row.sizes ??= `${what(y.ref, "Babylon")}, ${what(x.ref, "the core")}: not cropped to fit`;
            return;
          }
          row.jobs.push({ kind: "change", sameLoad: false, a: y.ref, b: x.ref });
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
  notes.push(...(row.coreNotes ?? []), ...(row.pairingNotes ?? []));
  if (row.sizes) notes.push(`sizes differ: ${row.sizes}`);
  if (changes.length && changes.every((c) => c.flippedMeanAbs !== undefined && c.flippedMeanAbs < 0.5 * c.samples.meanAbs)) notes.push("the images look upside down to each other even after the orientation rule (the mean difference halves or better with one flipped)");
  let status;
  if (row.missing.includes("core") && row.missing.includes("babylon")) status = "missing on both sides";
  else if (row.missing.includes("core")) status = "missing on the core's side";
  else if (row.missing.includes("babylon")) status = "missing on Babylon's side";
  else if (!change && row.sizes) status = "sizes differ";
  else if (!change) status = "not comparable";
  else if (change.share === 0 && (change.depthSteps === null || change.depthSteps <= 1)) status = "equal within §10.2 (i)";
  else {
    const fl = [floor.within, floor.across].filter(Boolean);
    const top = (f) => (fl.length ? Math.max(...fl.map(f)) : null);
    const ok = fl.length && change.meanAbs <= top((f) => f.meanAbs) && change.share <= top((f) => f.share);
    status = ok ? "within the noise floor" : "above the noise floor";
  }
  return { station: row.station, set: row.set, camera: row.camera, target: row.target, babylonTarget: row.babylonTarget, coreSet: row.coreSet, coreHow: row.coreHow ?? undefined, status, change, floor, coreFloor, notes };
}

/**
 * What differs between the scenes the captures held (`held` of each capture: holdStation's answer), as lines: the clock
 * (`Time.time`, which the paused start keeps at 0), the camera poses at a station, and the mesh renderers' world poses.
 * Empty when every capture of a station in a set held the same scene, which is what makes the floor near zero possible.
 */
export function heldDifferences(captures) {
  const lines = [];
  // Like with like: a station's captures in one set (a set may change what the scene holds, and the shadows set's cache
  // sequence moves the movers between its own steps, each its own station).
  for (const [, group] of by(captures, (c) => `${c.station}\n${c.set}`)) {
    const station = group[0].station;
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
