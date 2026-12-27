#!/usr/bin/env node
// The hand-computed shadow fixture (task H7): a sun, a spot light and a point light, each straight over one plane and
// one box, placed so the depth every texel of a named region of each map must hold can be written down by hand (the
// README gives the arithmetic). Every light has zero depth bias and zero normal bias, so the numbers check the
// projection, the depth encoding and the rasteriser against arithmetic, not against the core or its formulas for the
// biases. This script makes every file of `fixtures/shadowplane3d/` but its README.
//
//   node tools/render-core-frame/fixtures/shadowplane3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). A new fixture, not an
// addition to shadows3d: three more planes and boxes there would move every row of its spot map, its point faces and
// its cascades.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { CAMERA, yawPitch } from "./basic3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./shadowplane3d/", import.meta.url));
export { CAMERA };

/** The box every light stands over: a 1 × 0.5 × 1 m box standing on the plane (its top 0.5 m up). */
export const BOX = Object.freeze({ scale: [1, 0.5, 1], height: 0.5 });

/** The lights: each straight over its plane (at y 0) and its box. The local lights' bays are behind the camera. */
export const SUN = Object.freeze({ name: "Sun", position: [0, 6, 0], ground: [0, 0, 0] });
export const SPOT = Object.freeze({ name: "Spot", position: [-8, 4, -30], range: 7, spotAngle: 90, ground: [-8, 0, -30] });
export const BULB = Object.freeze({ name: "Bulb", position: [8, 2, -30], range: 3.5, ground: [8, 0, -30] });

/**
 * The near plane of a local light's view, metres: the reference's `LOCAL_SHADOW_NEAR` (reference/views.mjs). The
 * design states no value for it (H7's finding: reference/independent.mjs `DESIGN.localNear`); the hand numbers below
 * take it as the reference does, and say so.
 */
export const LOCAL_NEAR = 0.05;

/** The shadow tier's map sizes (shadows3d README: 1024 a cascade, 512 the spot map, 256 a point face). */
export const SIZES = Object.freeze({ cascade: 1024, spot: 512, point: 256 });

// --- the hand numbers ------------------------------------------------------------------------------------------------

/** A texel's centre in NDC along one axis: `(i + 0.5) × 2 / n − 1`. */
export const ndc = (i, n) => ((i + 0.5) * 2) / n - 1;

/** The tier's cascades: 4 over 40 m, split 0.8 of the way from even to logarithmic. */
const CASCADES = Object.freeze({ count: 4, distance: 40, lambda: 0.8 });

/** The room a sun cascade's depth range leaves past the casters at each end, metres: a tenth of its ball's radius, `z` metres of far split on a slice `length` long (README). */
function sunMargin(z, length) {
  const slope = Math.tan((CAMERA.fieldOfView * Math.PI) / 360);
  return Math.ceil(Math.hypot(z * slope * CAMERA.aspect, z * slope, length / 2) * 16) / 16 / 10;
}

/**
 * Each sun cascade's stored depths with zero bias (the depth clamp's): the light looks straight down, so a point's
 * depth in the cascade's orthographic view is `(z − near) / (far − near)` with z its height below the light's eye. The
 * near is a margin m before the casters' nearest (the boxes' tops, 0.5 m up), the far m past their farthest (the
 * planes): a box's top is m / (0.5 + 2m), a plane (0.5 + m) / (0.5 + 2m), m the cascade's own (`sunMargin`).
 */
export const SUN_DEPTH = Object.freeze(Array.from({ length: CASCADES.count }, (_, k) => {
  const { count, distance, lambda } = CASCADES, near = CAMERA.near;
  const split = (i) => lambda * near * (distance / near) ** (i / count) + (1 - lambda) * (near + ((distance - near) * i) / count);
  const m = sunMargin(split(k + 1), split(k + 1) - split(k)), range = BOX.height + 2 * m;
  return Object.freeze({ margin: m, plane: (BOX.height + m) / range, boxTop: m / range });
}));

/**
 * A spot map's stored depth with zero bias: z / w of the half-Z perspective, `far (v − near) / (v (far − near))` for a
 * point at distance v along the axis (the light looks straight down: every point of a horizontal face has the same v).
 * The plane: v 4; a box's top: v 3.5.
 */
export function spotDepth(v, near = LOCAL_NEAR, far = SPOT.range) {
  return (far * (v - near)) / (v * (far - near));
}

/** Where the box's top covers a spot texel's centre: |x|, |y| (NDC) under 0.5 / 3.5 = 1/7, the box's half-width over its top's distance. */
export const SPOT_BOX_NDC = 0.5 / (SPOT.position[1] - BOX.height);

/**
 * A point face's stored red with zero bias, before rounding to a half float: `(d + near) / (near + far)`, d the
 * distance from the light to the point the texel's centre sees. Face 2 (−Y) looks straight down with a quarter-turn
 * view, so at NDC (x, y) a face at height h below the light is at d = h √(1 + x² + y²): the plane h 2, a box's top
 * h 1.5.
 */
export function pointRed(x, y, h, near = LOCAL_NEAR, far = BULB.range) {
  return (h * Math.sqrt(1 + x * x + y * y) + near) / (near + far);
}

/** Where the box's top covers a −Y face texel's centre: |x|, |y| (NDC) under 0.5 / 1.5 = 1/3. */
export const POINT_BOX_NDC = 0.5 / (BULB.position[1] - BOX.height);

// --- the scene --------------------------------------------------------------------------------------------------------

const MATERIAL = "myco.material@1";

/** The material files: one lit opaque material for the planes, one for the boxes. */
export function materials() {
  return {
    "materials/plane.material.json": { format: MATERIAL, color: "#8a8a8a", roughness: 0.8 },
    "materials/box.material.json": { format: MATERIAL, color: "#d9822b", roughness: 0.5 },
  };
}

/** The casters: `{ id, name, group, mesh, position, scale, material }`; each bay a plane and a box. */
export function objects() {
  const out = [];
  for (const [group, light] of [["sun-bay", SUN], ["spot-bay", SPOT], ["point-bay", BULB]]) {
    const g = light.ground;
    out.push({ id: `${group}-plane`, name: `${group}-plane`, group, mesh: "builtin:plane", position: g, scale: [1, 1, 1], material: "plane" });
    out.push({ id: `${group}-box`, name: `${group}-box`, group, mesh: "builtin:cube", position: [g[0], g[1] + BOX.height / 2, g[2]], scale: BOX.scale, material: "box" });
  }
  return out;
}

const transform = (position, rotation, scale) => {
  const data = {};
  if (position && position.some((v) => v !== 0)) data.position = position;
  if (rotation) data.rotation = rotation;
  if (scale && scale.some((v) => v !== 1)) data.scale = scale;
  return { type: "engine.Transform", data };
};

/** Zero bias on every light: the hand numbers are the stored depth with no bias. */
const NO_BIAS = Object.freeze({ shadowBias: 0, shadowNormalBias: 0 });

/** The scene file's JSON. */
export function scene() {
  const down = yawPitch(0, 90);
  const nodes = [
    { id: "camera", name: "Camera", components: [transform(CAMERA.position, yawPitch(0, CAMERA.pitch)), { type: "engine.Camera", data: { projection: "perspective", fieldOfView: CAMERA.fieldOfView } }, { type: "engine.PostProcessing", data: {} }] },
    { id: "sun", name: SUN.name, components: [transform(SUN.position, down), { type: "engine.Light", data: { type: "directional", color: [1, 0.96, 0.9, 1], intensity: 1.4, castShadows: true, shadowQuality: "pcf", ...NO_BIAS } }] },
    { id: "spot", name: SPOT.name, components: [transform(SPOT.position, down), { type: "engine.Light", data: { type: "spot", color: [1, 0.85, 0.7, 1], intensity: 3, range: SPOT.range, spotAngle: SPOT.spotAngle, castShadows: true, shadowQuality: "pcf", ...NO_BIAS } }] },
    { id: "bulb", name: BULB.name, components: [transform(BULB.position), { type: "engine.Light", data: { type: "point", color: [0.8, 0.9, 1, 1], intensity: 3, range: BULB.range, castShadows: true, ...NO_BIAS } }] },
    { id: "ambient", name: "Ambient Light", components: [transform(), { type: "engine.Light", data: { type: "ambient", intensity: 0.3 } }] },
    { id: "environment", name: "Environment", components: [transform(), { type: "engine.Environment", data: { map: "", intensity: 0, skybox: false } }] },
  ];
  for (const g of ["sun-bay", "spot-bay", "point-bay"]) nodes.push({ id: g, name: g, components: [transform()] });
  for (const o of objects()) {
    nodes.push({ id: o.id, name: o.name, parent: o.group, components: [transform(o.position, null, o.scale), { type: "engine.MeshRenderer", data: { mesh: o.mesh, material: `asset:materials/${o.material}.material.json`, castShadows: true, receiveShadows: true } }] });
  }
  return { format: "myco.scene@5", nodes };
}

/** project.json: as shadows3d's (no bootstrap, no graphics: the harness starts its World paused and adds its tiers). */
export function project() {
  return {
    name: "Render core fixture: shadow plane 3D",
    display: { width: 1280, height: 720, backgroundColor: "#6d7f94" },
    time: { fixedDeltaTime: 1 / 60 },
    render: { sortingLayers: ["Default"], pixelsPerUnit: 100 },
    autoload: [],
  };
}

// --- the layout check ---------------------------------------------------------------------------------------------------

/**
 * Where the layout fails the hand numbers: a local light's view reaching another bay (its range's ball must hold its
 * own plane and box and nothing else), a light not straight over its box, or a cascade's depth range not the boxes'
 * 0.5 m (every caster's top at 0.5 m, every plane at 0). Returns sentences.
 */
export function layoutProblems(list = objects()) {
  const problems = [];
  for (const light of [SUN, SPOT, BULB]) {
    const box = list.find((o) => o.mesh === "builtin:cube" && o.position[0] === light.position[0] && o.position[2] === light.position[2]);
    if (!box) problems.push(`${light.name} is not straight over a box`);
  }
  for (const light of [SPOT, BULB]) {
    for (const o of list) {
      if (o.position[0] === light.position[0] && o.position[2] === light.position[2]) continue;
      // a plane's nearest point (10 m square) or a box's centre within the light's range
      const half = o.mesh === "builtin:plane" ? 5 : 0.5;
      const dx = Math.max(Math.abs(o.position[0] - light.position[0]) - half, 0), dz = Math.max(Math.abs(o.position[2] - light.position[2]) - half, 0);
      if (Math.hypot(dx, o.position[1] - light.position[1], dz) < light.range) problems.push(`${o.name} is within the ${light.name} light's range`);
    }
  }
  const tops = list.map((o) => (o.mesh === "builtin:cube" ? o.position[1] + o.scale[1] / 2 : o.position[1]));
  if (Math.max(...tops) !== BOX.height || Math.min(...tops) !== 0) problems.push(`the casters span ${Math.min(...tops)} to ${Math.max(...tops)} m, not 0 to ${BOX.height}`);
  return problems;
}

// --- the files --------------------------------------------------------------------------------------------------------

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** Every file the script makes: project path → its text. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  return out;
}

/** The files under `dir` that differ from what the script makes. */
export function differences(dir = FIXTURE_DIR) {
  const out = [];
  for (const [path, want] of files()) {
    const full = join(dir, path);
    if (!existsSync(full)) out.push(`${path}: missing`);
    else if (readFileSync(full, "utf8").replaceAll("\r\n", "\n") !== want) out.push(`${path}: other text`);
  }
  return out;
}

export function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[shadowplane3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = differences();
    for (const d of diff) console.error(`[shadowplane3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  for (const [path, data] of files()) {
    const full = join(FIXTURE_DIR, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
  console.log(`[shadowplane3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) process.exit(main(process.argv.slice(2)));
