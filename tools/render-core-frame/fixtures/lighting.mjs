// What the lighting fixtures share (task H8, milestone CM4: lights3d, localshadows3d, lightrig3d, nolights3d, lightmapdir3d,
// environment3d, probes3d, planar3d, occlusion3d, fog3d, volumetric3d, sky3d, decals3d, gi3d): a scene's nodes written
// in the scene format, that scene read back from the files, rays through a station's pixels against its built-in shapes,
// a point's light by the engine's own formulas, and the fixture's folder loaded into a World by the engine itself.
//
// A fixture's test is a calculation of what its picture must show, made from the files the harness runs on, so nothing
// here takes a value from a fixture's own lists. The formulas are Babylon's glTF falloff and cone, which the engine's
// light kernel states (src/engine/render/manyLights/lightEval.ts); lighting.test.mjs holds them against that kernel.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_SHADOW_TIER_VALUES, harnessProject } from "../project.mjs";
import { CAMERA, STATIONS, add, baseProject, deg, differencesOf, dot, engine, json, length, materialFiles, r3, r7, scale, sub, transform, turn, view, writeFiles } from "./clusters3d.mjs";

export { CAMERA, STATIONS, add, deg, dot, engine, json, length, materialFiles, r3, r7, scale, sub, turn, view };

// --- small maths ------------------------------------------------------------------------------------------------------

export const unit = (v) => scale(v, 1 / length(v));
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
/** The mean of some numbers. */
export const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

/** One sRGB channel, 0 to 1, in linear light: the exact curve (ruling R131). */
export const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** `#rrggbb` in linear light. */
export const hexLinear = (hex) => [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255));

/** `v` turned by the quaternion `[x, y, z, w]`. */
export function rotate([x, y, z, w], v) {
  const t = scale(cross([x, y, z], v), 2);
  return add(add(v, scale(t, w)), cross([x, y, z], t));
}

/** A seeded generator of numbers from 0 to 1 (mulberry32): the same list on every run. */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The yaw and pitch (degrees) that turn +Z to the direction `d`. */
export function aimAt(d) {
  const u = unit(d);
  return [r7((Math.atan2(u[0], u[2]) * 180) / Math.PI), r7((Math.asin(-u[1]) * 180) / Math.PI)];
}

// --- writing a scene ---------------------------------------------------------------------------------------------------

/** A node: `components` after its Transform; `rotation` yaw and pitch in degrees; `layer` its layer. */
export const node = (name, components, { position, rotation, scale: s, layer } = {}) => ({ id: name, name, ...(layer ? { layer } : {}), components: [transform(position, rotation, s), ...components] });

/** The camera, with a PostProcessing component (the harness's sets write to it). `post`: its fields. */
export const cameraNode = (camera = CAMERA, post = {}) => node("camera", [{ type: "engine.Camera", data: { projection: "perspective", fieldOfView: camera.fieldOfView, ...(camera.far ? { far: camera.far } : {}) } }, { type: "engine.PostProcessing", data: post }], { position: camera.position, rotation: [camera.yaw ?? 0, camera.pitch] });

/** No image-based light: an Environment with no map at intensity 0 turns the studio room off (basic3d's README). */
export const noEnvironment = () => node("environment", [{ type: "engine.Environment", data: { map: "", intensity: 0, skybox: false } }]);

/** A Radiance .hdr file of `texels`: scan lines from the top, each channel of a line packed by runs. */
export function hdrFile(texels, { width, height }) {
  const parts = [Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`, "latin1")];
  for (let y = 0; y < height; y++) {
    parts.push(Buffer.from([2, 2, width >> 8, width & 255]));
    for (let c = 0; c < 4; c++) {
      const line = Array.from({ length: width }, (_, x) => texels[(y * width + x) * 4 + c]), out = [];
      for (let x = 0; x < width; ) {
        const run = (from) => { let n = 1; while (n < 127 && line[from + n] === line[from]) n++; return n; };
        let n = run(x);
        if (n >= 4) out.push(128 + n, line[x]);
        else {
          n = 0;
          while (n < 128 && x + n < width && run(x + n) < 4) n++;
          out.push(n, ...line.slice(x, x + n));
        }
        x += n;
      }
      parts.push(Buffer.from(out));
    }
  }
  return Buffer.concat(parts);
}

/** The black map `darkEnvironment` names, and its file. */
const DARK_MAP = "env/black.hdr";
export const darkMap = () => ({ [DARK_MAP]: hdrFile(new Uint8Array(16 * 8 * 4), { width: 16, height: 8 }) });

/**
 * An Environment that gives no light but keeps its intensity of 1: a black map. Babylon multiplies what a reflection
 * probe or a planar mirror shows by the Environment's intensity (its material's `vLightingIntensity.z` is the scene's
 * `environmentIntensity` times the probe's), so under `noEnvironment` every mirror is black, and with no map it shows
 * 0.4 of its picture (the studio room's share). A scene of probes or mirrors takes this one, and `darkMap`'s file.
 */
export const darkEnvironment = () => node("environment", [{ type: "engine.Environment", data: { map: `asset:${DARK_MAP}`, intensity: 1, skybox: false } }]);

/**
 * A Light that lights nothing (1 m of range, 50 m under the floor), for a scene lit by something else alone: a World
 * with no Light gets the default rig's sun and ambient light (ADR 0277), which one Light of any kind turns off.
 */
export const noDefaultLights = () => lightNode("no-default-lights", { type: "point", intensity: 1, range: 1 }, { position: [0, -50, 0] });

/** A Light's node: `data` its fields, `at` its position, and either `rotation` or `towards`, the way it shines. */
export const lightNode = (name, data, { position, rotation, towards, layer } = {}) => node(name, [{ type: "engine.Light", data }], { position, rotation: towards ? aimAt(towards) : rotation, layer });

/** A renderer of a built-in shape: `o` is `{ name, mesh, material, position, rotation, scale, casts, receives, layer, more }`. */
export const meshNode = (o) => node(o.name, [{ type: "engine.MeshRenderer", data: { mesh: `builtin:${o.mesh}`, material: `asset:materials/${o.material}.material.json`, castShadows: o.casts ?? false, receiveShadows: o.receives ?? true, ...o.more } }], o);

export const sceneFile = (nodes) => ({ format: "myco.scene@6", nodes });

/** project.json; `tier`: a quality tier of the fixture's own, made the default (its registry entry names it). */
export const projectFile = (title, tier = null, more = {}) => ({ ...baseProject(`Render core fixture: ${title}`), ...more, ...(tier ? { graphics: { tiers: [{ ...tier }], defaultTier: tier.name, autoDetect: false } } : {}) });

/** A tier of a fixture's own: the harness's shadow tier (nothing moves, nothing else is on) with `values`. */
export const tier = (name, values) => Object.freeze({ ...HARNESS_SHADOW_TIER_VALUES, shadows: "off", ...values, name });

/** The files of a fixture: its project, its scene, its materials by name, and `more` (path to bytes or text). */
export function filesOf({ project, nodes, materials, more = {} }) {
  const out = new Map([["project.json", json(project)], ["scenes/main.scene.json", json(sceneFile(nodes))]]);
  for (const [path, value] of Object.entries(materialFiles(materials))) out.set(path, json(value));
  for (const [path, data] of Object.entries(more)) out.set(path, data);
  return out;
}

/** A fixture script's command line: refuses a layout with problems, then checks the files or writes them. */
export async function command(name, { dir, files, problems }, argv) {
  const wrong = await problems();
  if (wrong.length) {
    console.error(`[${name}] the layout does not hold:\n  ${wrong.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differencesOf(files(), dir);
    for (const d of diff) console.error(`[${name}] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), dir);
  console.log(`[${name}] wrote ${files().size} files to ${dir}`);
  return 0;
}

export { differencesOf };

// --- reading a scene ---------------------------------------------------------------------------------------------------

const LIGHT_DEFAULTS = Object.freeze({ type: "directional", color: [1, 1, 1, 1], intensity: 1, range: 10, spotAngle: 30, spotSoftness: 0.2, castShadows: false, cullingMask: -1 });
const HALF = 0.5;

/**
 * The scene of a fixture's files, as data: `{ nodes, objects, lights, camera }`. An object is a MeshRenderer of a
 * built-in shape (`{ name, shape, position, axes, scale, material (its file's fields), casts, receives, layer, data }`),
 * a light a Light with its defaults filled in, its colour linear and `direction` its node's +Z. Every node stands in the
 * scene itself (no parents).
 */
export function readScene(files, path = "scenes/main.scene.json") {
  const { nodes } = JSON.parse(files.get(path));
  const objects = [], lights = [];
  let camera = null;
  for (const n of nodes) {
    if (n.parent) throw new Error(`${n.name} has a parent: these fixtures' nodes stand in the scene`);
    const get = (type) => n.components.find((c) => c.type === type)?.data;
    const t = get("engine.Transform"), q = t.rotation ?? [0, 0, 0, 1], position = t.position ?? [0, 0, 0];
    const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((a) => rotate(q, a));
    const light = get("engine.Light"), renderer = get("engine.MeshRenderer"), cam = get("engine.Camera");
    if (light) lights.push({ ...LIGHT_DEFAULTS, ...light, name: n.name, position, axes, direction: axes[2], linear: (light.color ?? [1, 1, 1]).slice(0, 3).map(toLinear) });
    if (renderer?.mesh.startsWith("builtin:")) objects.push({ name: n.name, shape: renderer.mesh.slice(8), position, axes, scale: t.scale ?? [1, 1, 1], material: JSON.parse(files.get(renderer.material.replace("asset:", ""))), casts: renderer.castShadows, receives: renderer.receiveShadows, layer: n.layer ?? 0, data: renderer });
    if (cam) camera = { position, axes, fieldOfView: cam.fieldOfView, far: cam.far ?? 1000 };
  }
  return { nodes, objects, lights, camera };
}

// --- rays --------------------------------------------------------------------------------------------------------------

/** `p` (a point, or with `way` a direction) of the world in an object's own space. */
const local = (o, p, way = false) => {
  const d = way ? p : sub(p, o.position);
  return o.axes.map((a, i) => dot(d, a) / o.scale[i]);
};

/**
 * Where the ray from `p` along `d` meets one of `objects` first, between `from` and `to` metres: `{ object, distance,
 * point, normal, uv }`, or null. The shapes are the engine's built-in ones (scene/builtinMeshes.ts): a 1 m cube and ball,
 * a 10 m plane facing up, a 1 m quad facing -Z. A plane and a quad are met from both sides, the normal toward the ray.
 */
export function trace(objects, p, d, { from = 1e-3, to = Infinity } = {}) {
  let best = null;
  for (const o of objects) {
    const a = local(o, p), b = local(o, d, true);
    let t = null, n = null, uv = null;
    if (o.shape === "cube") {
      let near = -Infinity, far = Infinity, axis = -1, exit = -1;
      for (let i = 0; i < 3; i++) {
        if (Math.abs(b[i]) < 1e-12) {
          if (Math.abs(a[i]) > HALF) near = Infinity;
          continue;
        }
        const t0 = (-Math.sign(b[i]) * HALF - a[i]) / b[i], t1 = (Math.sign(b[i]) * HALF - a[i]) / b[i];
        if (t0 > near) (near = t0), (axis = i);
        if (t1 < far) (far = t1), (exit = i);
      }
      if (near > far) continue;
      const inside = near < from;
      t = inside ? far : near;
      const i = inside ? exit : axis;
      n = [0, 0, 0];
      n[i] = -Math.sign(b[i]);
    } else if (o.shape === "sphere") {
      const A = dot(b, b), B = dot(a, b), C = dot(a, a) - HALF * HALF, D = B * B - A * C;
      if (D < 0) continue;
      t = (-B - Math.sqrt(D)) / A;
      if (t < from) t = (-B + Math.sqrt(D)) / A;
      n = add(a, scale(b, t));
    } else if (o.shape === "plane" || o.shape === "quad") {
      const i = o.shape === "plane" ? 1 : 2, half = o.shape === "plane" ? 5 : HALF;
      if (Math.abs(b[i]) < 1e-12) continue;
      t = -a[i] / b[i];
      const h = add(a, scale(b, t)), v = h[i === 1 ? 2 : 1];
      if (Math.abs(h[0]) > half || Math.abs(v) > half) continue;
      uv = [h[0] / (2 * half) + HALF, v / (2 * half) + HALF];
      n = [0, 0, 0];
      n[i] = -Math.sign(b[i]);
    } else throw new Error(`${o.name}: no ray for a ${o.shape}`);
    if (!(t >= from && t <= to) || (best && t >= best.distance)) continue;
    const world = [0, 1, 2].reduce((sum, i) => add(sum, scale(o.axes[i], n[i] / o.scale[i])), [0, 0, 0]);
    best = { object: o, distance: t, point: add(p, scale(d, t)), normal: unit(world), uv };
  }
  return best;
}

/** The unit ray through a pixel's centre (`x` from the left, `y` from the top) of view `v` (clusters3d.mjs `view`). */
export function pixelRay(v, x, y, width = 1280, height = 720) {
  const right = (((x + 0.5) / width) * 2 - 1) * v.tanH, up = (1 - ((y + 0.5) / height) * 2) * v.tanV;
  return unit(add(v.forward, add(scale(v.right, right), scale(v.up, up))));
}

/** The pixel (`[x, y]`, fractions kept) view `v` shows the world point `p` at, or null behind the camera or off the frame. */
export function pixelOf(v, p, width = 1280, height = 720) {
  const d = sub(p, v.eye), z = dot(d, v.forward);
  if (z <= v.near) return null;
  const x = ((dot(d, v.right) / (z * v.tanH) + 1) / 2) * width, y = ((1 - dot(d, v.up) / (z * v.tanV)) / 2) * height;
  return x >= 0 && x < width && y >= 0 && y < height ? [x, y] : null;
}

/** Every `step`th pixel each way of `station`, with the ray through it and what it meets first (`hit`, or null for the background). */
export function pixels(scene, station, step = 16, camera = CAMERA) {
  const v = view(station, camera), out = [];
  for (let y = step >> 1; y < 720; y += step) {
    for (let x = step >> 1; x < 1280; x += step) {
      const ray = pixelRay(v, x, y);
      out.push({ x, y, ray, hit: trace(scene.objects, v.eye, ray) });
    }
  }
  return out;
}

/** Whether the point `p` shows in view `v`: in the frame, and nothing of `objects` nearer (`slack` metres to spare). */
export function sees(objects, v, p, slack = 0.02) {
  if (!pixelOf(v, p)) return false;
  const d = sub(p, v.eye), far = length(d);
  return !trace(objects, v.eye, scale(d, 1 / far), { from: v.near, to: far - slack });
}

/** Problems of `names`: an object with a point of its shape off the frame at a station, or one whose middle is hidden. */
export function outOfFrame(scene, names, stations = STATIONS, camera = CAMERA) {
  const problems = [];
  for (const s of stations) {
    const v = view(s, camera);
    for (const name of names) {
      const o = scene.objects.find((x) => x.name === name);
      if (!o) {
        problems.push(`${name}: no such object`);
        continue;
      }
      const h = o.shape === "plane" ? 5 : HALF, flat = { plane: 1, quad: 2 }[o.shape];
      const signs = [-h, h].flatMap((x) => [-h, h].flatMap((y) => [-h, h].map((z) => [x, y, z])));
      const corners = signs.map((c) => c.map((k, i) => (i === flat ? 0 : k))).map((c) => c.reduce((sum, k, i) => add(sum, scale(o.axes[i], k * o.scale[i])), o.position));
      if (!corners.every((c) => pixelOf(v, c))) problems.push(`${s.name}: ${name} leaves the frame`);
      const d = sub(o.position, v.eye);
      const hit = trace(scene.objects, v.eye, unit(d), { from: v.near });
      if (hit?.object !== o) problems.push(`${s.name}: ${name} is hidden by ${hit?.object.name ?? "nothing"}`);
    }
  }
  return problems;
}

// --- light -------------------------------------------------------------------------------------------------------------

/** What a point or spot light gives a point, before the angle to its surface: the glTF distance and cone falloff. */
export function falloff(light, point) {
  const d = sub(light.position, point), d2 = dot(d, d);
  const window = light.range > 0 ? clamp01(1 - (d2 / light.range ** 2) ** 2) ** 2 : 1;
  let k = window / Math.max(d2, 1e-7);
  if (light.type === "spot") {
    const half = deg(Math.min(179, Math.max(1, light.spotAngle))) / 2, inner = half * (1 - clamp01(light.spotSoftness));
    const edge = 1 / Math.max(0.001, Math.cos(inner) - Math.cos(half));
    k *= clamp01((-dot(light.direction, d) / Math.sqrt(d2) - Math.cos(half)) * edge) ** 2;
  }
  return k;
}

/** The unit vector from a point to a light. */
export const toLight = (light, point) => (light.type === "directional" ? scale(light.direction, -1) : unit(sub(light.position, point)));

/** The light a surface at `hit` receives from one directional, point or spot light, a channel each, with no shadow. */
export function irradiance(light, hit) {
  const cosine = Math.max(0, dot(hit.normal, toLight(light, hit.point)));
  const k = cosine * light.intensity * (light.type === "directional" ? 1 : falloff(light, hit.point));
  return light.linear.map((c) => c * k);
}

/** The way the ray `d` leaves a surface that faces `n`. */
export const mirrored = (d, n) => add(d, scale(n, -2 * dot(d, n)));

/** Whether something that casts stands between `hit` and the light. */
export function inShadow(scene, light, hit) {
  const d = toLight(light, hit.point), to = light.type === "directional" ? Infinity : length(sub(light.position, hit.point));
  return !!trace(scene.objects.filter((o) => o.casts), add(hit.point, scale(hit.normal, 2e-3)), d, { to });
}

/**
 * The share of the light from all round that reaches `hit`, 0 to 1: the reference for ambient occlusion (ruling R163).
 * `count` rays (a square number) by the cosine to the normal, each open when nothing stands within `radius` metres.
 */
export function openness(objects, hit, radius, count = 64) {
  const side = Math.sqrt(count), n = hit.normal, x = unit(cross(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n)), y = cross(n, x), from = add(hit.point, scale(n, 1e-3));
  let open = 0;
  for (let i = 0; i < count; i++) {
    const r = Math.sqrt(((i % side) + 0.5) / side), a = (2 * Math.PI * (Math.floor(i / side) + 0.5)) / side;
    const d = add(add(scale(x, r * Math.cos(a)), scale(y, r * Math.sin(a))), scale(n, Math.sqrt(1 - r * r)));
    if (!trace(objects, from, d, { to: radius })) open++;
  }
  return open / count;
}

/** The colour a hit's own material has, linear (white without one). */
export const albedo = (hit) => hexLinear(hit.object.material.color ?? "#ffffff");

/** The diffuse radiance of `hit` under `lights` (default all but ambient ones), with `shadows` where the light casts. */
export function radiance(scene, hit, { lights = scene.lights.filter((l) => l.type !== "ambient" && l.type !== "area"), shadows = false } = {}) {
  let sum = [0, 0, 0];
  for (const l of lights) if (!(shadows && l.castShadows && hit.object.receives && inShadow(scene, l, hit))) sum = add(sum, irradiance(l, hit));
  const a = albedo(hit), rest = 1 - (hit.object.material.metalness ?? 0); // a metal scatters nothing
  return sum.map((c, i) => (c * a[i] * rest) / Math.PI);
}

// --- the engine's own reading --------------------------------------------------------------------------------------------

/**
 * The fixture's folder as the engine reads it: the project as the harness serves it, its scripts compiled and loaded, a
 * headless Engine made on it and the scene loaded into its World. Returns what is wrong with it: a warning or an error
 * the engine said, an asset the project does not have, a component's field its class does not declare or a value that is
 * not one of the field's choices, a material's field or value its reader does not know, a project setting or a tier value its reader refuses. `use(world, src)` runs while the World is there.
 */
export async function engineProblems(dir, use = null) {
  const src = await engine();
  const myco = await src("myco.ts");
  const { readServerProject, loadProjectCode } = await src("server/project.ts");
  const { getComponentClass, getFields } = await src("engine/core/registry.ts");
  const { parseGraphics } = await src("engine/core/graphics.ts");
  const { settingsIssues } = await src("engine/core/settings.ts");
  const { defaultMaterialSettings, parseMaterial } = await src("engine/scene/material.ts");
  const problems = [], said = { warn: console.warn, error: console.error };
  let running = null;
  for (const k of Object.keys(said)) console[k] = (...args) => void problems.push(args.map(String).join(" "));
  try {
    const folder = await readServerProject(dir);
    const { project } = harnessProject(folder.settings, folder.settings.graphics ? { tier: null } : {});
    problems.push(...parseGraphics(project.graphics).problems);
    const { graphics: _, ...settings } = project, issues = settingsIssues(settings);
    problems.push(...[...issues.problems, ...issues.warnings].map((i) => `project.json ${i.field}: ${i.message}`));
    await loadProjectCode(folder);
    myco.Assets.clearSources();
    myco.Assets.addSource(folder.assets);
    running = await myco.Engine.create({ headless: true, project, assets: folder.assets });
    myco.Graphics.quality = project.graphics.defaultTier;
    await myco.SceneManager.load("scenes/main.scene.json");
    const world = running.world, file = folder.assets.get("scenes/main.scene.json");
    for (const n of file.nodes) {
      if (world.activeScene.children.filter((c) => c.name === n.name).length !== 1) problems.push(`${n.name}: not one node of that name in the World`);
      for (const c of n.components) {
        if (c.type === "engine.Transform") continue; // the node's own place, read by the scene's reader, not a class
        const fields = new Map(getFields(getComponentClass(c.type)).map((f) => [f.name, f]));
        for (const [name, value] of Object.entries(c.data ?? {})) {
          const field = fields.get(name), choices = field?.options?.choices;
          if (!field) problems.push(`${n.name}: ${c.type} has no field "${name}"`);
          else if (Array.isArray(choices) && !choices.some((x) => (x?.value ?? x) === value)) problems.push(`${n.name}: ${c.type}.${name} is not one of its choices: ${JSON.stringify(value)}`);
        }
      }
    }
    // The material reader ignores a field it doesn't know without a word: `metallic` for `metalness` would be no metal.
    for (const [path, text] of folder.json) {
      if (!path.endsWith(".material.json")) continue;
      const raw = JSON.parse(text), known = defaultMaterialSettings(raw.shader);
      for (const key of Object.keys(raw)) if (key !== "format" && !(key in known)) problems.push(`${path}: a material has no "${key}"`);
      problems.push(...parseMaterial(raw).problems.map((p) => `${path}: ${p?.message ?? p}`));
    }
    const refs = new Set(JSON.stringify([...folder.json]).match(/asset:[^"\\]+/g) ?? []);
    for (const r of refs) if (!existsSync(join(dir, r.slice(6)))) problems.push(`${r} is not in the project`);
    if (use) await use(world, src);
  } finally {
    Object.assign(console, said);
    running?.dispose();
    myco.Assets.clearSources();
    myco.Graphics._configure(parseGraphics(undefined).graphics);
  }
  return problems;
}
