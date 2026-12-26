#!/usr/bin/env node
// The reference harness's shadow fixture (task H1, ruling R83; core-frame.md §3 f2): a project whose shadow maps on
// Babylon's path use only what the core frame draws at CM2, so the two renderers' cascade layers, spot maps and point
// faces can be compared layer by layer (`run.mjs --sets shadows`). This script makes every file of
// `fixtures/shadows3d/` but its README: the project, the scene, the materials and the cutout's texture (basic3d's disc,
// drawn there pixel by pixel).
//
//   node tools/render-core-frame/fixtures/shadows3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). It refuses a layout in
// which an object meant to be seen leaves the camera's frame at a harness station, an object meant to be out of view
// enters it, a local light's reach enters the view, a cascade holds no caster, a cascade boundary is straddled by none,
// or a sun caster is too small for the shadow tier's small-caster rule (`layoutProblems`). The README says what each
// object tests.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { encodePng } from "../png.mjs";
import { HARNESS_SHADOW_TIER_VALUES } from "../project.mjs";
import { DEFAULT_STATIONS, parseStations } from "../stations.mjs";
import { CAMERA, SUN_TRAVELS, decodeOwnPng, images, yawPitch } from "./basic3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./shadows3d/", import.meta.url));
export { CAMERA, SUN_TRAVELS };

// --- small maths ----------------------------------------------------------------------------------------------------

const deg = (d) => (d * Math.PI) / 180;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const r3 = (v) => Math.round(v * 1e3) / 1e3;
const r7 = (v) => Math.round(v * 1e7) / 1e7;

/** `v` turned by yaw then pitch (degrees), as basic3d.mjs `yawPitch(yaw, pitch)` turns it. */
function turn(v, yaw, pitch) {
  const p = deg(pitch), y = deg(yaw);
  const [x0, y0, z0] = v;
  const y1 = y0 * Math.cos(p) - z0 * Math.sin(p), z1 = y0 * Math.sin(p) + z0 * Math.cos(p);
  return [x0 * Math.cos(y) + z1 * Math.sin(y), y1, -x0 * Math.sin(y) + z1 * Math.cos(y)];
}

/** The yaw and pitch (degrees) that turn +Z to the unit vector `d` (a light shines along its node's +Z). */
function aim(d) {
  return { yaw: (Math.atan2(d[0], d[2]) * 180) / Math.PI, pitch: (Math.asin(-d[1]) * 180) / Math.PI };
}

/**
 * The scene camera's axes (the `scene` station): forward, up, and the screen's right (world +X for the unturned camera:
 * the engine is left-handed, instances3d.mjs `viewAt`, pinned against the engine's view matrix by its test).
 */
export function cameraAxes(yaw = 0, pitch = CAMERA.pitch) {
  return { forward: turn([0, 0, 1], yaw, pitch), up: turn([0, 1, 0], yaw, pitch), right: turn([1, 0, 0], yaw, pitch) };
}

/**
 * The world point at height `y` whose view depth from the scene camera is `depth`, `left` metres to the screen's left
 * (world -X: the camera looks along +Z, unturned, and its right is +X).
 */
export function atDepth(depth, left, y) {
  const p = deg(CAMERA.pitch);
  const z = CAMERA.position[2] + (depth + (y - CAMERA.position[1]) * Math.sin(p)) / Math.cos(p);
  return [r3(-left), y, r3(z)];
}

// --- the cascades -------------------------------------------------------------------------------------------------------

/** The shadow tier's cascades (project.mjs `HARNESS_SHADOW_TIER_VALUES`) and the lambda the engine gives them. */
export const CASCADES = Object.freeze({ count: HARNESS_SHADOW_TIER_VALUES.shadowCascades, distance: HARNESS_SHADOW_TIER_VALUES.shadowDistance, lambda: 0.8 });

/**
 * The view depths where each cascade ends, as Babylon splits them (`cascadedShadowGenerator.pure.js` `_splitFrustum`:
 * from the camera's near to the shadow distance, a blend of the logarithmic and the uniform split by `lambda`; the
 * engine's lambda 0.8, `shadowPasses.ts` 83, and its camera's near 0.1 and far 1000, `camera.ts` 42 and 43). The core
 * computes its splits for itself (F8, against Babylon's as its oracle): the layout leaves room around each boundary.
 */
export function cascadeSplits({ near = CAMERA.near, distance = CASCADES.distance, count = CASCADES.count, lambda = CASCADES.lambda } = {}) {
  const ratio = distance / near, range = distance - near, out = [];
  for (let i = 1; i <= count; i++) {
    const p = i / count, log = near * ratio ** p, uniform = near + range * p;
    out.push(lambda * (log - uniform) + uniform);
  }
  return out;
}

/**
 * The sun's small-caster rule on the shadow tier (`lighting.ts` `SMALL_CASTER`, ADR 0710: Unreal's radius threshold;
 * 0.04 at medium shadows): a caster whose bounding radius over its distance from the camera is under it casts no sun
 * shadow.
 */
export const SMALL_CASTER = 0.04;

// --- materials ----------------------------------------------------------------------------------------------------------

const MATERIAL = "myco.material@1";
/** The cutout's texture: basic3d's disc (alpha falling from 1 to 0, cut at 0.5), mips off. */
export const DISC = "textures/disc-nomips.png";

/** The material files: `materials/<name>.material.json` → its JSON. Every one is the lit shader, opaque or cutout. */
export function materials() {
  const m = {
    floor: { color: "#8a8a8a", roughness: 0.8 },
    caster: { color: "#d9822b", roughness: 0.5 },
    mover: { color: "#c0392b", roughness: 0.5 },
    mirrored: { color: "#7d5ba6", roughness: 0.5 },
    "two-sided": { color: "#3d8b6e", roughness: 0.6, doubleSided: true },
    cutout: { texture: `asset:${DISC}`, alphaMode: "cutout", alphaCutoff: 0.5, doubleSided: true, roughness: 0.5 },
    "non-caster": { color: "#2e6fb0", roughness: 0.5 },
    receiver: { color: "#c8c8c8", roughness: 0.9 },
  };
  return Object.fromEntries(Object.entries(m).map(([name, fields]) => [`materials/${name}.material.json`, { format: MATERIAL, ...fields }]));
}

// --- the scene --------------------------------------------------------------------------------------------------------

const QUAD = "builtin:quad", CUBE = "builtin:cube", SPHERE = "builtin:sphere", PLANE = "builtin:plane";

/** The local lights (behind the camera, out of its view: their light is not drawn by the core before CM4, ruling R78). */
export const SPOT = Object.freeze({ name: "Spot", position: [2.5, 4, -16], range: 7, spotAngle: 90 });
export const BULB = Object.freeze({ name: "Bulb", position: [-2.5, 1.5, -16], range: 3.5 });

/**
 * The scene's drawn objects: `{ id, name, group, mesh, material, position, rotation (yaw, pitch degrees), scale,
 * casts, receives, seen, sun, tests }`, in world space (every group at the origin, unturned). `seen`: in the camera's
 * frame at every harness station (else out of it at every one); `sun`: a sun caster the layout checks against the
 * cascades and the small-caster rule.
 */
export function objects() {
  const out = [];
  const add = (o) => out.push({ rotation: [0, 0], scale: [1, 1, 1], casts: true, receives: true, seen: true, sun: true, ...o });
  const [s0, s1, s2] = cascadeSplits();
  add({ id: "floor", name: "floor", group: null, mesh: PLANE, material: "floor", position: [0, 0, 0], scale: [4, 1, 4], casts: false, sun: false, tests: "a 40 × 40 m receiver that casts nothing: in no map, every map's shadows land on it (behind the camera too: the local lights')" });
  // The sun's casters, nearest first: every cascade holds some, and three straddle a boundary.
  add({ id: "near-caster", name: "near-caster", group: "cascades", mesh: CUBE, material: "caster", position: atDepth(1.4, 0.45, 1.9), rotation: [20, 0], scale: [0.25, 0.25, 0.25], tests: "cascade 0: a small cube floating 1.4 m from the camera" });
  add({ id: "straddle-0-1", name: "straddle-0-1", group: "cascades", mesh: CUBE, material: "caster", position: atDepth(s0, -0.45, 1.65), scale: [0.15, 0.15, 1.1], tests: `a bar along the view across the boundary of cascades 0 and 1 (${r3(s0)} m): drawn into both layers` });
  add({ id: "mid-caster", name: "mid-caster", group: "cascades", mesh: SPHERE, material: "caster", position: atDepth(4, 0.7, 1.2), scale: [0.5, 0.5, 0.5], tests: "cascade 1: a sphere" });
  add({ id: "straddle-1-2", name: "straddle-1-2", group: "cascades", mesh: CUBE, material: "caster", position: atDepth(s1, -1, 0.75), scale: [0.3, 0.3, 1.8], tests: `a bar across the boundary of cascades 1 and 2 (${r3(s1)} m)` });
  add({ id: "mover-sun", name: "mover-sun", group: "cascades", mesh: CUBE, material: "mover", position: atDepth(7.5, 0.4, 0.6), scale: [0.6, 0.6, 0.6], tests: "cascade 2: the cube the cache sequence moves (`run.mjs --sequence`): redrawn without it when it starts to move, restored with it drawn over while it moves, kept again once it settles" });
  add({ id: "cutout-caster", name: "cutout-caster", group: "cascades", mesh: QUAD, material: "cutout", position: atDepth(8.5, -1.6, 0.9), scale: [1.3, 1.3, 1.3], tests: "cascade 2: a two-sided card cut at alpha 0.5 (basic3d's disc): the alpha-tested depth, a round hole-edged shadow" });
  add({ id: "two-sided-caster", name: "two-sided-caster", group: "cascades", mesh: QUAD, material: "two-sided", position: atDepth(9.5, 1.9, 0.9), rotation: [180, 0], scale: [1.3, 1.3, 1.3], tests: "cascade 2: an opaque two-sided card turned away from the camera and the sun: only its back face meets the sun, so it casts only because it is two-sided" });
  add({ id: "mirrored-caster", name: "mirrored-caster", group: "cascades", mesh: CUBE, material: "mirrored", position: atDepth(10.5, 0, 0.6), rotation: [30, 0], scale: [-0.9, 0.9, 0.9], tests: "cascade 2: a cube scaled -1 in x: its winding turned round, its depth the same as unmirrored" });
  add({ id: "straddle-2-3", name: "straddle-2-3", group: "cascades", mesh: CUBE, material: "caster", position: atDepth(s2, -2.4, 0.5), scale: [0.5, 1, 3.5], tests: `a block across the boundary of cascades 2 and 3 (${r3(s2)} m)` });
  add({ id: "far-caster", name: "far-caster", group: "cascades", mesh: CUBE, material: "caster", position: atDepth(21, 3, 1), rotation: [15, 0], scale: [2, 2, 2], tests: "cascade 3: a 2 m cube 21 m out" });
  add({ id: "far-caster-2", name: "far-caster-2", group: "cascades", mesh: SPHERE, material: "caster", position: atDepth(31, -5, 2), scale: [4, 4, 4], tests: "cascade 3: a 4 m sphere 31 m out, near the shadow distance (40 m)" });
  add({ id: "offscreen-pillar", name: "offscreen-pillar", group: "cascades", mesh: CUBE, material: "caster", position: [20, 5, 0], scale: [0.6, 10, 0.6], seen: false, tests: "a 10 m pillar beyond the frame's left edge whose shadow falls into the view: a caster outside the camera's view kept in the cascades it shadows" });
  add({ id: "non-caster", name: "non-caster", group: "cascades", mesh: CUBE, material: "non-caster", position: atDepth(6.5, -2.1, 0.5), rotation: [-20, 0], scale: [0.7, 0.7, 0.7], casts: false, receives: false, sun: false, tests: "a cube that neither casts nor receives: in no map" });
  add({ id: "receiver-wall", name: "receiver-wall", group: "cascades", mesh: QUAD, material: "receiver", position: [0, 2, 17], scale: [9, 4, 1], casts: false, sun: false, tests: "a wall that receives and casts nothing, at the back, where the casters' shadows run" });
  // The local lights' bay, behind the camera: casters in the spot's cone and around the point light, and the mover.
  add({ id: "spot-caster", name: "spot-caster", group: "local-bay", mesh: CUBE, material: "caster", position: [2.5, 0.3, -16.2], rotation: [25, 0], scale: [0.6, 0.6, 0.6], seen: false, sun: false, tests: "the spot light's map: a cube under it" });
  add({ id: "spot-caster-2", name: "spot-caster-2", group: "local-bay", mesh: SPHERE, material: "caster", position: [3.4, 0.9, -15.4], scale: [0.5, 0.5, 0.5], seen: false, sun: false, tests: "the spot light's map: a sphere off its axis" });
  const b = BULB.position;
  add({ id: "point-caster-px", name: "point-caster-px", group: "local-bay", mesh: CUBE, material: "caster", position: [b[0] + 1.2, b[1], b[2]], scale: [0.4, 0.4, 0.4], seen: false, sun: false, tests: "the point light's +X face" });
  add({ id: "point-caster-nx", name: "point-caster-nx", group: "local-bay", mesh: SPHERE, material: "caster", position: [b[0] - 1.2, b[1], b[2]], scale: [0.5, 0.5, 0.5], seen: false, sun: false, tests: "the point light's -X face" });
  add({ id: "point-caster-py", name: "point-caster-py", group: "local-bay", mesh: CUBE, material: "caster", position: [b[0], b[1] + 1.2, b[2]], scale: [0.4, 0.4, 0.4], seen: false, sun: false, tests: "the point light's +Y face" });
  add({ id: "point-caster-pz", name: "point-caster-pz", group: "local-bay", mesh: CUBE, material: "cutout", position: [b[0], b[1], b[2] + 1.2], scale: [0.6, 0.6, 0.6], seen: false, sun: false, tests: "the point light's +Z face: a cutout cube (the alpha-tested distance)" });
  add({ id: "point-caster-nz", name: "point-caster-nz", group: "local-bay", mesh: CUBE, material: "mirrored", position: [b[0], b[1], b[2] - 1.2], scale: [-0.4, 0.4, 0.4], seen: false, sun: false, tests: "the point light's -Z face: a mirrored cube; the -Y face holds nothing (the floor casts nothing): a cleared face" });
  add({ id: "mover-local", name: "mover-local", group: "local-bay", mesh: CUBE, material: "mover", position: [0, 0.8, -15.5], scale: [0.35, 0.35, 0.35], seen: false, sun: false, tests: "the cube the cache sequence moves in the point light's +X face and the spot light's cone: its face's cache restored while it moves, the spot map drawn whole" });
  return out;
}

/** The groups (Transform-only parents at the origin), in the order the scene lists them. */
const GROUPS = ["cascades", "local-bay"];

const transform = (position, rotation, scale) => {
  const data = {};
  if (position && position.some((v) => v !== 0)) data.position = position;
  if (rotation && (rotation[0] !== 0 || rotation[1] !== 0)) data.rotation = yawPitch(rotation[0], rotation[1]);
  if (scale && scale.some((v) => v !== 1)) data.scale = scale;
  return { type: "engine.Transform", data };
};

/** The scene file's JSON. */
export function scene() {
  const sun = aim(SUN_TRAVELS);
  const nodes = [
    { id: "camera", name: "Camera", components: [transform(CAMERA.position, [0, CAMERA.pitch]), { type: "engine.Camera", data: { projection: "perspective", fieldOfView: CAMERA.fieldOfView } }, { type: "engine.PostProcessing", data: {} }] },
    { id: "sun", name: "Sun", components: [transform([0, 6, 0], [r7(sun.yaw), r7(sun.pitch)]), { type: "engine.Light", data: { type: "directional", color: [1, 0.96, 0.9, 1], intensity: 1.4, castShadows: true, shadowQuality: "pcf" } }] },
    { id: "spot", name: SPOT.name, components: [transform(SPOT.position, [0, 90]), { type: "engine.Light", data: { type: "spot", color: [1, 0.85, 0.7, 1], intensity: 3, range: SPOT.range, spotAngle: SPOT.spotAngle, castShadows: true, shadowQuality: "pcf" } }] },
    { id: "bulb", name: BULB.name, components: [transform(BULB.position), { type: "engine.Light", data: { type: "point", color: [0.8, 0.9, 1, 1], intensity: 3, range: BULB.range, castShadows: true } }] },
    { id: "ambient", name: "Ambient Light", components: [transform(), { type: "engine.Light", data: { type: "ambient", intensity: 0.3 } }] },
    // No image-based light, as basic3d (its README cites the lines): an Environment with no map and intensity 0.
    { id: "environment", name: "Environment", components: [transform(), { type: "engine.Environment", data: { map: "", intensity: 0, skybox: false } }] },
  ];
  for (const g of GROUPS) nodes.push({ id: g, name: g, components: [transform()] });
  for (const o of objects()) {
    const node = { id: o.id, name: o.name };
    if (o.group) node.parent = o.group;
    node.components = [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: o.mesh, material: `asset:materials/${o.material}.material.json`, castShadows: o.casts, receiveShadows: o.receives } }];
    nodes.push(node);
  }
  return { format: "myco.scene@5", nodes };
}

/** project.json: as basic3d's; no bootstrap and no graphics (the harness starts its World paused and adds its tiers). */
export function project() {
  return {
    name: "Render core fixture: shadows 3D",
    display: { width: 1280, height: 720, backgroundColor: "#6d7f94" },
    time: { fixedDeltaTime: 1 / 60 },
    render: { sortingLayers: ["Default"], pixelsPerUnit: 100 },
    autoload: [],
  };
}

// --- the layout check ---------------------------------------------------------------------------------------------------

const SHAPE = { [QUAD]: "quad", [CUBE]: "box", [SPHERE]: "ball", [PLANE]: "plane" };

/** Points of an object's unit shape the layout looks at: a box's corners, a quad's, a ball's six poles. */
function corners(shape) {
  const h = 0.5;
  if (shape === "quad") return [[-h, -h, 0], [h, -h, 0], [h, h, 0], [-h, h, 0]];
  if (shape === "plane") return [[-5, 0, -5], [5, 0, -5], [5, 0, 5], [-5, 0, 5]];
  if (shape === "ball") return [[h, 0, 0], [-h, 0, 0], [0, h, 0], [0, -h, 0], [0, 0, h], [0, 0, -h]];
  const out = [];
  for (const x of [-h, h]) for (const y of [-h, h]) for (const z of [-h, h]) out.push([x, y, z]);
  return out;
}

/** An object's point `p` (its own space) in the world: scaled, turned, moved. */
const place = (o, p) => add(turn([p[0] * o.scale[0], p[1] * o.scale[1], p[2] * o.scale[2]], o.rotation[0], o.rotation[1]), o.position);

/** An object's bounding radius (its unit shape's, scaled by its largest axis). */
export function radius(o) {
  const k = Math.max(...o.scale.map(Math.abs));
  return { quad: Math.SQRT1_2, ball: 0.5, box: Math.sqrt(3) / 2, plane: 5 * Math.SQRT2 }[SHAPE[o.mesh]] * k;
}

/** Where the sun puts the shadow of an object's top centre on the floor. */
export function shadowTip(o) {
  const top = place(o, [0, 0.5, 0]);
  return add(top, scale(SUN_TRAVELS, top[1] / -SUN_TRAVELS[1]));
}

/** Each object's view depths (smallest and largest over its points) at the scene station. */
export function viewDepths(o) {
  const { forward } = cameraAxes();
  const d = corners(SHAPE[o.mesh]).map((c) => dot(sub(place(o, c), CAMERA.position), forward));
  return { min: Math.min(...d), max: Math.max(...d) };
}

/** The frustum's planes at a station, inward normals through the camera: `{ n, d }` with `dot(n, p) + d >= 0` inside. */
function frustum(s) {
  const yaw = s.yaw, pitch = CAMERA.pitch + s.pitch;
  const { forward, up, right } = cameraAxes(yaw, pitch);
  const tanV = Math.tan(deg(CAMERA.fieldOfView) / 2), tanH = tanV * CAMERA.aspect;
  const planes = [
    { n: forward, d: -dot(forward, CAMERA.position) - CAMERA.near },
    ...[[right, tanH], [scale(right, -1), tanH], [up, tanV], [scale(up, -1), tanV]].map(([axis, t]) => {
      const n = sub(scale(forward, t), axis); // inward: the side plane leans in toward the forward axis
      const l = Math.hypot(...n);
      return { n: scale(n, 1 / l), d: -dot(scale(n, 1 / l), CAMERA.position) };
    }),
  ];
  return { planes, forward, up, right, tanV, tanH };
}

/**
 * Where the layout fails at `stations`: an object meant to be seen with a point outside the frame (with `margin`, a
 * share of the half-size, to spare), an object meant to be out of view with a point inside it, a local light's reach
 * (its range's ball) entering the view, a cascade (by Babylon's splits, `cascadeSplits`) that no sun caster reaches
 * into, a boundary no caster straddles, or a sun caster under the small-caster rule (with half again to spare). The
 * floor and the wall are left out of the frame test (they fill the frame's back and bottom). Returns sentences.
 */
export function layoutProblems(list = objects(), stations = parseStations(DEFAULT_STATIONS.join(",")), margin = 0.03) {
  const problems = [];
  for (const s of stations) {
    const f = frustum(s);
    for (const o of list) {
      if (o.mesh === PLANE || o.id === "receiver-wall") continue;
      const pts = corners(SHAPE[o.mesh]).map((c) => place(o, c));
      const inFrame = (p, m) => {
        const v = sub(p, CAMERA.position), z = dot(v, f.forward);
        return z > CAMERA.near && Math.abs(dot(v, f.right)) / z <= f.tanH * (1 - m) && Math.abs(dot(v, f.up)) / z <= f.tanV * (1 - m);
      };
      if (o.seen && !pts.every((p) => inFrame(p, margin))) problems.push(`${s.name}: ${o.name} leaves the frame`);
      if (!o.seen && pts.some((p) => inFrame(p, -margin))) problems.push(`${s.name}: ${o.name} is meant to be out of view but enters the frame`);
      if (!o.seen && o.sun && !inFrame(shadowTip(o), margin)) problems.push(`${s.name}: the shadow of ${o.name}'s top does not fall in the frame`);
    }
    for (const light of [SPOT, BULB]) {
      const outside = f.planes.some((pl) => dot(pl.n, light.position) + pl.d < -light.range);
      if (!outside) problems.push(`${s.name}: the ${light.name} light's reach (${light.range} m) enters the view`);
    }
  }
  const splits = cascadeSplits();
  const sun = list.filter((o) => o.sun && o.casts && o.seen);
  splits.forEach((end, k) => {
    const start = k ? splits[k - 1] : CAMERA.near;
    if (!sun.some((o) => { const d = viewDepths(o); return d.max > start && d.min < end; })) problems.push(`cascade ${k} (${r3(start)} to ${r3(end)} m) holds no sun caster`);
    if (k < splits.length - 1 && !sun.some((o) => { const d = viewDepths(o); return d.min < end - 0.1 && d.max > end + 0.1; })) problems.push(`no sun caster straddles the boundary of cascades ${k} and ${k + 1} (${r3(end)} m)`);
  });
  for (const o of list.filter((x) => x.sun && x.casts)) {
    const r = radius(o) / Math.hypot(...sub(o.position, CAMERA.position));
    if (r < SMALL_CASTER * 1.5) problems.push(`${o.name} is too small to cast a sun shadow on the shadow tier (radius over distance ${r3(r)}, the rule ${SMALL_CASTER})`);
  }
  return problems;
}

// --- the files --------------------------------------------------------------------------------------------------------

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** Every file the script makes: project path → its bytes (a Buffer) or text. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  const disc = images().disc;
  out.set(DISC, encodePng(disc.width, disc.height, disc.rgba));
  out.set(`${DISC}.meta.json`, json({ format: "myco.import@1", wrap: "repeat", filter: "linear", mipmaps: false }));
  return out;
}

/** The files under `dir` that differ from what the script makes (a PNG is compared by its pixels, not its bytes). */
export async function differences(dir = FIXTURE_DIR) {
  const out = [];
  for (const [path, want] of files()) {
    const full = join(dir, path);
    if (!existsSync(full)) {
      out.push(`${path}: missing`);
      continue;
    }
    const have = readFileSync(full);
    if (path.endsWith(".png")) {
      const [a, b] = [await decodeOwnPng(have), await decodeOwnPng(want)];
      if (a.width !== b.width || a.height !== b.height || !Buffer.from(a.rgba).equals(Buffer.from(b.rgba))) out.push(`${path}: other pixels`);
    } else if (have.toString("utf8").replaceAll("\r\n", "\n") !== String(want)) out.push(`${path}: other text`);
  }
  return out;
}

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[shadows3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[shadows3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  for (const [path, data] of files()) {
    const full = join(FIXTURE_DIR, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
  console.log(`[shadows3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
