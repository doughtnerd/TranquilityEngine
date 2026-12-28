#!/usr/bin/env node
// The reference harness's occlusion fixture (core-frame task F25: instances culled on the GPU against the depth of the
// frame before): a wall, and one thin-instanced group of crates around it. Some crates stand wholly behind the wall
// (`hidden`: the GPU's cull must leave each of them out), some stand in front of it, beside it or reach above it
// (`front`, `side`, `over`: each must be drawn). No renderer here occludes on the CPU (every one is an `occludee`), so
// what is left out is left out by the GPU's test alone. This script makes every file of `fixtures/occluded3d/` but its
// README: the project (with the tier the fixture runs on), the scene and the materials. No texture, no model.
//
//   node tools/render-core-frame/fixtures/occluded3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). It refuses a layout in which a
// crate is neither surely hidden nor surely seen (`layoutProblems`): the README's numbers are counted from the classes.
//
// THE TEST IT IS LAID OUT FOR (`native/render/crates/render-core/src/instance_cull/twin.rs` `hidden`): an instance is
// left out when the nearest corner of its world box is farther (by 0.2 % and 5 cm) than the farthest depth of the
// pyramid texels its box covers on screen, read at the level whose texels are at least as wide as the box's longer side
// on screen and less than twice that. The texels read so reach past the box's rectangle by less than twice its longer
// side. A crate is **surely hidden** at a station when that rectangle, widened by twice its longer side and four pixels
// more on every side, shows nothing but the wall and the floor before it, each nearer than the crate's nearest corner
// by the test's margin; and its box is wholly in the frame (a box that crosses the picture's edge is never hidden). A
// crate is **surely seen** when a point of it is covered by nothing nearer: the depth kept there is its own or
// farther, so the test keeps it. A crate must be surely hidden at every station or surely seen.
import { isMainModule } from "../../isMainModule.mjs";
import { HARNESS_TIER_VALUES } from "../project.mjs";
import { CAMERA, add, corners, differencesOf, dot, json, place, projectJson, r3, random, scale3, sceneHead, stations, sub, transform, viewAt, writeFiles } from "./instances3d.mjs";
import { fileURLToPath } from "node:url";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./occluded3d/", import.meta.url));

/**
 * The tier the fixture runs on (its registry entry names it): the harness tier with an occlusion buffer, which is what
 * has the views culled on the GPU (`viewRows.ts`: the tier keeps a buffer and the camera asks). The occluder budget
 * and the view count are High's; no renderer of the scene occludes on the CPU.
 */
export const TIER = Object.freeze({ ...HARNESS_TIER_VALUES, name: "Occluded", occlusionBuffer: "low", occluderBudget: 10000, occlusionViews: 1 });

/** A cube's triangles (`builtin:cube`). */
export const CUBE_TRIANGLES = 12;

/** The picture's height in pixels (project.json's display; the tier's render scale is 1). */
export const FRAME_HEIGHT = 720;

/** The test's margin (`twin.rs` `hidden`: `nearest > far × 1.002 + 0.05`). */
const behindBy = (far) => far * 1.002 + 0.05;

/** The wall: a box 8 m wide, 3.2 m high and 0.4 m thick, 8 m in front of the camera, standing on the floor. */
export const WALL = Object.freeze({ position: [0, 1.6, 0], scale: [8, 3.2, 0.4] });

/** The plane of the wall's far face: a ray that crosses it inside the face has passed through the wall. */
const PLANE_Z = WALL.position[2] + WALL.scale[2] / 2;

// --- what the camera sees of a box ----------------------------------------------------------------------------------------

/** The world box of object `o` (the box the core tests: its drawable's bounds): `{ lo, hi }`. */
export function worldBox(o) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const c of corners("box")) {
    const p = place(o, c);
    for (let a = 0; a < 3; a++) (lo[a] = Math.min(lo[a], p[a])), (hi[a] = Math.max(hi[a], p[a]));
  }
  return { lo, hi };
}

/** The eight corners of a world box. */
export function boxCorners({ lo, hi }) {
  const out = [];
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) out.push([x, y, z]);
  return out;
}

/** Where the camera's ray toward world point `p` meets the plane of the wall's far face: `[x, y]` on it. */
export function onPlane(p, eye = CAMERA.position) {
  const t = (PLANE_Z - eye[2]) / (p[2] - eye[2]);
  return [eye[0] + (p[0] - eye[0]) * t, eye[1] + (p[1] - eye[1]) * t];
}

/** The rectangle the points cover on the wall's plane as the camera sees them: `{ x0, x1, y0, y1 }`. */
function planeRect(points) {
  const at = points.map((p) => onPlane(p));
  return { x0: Math.min(...at.map((p) => p[0])), x1: Math.max(...at.map((p) => p[0])), y0: Math.min(...at.map((p) => p[1])), y1: Math.max(...at.map((p) => p[1])) };
}

const insideRect = (r, [x, y]) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;

/** Whether a point of the wall's plane is on the wall's far face, or under it (the camera's ray met the floor first). */
const wallOrFloor = ([x, y]) => Math.abs(x) <= WALL.scale[0] / 2 && y <= WALL.scale[1];

/**
 * Whether the GPU's test surely leaves object `o` out at `station` (the header's rule), or why not: a sentence, or
 * null when it is surely hidden. The picture is `v.tanH` by `v.tanV` either side of its centre in the units the
 * rectangle is taken in (a point's `right` and `up` over its depth), which a pixel is `2 × tanV / FRAME_HEIGHT` of.
 */
export function notHiddenAt(o, station) {
  const v = viewAt(station), eye = CAMERA.position;
  const box = boxCorners(worldBox(o));
  if (!box.every((p) => v.inFrame(p, 0.02))) return "its box is not wholly in the frame";
  const seen = box.map((p) => {
    const d = sub(p, eye), z = dot(d, v.forward);
    return [dot(d, v.right) / z, dot(d, v.up) / z, z];
  });
  const nearest = Math.min(...seen.map((s) => s[2]));
  const [x0, x1, y0, y1] = [Math.min(...seen.map((s) => s[0])), Math.max(...seen.map((s) => s[0])), Math.min(...seen.map((s) => s[1])), Math.max(...seen.map((s) => s[1]))];
  const reach = 2 * Math.max(x1 - x0, y1 - y0) + 4 * ((2 * v.tanV) / FRAME_HEIGHT);
  // The widened rectangle's corners, as rays: where each meets the wall's plane. The wall's face and the floor under
  // it are convex on that plane and depth is linear over it, so the four corners speak for the whole rectangle.
  for (const sx of [x0 - reach, x1 + reach]) {
    for (const sy of [y0 - reach, y1 + reach]) {
      const ray = add(add(v.forward, scale3(v.right, sx)), scale3(v.up, sy));
      if (ray[2] <= 0) return "a texel it reads looks away from the wall";
      const hit = add(eye, scale3(ray, (PLANE_Z - eye[2]) / ray[2]));
      if (!wallOrFloor(hit)) return "a texel it reads looks past the wall";
      // What that ray shows is the wall or the floor before it, no farther than where it leaves the wall's plane.
      if (!(nearest > behindBy(v.depth(hit)))) return "it is not behind what covers it by the test's margin";
    }
  }
  return null;
}

/**
 * Each crate's class, by name: `hidden` (surely left out by the GPU's test at every station), `seen` (surely drawn at
 * every station: the rule does not depend on where the camera looks), or `unsure` (neither: the layout is refused).
 */
export function classes(list = objects(), sts = stations()) {
  const crates = list.filter((o) => o.material === "crate").map((o) => ({ o, box: worldBox(o) }));
  for (const c of crates) c.rect = planeRect(boxCorners(c.box));
  const wall = planeRect(boxCorners(worldBox({ ...WALL, rotation: [0, 0] })));
  const out = new Map();
  for (const { o, box } of crates) {
    if (sts.every((s) => notHiddenAt(o, s) === null)) {
      out.set(o.name, "hidden");
      continue;
    }
    // Points of the crate itself (its corners drawn in by a tenth: a ray to one passes through the crate), and what
    // could cover each: a crate that starts nearer the camera's plane, and the wall for a point behind its near face.
    // What a thing covers is taken as the whole rectangle around it, which is more than it covers.
    const others = crates.filter((c) => c.o !== o && c.box.lo[2] < box.hi[2]).map((c) => c.rect);
    const points = corners("box").map((c) => place(o, scale3(c, 0.9)));
    const free = points.some((p) => !others.some((r) => insideRect(r, onPlane(p))) && !(p[2] > PLANE_Z - WALL.scale[2] && insideRect(wall, onPlane(p))));
    out.set(o.name, free && box.lo[2] > CAMERA.position[2] + CAMERA.near ? "seen" : "unsure");
  }
  return out;
}

/** How many crates the GPU's test must leave out at every station: the `hidden` class. */
export const hiddenCount = (list = objects()) => [...classes(list).values()].filter((c) => c === "hidden").length;

/**
 * What the core's `frame.triangles` must fall by once the views are culled on the GPU, against a run of the same build
 * with the cull off: the hidden crates' triangles in each of the two scene passes that draw the group (geometry and
 * colour). The cull's count is read back a few frames late; a station is held long past that.
 */
export const trianglesLeftOut = (list = objects()) => 2 * CUBE_TRIANGLES * hiddenCount(list);

// --- the scene ----------------------------------------------------------------------------------------------------------

const CUBE = "builtin:cube", PLANE = "builtin:plane";

/** The crates' parent (a Transform-only node at the origin). */
export const GROUP = "crates";

/**
 * The scene's drawn objects, in world space: `{ id, name, kind, mesh, material, position, rotation (yaw, pitch degrees),
 * scale, tests }`. `kind`: `floor`, `wall`, or a crate's: `hidden` (behind the wall), `over` (behind it, reaching above
 * it), `front` (before it), `side` (beside what it covers). Built from seeded numbers: every run gives the same list.
 */
export function objects() {
  const out = [];
  const rnd = random(0x0cc1ded3);
  const pick = (lo, hi) => lo + (hi - lo) * rnd();
  out.push({ id: "floor", name: "floor", kind: "floor", mesh: PLANE, material: "floor", position: [0, 0, 0], rotation: [0, 0], scale: [8, 1, 8], tests: "an 80 × 80 m ground" });
  out.push({ id: "wall", name: "wall", kind: "wall", mesh: CUBE, material: "wall", position: [...WALL.position], rotation: [0, 0], scale: [...WALL.scale], tests: "what hides: 8 × 3.2 m, 8 m from the camera" });
  let n = 0;
  const crate = (o) => {
    const name = o.name ?? `crate-${String(n++).padStart(3, "0")}`;
    out.push({ rotation: [0, 0], ...o, id: name, name, mesh: CUBE, material: "crate" });
  };
  // Behind the wall: seven rows of six, each row farther; a crate's place across is chosen on the wall's plane (where
  // the camera's ray to it crosses), so every row stays as far inside the wall's outline as the nearest.
  const eye = CAMERA.position;
  for (let row = 0; row < 7; row++) {
    const z = 2 + 1.5 * row;
    for (let col = 0; col < 6; col++) {
      const across = -1.5 + 0.6 * col + pick(-0.03, 0.03);
      const s = [r3(pick(0.3, 0.42)), r3(pick(0.3, 0.5)), r3(pick(0.3, 0.42))];
      const x = eye[0] + (across - eye[0]) * ((z - eye[2]) / (PLANE_Z - eye[2]));
      crate({ kind: "hidden", position: [r3(x), r3(s[1] / 2), r3(z)], rotation: [r3(pick(0, 90)), 0], scale: s, tests: "wholly behind the wall: left out by the GPU's test" });
    }
  }
  // Behind the wall and taller than it, between the first two rows: the top is in plain view, so the whole instance is drawn.
  for (const x of [-2.9, 0.4, 3.4]) crate({ kind: "over", position: [x, 2.2, 2.75], scale: [0.6, 4.4, 0.4], tests: "behind the wall, its top above it: drawn" });
  // Before the wall: nearer than anything that could hide them.
  for (const [x, z] of [[-3.1, -4.4], [3.0, -4.6], [-1.2, -2.9], [1.4, -3.1], [-2.4, -1.4]]) crate({ kind: "front", position: [x, 0.35, z], rotation: [r3(pick(0, 90)), 0], scale: [0.7, 0.7, 0.7], tests: "in front of the wall: drawn" });
  // The mirrored one (a thin batch holds it apart, ruling R54): before the wall.
  crate({ name: "crate-mirrored", kind: "front", position: [2.6, 0.35, -1.6], rotation: [20, 0], scale: [-0.7, 0.7, 0.7], tests: "scale x negative, in front of the wall: drawn by the group's other draw" });
  // Beside what the wall covers, as far away as the crates it hides.
  for (const [x, z] of [[7.4, 3], [9.2, 3], [9.4, 6.5], [11.4, 6.5], [-7.4, 3], [-9.4, 6.5]]) crate({ kind: "side", position: [x, 0.45, z], rotation: [r3(pick(0, 90)), 0], scale: [0.8, 0.9, 0.8], tests: "beside the wall, as far as the hidden rows: drawn" });
  return out;
}

/** The material files: `materials/<name>.material.json` → its JSON. Every one is the lit shader, opaque. */
export function materials() {
  const m = {
    floor: { color: "#8a8a8a", roughness: 0.8 },
    wall: { color: "#5f6f86", roughness: 0.7 },
    // One thin-instance buffer (ADR 0108): the batch the core flags `GPU_CULLED`, its mirrored member in a second draw.
    crate: { color: "#c97b3a", roughness: 0.55, instancing: "thin" },
  };
  return Object.fromEntries(Object.entries(m).map(([name, fields]) => [`materials/${name}.material.json`, { format: "myco.material@1", ...fields }]));
}

/**
 * The scene file's JSON. Every renderer is an `occludee` (`MeshRenderer.occlusion`: is hidden when covered, hides
 * nothing): the CPU's occlusion stage has no occluder, so it hides nothing, and every crate may still be hidden by the
 * GPU's test (only `"none"` is always drawn). Nothing casts or receives: the tier draws no shadow.
 */
export function scene() {
  const nodes = sceneHead();
  nodes.push({ id: GROUP, name: GROUP, components: [transform()] });
  for (const o of objects()) {
    const node = { id: o.id, name: o.name };
    if (o.material === "crate") node.parent = GROUP;
    node.components = [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: o.mesh, material: `asset:materials/${o.material}.material.json`, castShadows: false, receiveShadows: false, occlusion: "occludee" } }];
    nodes.push(node);
  }
  return { format: "myco.scene@5", nodes };
}

/** project.json: the family's, with the fixture's tier as the project's one tier (the registry entry runs on it). */
export const project = () => ({ ...projectJson("Render core fixture: occluded 3D"), graphics: { tiers: [{ ...TIER }], defaultTier: TIER.name, autoDetect: false } });

// --- the layout check ---------------------------------------------------------------------------------------------------

/**
 * Where the layout fails: a crate whose class is not its kind's (`hidden` crates surely hidden at every station, the
 * others surely seen), with why a `hidden` one is not; fewer than 40 hidden crates or 12 seen; no mirrored crate; two
 * crates whose boxes meet. Returns sentences.
 */
export function layoutProblems(list = objects(), sts = stations()) {
  const problems = [];
  const cls = classes(list, sts);
  const crates = list.filter((o) => o.material === "crate");
  for (const o of crates) {
    const want = o.kind === "hidden" ? "hidden" : "seen";
    if (cls.get(o.name) === want) continue;
    const why = want === "hidden" ? sts.map((s) => [s.name, notHiddenAt(o, s)]).filter(([, w]) => w).map(([name, w]) => `${name}: ${w}`).join("; ") : "";
    problems.push(`${o.name} (${o.kind}) is ${cls.get(o.name)}, not ${want}${why ? ` (${why})` : ""}`);
  }
  const hidden = crates.filter((o) => o.kind === "hidden").length;
  if (hidden < 40) problems.push(`${hidden} hidden crates (40 wanted)`);
  if (crates.length - hidden < 12) problems.push(`${crates.length - hidden} seen crates (12 wanted)`);
  if (crates.filter((o) => o.scale[0] < 0).length !== 1) problems.push("not exactly one mirrored crate");
  const boxes = crates.map((o) => ({ o, b: worldBox(o) }));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i].b, boxes[j].b];
      if ([0, 1, 2].every((k) => a.lo[k] < b.hi[k] && b.lo[k] < a.hi[k])) problems.push(`${boxes[i].o.name} and ${boxes[j].o.name} overlap`);
    }
  }
  return problems;
}

// --- the files --------------------------------------------------------------------------------------------------------

/** Every file the script makes: project path → its text. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  return out;
}

/** The files under `dir` that differ from what the script makes. */
export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[occluded3d] the layout does not hold:\n  ${problems.slice(0, 30).join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[occluded3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[occluded3d] wrote ${files().size} files to ${FIXTURE_DIR}: ${hiddenCount()} crates hidden, ${trianglesLeftOut()} triangles left out`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
