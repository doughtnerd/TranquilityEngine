// The scene reference (task H6, ruling R107): for a fixture whose casters are the engine's built-in shapes, the depth
// each captured shadow layer must hold, worked out in Node from the scene file, the poses the capture held, the lights
// and each map's projection as the core states it (reference/views.mjs), by rays against the shapes
// (reference/rays.mjs). It owes nothing to either renderer.
//
// What the reference reads:
// - the scene file (`scenes/<name>.scene.json`) and its materials: every MeshRenderer's built-in mesh, scale, whether
//   it casts, its material's `doubleSided`, `alphaMode` "cutout", `alphaCutoff` and texture (an RGBA PNG of the
//   project); every Light's type, pose, range, spot angle, biases (`shadowBias` 0.0005, `shadowNormalBias` 0.02,
//   `shadowSoftness` 0.3 and `shadowArea` 20 when unset: `src/engine/render/components.ts` 281 to 296), the Camera's
//   field of view, near and far;
// - the capture: `held.scene` (every MeshRenderer node's world position and rotation at the captured frame: the movers
//   where the sequence put them), `held.cameras[0]` (the camera's pose), `held.canvas` (the aspect), `shadowScene.tier`
//   (cascades, shadow distance, the small-caster threshold by `shadows`: `lights/cascadedLights.ts` `SMALL_CASTER`), the
//   layer's size (each map's size is the core's to choose: a kind's maps are all at the tier's);
// - the run's order of captures in each load and set: a cascade keeps a view drawn at an earlier camera pose while it
//   holds (views.mjs `CascadePlacement`), so the cascades are placed capture by capture from the set's first, and a
//   `drawn` step's away pose (the camera 60 m back, shadows/lib.mjs `SEQUENCE_OFFSETS`) is placed before its capture.
//
// Assumed (said in the report): the cascade cache starts empty when a shadow set starts (the harness switches the tier
// to the set's own: the planner's slots are made again), and nothing moves between captures but what the harness moves.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeOwnPng } from "../fixtures/basic3d.mjs";
import { frustumPlanes, rotate, worldMatrix } from "./matrix.mjs";
import { castMap } from "./rays.mjs";
import { CascadePlacement, LOCAL_SHADOW_NEAR, bigEnough, boxInPlanes, cascade, cascadeNormalBias, cascadePlanes, casterBox, fitDirectionalShadow, followedCamera, kernelTexels, layerBigEnough, plainReach, lightDirection, splitNear, plainView, pointFace, shadowMaxZ, shadowedSides, splits, spotView, CASCADE_GUARD, CASCADE_LAMBDA } from "./views.mjs";

const f32 = Math.fround;
/** The engine's built-in meshes (TypeScript Node runs with its types stripped): the triangles the engine uploads. */
const BUILTIN = new URL("../../../src/engine/scene/builtinMeshes.ts", import.meta.url).href;

/** `lights/cascadedLights.ts` `SMALL_CASTER`: the cascades' small-caster threshold by the tier's shadow quality. */
export const SMALL_CASTER = Object.freeze({ off: 0, low: 0.06, medium: 0.04, high: 0.02, ultra: 0.01 });
/** The Light component's shadow defaults (`components.ts` 281 to 296). */
export const LIGHT_DEFAULTS = Object.freeze({ shadowBias: 0.0005, shadowNormalBias: 0.02, shadowSoftness: 0.3, shadowArea: 20, range: 10, spotAngle: 30 });
/** The Camera component's defaults (`render/camera.ts` 41 to 43). */
export const CAMERA_DEFAULTS = Object.freeze({ fieldOfView: 60, near: 0.1, far: 1000 });
/** Where a `drawn` step holds the camera before its capture (shadows/lib.mjs `SEQUENCE_OFFSETS.camera`). */
export const AWAY = Object.freeze([0, 0, -60]);

const component = (node, type) => node.components?.find((c) => c.type === type)?.data ?? null;
const asset = (ref) => String(ref ?? "").replace(/^asset:/, "");

/** A node's pose in the world from the scene file: parents composed (position, rotation, scale). */
function filePose(nodes, node) {
  const t = component(node, "engine.Transform") ?? {};
  let p = t.position ?? [0, 0, 0], q = fileRotation(t.rotation ?? [0, 0, 0, 1]), s = t.scale ?? [1, 1, 1];
  const parent = node.parent ? nodes.find((n) => n.id === node.parent) : null;
  if (!parent) return { p, q, s };
  const up = filePose(nodes, parent);
  const turned = rotate(up.q, [p[0] * up.s[0], p[1] * up.s[1], p[2] * up.s[2]]);
  p = [up.p[0] + turned[0], up.p[1] + turned[1], up.p[2] + turned[2]];
  q = mulQ(up.q, q);
  s = [s[0] * up.s[0], s[1] * up.s[1], s[2] * up.s[2]];
  return { p, q, s };
}

/**
 * A rotation as the scene loader reads it (src/engine/scene/SceneLoader.ts `rotationFromFile`, 522 to 527): a
 * quaternion normalised (`Quaternion.normalize`: each part over `Math.hypot` of the four). The file's decimals are not
 * a unit quaternion (0.7071068 twice), and the World stores what the loader made (as f32: matrix.mjs `worldMatrix`).
 * Euler degrees or one angle are not read here: the fixture writes quaternions.
 */
function fileRotation(a) {
  if (!Array.isArray(a) || a.length < 4) throw new Error(`a rotation the reference does not read (Euler degrees or an angle): ${JSON.stringify(a)}`);
  const l = Math.hypot(a[0], a[1], a[2], a[3]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l, a[3] / l];
}

function mulQ(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

/** The mesh's own box `[minx, miny, minz, maxx, maxy, maxz]` from its positions. */
function meshBox(positions) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) for (let a = 0; a < 3; a++) {
    b[a] = Math.min(b[a], positions[i + a]);
    b[a + 3] = Math.max(b[a + 3], positions[i + a]);
  }
  return b;
}

/**
 * The scene a reference is worked out from: `{ casters, lights, camera, notes }`. `casters` every MeshRenderer that
 * casts (`{ id, name, positions, normals, uvs, indices, local, scale, pose, twoSided, cutout }`), `lights` every Light
 * that casts (`{ name, type, pose, range, angle, depthBias, normalBias, softness, area }`). Throws for a caster whose mesh
 * is not built in (the reference knows only the built-in shapes).
 */
export async function loadScene(projectDir, sceneFile) {
  const scene = JSON.parse(readFileSync(join(projectDir, sceneFile), "utf8"));
  const { builtinMeshData } = await import(BUILTIN);
  const nodes = scene.nodes ?? [];
  const casters = [], lights = [], notes = [];
  const textures = new Map();
  let camera = { ...CAMERA_DEFAULTS };
  for (const node of nodes) {
    const cam = component(node, "engine.Camera");
    if (cam) camera = { fieldOfView: cam.fieldOfView ?? CAMERA_DEFAULTS.fieldOfView, near: cam.near ?? CAMERA_DEFAULTS.near, far: cam.far ?? CAMERA_DEFAULTS.far };
    const light = component(node, "engine.Light");
    if (light && light.castShadows && light.type !== "ambient") {
      const d = { ...LIGHT_DEFAULTS, ...light };
      lights.push({ name: node.name, type: light.type, pose: filePose(nodes, node), range: d.range, angle: (Math.min(Math.max(d.spotAngle, 1), 179) * Math.PI) / 180, depthBias: d.shadowBias, normalBias: d.shadowNormalBias, softness: d.shadowSoftness, area: d.shadowArea });
    }
    const r = component(node, "engine.MeshRenderer");
    if (!r || r.castShadows === false) continue;
    const mesh = String(r.mesh ?? "");
    if (!mesh.startsWith("builtin:")) throw new Error(`${node.name} casts with the mesh "${mesh}": the scene reference knows only the built-in shapes`);
    const data = builtinMeshData(mesh.slice("builtin:".length));
    const material = r.material ? JSON.parse(readFileSync(join(projectDir, asset(r.material)), "utf8")) : {};
    let cutout = null;
    if (material.alphaMode === "cutout") {
      const file = asset(material.texture);
      if (!textures.has(file)) textures.set(file, await decodeOwnPng(readFileSync(join(projectDir, file))));
      cutout = { image: textures.get(file), cutoff: material.alphaCutoff ?? 0.5 };
    }
    if (material.alphaMode && !["opaque", "cutout"].includes(material.alphaMode)) notes.push(`${node.name}: a ${material.alphaMode} material casts nothing in the core's maps; left out`);
    else casters.push({ id: casters.length, name: node.name, positions: data.positions, normals: data.normals, uvs: data.uvs, indices: data.indices, local: meshBox(data.positions), pose: filePose(nodes, node), twoSided: !!material.doubleSided, cutout });
  }
  return { casters, lights, camera, notes };
}

/** `held.scene`'s lines (`name:x,y,z,qx,qy,qz,qw`) as a map of name to `{ p, q }`. */
export function heldPoses(lines = []) {
  const out = new Map();
  for (const line of lines) {
    const at = line.lastIndexOf(":");
    const v = line.slice(at + 1).split(",").map(Number);
    out.set(line.slice(0, at), { p: v.slice(0, 3), q: v.slice(3, 7) });
  }
  return out;
}

/** The casters at a capture's poses: each with its f32 world matrix and its world box. */
export function placeCasters(scene, poses) {
  return scene.casters.map((c) => {
    const held = poses.get(c.name);
    const world = worldMatrix(held?.p ?? c.pose.p, held?.q ?? c.pose.q, c.pose.s);
    const [lo, hi] = casterBox([{ local: c.local, world }]);
    return { ...c, world, box: [...lo, ...hi] };
  });
}

/** A light's place and way as the core's light row holds them (f32): its node's +Z axis, normalised (`lightRows.ts`). */
export function lightRow(light) {
  const m = worldMatrix(light.pose.p, light.pose.q, light.pose.s);
  const len = Math.hypot(m[8], m[9], m[10]);
  return { position: [f32(m[12]), f32(m[13]), f32(m[14])], direction: [f32(m[8] / len), f32(m[9] / len), f32(m[10] / len)], range: f32(light.range), angle: f32(light.angle) };
}

/** The camera at a capture (`held.cameras[0]`, `held.canvas`), moved by `offset`: views.mjs `followedCamera`'s. */
export function captureCamera(scene, held, offset = [0, 0, 0]) {
  const c = held.cameras?.[0];
  if (!c) throw new Error("the capture held no camera");
  const aspect = held.canvas ? held.canvas.width / held.canvas.height : 16 / 9;
  return followedCamera({ position: [c.position[0] + offset[0], c.position[1] + offset[1], c.position[2] + offset[2]], rotation: c.rotation, fov: scene.camera.fieldOfView, aspect, near: scene.camera.near, far: scene.camera.far });
}

/** The tier's shadow values a capture recorded: cascades, distance, threshold. */
function tierOf(capture) {
  const t = capture.shadowScene?.tier ?? {};
  return { cascades: Math.max(1, t.shadowCascades ?? 4), distance: t.shadowDistance ?? 40, threshold: f32(SMALL_CASTER[t.shadows] ?? 0), cascading: (t.shadowCascades ?? 4) > 1 };
}

/** Each cascade's wanted view for the camera `cam`, the casters `placed` and the sun `sun` (mod.rs 960 to 1050). */
function wantedCascades(cam, placed, sun, tier, size) {
  const maxZ = shadowMaxZ(tier.distance, cam.near, cam.far);
  const parts = splits(cam.near, cam.far, maxZ, CASCADE_LAMBDA, tier.cascades);
  const box = casterBox(placed.map((c) => ({ local: c.local, world: c.world })));
  const dir = lightDirection(lightRow(sun).direction);
  return parts.map((split) => cascade(cam, { split, lightDir: dir, mapSize: size, casters: box, pcss: false, guard: true }));
}

/**
 * The cascades each capture of a cascading shadow set drew with: the cache placed capture by capture in each arm, load
 * and set (`captures` in the order the run made them; a `drawn` step's away pose placed before its capture). Returns a
 * map of capture (the object) to its list of cascades (views.mjs `cascade`'s answers), and `notes`.
 */
export function cascadeHistory(scene, captures, sizeOf = () => 1024) {
  const out = new Map();
  const sun = scene.lights.find((l) => l.type === "directional");
  if (!sun) return out;
  const groups = new Map();
  for (const c of captures) {
    if (!Array.isArray(c.shadowLayers) || !c.held) continue;
    if (!tierOf(c).cascading) continue;
    const k = `${c.arm}\n${c.load}\n${c.set}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  for (const list of groups.values()) {
    const tier = tierOf(list[0]);
    const size = sizeOf(list[0]);
    const kept = Array.from({ length: tier.cascades }, () => ({ place: new CascadePlacement(), drawn: null }));
    const placeAt = (cam, placed) => {
      wantedCascades(cam, placed, sun, tier, size).forEach((want, i) => {
        const stays = kept[i].place.place({ view: want.view, centre: want.centre, radius: want.max[0] / (1 + CASCADE_GUARD), near: want.min[2], far: want.max[2], casters: want.casters, clamped: true });
        if (!stays || !kept[i].drawn) kept[i].drawn = want;
      });
    };
    for (const c of list) {
      const placed = placeCasters(scene, heldPoses(c.held.scene));
      if (c.step === "drawn") placeAt(captureCamera(scene, c.held, AWAY), placed);
      placeAt(captureCamera(scene, c.held), placed);
      out.set(c, kept.map((k) => k.drawn));
    }
  }
  return out;
}

/**
 * The cache sequence's steps at which the movers are moving by the core's rule (moved within their settle frames:
 * shadows/lib.mjs `SEQUENCE_STEPS`; `still` is the first frame after they stopped, inside the settle frames).
 */
export const MOVING_STEPS = Object.freeze(["enter", "restore", "next", "still"]);

/**
 * Whether the caster `c` is a mover at `capture` (the core's caster rows' `moving` bit): a node the sequence moves
 * (shadows/lib.mjs `MOVERS`, the name prefix "mover") at a step of `MOVING_STEPS`. A cascade draws it in its moving
 * pass, which tests the camera's shadowed sides; at the stations and at `drawn` and `settled` it is still.
 */
export function movingAt(capture, c) {
  return c.name.startsWith("mover") && MOVING_STEPS.includes(capture.step);
}

/**
 * Which of a cascade layer's passes its reference follows, besides the scene and the layer's placement: `"whole"` when
 * the frame redrew the layer whole (cleared, no movers drawn over it: the capture's `state`, which says which passes
 * the cache chose, not what they drew), where its movers are held by the box alone; `"moving"` at a step the movers
 * move at, where the moving pass culls them by the camera's shadowed sides too; `"still"` otherwise. Two captures of
 * one scene, camera and placement share a reference only when this is the same: the two renderers' differ (Babylon
 * redraws every layer whole).
 */
export function cascadePasses(capture, layer) {
  if (layer.state?.state === "redrawn" && layer.state.movers === false) return "whole";
  return MOVING_STEPS.includes(capture.step) ? "moving" : "still";
}

/**
 * The reference of one captured layer (`layer`: a resolved shadow layer, shadows/lib.mjs: `map`, `light`, `cascade`,
 * `face`, `width`, `height`) of `capture`: `{ reference: { depth, id }, encoding, names, view, notes }`, or null when
 * the reference does not judge it (an unlit slot, a light the scene file does not list). `cascades`:
 * `cascadeHistory`'s. A cascade holds one map whatever the cache's history (R113): every still caster its box holds,
 * and the movers its moving pass draws over it (the box and the camera's shadowed sides).
 */
export function layerReference(scene, capture, layer, cascades) {
  const light = scene.lights.find((l) => l.name === layer.light);
  if (!light || layer.unread) return null;
  const tier = tierOf(capture);
  const placed = placeCasters(scene, heldPoses(capture.held?.scene));
  const names = scene.casters.map((c) => c.name);
  const row = lightRow(light);
  // a sun's: a local light's map holds its casters' projected depth with no bias (rays.mjs, R162)
  const depthBias = f32(light.depthBias), nb = f32(light.normalBias);
  const size = layer.width;
  // a sun's normal bias moves Babylon's casters (ADR 0688 lines 75 to 80); the core's maps hold them where they are, and
  // its receiver has the bias (K126), so each side is judged against its own
  const normalBias = (scaleX) => (capture.arm === "core" ? 0 : f32(cascadeNormalBias(nb, scaleX, size, kernelTexels(light.softness))));
  const notes = [];
  let view, objects;
  if (layer.map === "shadow.cascades") {
    const drawn = cascades?.get(capture)?.[layer.cascade];
    if (!drawn) return null;
    const cam = captureCamera(scene, capture.held);
    const sides = shadowedSides(cam, row.direction);
    const box = cascadePlanes(drawn.transform);
    // R113 and R113a, one scene, one map: a cascade layer holds every caster its box holds (cascades.rs: the box's six
    // planes alone) that the layer's small-caster rule keeps (`layerBigEnough`: at the cascade's near split, not the
    // camera's eye), whichever pass drew it: still, moving or whole. The camera's shadowed sides cull the movers of
    // the moving pass alone: a mover at a moving step when the frame drew movers over the layer; a layer the frame
    // redrew whole (cleared, no movers drawn over it: the capture's `state`, which says which passes the cache chose,
    // not what they drew) holds its movers by the box
    const passes = cascadePasses(capture, layer);
    const moving = (c) => passes === "moving" && movingAt(capture, c);
    const near = splitNear(cam, tier.distance, tier.cascades, layer.cascade);
    objects = placed.filter((c) => boxInPlanes(c.box, box) && layerBigEnough(c.box, near, tier.threshold)
      && (!moving(c) || boxInPlanes(c.box, sides)));
    view = { transform: drawn.transform, encoding: "cascade", depthBias, normalBias: normalBias(drawn.projection[0]), light: { direction: lightDirection(row.direction) } };
  } else if (layer.map === "shadow.plain") {
    const cam = captureCamera(scene, capture.held);
    const area = f32(light.area) > 1 ? f32(light.area) : 1;
    const fit = fitDirectionalShadow({ eye: cam.eye, forward: [cam.view[2], cam.view[6], cam.view[10]], tanV: 1 / cam.sy, aspect: cam.sy / cam.sx, distance: plainReach(1 / cam.sy, cam.sy / cam.sx, tier.distance, area), maxWidth: area, direction: row.direction, mapSize: size });
    const plain = plainView(fit.centre, fit.half, area, row.direction);
    objects = placed.filter((c) => boxInPlanes(c.box, cascadePlanes(plain.transform)) && bigEnough(c.box, cam.eye, tier.threshold));
    view = { transform: plain.transform, encoding: "plain", depthBias, normalBias: normalBias(1 / fit.half), light: { direction: plain.direction } };
  } else if (layer.map === "shadow.spot") {
    const spot = spotView(row.position, row.direction, row.angle, LOCAL_SHADOW_NEAR, row.range);
    // the casters inside the view (mod.rs 1325: `box_in_planes` of the frustum's six planes)
    objects = placed.filter((c) => boxInPlanes(c.box, frustumPlanes(spot.transform)));
    view = { transform: spot.transform, encoding: "spot" };
  } else if (layer.map === "shadow.point") {
    const face = pointFace(row.position, layer.face, LOCAL_SHADOW_NEAR, row.range);
    objects = placed.filter((c) => boxInPlanes(c.box, frustumPlanes(face.transform)));
    view = { transform: face.transform, encoding: "point" };
  } else return null;
  const reference = castMap(view, objects, layer.width, layer.height);
  return { reference, encoding: view.encoding, names, view, notes };
}
