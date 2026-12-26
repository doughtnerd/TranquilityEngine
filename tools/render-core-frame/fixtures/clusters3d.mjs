#!/usr/bin/env node
// The reference harness's cluster fixture (task S0d-2, for D8b′; core-frame.md §3 f3): one cluster mesh (ADR 0781: the
// engine's virtualised geometry) drawn twice, under the cascaded sun, on a plain ground, so the two renderers' cluster
// cuts, their shadow views and their G-buffers can be compared. This script makes every file of `fixtures/clusters3d/`
// but its README: the project, the scene, the materials and the cluster mesh's source (`models/ridge.obj`, a bumpy
// strip drawn here by formula) with its import settings (`clusters` on).
//
//   node tools/render-core-frame/fixtures/clusters3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). The cluster pages are not
// stored here: `npm run export` builds them from the OBJ through the engine's own builder (`bakeModelFile` →
// `buildClusterMesh`, src/engine/models/parse.ts, models/clusters/index.ts) into `models/ridge.obj.mycoclusters`, which
// is what the player reads; a raw project folder draws the classic level instead (meshClusters.ts warns). The layout
// check (`clusterCut`) runs that same builder in Node, through the engine's TypeScript hooks (src/server/tsLoader.mjs,
// as tools/partition.mjs and tools/build-mesh-fields.mjs load it), and computes from the built DAG which clusters each
// station draws, by the cluster pass's rule.
//
// The module also exports the small helpers the other S0d fixtures share (crowds3d, static3d, impostor3d): the camera,
// turns and frames, the scene's nodes, the files' writing and comparing, and the engine's loading.
import * as nodeModule from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { DEFAULT_STATIONS, parseStations } from "../stations.mjs";
import { CAMERA, SUN_TRAVELS, yawPitch } from "./basic3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./clusters3d/", import.meta.url));
export { CAMERA, SUN_TRAVELS, yawPitch };

// --- shared helpers (crowds3d, static3d and impostor3d import these) ------------------------------------------------

export const deg = (d) => (d * Math.PI) / 180;
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const length = (a) => Math.hypot(a[0], a[1], a[2]);
export const r3 = (v) => Math.round(v * 1e3) / 1e3;
export const r7 = (v) => Math.round(v * 1e7) / 1e7;

/** `v` turned by yaw then pitch (degrees), as basic3d.mjs `yawPitch(yaw, pitch)` turns it (the engine's x y z w quaternion). */
export function turn(v, yaw, pitch = 0) {
  const p = deg(pitch), y = deg(yaw);
  const [x0, y0, z0] = v;
  const y1 = y0 * Math.cos(p) - z0 * Math.sin(p), z1 = y0 * Math.sin(p) + z0 * Math.cos(p);
  return [x0 * Math.cos(y) + z1 * Math.sin(y), y1, -x0 * Math.sin(y) + z1 * Math.cos(y)];
}

/** The yaw and pitch (degrees) that turn +Z to the unit vector `d` (a light shines along its node's +Z). */
export function aim(d) {
  return { yaw: (Math.atan2(d[0], d[2]) * 180) / Math.PI, pitch: (Math.asin(-d[1]) * 180) / Math.PI };
}

/** The harness's stations (stations.mjs `DEFAULT_STATIONS`: `scene` and `yaw15`). */
export const STATIONS = parseStations(DEFAULT_STATIONS.join(","));

/**
 * The camera's view at a station (page.mjs `holdStation`: the authored camera turned about the world's vertical by the
 * station's yaw, its pitch added): `{ eye, forward, up, right, tanV, tanH, near }`, `right` the screen's right (the
 * camera's +X: left-handed, instances3d.mjs `viewAt`). `camera` defaults to basic3d's.
 */
export function view(station, camera = CAMERA) {
  const yaw = (camera.yaw ?? 0) + station.yaw, pitch = camera.pitch + station.pitch;
  const tanV = Math.tan(deg(camera.fieldOfView) / 2);
  return { eye: camera.position, forward: turn([0, 0, 1], yaw, pitch), up: turn([0, 1, 0], yaw, pitch), right: turn([1, 0, 0], yaw, pitch), tanV, tanH: tanV * camera.aspect, near: camera.near, fieldOfView: camera.fieldOfView };
}

/** Whether the world point `p` is in the frame of view `v`, with `margin` (a share of the half-size) to spare. */
export function inFrame(v, p, margin = 0) {
  const d = sub(p, v.eye), z = dot(d, v.forward);
  return z > v.near && Math.abs(dot(d, v.right)) / z <= v.tanH * (1 - margin) && Math.abs(dot(d, v.up)) / z <= v.tanV * (1 - margin);
}

/** The view's planes, inward (`dot(n, p) + d >= 0` inside): near and the four sides. */
export function planes(v) {
  const side = (axis, t) => {
    const n = sub(scale(v.forward, t), axis);
    const k = 1 / length(n);
    return { n: scale(n, k), d: -dot(scale(n, k), v.eye) };
  };
  return [{ n: v.forward, d: -dot(v.forward, v.eye) - v.near }, side(v.right, v.tanH), side(scale(v.right, -1), v.tanH), side(v.up, v.tanV), side(scale(v.up, -1), v.tanV)];
}

/** Whether the world box `[minX, minY, minZ, maxX, maxY, maxZ]` reaches inside every plane (the cluster pass's `inPlanes`). */
export function boxReaches(pl, b) {
  return pl.every(({ n, d }) => n[0] * (n[0] >= 0 ? b[3] : b[0]) + n[1] * (n[1] >= 0 ? b[4] : b[1]) + n[2] * (n[2] >= 0 ? b[5] : b[2]) + d + 0.001 >= 0);
}

/** A point of an object's own space in the world: scaled, turned (yaw, pitch degrees), moved. */
export const place = (o, p) => add(turn([p[0] * o.scale[0], p[1] * o.scale[1], p[2] * o.scale[2]], o.rotation[0], o.rotation[1]), o.position);

/** The eight corners of a box `[minX, minY, minZ, maxX, maxY, maxZ]`. */
export function boxCorners(b) {
  const out = [];
  for (const x of [b[0], b[3]]) for (const y of [b[1], b[4]]) for (const z of [b[2], b[5]]) out.push([x, y, z]);
  return out;
}

/** The world box around an object's own box `b`. */
export function worldBox(o, b) {
  const pts = boxCorners(b).map((c) => place(o, c));
  return [0, 1, 2].map((i) => Math.min(...pts.map((p) => p[i]))).concat([0, 1, 2].map((i) => Math.max(...pts.map((p) => p[i]))));
}

/** A Transform component: position, rotation (yaw, pitch degrees) and scale written only where they are not the identity. */
export function transform(position, rotation, scl) {
  const data = {};
  if (position && position.some((v) => v !== 0)) data.position = position;
  if (rotation && (rotation[0] !== 0 || rotation[1] !== 0)) data.rotation = yawPitch(rotation[0], rotation[1]);
  if (scl && scl.some((v) => v !== 1)) data.scale = scl;
  return { type: "engine.Transform", data };
}

/**
 * The nodes every S0d fixture starts with: the camera (basic3d's unless `camera` is given), one sun casting cascaded PCF
 * shadows, an ambient light of 0.3 and no image-based light (basic3d's README cites the lines), then a floor of `floor`
 * (`{ position, scale }` of `builtin:plane`, 10 m a side unscaled) that receives and casts nothing.
 */
export function baseNodes({ camera = CAMERA, floor }) {
  const sun = aim(SUN_TRAVELS);
  return [
    { id: "camera", name: "Camera", components: [transform(camera.position, [camera.yaw ?? 0, camera.pitch]), { type: "engine.Camera", data: { projection: "perspective", fieldOfView: camera.fieldOfView } }, { type: "engine.PostProcessing", data: {} }] },
    { id: "sun", name: "Sun", components: [transform([0, 6, 0], [r7(sun.yaw), r7(sun.pitch)]), { type: "engine.Light", data: { type: "directional", color: [1, 0.96, 0.9, 1], intensity: 1.4, castShadows: true, shadowQuality: "pcf" } }] },
    { id: "ambient", name: "Ambient Light", components: [transform(), { type: "engine.Light", data: { type: "ambient", intensity: 0.3 } }] },
    { id: "environment", name: "Environment", components: [transform(), { type: "engine.Environment", data: { map: "", intensity: 0, skybox: false } }] },
    { id: "floor", name: "floor", components: [transform(floor.position, [0, 0], floor.scale), { type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/floor.material.json", castShadows: false, receiveShadows: true } }] },
  ];
}

/** project.json: as basic3d's; no bootstrap and no graphics (the harness starts its World paused and adds its tiers). */
export function baseProject(name) {
  return { name, display: { width: 1280, height: 720, backgroundColor: "#6d7f94" }, time: { fixedDeltaTime: 1 / 60 }, render: { sortingLayers: ["Default"], pixelsPerUnit: 100 }, autoload: [] };
}

/** The frame's height in pixels the harness draws at (project.json's display, render scale 1 on the harness tiers). */
export const FRAME_HEIGHT = 720;

export const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** The material files from `{ name: fields }`: `materials/<name>.material.json`, each the lit shader. */
export function materialFiles(m) {
  return Object.fromEntries(Object.entries(m).map(([name, fields]) => [`materials/${name}.material.json`, { format: "myco.material@1", ...fields }]));
}

/** The files under `dir` that differ from `files` (a Map of path → bytes or text; a PNG is compared by its pixels, other bytes exactly). */
export async function differencesOf(files, dir) {
  const out = [];
  for (const [path, want] of files) {
    const full = join(dir, path);
    if (!existsSync(full)) {
      out.push(`${path}: missing`);
      continue;
    }
    const have = readFileSync(full);
    if (path.endsWith(".png")) {
      // The same bytes, or the same pixels by the engine's decoder (core/png.ts: any filter, as git's line endings can't touch).
      if (Buffer.from(want).equals(have)) continue;
      const { decodePng } = await (await engine())("engine/core/png.ts");
      const [a, b] = [await decodePng(have), await decodePng(want)];
      if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels || !Buffer.from(a.data).equals(Buffer.from(b.data))) out.push(`${path}: other pixels`);
    } else if (typeof want !== "string") {
      if (!Buffer.from(want).equals(have)) out.push(`${path}: other bytes`);
    } else if (have.toString("utf8").replaceAll("\r\n", "\n") !== want) out.push(`${path}: other text`);
  }
  return out;
}

/** Writes `files` under `dir`. */
export function writeFiles(files, dir) {
  for (const [path, data] of files) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
}

let engineReady = null;
/**
 * The engine's TypeScript, loaded in Node: `src(path)` imports `src/<path>`. The hooks of src/server/tsLoader.mjs are
 * registered once (in-thread where Node has `registerHooks`), as tools/partition.mjs and tools/build-mesh-fields.mjs
 * register them; `myco.ts` (every built-in component and plugin) and the model importer are loaded first.
 */
export async function engine() {
  engineReady ??= (async () => {
    const hooks = new URL("../../../src/server/tsLoader.mjs", import.meta.url);
    if (typeof nodeModule.registerHooks === "function") nodeModule.registerHooks(await import(hooks.href));
    else nodeModule.register(hooks.href);
    const src = (path) => import(new URL(`../../../src/${path}`, import.meta.url).href);
    await src("myco.ts");
    await src("engine/models/install.ts");
    return src;
  })();
  return engineReady;
}

/**
 * The fixture folder read as `npm run export` reads a project (`readProject`, src/node/projectFolder.ts), its files made
 * the engine's asset source, and the scene resolved as the Node commands resolve it (`resolveScene`): `{ project, scene,
 * src }`.
 */
export async function loadFixture(dir, scenePath = "scenes/main.scene.json") {
  const src = await engine();
  const { Assets } = await src("engine/scene/Assets.ts");
  const { readProject } = await src("node/projectFolder.ts");
  const { resolveScene } = await src("engine/scene/resolvedScene.ts");
  const project = await readProject(dir);
  Assets.clearSources();
  Assets.addSource(project.assets);
  return { project, scene: resolveScene(scenePath), src, Assets };
}

// --- the cluster mesh -------------------------------------------------------------------------------------------------

/** The cluster mesh's source: a strip `WIDTH` m across (x) and `LENGTH` m long (z from 0), `GRID` quads a side. */
export const RIDGE = Object.freeze({ path: "models/ridge.obj", grid: 80, width: 6, length: 48, amplitude: 0.5 });

/** The strip's height at (x, z): two crossing swells and a finer ripple, falling to 0 at its edges so it meets the ground. */
export function ridgeHeight(x, z) {
  const edge = (t) => {
    const s = Math.min(1, Math.max(0, t));
    return s * s * (3 - 2 * s);
  };
  const taper = edge((RIDGE.width / 2 - Math.abs(x)) / 0.8) * edge(z / 0.8) * edge((RIDGE.length - z) / 0.8);
  const swell = 0.6 + 0.4 * Math.sin(x * 2.1 + z * 0.9) * Math.cos(z * 1.7 - x) + 0.25 * Math.sin(x * 5.3) * Math.sin(z * 4.1);
  return RIDGE.amplitude * taper * swell;
}

/**
 * The strip as a Wavefront OBJ: (grid + 1)² vertices, 2 · grid² triangles (12,800), positions to the millimetre, no
 * normals (the import computes them, `bake.ts`) and no UVs. Wavefront's counter-clockwise front faces, up.
 */
export function ridgeObj() {
  const { grid: n, width, length: len } = RIDGE;
  const lines = ["# A bumpy strip for the render-core-frame clusters3d fixture (made by fixtures/clusters3d.mjs)", "o Ridge"];
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c <= n; c++) {
      const x = (c / n - 0.5) * width, z = (r / n) * len;
      lines.push(`v ${x.toFixed(3)} ${ridgeHeight(x, z).toFixed(3)} ${z.toFixed(3)}`);
    }
  }
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const i = r * (n + 1) + c + 1;
      lines.push(`f ${i} ${i + n + 1} ${i + 1}`, `f ${i + 1} ${i + n + 1} ${i + n + 2}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The model's import settings: clusters on for any triangle count (`minTriangles` 0, the night-city sample's; no
 * error limit; attributes kept), no classic LOD levels, no lightmap UVs, no distance field, no occluder (so nothing
 * else is built from it).
 */
export const RIDGE_IMPORT = Object.freeze({ format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off", clusters: { maxError: 0, attributes: true, minTriangles: 0 } });

/** The strip's own box (x, y, z min then max). */
export const RIDGE_BOX = Object.freeze([-RIDGE.width / 2, 0, 0, RIDGE.width / 2, RIDGE.amplitude * 1.25, RIDGE.length]);

// --- the scene --------------------------------------------------------------------------------------------------------

/**
 * The cluster mesh's instances: `{ id, name, position, rotation (yaw, pitch), scale, tests }`. `ridge-near` runs from
 * 4 m behind the camera to 40 m in front of it, on the screen's right (+X): its far end coarser than its near end, and
 * its first metres below the frame's bottom edge (out of view, culled). `ridge-far` is the same mesh turned round and
 * further out on the left.
 */
export function instances() {
  return [
    { id: "ridge-near", name: "ridge-near", position: [1.4, 0.01, -12], rotation: [0, 0], scale: [1, 1, 1], tests: "the cluster mesh from 4 m behind the camera to 40 m out: level 0 near, coarser levels far (several pages of each), its first metres below the frame (culled)" },
    { id: "ridge-far", name: "ridge-far", position: [-6, 0.01, 76], rotation: [180, 0], scale: [1, 1, 1], tests: "a second instance of the same mesh, turned round, from 28 m to 76 m out on the left: coarser levels only" },
  ];
}

/** The floor: 60 × 100 m, from 10 m behind the camera to 90 m in front of it. */
export const FLOOR = Object.freeze({ position: [0, 0, 32], scale: [6, 1, 10] });

/** The scene file's JSON. */
/**
 * A node holding only an empty `LODGroup` (no mesh under it, so it chooses nothing). Babylon draws a renderer through
 * clusters only in a World running the visibility service (render/babylon/meshes.ts `syncCluster`: `this.perView`,
 * set from `visibilityService(world)`), and that service starts only for a scene with an `engine.LODGroup` component
 * (render/visibility/service.ts, its `neededBy`). A cluster mesh doesn't ask for it, so without this node the ridges
 * draw their classic mesh.
 */
export const VISIBILITY_NODE = Object.freeze({ id: "visibility", name: "visibility", components: [{ type: "engine.Transform", data: {} }, { type: "engine.LODGroup", data: { levels: [], fade: "none" } }] });

export function scene() {
  const nodes = baseNodes({ floor: FLOOR });
  for (const o of instances()) {
    nodes.push({ id: o.id, name: o.name, components: [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: `asset:${RIDGE.path}`, material: "asset:materials/ridge.material.json", castShadows: true, receiveShadows: true } }] });
  }
  nodes.push(structuredClone(VISIBILITY_NODE));
  return { format: "myco.scene@5", nodes };
}

export function materials() {
  return materialFiles({ floor: { color: "#8a8a8a", roughness: 0.8 }, ridge: { color: "#b07a4a", roughness: 0.7 } });
}

export const project = () => baseProject("Render core fixture: clusters 3D");

// --- the layout check -------------------------------------------------------------------------------------------------

/** The cluster pass's threshold on the harness tiers: `(1 / lodBias) × clusterPixelError` (meshes.ts 738, clusterDraws.ts 702), 1 × 1. */
export const PIXEL_ERROR = 1;

/**
 * Pixels a unit of error spans at distance 1 for view `v` (`ClusterViewState.pixelScale`, clusterDraws.ts 701:
 * `height × sy / 2`, `sy` the projection's 1 / tan(fov / 2)).
 */
export const pixelScale = (v, height = FRAME_HEIGHT) => (height / v.tanV) / 2;

/** The error in pixels (render/clusters/kernels/shared.ts `errorPixels`): `error × s × scale / max(distance − radius × s, near)`. */
function errorPixels(v, o, sphere, error) {
  const s = Math.max(...o.scale.map(Math.abs));
  const centre = place(o, sphere);
  return (error * s * pixelScale(v)) / Math.max(length(sub(v.eye, centre)) - sphere[3] * s, v.near);
}

/**
 * Which clusters of `mesh` (a built `ClusterMesh`) instance `o` draws at view `v`, every page resident, by the cluster
 * pass's rule (render/clusters/kernels/clusters.ts 41-73, Nanite's cut): a cluster whose own error is under the
 * threshold (or a level-0 cluster) while its group's error (its parent's) is not, and whose box reaches inside the
 * view's planes. Returns `{ byLevel: { depth: clusters in view }, pages: [pages in view], culled }`: `culled` the clusters
 * of the cut outside the view.
 */
export function cut(mesh, o, v) {
  const pl = planes(v), byLevel = {}, pages = new Set();
  let culled = 0;
  const NONE = 0xffffffff;
  for (let c = 0; c < mesh.clusters.count; c++) {
    const own = Array.from(mesh.clusters.spheres.subarray(c * 4, c * 4 + 4));
    const g = mesh.clusters.group[c];
    const fine = mesh.clusters.refined[c] === NONE || errorPixels(v, o, own, mesh.clusters.errors[c]) < PIXEL_ERROR;
    const groupSphere = Array.from(mesh.groups.spheres.subarray(g * 4, g * 4 + 4));
    const coarseEnough = errorPixels(v, o, groupSphere, mesh.groups.errors[g]) < PIXEL_ERROR;
    if (!fine || coarseEnough) continue;
    if (!boxReaches(pl, worldBox(o, Array.from(mesh.clusters.boxes.subarray(c * 6, c * 6 + 6))))) {
      culled++;
      continue;
    }
    const depth = mesh.groups.depth[g];
    byLevel[depth] = (byLevel[depth] ?? 0) + 1;
    pages.add(mesh.groups.page[g]);
  }
  return { byLevel, pages: [...pages].sort((a, b) => a - b), culled };
}

/** The ridge's built cluster mesh, from the fixture's own files, as the export builds it (`bakeModelFile`, then the file decoded). */
export async function builtRidge(dir = FIXTURE_DIR) {
  const { src } = await loadFixture(dir);
  const { bakeModelFile } = await src("engine/models/parse.ts");
  const { decodeClusterFile } = await src("engine/models/clusters/clusterFile.ts");
  const { clusters } = await bakeModelFile(RIDGE.path);
  if (!clusters) throw new Error(`${RIDGE.path}: the export built no cluster mesh`);
  return decodeClusterFile(clusters.slice().buffer).meshes[0].data;
}

/** Each station's cut of each instance: `{ station: { instance: cut } }`. */
export function cuts(mesh) {
  const out = {};
  for (const s of STATIONS) {
    out[s.name] = {};
    for (const o of instances()) out[s.name][o.name] = cut(mesh, o, view(s));
  }
  return out;
}

/**
 * Where the layout fails: the mesh has fewer than two levels or four level-0 pages; at a station `ridge-near` draws in
 * view fewer than two levels, or level-0 clusters from fewer than two pages, or culls none of its cut; `ridge-far`
 * draws nothing in view or any level-0 cluster. Sentences.
 */
export function clusterProblems(mesh) {
  const problems = [];
  const level0Pages = Array.from(mesh.pages.level).filter((l) => l === 0).length;
  if (mesh.levels < 3) problems.push(`the mesh has ${mesh.levels} levels (at least 3 wanted)`);
  if (level0Pages < 4) problems.push(`the mesh has ${level0Pages} level-0 pages (at least 4 wanted)`);
  const all = cuts(mesh);
  for (const [station, byInstance] of Object.entries(all)) {
    const near = byInstance["ridge-near"], far = byInstance["ridge-far"];
    const levels = Object.keys(near.byLevel);
    if (levels.length < 2) problems.push(`${station}: ridge-near draws ${levels.length} level(s) in view`);
    const pages0 = near.pages.filter((p) => mesh.pages.level[p] === 0);
    if (pages0.length < 2) problems.push(`${station}: ridge-near's level-0 clusters in view come from ${pages0.length} page(s)`);
    if (near.culled === 0) problems.push(`${station}: none of ridge-near's cut is out of view`);
    if (!Object.keys(far.byLevel).length) problems.push(`${station}: ridge-far draws nothing in view`);
    if (far.byLevel[0]) problems.push(`${station}: ridge-far draws level 0`);
  }
  return problems;
}

/** Where the plain layout fails (no engine): the strip's far end and `ridge-far`'s middle in the frame at every station, `ridge-near`'s start below it. */
export function layoutProblems() {
  const problems = [];
  for (const s of STATIONS) {
    const v = view(s);
    const [near, far] = instances();
    if (!inFrame(v, place(near, [0, 0.3, RIDGE.length]), 0.03)) problems.push(`${s.name}: ridge-near's far end leaves the frame`);
    if (!inFrame(v, place(near, [0, 0.3, 12]), 0.03)) problems.push(`${s.name}: ridge-near's middle leaves the frame`);
    if (inFrame(v, place(near, [0, 0, 0]), -0.03)) problems.push(`${s.name}: ridge-near's start is meant to be out of view but enters the frame`);
    if (!inFrame(v, place(far, [0, 0.3, RIDGE.length / 2]), 0.03)) problems.push(`${s.name}: ridge-far's middle leaves the frame`);
  }
  return problems;
}

// --- the files --------------------------------------------------------------------------------------------------------

/** Every file the script makes: project path → its bytes or text. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  out.set(RIDGE.path, ridgeObj());
  out.set(`${RIDGE.path}.meta.json`, json(RIDGE_IMPORT));
  return out;
}

export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[clusters3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[clusters3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[clusters3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  if (argv.includes("--cut")) {
    const mesh = await builtRidge();
    console.log(`[clusters3d] ${mesh.levels} levels, ${mesh.pages.count} pages (levels ${Array.from(mesh.pages.level).join(",")}), ${mesh.clusters.count} clusters`);
    console.log(JSON.stringify(cuts(mesh)));
    const cp = clusterProblems(mesh);
    for (const p of cp) console.error(`[clusters3d] ${p}`);
    return cp.length ? 1 : 0;
  }
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
