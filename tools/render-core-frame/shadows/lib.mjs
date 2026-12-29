// The reference harness's shadow maps (task H1, ruling R83; core-frame.md §3 f2's exit, §4.1; corrected by H3 once the
// core drew its maps): the pure parts. Which light, cascade or face a captured layer belongs to, what the layer did in
// the frame (its passes in order, and in a word: redrawn, restored from the cache, left), the cache sequence's steps
// and what each recorded, and the comparison of the `shadows` set: the pairs, each pair's numbers under the depth-step
// rule, and each row's verdict. shadows/page.mjs is the code the page runs; run.mjs does the browser and the files;
// results.mjs runs the pairs this plans.
//
// THE MAPS (`render-core/src/graph/names.rs`, `passes/shadows.rs` and `passes/local_shadows.rs`; Babylon's counterpart
// of each found as shadows/page.mjs says):
// - `shadow.cascades`, depth32float, `Graphics.tier.cascadedLights × shadowCascades` layers: layer `slot × cascades +
//   cascade`, a slot a cascaded light. Babylon: one depth array a cascaded sun, a layer a cascade.
// - `shadow.plain`, not an array of its own: the layers of `shadow.cascades` after the cascade layers (`cascade layers =
//   cascadedLights × shadowCascades` when the tier's `shadowCascades` > 1, else 0), one for each casting directional light
//   that is not cascaded, `k`-th in main-light-first order (at most `PLAIN_LIMIT`), drawn every frame and never kept.
//   Babylon: that light's own `ShadowGenerator`'s depth, a 2D map as a spot light's (`lighting.ts`: a casting directional
//   light that is not cascaded, `fitShadowArea`), drawn every frame as well (`localShadows.ts` `localShadowFrame`).
// - `shadow.spot`, depth32float, no colour target: a layer a shadowed spot light (an array of one layer is drawn
//   through a view of the whole texture). Babylon: one 2D depth map a light.
// - `shadow.point`, rgba16float, six layers a shadowed point light, cleared to 1, with its own depth buffer
//   (`shadow.point.depth`, not compared): red = (distance + near) / (near + far) + bias. Babylon: one cube colour target
//   a light, the same value in red (`shadowMapFragment`: `depthSM = (length(vPositionWSM - lightDataSM) + depthValuesSM.x)
//   / depthValuesSM.y + biasAndScaleSM.x`, cleared to 1). Layer k pairs with Babylon's layer k: the face Babylon draws
//   looking along `PointLight.getShadowDirection(k)` (+X, -X, -Y, +Y, +Z, -Z: its ±Y swapped against WebGPU's cube
//   order, and sampled with y negated), which the core keeps as Babylon does. A face is named `face<k>(<direction>)`.
//
// WHICH LIGHT A CORE LAYER IS (`render-plan/src/shadows/mod.rs`): the cascaded lights take slots in the core's order:
// the frame's main light first when it is cascaded (`light_flags::MAIN`: the World's sun, `sunLight.ts` `worldSun`:
// the enabled directional light flagged `sun`, the brightest of them, else the brightest enabled directional light),
// then the other cascaded lights in light row order; the cascaded lights are the first `cascadedLights` directional
// lights that cast and are on, in the World's order (`lightRows.ts`). Local maps (C20: an array a size class,
// `shadow.spot.<size>`, `shadow.point.<size>`, the layer's `sizeClass`): layer k of a spot array (layers 6k to 6k + 5
// of a point array) is the k-th shadowed spot (point) light of that class in light row order; no light asks for a
// size of its own today, so a kind's lights are all in the tier's class. The harness cannot see light rows: it takes the World's order (`GameObject.findObjectsOfType(
// Light)`) for it, which holds while no light was removed and another added (a freed row is reused); a light the core
// leaves out of the local maps (its budget, `SHADOW_LEFT`) shifts the rest, and the harness cannot see that either.
// A slot with no light the harness can name is `slot<s>`.
//
// THE RULE: a depth map's layers compare by `depthCompare.mjs` within one depth step of depth32float (2^-24), the exit
// check's rule; a point face compares its red channel alone within one step of half float between 0.5 and 1 (2^-11).
// Both renderers store a map's rows the same way (the core's rows carry `cascade_flags::FLIP_Y` as Babylon's draw is
// flipped on WebGPU): neither side is turned. A pair that reads better with one side mirrored top to bottom, or with one
// side's depth inverted (1 - d: a reversed depth), is noted.
import { compareTargets, FLOAT_TOLERANCE } from "../babylon/lib.mjs";
import { depthCompare, depthStep } from "../../render-core-proof/depthCompare.mjs";
import { SETS, flipRows, rowVerdict } from "../compare.mjs";

/** Whether a set is one of the shadow sets (`shadows`, `plain`): its captures carry shadow layers. */
export const isShadowSet = (set) => !!SETS[set]?.shadows;

/**
 * The core's shadow maps the harness compares, in the order the report lists them. `shadow.plain` is a casting
 * directional light's own map when it is not cascaded: on the core's side a layer of the `shadow.cascades` array after
 * the cascade layers, on Babylon's the depth of that light's own `ShadowGenerator`.
 */
export const SHADOW_MAPS = Object.freeze(["shadow.cascades", "shadow.plain", "shadow.spot", "shadow.point"]);
/** The most plain maps the core makes (`passes/shadows.rs`). */
export const PLAIN_LIMIT = 4;
/** The direction Babylon draws a point light's layer k looking along (`PointLight.getShadowDirection`). */
export const FACE_DIRECTIONS = Object.freeze(["+x", "-x", "-y", "+y", "+z", "-z"]);
/** One step of depth32float, the depth maps' rule. */
export const DEPTH_STEP = depthStep("depth32float");
/** One step of half float between 0.5 and 1 (the widest spacing of a distance in 0 to 1), the point faces' rule. */
export const POINT_STEP = 2 ** -11;

/**
 * What the comparison still assumes of the two sides, repeated in every report of the set so a row that fails for one
 * of them is read as such. What the core's authors stated (the maps, their layers, the stored rows) is no longer here.
 */
export const SHADOW_ASSUMPTIONS = Object.freeze([
  "a core layer's light: the cascaded lights take slots main light first (the World's sun, flagged or brightest), then light row order; the local maps go in light row order; the harness takes the World's order (GameObject.findObjectsOfType(Light)) for light row order, which a removed and re-added light, or a local light the core's budget leaves out, would break",
  "a point light's layer k pairs with Babylon's layer k (Babylon draws it looking along +X, -X, -Y, +Y, +Z, -Z), the core keeping its faces as Babylon does",
  "Babylon's point map is the 6-layer colour target its render passes draw with the depth texture DepthStencilForShadowGenerator-light:<name> (the cube's own label carries no name); its cache cube is the 6-layer colour target a pass draws while sampling the map",
  "the core restores a kept layer only by a copy into it from a *.saved array and clears a layer it draws again; a pass that loads a layer and draws casters is the movers drawn over it, on both sides (Babylon's point map restores inside that pass: it shows as `load, draw ... (reads the cache)`)",
  "a casting directional light that is not cascaded has a plain map: on the core's side the layer of shadow.cascades after the cascade layers (cascadedLights × shadowCascades while shadowCascades > 1, else none), k-th in main-light-first order; on Babylon's the depth of its own ShadowGenerator, labelled DepthStencilForShadowGenerator-light:<name> like a spot light's and told by the light's type",
  "the frame figures are what Graphics.frameStats says after each engine frame (pipelinesMade, shadersMade, drawCalls) and Graphics.deviceState; nothing public says whether pipelines are still compiling or a frame was not ready",
]);

/** A layer's row name: `shadow.cascades/<light>/cascade<k>`, `shadow.plain/<light>`, `shadow.spot/<light>`, `shadow.point/<light>/face<k>(<dir>)`. */
export function shadowTarget(map, light, { cascade = 0, face = 0 } = {}) {
  if (map === "shadow.cascades") return `${map}/${light}/cascade${cascade}`;
  if (map === "shadow.spot" || map === "shadow.plain") return `${map}/${light}`;
  if (map === "shadow.point") return `${map}/${light}/face${face}(${FACE_DIRECTIONS[face] ?? "?"})`;
  throw new Error(`"${map}" is not one of the shadow maps (${SHADOW_MAPS.join(", ")})`);
}

/** The file a layer is written to: its row name with every character a path can't hold turned to `_`. */
export function shadowFileName(target) {
  return `${target.replace(/[^A-Za-z0-9_.+-]/g, "_")}.mtgt`;
}

/** A channel of a light's colour as linear light, by the sRGB curve, as the core's light rows decode it (ruling R131). */
const linear = (c) => (c <= 0.04045 ? Math.max(0, c) / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** How bright a light looks, as the core's light rows pick the sun: intensity × the luminance of its colour in linear space. */
function brightness(l) {
  const c = l.color ?? { r: 1, g: 1, b: 1 };
  return Math.max(0, l.intensity ?? 1) * (0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b));
}

/**
 * The World's sun as the core's light rows mark it (`MAIN`): of the enabled directional lights, the brightest flagged
 * `sun`, else the brightest; ties to the first. Null when there is none.
 */
export function mainLight(scene) {
  let flagged = null, brightest = null;
  for (const l of scene?.lights ?? []) {
    if (l.type !== "directional" || !l.enabled) continue;
    if (!brightest || brightness(l) > brightness(brightest)) brightest = l;
    if (l.sun && (!flagged || brightness(l) > brightness(flagged))) flagged = l;
  }
  return flagged ?? brightest;
}

/**
 * The lights that cast, by kind, from shadows/page.mjs `shadowScene`'s answer: `cascadedSuns` in the core's slot order
 * (the main light first when it is one of them, then the World's order), the first `Graphics.tier.cascadedLights` of the
 * casting directional lights, none on a tier of one cascade (`lighting.ts`: cascades only where `shadowCascades` > 1);
 * `plainSuns` the rest, the main light first when it is one of them (the core's order of plain maps), then the World's
 * order (`PLAIN_LIMIT` of them have a map on the core's side); `spots` and `points` in the World's order; `main` the sun.
 * A tier that says nothing of its cascades (an older record) cascades as before.
 */
export function castingLights(scene) {
  const casting = (scene?.lights ?? []).filter((l) => l.castShadows && l.enabled);
  const of = (type) => casting.filter((l) => l.type === type);
  const suns = of("directional");
  const tierCascades = scene?.tier?.shadowCascades;
  const cascadesOn = typeof tierCascades !== "number" || tierCascades > 1;
  const n = cascadesOn ? Math.max(0, scene?.tier?.cascadedLights ?? 1) : 0;
  const cascaded = suns.slice(0, n);
  const main = mainLight(scene);
  const slots = main && cascaded.includes(main) ? [main, ...cascaded.filter((l) => l !== main)] : cascaded;
  const rest = suns.slice(n);
  const plain = main && rest.includes(main) ? [main, ...rest.filter((l) => l !== main)] : rest;
  return { main, suns, cascadedSuns: slots, plainSuns: plain, spots: of("spot"), points: of("point") };
}

/**
 * How many layers of the core's `shadow.cascades` array the cascades take (the plain maps follow them): the tier's
 * `cascadedLights × shadowCascades` when `shadowCascades` > 1, none on a tier of one cascade, and unlimited (every layer
 * a cascade, as before the core made plain maps) when the tier says nothing of its cascades.
 */
export function cascadeLayerCount(tier) {
  const c = tier?.shadowCascades;
  if (typeof c !== "number") return Infinity;
  return c > 1 ? Math.max(0, tier.cascadedLights ?? 1) * c : 0;
}

/**
 * The captured layers of one arm (shadows/page.mjs `collect`'s `layers`) given their light and place: `{ layers,
 * notes }`, each layer `{ ...layer, light, lightIndex, slot, cascade, face, unlit, target }` (`cascade` and `face` null
 * where they don't apply; `slot` the core's slot or place; `unlit` true for a core layer of a slot no light the harness
 * knows takes: it is named `slot<s>`). Babylon's layers carry their light's name; the core's are placed as the head of
 * this file says, `Graphics.tier.shadowCascades` layers a cascaded light, then a layer each plain map (`shadow.plain`:
 * a directional light's own map past the tier's cascaded lights, on Babylon's side the `ShadowGenerator` depth that
 * is labelled as a spot light's but belongs to a directional light). A spot, point or plain array of no light (one
 * light's room), a plain map the harness can't place and a light the World doesn't list are said in `notes`.
 */
export function resolveLayers(arm, layers, scene) {
  const lights = castingLights(scene);
  const notes = [];
  const out = [];
  const byName = new Map((scene?.lights ?? []).map((l) => [l.name, l]));
  const tier = scene?.tier ?? {};
  // The core's `shadow.cascades` array: the cascade layers (`cascadeLayerCount`), then one layer for each plain map.
  const cascadeLayers = cascadeLayerCount(tier);
  const perLight = (count) => {
    const cascades = typeof tier.shadowCascades === "number" ? tier.shadowCascades : tier.cascadedLights ? count / tier.cascadedLights : count;
    if (Number.isFinite(cascadeLayers)) {
      const plain = count - cascadeLayers;
      if (plain < 0) notes.push(`core: shadow.cascades has ${count} layer(s), fewer than its ${tier.cascadedLights ?? 1} cascaded light(s) × ${tier.shadowCascades} cascade(s)`);
      else if (plain > PLAIN_LIMIT) notes.push(`core: shadow.cascades has ${plain} layer(s) after its cascade layers, more than the ${PLAIN_LIMIT} plain maps`);
      else if (plain !== Math.min(lights.plainSuns.length, PLAIN_LIMIT) && !(plain === 1 && !lights.plainSuns.length)) notes.push(`core: shadow.cascades has ${plain} plain layer(s) after its cascade layers, the World ${lights.plainSuns.length} casting directional light(s) past the cascaded ones`);
    }
    return Math.max(1, Math.round(cascades));
  };
  let cascades = null;
  // The local maps' size classes (C20: `shadow.spot.<size>`, `shadow.point.<size>`): a light takes the next free
  // layers of its class's array in light row order. The Light component asks for no size of its own, so every light
  // of a kind is in the tier's one class; with one array of a kind, its k-th light is the World's k-th of the kind.
  // Arrays of several classes of one kind can't be told apart here: their slots are named `<size>:slot<k>`.
  const classes = { "shadow.spot": new Set(), "shadow.point": new Set() };
  if (arm === "core") for (const l of layers) if (l.sizeClass != null && classes[l.map]) classes[l.map].add(l.sizeClass);
  for (const [map, set] of Object.entries(classes)) if (set.size > 1) notes.push(`core: ${map} has arrays of ${[...set].sort((a, b) => a - b).join(", ")} texels: which lights each holds the harness can't tell (no light asks for a size of its own today)`);
  const ofClass = (layer, list) => (classes[layer.map]?.size > 1 ? [] : list);
  for (const layer of layers) {
    const at = { ...layer, lightIndex: null, slot: null, cascade: null, face: null, unlit: false };
    if (arm === "babylon") {
      const light = byName.get(layer.light);
      if (!light) notes.push(`babylon: ${layer.map} of "${layer.light}", a light the World doesn't list`);
      if (layer.map === "shadow.spot" && light?.type === "directional") at.map = "shadow.plain";
      const list = at.map === "shadow.cascades" ? lights.cascadedSuns : at.map === "shadow.plain" ? lights.plainSuns : at.map === "shadow.spot" ? lights.spots : lights.points;
      const index = list.findIndex((l) => l.name === layer.light);
      if (at.map === "shadow.plain" && index < 0 && light) notes.push(`babylon: "${layer.light}" has a plain map, but the harness takes it as cascaded (the tier's ${tier.cascadedLights ?? "?"} cascaded light(s) × ${tier.shadowCascades ?? "?"} cascade(s)): the core's order of plain maps can't place it`);
      Object.assign(at, { lightIndex: index >= 0 ? index : null, slot: index >= 0 ? index : null });
      if (at.map === "shadow.cascades") at.cascade = layer.layer;
      if (at.map === "shadow.point") at.face = layer.layer;
    } else {
      const name = (list, slot) => list[slot]?.name ?? null;
      if (layer.map === "shadow.cascades" && layer.layer >= cascadeLayers) {
        // A plain map: layer `cascade layers + k` is the k-th casting directional light that is not cascaded.
        cascades ??= perLight(layer.layers);
        const k = layer.layer - cascadeLayers;
        if (!lights.plainSuns.length && cascadeLayers === 0 && layer.layers === 1) {
          notes.push("core: shadow.cascades holds no light's map (an array of no lights is one layer)");
          continue;
        }
        Object.assign(at, { map: "shadow.plain", slot: k, lightIndex: k, light: name(lights.plainSuns, k) });
      } else if (layer.map === "shadow.cascades") {
        cascades ??= perLight(layer.layers);
        const slot = Math.floor(layer.layer / cascades);
        Object.assign(at, { slot, lightIndex: slot, cascade: layer.layer % cascades, light: name(lights.cascadedSuns, slot) });
      } else if (layer.map === "shadow.spot") {
        if (!lights.spots.length && layer.layers === 1) {
          notes.push("core: shadow.spot holds no light's map (an array of no lights is one layer)");
          continue;
        }
        Object.assign(at, { slot: layer.layer, lightIndex: layer.layer, light: name(ofClass(layer, lights.spots), layer.layer) });
      } else {
        if (!lights.points.length && layer.layers <= 6) {
          notes.push("core: shadow.point holds no light's faces (an array of no lights is one light's room)");
          continue;
        }
        const slot = Math.floor(layer.layer / 6);
        Object.assign(at, { slot, lightIndex: slot, face: layer.layer % 6, light: name(ofClass(layer, lights.points), slot) });
      }
      if (at.light === null) Object.assign(at, { unlit: true, light: classes[layer.map]?.size > 1 ? `${layer.sizeClass}:slot${at.slot}` : `slot${at.slot}` });
    }
    at.target = shadowTarget(at.map, at.light, { cascade: at.cascade ?? 0, face: at.face ?? 0 });
    out.push(at);
  }
  return { layers: out, notes: [...new Set(notes)] };
}

/** The label of Babylon's pass that does nothing but copy a cascade's cache back (`cascadeCopy.ts`). */
const RESTORE_PASS = /^myco cascade restore$/;

/**
 * An event as the one rule reads it, on both sides: a restore is a copy into the layer from a cache (the core's copy in
 * from a `*.saved` array) or a pass that does nothing but copy a cache back (Babylon's `myco cascade restore`). A pass
 * that loads the layer and draws casters over it is the movers drawn over it, whatever else it reads: an older record
 * (before shadows/page.mjs made the same distinction) named such a pass a restore because it sampled a cache; it is read
 * as the draw it is, marked `readsCache`.
 */
function readEvent(e) {
  if (e.op === "restore" && !e.copy && !RESTORE_PASS.test(e.pass ?? "")) return { ...e, op: "draw", readsCache: true };
  return e;
}

/**
 * What a layer did in the captured frame, from its events (shadows/page.mjs: `{ frame, op: "draw" | "restore" |
 * "save", clear, copy, pass }` in the order the GPU got them): `{ state, movers, saved, frames }`. Only the last engine
 * frame with events counts (`frames` lists every one seen: more than one says the capture was not one frame). `state`:
 * `redrawn` (a pass cleared it and drew), `restored` (a copy into it from a cache, or Babylon's restore pass, put back
 * what was kept, after any clear), `drawn over` (passes drew into it without clearing or restoring it), or `left` (nothing drew
 * into it this frame: it holds what an earlier frame left). `movers`: passes drew over it, without clearing, after
 * the clear or the restore; `saved`: it was copied out (the cache took what it holds).
 */
export function layerState(events = []) {
  const frames = [...new Set(events.map((e) => e.frame))];
  const last = frames.length ? frames[frames.length - 1] : null;
  const ev = events.filter((e) => e.frame === last).map(readEvent);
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

/** A texture's label without Babylon's WebGPU wrapping (`BabylonWebGPUDevice0_Texture2D_…_InternalUniqueId12_…`). */
export function shortLabel(label) {
  return String(label ?? "").replace(/^BabylonWebGPUDevice\d+_Texture(?:2D|3D|Cube)_/, "").replace(/_InternalUniqueId\d+.*$/, "") || "?";
}

/**
 * A layer's passes in the order the GPU got them, one phrase each: `clear, draw "<pass>"`, `load, draw "<pass>"` (with
 * ` (reads the cache)` when the pass samples a cache, and ` [n draws]` where the page counted them: draws recorded in
 * render bundles too), `load, restore by "<pass>"` (Babylon's pass that only copies a cascade's cache back), `copy in
 * from <texture>`, `copy out to <texture>`, `sampled into <texture> by "<pass>"` (Babylon's point cache filled by a
 * pass), each `(cache)` when the other texture is a cache; prefixed `frame <n>:` when the events span more than one
 * engine frame. Empty: nothing touched it.
 */
export function passList(events = []) {
  const frames = new Set(events.map((e) => e.frame));
  return events.map((raw) => {
    const e = readEvent(raw);
    const cache = (flag) => (flag ? " (cache)" : "");
    const draws = typeof e.draws === "number" ? ` [${e.draws} draw${e.draws === 1 ? "" : "s"}]` : "";
    let s;
    if (e.op === "draw") s = `${e.clear ? "clear" : "load"}, draw "${e.pass}"${e.readsCache ? " (reads the cache)" : ""}${draws}`;
    else if (e.op === "restore" && e.copy) s = `copy in from ${shortLabel(e.from)}${cache(e.fromCache)}`;
    else if (e.op === "restore") s = `${e.clear ? "clear" : "load"}, restore by "${e.pass}"${draws}`;
    else if (e.op === "save" && e.pass) s = `sampled into ${shortLabel(e.into)} by "${e.pass}"${cache(e.intoCache)}`;
    else s = `copy out to ${shortLabel(e.into)}${cache(e.intoCache)}`;
    return frames.size > 1 ? `frame ${e.frame}: ${s}` : s;
  });
}

// --- The cache sequence -----------------------------------------------------------------------------------------------

/** Where the cameras and the shadowed point and spot lights go while away (metres), and a mover's step. */
export const SEQUENCE_OFFSETS = Object.freeze({ camera: Object.freeze([0, 0, -60]), light: Object.freeze([0, 30, 0]) });
export const MOVER_DELTA = Object.freeze([0.15, 0, 0.1]);
/** The name prefix of the nodes a sequence moves (the fixture's `mover-*`). */
export const MOVERS = "mover";
/**
 * Presented frames the World is left to settle once a sequence has put the movers back where they stood (past a
 * mover's doubled settle frames, 60, and the cascades' and local maps' caches with them), before the next set.
 */
export const SEQUENCE_SETTLE_FRAMES = 150;

/**
 * The steps of the cache sequence, each one armed engine frame (shadows/page.mjs `captureOneFrame`), in one page load,
 * on the run's first station, through the public Transform API (shadows/page.mjs `applyStep`). A step may be named more
 * than once; a step that `advance`s moves the movers one step further than the last such step did. Afterwards the
 * movers are put back where they stood and the World settles (`SEQUENCE_SETTLE_FRAMES`), so a set after it finds the
 * scene its stations held.
 * - `drawn`: the cameras and the shadowed point and spot lights are moved away (`prepare`) and held there
 *   `prepareFrames` frames; the captured frame puts them back. Every cascade's box no longer holds the view
 *   (`cachedCascade.ts` `place`) and every local map's light moved (`localShadows.ts` head): every layer is redrawn.
 * - `enter`: after `wait` frames (every mover still: `casterMotion.ts`, 30 frames), the movers take one step. A still
 *   caster that starts to move takes its box out of what each layer keeps (`cascadeCache.ts` `CasterWatch.read`), so
 *   the layers it was in are redrawn without it, saved, and it is drawn over them.
 * - `restore`: `wait` frames on (it still moves), the movers take another step: the layers it is in are restored from
 *   what was saved (the cascades' copy, the point faces' cache cube) and it is drawn over them; the rest are left.
 * - `next`: as `restore`, on the first frame the harness reaches after the last capture (no wait): repeated, it shows
 *   whether the restore holds frame after frame.
 * - `still`: nothing moves, on the first frame the harness reaches: a mover is moving until it has stood still for its
 *   settle frames, so its layers are restored and it is drawn over them as at `restore`.
 * - `settled`: `wait` frames later it has stood still past its settle frames (60 once it moved again): it was cached
 *   where it stopped (its layers redrawn then) and the layers are left since.
 * The `expect` line is what Babylon's rules say; the report shows what each side did, and how many engine frames ran
 * between the steps (the harness's waits are presented frames, and reading a capture back lets the engine run on).
 */
export const SEQUENCE_STEPS = Object.freeze({
  drawn: Object.freeze({ expect: "every layer redrawn", prepare: Object.freeze({ away: true }), prepareFrames: 10, wait: 0, act: Object.freeze({ away: false }), hold: true }),
  enter: Object.freeze({ expect: "the layers a mover was kept in redrawn and saved, the mover drawn over them; the rest left", wait: 40, act: Object.freeze({ advance: true }) }),
  restore: Object.freeze({ expect: "the layers the mover is in restored from the cache, the mover drawn over them; the rest left", wait: 2, act: Object.freeze({ advance: true }) }),
  next: Object.freeze({ expect: "as restore, on the next frame the harness reaches", wait: 0, act: Object.freeze({ advance: true }) }),
  still: Object.freeze({ expect: "as restore (the mover inside its settle frames), nothing moved this frame", wait: 0, act: null }),
  settled: Object.freeze({ expect: "the mover kept where it stopped; every layer left (or redrawn by a periodic refresh)", wait: 150, act: null }),
});
/** The sequence when none is named. */
export const DEFAULT_SEQUENCE = Object.freeze(["drawn", "enter", "restore", "settled"]);

/** `--sequence`: a comma-separated list of steps in the order given, a step as often as wanted; `none` for no sequence. */
export function parseSequence(list) {
  const names = String(list).split(",").map((s) => s.trim()).filter(Boolean);
  if (names.length === 1 && names[0] === "none") return [];
  const bad = names.filter((n) => !Object.hasOwn(SEQUENCE_STEPS, n));
  if (!names.length || bad.length) throw new Error(`--sequence wants none or some of ${Object.keys(SEQUENCE_STEPS).join(", ")}, not "${list}"`);
  return names;
}

/**
 * The steps of a sequence as run: `{ name, label, index, move }` each, `label` the name with `#<n>` from its second
 * time on (`restore`, `restore#2`), `move` the movers' step count a step that advances puts them at (null otherwise).
 */
export function sequencePlan(names) {
  const seen = new Map();
  let moves = 0;
  return names.map((name, index) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    const advance = !!SEQUENCE_STEPS[name]?.act?.advance;
    if (advance) moves++;
    return { name, label: n > 1 ? `${name}#${n}` : name, index, move: advance ? moves : null };
  });
}

/**
 * What `applyStep` gets for an action (a step's `act` or `prepare`): `move` the step count of an action that advances;
 * `{ home: true }` puts the movers back where they first stood (move 0).
 */
export function stepAction(a, move = null) {
  const m = a?.home ? 0 : a?.advance ? move : null;
  return { away: a?.away ?? null, move: m, delta: [...MOVER_DELTA], movers: MOVERS, offsets: { camera: [...SEQUENCE_OFFSETS.camera], light: [...SEQUENCE_OFFSETS.light] } };
}

/** The station name a step's captures are filed under: `<station>@<step label>`. */
export const stepStation = (station, label) => `${station}@${label}`;

/**
 * What one sequence step's capture recorded of the frames around it (`record`: run.mjs's capture record with `frame`,
 * shadows/page.mjs `captureOneFrame`'s answer, and `frameLog`, `installFrameLog`'s drain; `previous` the same arm and
 * load's previous step record, or null): `{ framesBefore, armed, logged, pipelinesMade, shadersMade,
 * framesWithPipelines, armedPipelines, armedShaders, armedDrawCalls, armedTriangles, deviceStates, warnings }`. `framesBefore`: engine frames run
 * between the previous step's armed frame and this one's (null for the first step); `armed`: the frames the armed
 * capture spanned (1 when it held one engine frame); the sums are over the frames logged since the previous step's
 * capture, this one's armed frame included; `warnings` the `[myco]` warnings the page logged in that time.
 */
export function stepFrames(record, previous = null) {
  const f = record?.frame ?? {};
  const log = record?.frameLog ?? { frames: [], warnings: [] };
  const after = f.after ?? null, before = f.before ?? null;
  const prevAfter = previous?.frame?.after ?? null;
  const frames = log.frames ?? [];
  const sum = (k) => frames.reduce((s, e) => s + (Number.isFinite(e[k]) ? e[k] : 0), 0);
  const armedEntry = frames.find((e) => e.frame === after) ?? null;
  return {
    framesBefore: prevAfter !== null && after !== null ? after - prevAfter - 1 : null,
    armed: before !== null && after !== null ? after - before : null,
    logged: frames.length,
    pipelinesMade: sum("pipelinesMade"),
    shadersMade: sum("shadersMade"),
    framesWithPipelines: frames.filter((e) => e.pipelinesMade > 0).length,
    armedPipelines: armedEntry ? armedEntry.pipelinesMade : null,
    armedShaders: armedEntry ? armedEntry.shadersMade : null,
    // The armed frame's draws (task H5): the core's count its indirect draws as kinds/lib.mjs `CORE_DRAWS_NOTE` says.
    armedDrawCalls: armedEntry ? armedEntry.drawCalls ?? null : null,
    armedTriangles: armedEntry ? armedEntry.triangles ?? null : null,
    deviceStates: [...new Set(frames.map((e) => e.deviceState).filter(Boolean))],
    warnings: [...new Set((log.warnings ?? []).map((w) => w.text))],
  };
}

/**
 * The sequence's frames for the report: every capture record of a step (`step` set), grouped by arm and load in step
 * order, each with `stepFrames` against the step before it: `[{ arm, load, label, frames }]`.
 */
export function sequenceTimeline(captures) {
  const steps = captures.filter((c) => c.step && isShadowSet(c.set)).sort((a, b) => String(a.set).localeCompare(String(b.set)) || a.arm.localeCompare(b.arm) || a.load - b.load || (a.stepIndex ?? 0) - (b.stepIndex ?? 0));
  const out = [];
  let prev = null;
  for (const c of steps) {
    if (prev && (prev.arm !== c.arm || prev.load !== c.load || prev.set !== c.set)) prev = null;
    out.push({ set: c.set, arm: c.arm, load: c.load, label: c.stepLabel ?? c.step, frames: stepFrames(c, prev) });
    prev = c;
  }
  return out;
}

// --- The comparison ---------------------------------------------------------------------------------------------------

const order = (a, b) => a.load - b.load || a.capture - b.capture;

/**
 * The core layers the report leaves out: a layer Babylon has nowhere in the run and no captured frame of the core drew,
 * restored or saved (a light slot with no light, at a tier with room for more cascaded lights than the World has):
 * `{ count, targets }` (each target once, whatever the stations).
 */
export function idleShadowLayers(captures) {
  const sets = [...new Set(captures.filter((c) => isShadowSet(c.set) && Array.isArray(c.shadowLayers)).map((c) => c.set))];
  const targets = [...new Set(sets.flatMap((s) => idleTargetsOf(captures, s)))].sort();
  return { count: targets.length, targets };
}

/** The idle core layers of one set's captures (a set's tier decides which layers exist): `idleShadowLayers`' rule. */
function idleTargetsOf(captures, set) {
  const shadows = captures.filter((c) => c.set === set && Array.isArray(c.shadowLayers));
  const of = (arm, keep = () => true) => new Set(shadows.filter((c) => c.arm === arm).flatMap((c) => c.shadowLayers.filter(keep).map((l) => l.target)));
  const babylon = of("babylon");
  const touched = of("core", (l) => l.events?.length);
  return [...of("core")].filter((t) => !babylon.has(t) && !touched.has(t));
}

/**
 * The `shadows` set's comparisons for a run's captures (run.mjs's records; a capture of the set carries `shadowLayers`:
 * `{ key, target, map, light, cascade, face, file, gpuFormat, state, events }`), as compare.mjs `planComparisons` makes
 * them for the other sets: one row a station (a sequence step's station is `<station>@<step>`) and layer, its `jobs`
 * (`change`: core load k's capture against Babylon load k's; `floor`, `coreFloor`: each arm's first capture against its
 * others) with each ref `{ capture, key, file, crop: null, flip: false, channel }` (`channel`: 0 for a point face, null
 * for a depth layer), `missing` (`babylon`, `core`: a layer one side has and the other lacks is a row that says so), and
 * `states` (each side's capture's layer state and its passes in order). A layer `idleShadowLayers` names is no row.
 * Rows are ordered by station, map, light and layer.
 */
export function planShadowComparisons(captures) {
  const indexed = captures.map((c, i) => ({ ...c, i })).filter((c) => isShadowSet(c.set) && Array.isArray(c.shadowLayers));
  const rows = [];
  // A station of each shadow set on its own (the sets run on tiers of their own, and a layer name means another layer).
  const places = [...new Map(indexed.map((c) => [`${c.set}\n${c.station}`, { set: c.set, station: c.station }])).values()];
  for (const { set, station } of places) {
    const idle = new Set(idleTargetsOf(captures, set));
    const group = indexed.filter((c) => c.station === station && c.set === set);
    const babylon = group.filter((c) => c.arm === "babylon").sort(order);
    const core = group.filter((c) => c.arm === "core").sort(order);
    const layers = new Map();
    for (const c of group) for (const l of c.shadowLayers) if (!layers.has(l.target) && !idle.has(l.target)) layers.set(l.target, l);
    const sorted = [...layers.values()].sort((a, b) => SHADOW_MAPS.indexOf(a.map) - SHADOW_MAPS.indexOf(b.map) || String(a.light).localeCompare(String(b.light)) || (a.cascade ?? a.face ?? 0) - (b.cascade ?? b.face ?? 0));
    for (const l of sorted) {
      const row = { station, set, camera: 0, target: l.target, babylonTarget: l.target, map: l.map, light: l.light, cascade: l.cascade ?? null, face: l.face ?? null, jobs: [], missing: [], states: { babylon: [], core: [] } };
      const ref = (c) => {
        const t = c.shadowLayers.find((x) => x.target === l.target && x.file);
        if (!t) return null;
        return { capture: c.i, key: t.key, file: t.file, crop: null, flip: false, channel: l.map === "shadow.point" ? 0 : null };
      };
      const b = babylon.map((c) => ({ c, ref: ref(c) })), k = core.map((c) => ({ c, ref: ref(c) }));
      for (const [arm, list] of [["babylon", babylon], ["core", core]]) {
        for (const c of list) {
          const t = c.shadowLayers.find((x) => x.target === l.target);
          if (t) row.states[arm].push({ load: c.load, capture: c.capture, ...(t.state ?? { state: "?" }), passes: passList(t.events ?? []) });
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

/** The image a ref names, decoded (`read(file)` → `{ header, image }`), turned if `flip` says so, cut to its channel. */
export function refImage(ref, read) {
  const got = read(ref.file);
  let image = ref.flip ? flipRows(got.image) : got.image;
  if (ref.channel !== null && ref.channel !== undefined) image = channelOf(image, ref.channel);
  return { header: got.header, image };
}

/**
 * The kind of value a pair compares, for the format check: a depth layer's format as it is; a point face's red channel
 * as its sample type (`rgba16float` and `r16float` both hold a half float in red, which is all that is compared).
 */
export function comparedFormat(map, gpuFormat) {
  if (map !== "shadow.point") return gpuFormat;
  const m = /(8unorm|16float|32float)$/.exec(String(gpuFormat));
  return m ? `red ${m[1]}` : gpuFormat;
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
 * POINT_STEP for a point face, the depth rule within DEPTH_STEP or POINT_STEP. A change pair adds `mirroredMeanAbs`
 * (Babylon's mirrored top to bottom) and `invertedMeanAbs` (the core's depth as 1 - d).
 */
export function compareShadowPair(job, row, a, b) {
  const point = row.map === "shadow.point";
  const step = point ? POINT_STEP : DEPTH_STEP;
  const samples = compareTargets(a, b, point ? POINT_STEP : FLOAT_TOLERANCE);
  const v = depthCompare({ format: "depth32float", width: a.width, height: a.height, step, a: a.data, b: b.data, places: 4 });
  const out = { target: row.target, gpuFormat: point ? "rgba16float (red)" : "depth32float", samples, depth: { step, different: v.different, largest: v.largest, steps: v.largest / step }, picture: null };
  if (job.kind === "change") {
    out.mirroredMeanAbs = meanAbs(flipRows(a), b);
    out.invertedMeanAbs = meanAbs(a, b, (x) => 1 - x);
  }
  return out;
}

/**
 * A shadow row's verdict: compare.mjs `rowVerdict` (the same statuses: `equal within §10.2 (i)` is within one depth step
 * here), with the row's map, light, cascade or face, each side's layer states (`states`), and notes for a change that
 * reads better with one side mirrored or its depth inverted, and for layer states that differ between the two sides.
 */
export function shadowVerdict(row, results, errors = [], prior = null) {
  const v = rowVerdict(row, results, errors, prior);
  const changes = results.filter((r) => r.job.kind === "change").map((r) => r.comparison);
  const better = (k) => changes.length && changes.every((c) => c[k] !== undefined && c.samples.meanAbs > 0 && c[k] < 0.5 * c.samples.meanAbs);
  if (better("mirroredMeanAbs")) v.notes.push("the layers look mirrored top to bottom to each other (the mean difference halves or better with one side's rows reversed): one side no longer stores a map's rows as Babylon does");
  if (better("invertedMeanAbs")) v.notes.push("the layers look inverted to each other (the mean difference halves or better with the core's depth as 1 - d): a reversed depth on one side");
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
      let entry = out.find((e) => e.step === m[1] && e.arm === arm && e.set === r.set);
      if (!entry) out.push((entry = { set: r.set, step: m[1], arm, counts: {} }));
      for (const s of r.states[arm]) {
        entry.counts[s.state] = (entry.counts[s.state] ?? 0) + 1;
        seen[arm].add(s.state);
      }
    }
  }
  const exercised = Object.fromEntries(["redrawn", "restored", "left"].map((s) => [s, { babylon: seen.babylon.has(s), core: seen.core.has(s) }]));
  return { steps: out, exercised };
}
