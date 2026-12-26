// The reference harness's shadow maps (task H1, ruling R83; core-frame.md §3 f2's exit, §4.1): the pure parts. Which
// light, cascade or face a captured layer belongs to, what the layer did in the frame (redrawn, restored from the
// cache, left), the cache sequence's steps, and the comparison of the `shadows` set: the pairs, each pair's numbers
// under the depth-step rule, and each row's verdict. shadows/page.mjs is the code the page runs; run.mjs does the
// browser and the files; results.mjs runs the pairs this plans.
//
// THE MAPS (`render-core/src/graph/names.rs`, with Babylon's counterpart of each, read by label: shadows/page.mjs):
// - `shadow.cascades`, depth32float: one layer a cascade of a cascaded sun, light-major (`cascade_layer`: layer `light *
//   cascades + cascade`). Babylon: one depth array a sun, a layer a cascade.
// - `shadow.spot`, depth32float: one layer a shadowed spot light. Babylon: one 2D depth map a light.
// - `shadow.point`, rgba16float: six layers a shadowed point light, faces in WebGPU's order (+X, -X, +Y, -Y, +Z, -Z).
//   Babylon: one cube colour target a light, the same order (a cube's layers), half float.
// The core numbers its lights; Babylon names them (`light:<node name>`). A core layer's light is the `n`th light of its
// kind that casts (in the World's order, `GameObject.findObjectsOfType(Light)`), cascaded suns the first
// `Graphics.tier.cascadedLights` of the directional ones (`resolveLayers`): an assumption the report repeats.
//
// THE RULE: a depth map's layers compare by `depthCompare.mjs` within one depth step of depth32float (2^-24), the exit
// check's rule; a point face compares its red channel alone, the distance metric both renderers keep there (Babylon's
// shadow depth shader writes `vec4(depthSM, 1, 1, 1)` and clears to 1: `ShadersWGSL/ShadersInclude/shadowMapFragment.js`,
// `shadowGenerator.js` 792 to 803; what the core keeps in green, blue and alpha is not defined), within one step of
// half float between 0.5 and 1 (2^-11). Babylon's layers are its render targets, which it draws upside down on WebGPU
// (compare.mjs ORIENTATION), so they are turned before they are compared, as its other targets are; a pair that reads
// better unturned, or with one side's depth inverted (1 - d: a reversed depth), is noted.
import { compareTargets, FLOAT_TOLERANCE } from "../babylon/lib.mjs";
import { depthCompare, depthStep } from "../../render-core-proof/depthCompare.mjs";
import { flipRows, rowVerdict } from "../compare.mjs";

/** The core's shadow maps the harness compares, in the order the report lists them. */
export const SHADOW_MAPS = Object.freeze(["shadow.cascades", "shadow.spot", "shadow.point"]);
/** A point light's faces, in WebGPU's (and a cube's) layer order. */
export const FACES = Object.freeze(["+x", "-x", "+y", "-y", "+z", "-z"]);
/** One step of depth32float, the depth maps' rule. */
export const DEPTH_STEP = depthStep("depth32float");
/** One step of half float between 0.5 and 1 (the widest spacing of a distance in 0 to 1), the point faces' rule. */
export const POINT_STEP = 2 ** -11;

/**
 * What the comparison assumes of the core's maps, written while their passes were being built (C17, C7a), repeated in
 * every report of the set so a row that fails for one of them is read as such.
 */
export const SHADOW_ASSUMPTIONS = Object.freeze([
  "the core's maps are the frame graph's targets labelled <pass>/target/shadow.cascades, shadow.spot and shadow.point (graph/names.rs), one texture each, layered as names.rs says (cascades light-major, six point faces a light in WebGPU's order)",
  "the core numbers its shadowed lights of a kind in the World's order (GameObject.findObjectsOfType(Light)), its cascaded suns the first Graphics.tier.cascadedLights directional lights that cast",
  "the core stores a map's rows as its other targets, row 0 at the top of the light's view (Babylon's layers, drawn upside down on WebGPU, are turned to match)",
  "the core writes the depth convention Babylon's maps hold (depth32float, the same near and far; not reversed unless Babylon's is) and a point face's normalised distance in red as Babylon's depth shader does",
  "the core restores a kept layer by a copy into it from shadow.cascades.saved or shadow.point.saved (ruling R80), or by a pass that samples one, and clears a layer it draws again",
  "the core draws a local light's map whether or not its light reaches the camera's view, as Babylon's path does",
]);

/** A layer's row name: `shadow.cascades/<light>/cascade<k>`, `shadow.spot/<light>`, `shadow.point/<light>/<face>`. */
export function shadowTarget(map, light, { cascade = 0, face = 0 } = {}) {
  if (map === "shadow.cascades") return `${map}/${light}/cascade${cascade}`;
  if (map === "shadow.spot") return `${map}/${light}`;
  if (map === "shadow.point") return `${map}/${light}/${FACES[face]}`;
  throw new Error(`"${map}" is not one of the shadow maps (${SHADOW_MAPS.join(", ")})`);
}

/** The file a layer is written to: its row name with every character a path can't hold turned to `_`. */
export function shadowFileName(target) {
  return `${target.replace(/[^A-Za-z0-9_.+-]/g, "_")}.mtgt`;
}

/** The lights that cast, by kind, from shadows/page.mjs `shadowScene`'s answer. */
export function castingLights(scene) {
  const casting = (scene?.lights ?? []).filter((l) => l.castShadows && l.enabled);
  const of = (type) => casting.filter((l) => l.type === type);
  const suns = of("directional");
  const cascaded = Math.max(0, scene?.tier?.cascadedLights ?? 1);
  return { suns, cascadedSuns: suns.slice(0, cascaded), plainSuns: suns.slice(cascaded), spots: of("spot"), points: of("point") };
}

/**
 * The captured layers of one arm (shadows/page.mjs `collect`'s `layers`) given their light and place: `{ layers,
 * notes }`, each layer `{ ...layer, light, lightIndex, cascade, face, target }` (`cascade` and `face` null where they
 * don't apply). Babylon's layers carry their light's name; the core's are numbered by light as the head of this file
 * says, with the cascades a light from `Graphics.tier.shadowCascades` (or the layer count over the cascaded suns). A
 * layer that is no light's (a spot array of no light is one layer: `names.rs` `shadow_array`), a directional light's
 * plain map (past the tier's cascaded lights: the core has no such map) or a light the World doesn't list is said in
 * `notes`; the last is kept under its own name.
 */
export function resolveLayers(arm, layers, scene) {
  const lights = castingLights(scene);
  const notes = [];
  const out = [];
  const byName = new Map((scene?.lights ?? []).map((l) => [l.name, l]));
  const cascadesOf = (map) => {
    const n = lights.cascadedSuns.length;
    const count = layers.find((l) => l.map === map)?.layers ?? 0;
    const tier = scene?.tier?.shadowCascades ?? null;
    if (!n) return tier ?? count;
    if (count % n || (tier && count / n !== tier)) notes.push(`core: shadow.cascades has ${count} layer(s) for ${n} cascaded sun(s) at ${tier ?? "?"} cascade(s) each`);
    return count % n === 0 ? count / n : (tier ?? count);
  };
  let perLight = null;
  for (const layer of layers) {
    const at = { ...layer, lightIndex: null, cascade: null, face: null };
    if (arm === "babylon") {
      const light = byName.get(layer.light);
      if (!light) notes.push(`babylon: ${layer.map} of "${layer.light}", a light the World doesn't list`);
      if (layer.map === "shadow.spot" && light?.type === "directional") {
        notes.push(`babylon: "${layer.light}" has a plain map (a directional light past the tier's cascaded lights): the core makes none`);
        continue;
      }
      const list = layer.map === "shadow.cascades" ? lights.cascadedSuns : layer.map === "shadow.spot" ? lights.spots : lights.points;
      const index = list.findIndex((l) => l.name === layer.light);
      Object.assign(at, { lightIndex: index >= 0 ? index : null });
      if (layer.map === "shadow.cascades") at.cascade = layer.layer;
      if (layer.map === "shadow.point") at.face = layer.layer;
    } else {
      if (layer.map === "shadow.cascades") {
        perLight ??= cascadesOf("shadow.cascades");
        const index = Math.floor(layer.layer / perLight);
        Object.assign(at, { lightIndex: index, cascade: layer.layer % perLight, light: lights.cascadedSuns[index]?.name ?? `#${index}` });
      } else if (layer.map === "shadow.spot") {
        if (!lights.spots.length) {
          notes.push("core: shadow.spot holds no light's map (an array of no lights is one layer)");
          continue;
        }
        Object.assign(at, { lightIndex: layer.layer, light: lights.spots[layer.layer]?.name ?? `#${layer.layer}` });
      } else {
        if (!lights.points.length) {
          notes.push("core: shadow.point holds no light's faces (an array of no lights is one layer)");
          continue;
        }
        const index = Math.floor(layer.layer / 6);
        Object.assign(at, { lightIndex: index, face: layer.layer % 6, light: lights.points[index]?.name ?? `#${index}` });
      }
    }
    at.target = shadowTarget(at.map, at.light, { cascade: at.cascade ?? 0, face: at.face ?? 0 });
    out.push(at);
  }
  return { layers: out, notes: [...new Set(notes)] };
}

/**
 * What a layer did in the captured frame, from its events (shadows/page.mjs: `{ frame, op: "draw" | "restore" |
 * "save", clear, copy, pass }` in the order the GPU got them): `{ state, movers, saved, frames }`. Only the last engine
 * frame with events counts (`frames` lists every one seen: more than one says the capture was not one frame). `state`:
 * `redrawn` (a pass cleared it and drew), `restored` (a copy into it or a pass that reads its cache put back what was
 * kept, after any clear), `drawn over` (passes drew into it without clearing or restoring it), or `left` (nothing drew
 * into it this frame: it holds what an earlier frame left). `movers`: passes drew over it, without clearing, after
 * the clear or the restore; `saved`: it was copied out (the cache took what it holds).
 */
export function layerState(events = []) {
  const frames = [...new Set(events.map((e) => e.frame))];
  const last = frames.length ? frames[frames.length - 1] : null;
  const ev = events.filter((e) => e.frame === last);
  const lastIndex = (f) => ev.reduce((at, e, i) => (f(e) ? i : at), -1);
  const restoredAt = lastIndex((e) => e.op === "restore");
  const clearedAt = lastIndex((e) => e.op === "draw" && e.clear);
  let state, anchor;
  if (restoredAt >= 0 && restoredAt > clearedAt) [state, anchor] = ["restored", restoredAt];
  else if (clearedAt >= 0) [state, anchor] = ["redrawn", clearedAt];
  else if (ev.some((e) => e.op === "draw")) [state, anchor] = ["drawn over", -1];
  else [state, anchor] = ["left", ev.length];
  const movers = ev.slice(anchor + 1).some((e) => e.op === "draw" && !e.clear);
  return { state, movers: state === "drawn over" ? true : movers, saved: ev.some((e) => e.op === "save"), frames };
}

/** A layer's state in words: `redrawn, saved, movers drawn over it`. */
export function describeState(s) {
  if (!s) return "?";
  const parts = [s.state];
  if (s.saved) parts.push("saved");
  if (s.movers && s.state !== "drawn over") parts.push("movers drawn over it");
  if (s.frames?.length > 1) parts.push(`${s.frames.length} frames seen`);
  return parts.join(", ");
}

// --- The cache sequence -----------------------------------------------------------------------------------------------

/** Where the cameras and the shadowed point and spot lights go while away (metres), and a mover's step. */
export const SEQUENCE_OFFSETS = Object.freeze({ camera: Object.freeze([0, 0, -60]), light: Object.freeze([0, 30, 0]) });
export const MOVER_DELTA = Object.freeze([0.15, 0, 0.1]);
/** The name prefix of the nodes a sequence moves (the fixture's `mover-*`). */
export const MOVERS = "mover";

/**
 * The steps of the cache sequence, each one armed engine frame (shadows/page.mjs `captureOneFrame`), in one page load,
 * on the run's first station, through the public Transform API (shadows/page.mjs `applyStep`):
 * - `drawn`: the cameras and the shadowed point and spot lights are moved away (`prepare`) and held there
 *   `prepareFrames` frames; the captured frame puts them back. Every cascade's box no longer holds the view
 *   (`cachedCascade.ts` `place`) and every local map's light moved (`localShadows.ts` head): every layer is redrawn.
 * - `enter`: after `wait` frames (every mover still: `casterMotion.ts`, 30 frames), the movers take one step. A still
 *   caster that starts to move takes its box out of what each layer keeps (`cascadeCache.ts` `CasterWatch.read`), so
 *   the layers it was in are redrawn without it, saved, and it is drawn over them.
 * - `restore`: a few frames on (it still moves), the movers take another step: the layers it is in are restored from
 *   what was saved (the cascades' copy, the point faces' cache cube) and it is drawn over them; the rest are left.
 * - `settled`: `wait` frames later it has stood still past its settle frames (60 once it moved again): it was cached
 *   where it stopped (its layers redrawn then) and the layers are left since.
 * The `expect` line is what Babylon's rules say; the report shows what each side did.
 */
export const SEQUENCE_STEPS = Object.freeze({
  drawn: Object.freeze({ expect: "every layer redrawn", prepare: Object.freeze({ away: true }), prepareFrames: 10, wait: 0, act: Object.freeze({ away: false }), hold: true }),
  enter: Object.freeze({ expect: "the layers a mover was kept in redrawn and saved, the mover drawn over them; the rest left", wait: 40, act: Object.freeze({ move: 1 }) }),
  restore: Object.freeze({ expect: "the layers the mover is in restored from the cache, the mover drawn over them; the rest left", wait: 2, act: Object.freeze({ move: 2 }) }),
  settled: Object.freeze({ expect: "the mover kept where it stopped; every layer left (or redrawn by a periodic refresh)", wait: 150, act: null }),
});
/** The sequence when none is named. */
export const DEFAULT_SEQUENCE = Object.freeze(["drawn", "enter", "restore", "settled"]);

/** `--sequence`: a comma-separated list of steps, each once, in the order given; `none` for no sequence. */
export function parseSequence(list) {
  const names = String(list).split(",").map((s) => s.trim()).filter(Boolean);
  if (names.length === 1 && names[0] === "none") return [];
  const bad = names.filter((n) => !Object.hasOwn(SEQUENCE_STEPS, n));
  if (!names.length || bad.length) throw new Error(`--sequence wants none or some of ${Object.keys(SEQUENCE_STEPS).join(", ")}, not "${list}"`);
  if (new Set(names).size !== names.length) throw new Error(`--sequence names a step twice: ${list}`);
  return names;
}

/** What `applyStep` gets for a step's action (`act` or `prepare`). */
export function stepAction(a) {
  return { away: a?.away ?? null, move: a?.move ?? null, delta: [...MOVER_DELTA], movers: MOVERS, offsets: { camera: [...SEQUENCE_OFFSETS.camera], light: [...SEQUENCE_OFFSETS.light] } };
}

/** The station name a step's captures are filed under: `<station>@<step>`. */
export const stepStation = (station, step) => `${station}@${step}`;

// --- The comparison ---------------------------------------------------------------------------------------------------

const order = (a, b) => a.load - b.load || a.capture - b.capture;

/**
 * The `shadows` set's comparisons for a run's captures (run.mjs's records; a capture of the set carries `shadowLayers`:
 * `{ key, target, map, light, cascade, face, file, gpuFormat, state }`), as compare.mjs `planComparisons` makes them for
 * the other sets: one row a station (a sequence step's station is `<station>@<step>`) and layer, its `jobs` (`change`:
 * core load k's capture against Babylon load k's; `floor`, `coreFloor`: each arm's first capture against its others)
 * with each ref `{ capture, key, file, crop: null, flip, channel }` (`flip`: Babylon's, drawn upside down; `channel`: 0
 * for a point face, null for a depth layer), and `missing` (`babylon`, `core`: a layer one side has and the other
 * lacks is a row that says so). Rows are ordered by station, map, light and layer.
 */
export function planShadowComparisons(captures) {
  const indexed = captures.map((c, i) => ({ ...c, i })).filter((c) => c.set === "shadows" && Array.isArray(c.shadowLayers));
  const rows = [];
  const stations = [...new Set(indexed.map((c) => c.station))];
  for (const station of stations) {
    const group = indexed.filter((c) => c.station === station);
    const babylon = group.filter((c) => c.arm === "babylon").sort(order);
    const core = group.filter((c) => c.arm === "core").sort(order);
    const layers = new Map();
    for (const c of group) for (const l of c.shadowLayers) if (!layers.has(l.target)) layers.set(l.target, l);
    const sorted = [...layers.values()].sort((a, b) => SHADOW_MAPS.indexOf(a.map) - SHADOW_MAPS.indexOf(b.map) || String(a.light).localeCompare(String(b.light)) || (a.cascade ?? a.face ?? 0) - (b.cascade ?? b.face ?? 0));
    for (const l of sorted) {
      const row = { station, set: "shadows", camera: 0, target: l.target, babylonTarget: l.target, map: l.map, light: l.light, cascade: l.cascade ?? null, face: l.face ?? null, jobs: [], missing: [], states: { babylon: [], core: [] } };
      const ref = (arm) => (c) => {
        const t = c.shadowLayers.find((x) => x.target === l.target && x.file);
        if (!t) return null;
        return { capture: c.i, key: t.key, file: t.file, crop: null, flip: arm === "babylon", channel: l.map === "shadow.point" ? 0 : null };
      };
      const b = babylon.map((c) => ({ c, ref: ref("babylon")(c) })), k = core.map((c) => ({ c, ref: ref("core")(c) }));
      for (const [arm, list] of [["babylon", babylon], ["core", core]]) {
        for (const c of list) {
          const t = c.shadowLayers.find((x) => x.target === l.target);
          if (t) row.states[arm].push({ load: c.load, capture: c.capture, ...(t.state ?? { state: "?" }) });
        }
      }
      if (!b.some((x) => x.ref)) row.missing.push("babylon");
      if (!k.some((x) => x.ref)) row.missing.push("core");
      const firsts = (list) => {
        const byLoad = new Map();
        for (const x of list.filter((y) => y.ref)) if (!byLoad.has(x.c.load) || order(x.c, byLoad.get(x.c.load).c) < 0) byLoad.set(x.c.load, x);
        return [...byLoad.values()].sort((p, q) => order(p.c, q.c));
      };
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
  }
  return rows;
}

/** One channel of a decoded image, as a one-channel image. */
export function channelOf(image, channel) {
  const n = image.width * image.height, c = image.channels;
  const data = new image.data.constructor(n);
  for (let t = 0; t < n; t++) data[t] = image.data[t * c + channel];
  return { width: image.width, height: image.height, channels: 1, sample: image.sample, data };
}

/** The image a ref names, decoded (`read(file)` → `{ header, image }`), turned (`flip`) and cut to its channel. */
export function refImage(ref, read) {
  const got = read(ref.file);
  let image = ref.flip ? flipRows(got.image) : got.image;
  if (ref.channel !== null && ref.channel !== undefined) image = channelOf(image, ref.channel);
  return { header: got.header, image };
}

const meanAbs = (a, b, f = (v) => v) => {
  let sum = 0, n = 0;
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i] - f(b.data[i]));
    if (Number.isFinite(d)) {
      sum += d;
      n++;
    }
  }
  return n ? sum / n : 0;
};

/**
 * One pair of a shadow row compared (`a` Babylon's or the reference, `b` the other, both one-channel f32 images as
 * `refImage` makes them): `{ target, gpuFormat, samples, depth, picture: null }` as babylon/lib.mjs `compareCapture`
 * answers, so compare.mjs folds and judges it as any row: the samples within FLOAT_TOLERANCE for a depth layer and
 * POINT_STEP for a point face, the depth rule within DEPTH_STEP or POINT_STEP. A change pair adds `flippedMeanAbs`
 * (Babylon's unturned) and `invertedMeanAbs` (the core's depth as 1 - d).
 */
export function compareShadowPair(job, row, a, b) {
  const point = row.map === "shadow.point";
  const step = point ? POINT_STEP : DEPTH_STEP;
  const samples = compareTargets(a, b, point ? POINT_STEP : FLOAT_TOLERANCE);
  const v = depthCompare({ format: "depth32float", width: a.width, height: a.height, step, a: a.data, b: b.data, places: 4 });
  const out = { target: row.target, gpuFormat: point ? "rgba16float (red)" : "depth32float", samples, depth: { step, different: v.different, largest: v.largest, steps: v.largest / step }, picture: null };
  if (job.kind === "change") {
    out.flippedMeanAbs = meanAbs(flipRows(a), b);
    out.invertedMeanAbs = meanAbs(a, b, (x) => 1 - x);
  }
  return out;
}

/**
 * A shadow row's verdict: compare.mjs `rowVerdict` (the same statuses: `equal within §10.2 (i)` is within one depth step
 * here), with the row's map, light, cascade or face, each side's layer states (`states`), and notes for a change that
 * reads better with one side's depth inverted, and for layer states that differ between the two sides.
 */
export function shadowVerdict(row, results, errors = [], prior = null) {
  const v = rowVerdict(row, results, errors, prior);
  const changes = results.filter((r) => r.job.kind === "change").map((r) => r.comparison);
  if (changes.length && changes.every((c) => c.invertedMeanAbs !== undefined && c.invertedMeanAbs < 0.5 * c.samples.meanAbs)) v.notes.push("the layers look inverted to each other (the mean difference halves or better with the core's depth as 1 - d): a reversed depth on one side");
  const words = (arm) => [...new Set(row.states[arm].map((s) => describeState(s)))];
  const [bw, kw] = [words("babylon"), words("core")];
  if (bw.length && kw.length && bw.join("; ") !== kw.join("; ")) v.notes.push(`the two sides did different things to the layer: Babylon ${bw.join("; ")}; the core ${kw.join("; ")}`);
  return { ...v, map: row.map, light: row.light, cascade: row.cascade, face: row.face, states: row.states };
}

/**
 * What the cache sequence exercised, per step and arm: `{ step, arm, counts }` (`counts`: each layer state and how many
 * layer captures were in it), and `exercised`: each of `redrawn`, `restored` and `left` with whether some step's
 * capture of each arm saw it. Read from the shadow rows (`rows`: shadowVerdict's) whose station is a step's.
 */
export function sequenceSummary(rows) {
  const out = [];
  const seen = { babylon: new Set(), core: new Set() };
  for (const r of rows) {
    const m = /@(.+)$/.exec(r.station);
    if (!m || !r.states) continue;
    for (const arm of ["babylon", "core"]) {
      let entry = out.find((e) => e.step === m[1] && e.arm === arm);
      if (!entry) out.push((entry = { step: m[1], arm, counts: {} }));
      for (const s of r.states[arm]) {
        entry.counts[s.state] = (entry.counts[s.state] ?? 0) + 1;
        seen[arm].add(s.state);
      }
    }
  }
  const exercised = Object.fromEntries(["redrawn", "restored", "left"].map((s) => [s, { babylon: seen.babylon.has(s), core: seen.core.has(s) }]));
  return { steps: out, exercised };
}
