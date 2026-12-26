#!/usr/bin/env node
// The reference harness's basic 3D fixture (task F6; core-frame.md §4): a project whose picture on Babylon's path uses
// only what the core frame draws at CM1, so the two renderers' lit targets should agree to rounding. This script makes
// every file of `fixtures/basic3d/` but its README: the project, the scene, the materials, the textures (drawn here,
// pixel by pixel: no downloaded or third-party image) with their import settings, and one model (a quad whose UVs run
// from -1 to 2, so the wrap modes show: the built-in meshes' UVs stay inside 0 to 1).
//
//   node tools/render-core-frame/fixtures/basic3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). It refuses a layout in
// which an object leaves the camera's frame at a harness station (stations.mjs `DEFAULT_STATIONS`) or hides behind
// another (`layoutProblems`). The README beside the files says what each object tests.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { encodePng } from "../png.mjs";
import { DEFAULT_STATIONS, parseStations } from "../stations.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./basic3d/", import.meta.url));

/** The camera as the scene places it: 2.5 m up, 8 m in front of the middle, looking along +Z, pitched 12° down. */
export const CAMERA = Object.freeze({ position: [0, 2.5, -8], pitch: 12, fieldOfView: 55, aspect: 16 / 9, near: 0.1 });

/** The way the sun's light travels (unit): from the camera's upper right, to the left (-X: the screen's right is +X), down and away. */
export const SUN_TRAVELS = unit([-0.6, -0.55, 0.35]);

// --- small maths ----------------------------------------------------------------------------------------------------

function unit(v) {
  const l = Math.hypot(...v);
  return v.map((c) => c / l);
}
const r7 = (v) => Math.round(v * 1e7) / 1e7;
const deg = (d) => (d * Math.PI) / 180;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** The quaternion `[x, y, z, w]` of a turn about +Y by `yaw` degrees after one about +X by `pitch` degrees (the engine's order, x y z w). */
export function yawPitch(yaw, pitch = 0) {
  const sy = Math.sin(deg(yaw) / 2), cy = Math.cos(deg(yaw) / 2), sx = Math.sin(deg(pitch) / 2), cx = Math.cos(deg(pitch) / 2);
  return [cy * sx, sy * cx, -sy * sx, cy * cx].map(r7);
}

/** `v` turned by yaw then pitch, as `yawPitch(yaw, pitch)` turns it. */
function turn(v, yaw, pitch) {
  const p = deg(pitch), y = deg(yaw);
  const [x0, y0, z0] = v;
  const y1 = y0 * Math.cos(p) - z0 * Math.sin(p), z1 = y0 * Math.sin(p) + z0 * Math.cos(p);
  return [x0 * Math.cos(y) + z1 * Math.sin(y), y1, -x0 * Math.sin(y) + z1 * Math.cos(y)];
}

/** The yaw and pitch (degrees) that turn +Z to the unit vector `d` (a directional light shines along its node's +Z). */
function aim(d) {
  return { yaw: (Math.atan2(d[0], d[2]) * 180) / Math.PI, pitch: (Math.asin(-d[1]) * 180) / Math.PI };
}

// --- textures ---------------------------------------------------------------------------------------------------------

const clampByte = (v) => Math.max(0, Math.min(255, Math.round(v)));

function image(width, height, texel) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = texel(x, y);
      rgba.set([clampByte(c[0]), clampByte(c[1]), clampByte(c[2]), clampByte(c[3] ?? 255)], (y * width + x) * 4);
    }
  }
  return { width, height, rgba };
}

/** HSV (h in degrees) to 0..255 RGB. */
function hsv(h, s, v) {
  const c = v * s, hp = (h % 360) / 60, x = c * (1 - Math.abs((hp % 2) - 1)), m = v - c;
  const [r, g, b] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

/**
 * The fixture's images by name, each `{ width, height, rgba }` with rows top first. Pixel rows go top first in the
 * file; "up" in a normal map's green is toward the top row (OpenGL's convention, the import settings' default).
 */
export function images() {
  return {
    // Colour: 16-pixel squares, one of them a hue ramp across the image (sRGB decoding and filtering of colour).
    checker: image(128, 128, (x, y) => (((x >> 4) + (y >> 4)) & 1 ? hsv((x / 128) * 300, 0.7, 0.9) : [40, 40, 48])),
    // Normal map: 4 × 4 domes on a flat field (the tangent frame, and its handedness on a mirrored instance).
    bumps: image(128, 128, (x, y) => {
      const dx = ((x % 32) - 15.5) / 13, dy = -((y % 32) - 15.5) / 13; // dy up
      const n = dx * dx + dy * dy < 1 ? unit([dx * 0.8, dy * 0.8, 1]) : [0, 0, 1];
      return [(n[0] * 0.5 + 0.5) * 255, (n[1] * 0.5 + 0.5) * 255, (n[2] * 0.5 + 0.5) * 255];
    }),
    // Metal and roughness (glTF's channels: occlusion red, kept white; roughness green; metal blue): the left half
    // dielectric, the right half metal; roughness from 0.05 at the bottom to 0.95 at the top.
    metalrough: image(128, 128, (x, y) => [255, 255 * (0.05 + 0.9 * (1 - y / 127)), x < 64 ? 0 : 255]),
    // Emission: rings of orange and cyan on black.
    rings: image(128, 128, (x, y) => {
      const r = Math.hypot(x - 63.5, y - 63.5);
      if (r > 60 || r % 8 >= 5) return [0, 0, 0];
      return Math.floor(r / 8) % 2 ? [40, 200, 255] : [255, 140, 40];
    }),
    // An asymmetric glyph (an "F" and a red corner): which way the UVs run, tiled and mirrored.
    glyph: image(32, 32, (x, y) => {
      if (x >= 24 && x <= 29 && y >= 24 && y <= 29) return [220, 30, 30];
      const bar = (x0, x1, y0, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
      if (bar(6, 10, 4, 27) || bar(6, 25, 4, 8) || bar(6, 19, 14, 18)) return [30, 50, 160];
      return [230, 230, 230];
    }),
    // 16 × 16 texels of six colours (point filtering: each texel a sharp square, magnified about four times).
    pixels: image(16, 16, (x, y) => {
      const palette = [[230, 60, 60], [60, 180, 80], [60, 90, 220], [240, 200, 40], [30, 30, 30], [240, 240, 240]];
      return palette[(x * 7 + y * 13 + ((x * y) % 5)) % palette.length];
    }),
    // The cutout: a disc whose alpha falls from 1 (radius 24) to 0 (radius 64), so the 0.5 threshold cuts at radius 44;
    // diagonal stripes of yellow and blue. Every colour channel is 0 or 255, so a decoder that premultiplies the alpha
    // and divides it out again gets the same colour back (a channel between would round differently at low alpha).
    disc: image(128, 128, (x, y) => {
      const r = Math.hypot(x - 63.5, y - 63.5);
      const a = Math.max(0, Math.min(1, (64 - r) / 40)) * 255;
      return Math.floor((x + y) / 12) % 2 ? [255, 255, 0, a] : [0, 0, 255, a];
    }),
    // Wrap: red rising to the right, green rising upward, a black corner square at the top left; outside 0..1 a
    // repeat, a clamp and a mirror each look different.
    ramp: image(32, 32, (x, y) => (x < 8 && y < 8 ? [0, 0, 0] : [(255 * x) / 31, (255 * (31 - y)) / 31, 64])),
  };
}

/**
 * The texture files: `textures/<name>-<mips>.png` with its import settings, an image drawn twice, once with mips on
 * (`-mips`, read trilinear, or point with nearest mips) and once with mips off (`-nomips`, level 0 alone).
 */
export function textures() {
  const all = images();
  const out = [];
  const add = (name, imageName, settings) => {
    for (const mipmaps of [true, false]) out.push({ file: `textures/${name}-${mipmaps ? "mips" : "nomips"}.png`, image: all[imageName], settings: { wrap: "repeat", filter: "linear", ...settings, mipmaps } });
  };
  add("checker", "checker");
  add("bumps", "bumps");
  add("metalrough", "metalrough");
  add("rings", "rings");
  add("glyph", "glyph");
  add("pixels-point", "pixels", { filter: "point" });
  add("disc", "disc");
  for (const wrap of ["repeat", "clamp", "mirror"]) add(`ramp-${wrap}`, "ramp", { wrap });
  return out;
}

// --- materials ----------------------------------------------------------------------------------------------------------

const MATERIAL = "myco.material@1";
const tex = (name, mips) => `asset:textures/${name}-${mips ? "mips" : "nomips"}.png`;

/** The roughness steps of the sphere rows. */
export const ROUGHNESS_STEPS = Object.freeze([0.05, 0.25, 0.5, 0.75, 1]);

/** The material files: `materials/<name>.material.json` → its JSON. Every one is the lit shader, opaque or cutout. */
export function materials() {
  const m = {
    "grazing-floor": { color: "#7a7a7a", roughness: 0.3 },
    "grazing-card": { color: "#5a6b7d", roughness: 0.2 },
    "opaque-plain": { color: "#d9822b", roughness: 0.5 },
    mirrored: { texture: tex("glyph", false), normalMap: tex("bumps", false), roughness: 0.4 },
  };
  ROUGHNESS_STEPS.forEach((r, i) => {
    m[`dielectric-r${r}`] = { color: "#b03a2e", metalness: 0, roughness: r };
    m[`metal-r${r}`] = { color: "#d4a84b", metalness: 1, roughness: r };
  });
  for (const mips of [true, false]) {
    const k = mips ? "mips" : "nomips";
    m[`base-colour-map-${k}`] = { texture: tex("checker", mips), roughness: 0.6 };
    m[`normal-map-${k}`] = { color: "#9aa4b0", normalMap: tex("bumps", mips), roughness: 0.35 };
    m[`metal-rough-map-${k}`] = { color: "#c8c8c8", metalRoughMap: tex("metalrough", mips), metalness: 1, roughness: 1 };
    m[`emissive-map-${k}`] = { color: "#202020", emission: "#ffffff", emissionMap: tex("rings", mips), roughness: 0.7 };
    m[`uv-scale-${k}`] = { texture: tex("glyph", mips), tiling: [3, 2], roughness: 0.6 };
    m[`filter-point-${k}`] = { texture: tex("pixels-point", mips), roughness: 0.6 };
    m[`cutout-two-sided-${k}`] = { texture: tex("disc", mips), alphaMode: "cutout", alphaCutoff: 0.5, doubleSided: true, roughness: 0.5 };
    for (const wrap of ["repeat", "clamp", "mirror"]) m[`wrap-${wrap}-${k}`] = { texture: tex(`ramp-${wrap}`, mips), roughness: 0.6 };
  }
  return Object.fromEntries(Object.entries(m).map(([name, fields]) => [`materials/${name}.material.json`, { format: MATERIAL, ...fields }]));
}

// --- the model --------------------------------------------------------------------------------------------------------

/** The wide-UV quad's path. */
export const WIDE_QUAD = "models/wide-uv-quad.obj";

/**
 * A 1 m quad facing -Z (as `builtin:quad`) whose UVs run from -1 to 2: three repeats across, so the image's wrap mode
 * decides what lies outside the middle third. Wavefront's counter-clockwise front face; the import's default facing
 * (`forward`, which mirrors x) keeps it facing -Z.
 */
export function wideQuadObj() {
  return [
    "# A 1 m quad facing -Z with UVs from -1 to 2 (the render-core-frame basic3d fixture; made by fixtures/basic3d.mjs)",
    "o WideUvQuad",
    "v 0.5 -0.5 0",
    "v -0.5 -0.5 0",
    "v -0.5 0.5 0",
    "v 0.5 0.5 0",
    "vt -1 -1",
    "vt 2 -1",
    "vt 2 2",
    "vt -1 2",
    "vn 0 0 -1",
    "f 1/1/1 2/2/1 3/3/1 4/4/1",
    "",
  ].join("\n");
}

// --- the scene --------------------------------------------------------------------------------------------------------

/** A group's Transform-only node and its children. */
const QUAD = "builtin:quad", CUBE = "builtin:cube", SPHERE = "builtin:sphere";
const BOUND = { [QUAD]: Math.SQRT1_2, [WIDE_QUAD]: Math.SQRT1_2, [CUBE]: Math.sqrt(3) / 2, [SPHERE]: 0.5 };

/**
 * The scene's drawn objects: `{ id, name, parent, mesh, material, position, rotation (yaw, pitch degrees), scale,
 * tests }`, in world space (every group sits at the origin unturned). `tests` is what the object is there for.
 */
export function objects() {
  const out = [];
  const add = (o) => out.push({ rotation: [0, 0], scale: [1, 1, 1], ...o });
  add({ id: "grazing-floor", name: "grazing-floor", parent: null, mesh: "builtin:plane", material: "grazing-floor", position: [0, 0, 0], scale: [1, 1, 2], tests: "a large plain surface seen down to grazing angles toward the back: the specular lobe and the visibility term as N·V falls to 0" });
  // The lit maths: dielectric and metal rows of spheres stepping roughness, behind and above the texture tiers.
  ROUGHNESS_STEPS.forEach((r, i) => {
    const x = 3 - 1.5 * i;
    add({ id: `dielectric-r${i}`, name: `dielectric-r${r}`, parent: "metal-rough-steps", mesh: SPHERE, material: `dielectric-r${r}`, position: [x, 2.6, 3], scale: [0.9, 0.9, 0.9], tests: `metalness 0, roughness ${r}` });
    add({ id: `metal-r${i}`, name: `metal-r${r}`, parent: "metal-rough-steps", mesh: SPHERE, material: `metal-r${r}`, position: [x, 3.75, 3], scale: [0.9, 0.9, 0.9], tests: `metalness 1, roughness ${r}` });
  });
  // The texture tiers: quads facing the camera, mips off below, mips on above, the same eight tests in each.
  const tier = [
    ["base-colour-map", "base colour texture (sRGB) times the colour"],
    ["normal-map", "tangent-space normal map"],
    ["metal-rough-map", "metal (blue) and roughness (green) texture times the factors"],
    ["emissive-map", "emissive texture times the emission colour"],
    ["uv-scale", "texture scale: tiling [3, 2] (a tiled texture repeats)"],
    ["filter-point", "point filtering, magnified about four times"],
    ["cutout-two-sided-front", "alpha test at 0.5 on soft alpha, front face"],
    ["cutout-two-sided-back", "the same card turned away: its back face, drawn because two-sided"],
  ];
  for (const mips of [false, true]) {
    const k = mips ? "mips" : "nomips";
    tier.forEach(([test, what], i) => {
      const back = test.endsWith("-back");
      const material = test.startsWith("cutout-two-sided") ? `cutout-two-sided-${k}` : `${test}-${k}`;
      add({ id: `${test}-${k}`, name: `${test}-${k}`, parent: `textures-${k}`, mesh: QUAD, material, position: [2.45 - 0.7 * i, mips ? 1.15 : 0.45, -1], rotation: [back ? 180 : 0, 0], scale: [0.6, 0.6, 0.6], tests: `${what}; mips ${mips ? "on" : "off"}` });
    });
  }
  // The wrap tier: the wide-UV quad with each wrap mode, mips off then on; and a single-sided quad turned away.
  [false, true].forEach((mips, m) => {
    const k = mips ? "mips" : "nomips";
    ["repeat", "clamp", "mirror"].forEach((wrap, w) => {
      add({ id: `wrap-${wrap}-${k}`, name: `wrap-${wrap}-${k}`, parent: "wrap", mesh: WIDE_QUAD, material: `wrap-${wrap}-${k}`, position: [2.1 - 0.7 * (m * 3 + w), 1.85, -1], scale: [0.6, 0.6, 0.6], tests: `sampler wrap ${wrap} on UVs from -1 to 2; mips ${mips ? "on" : "off"}` });
    });
  });
  add({ id: "culled-back-face", name: "culled-back-face", parent: "wrap", mesh: QUAD, material: "opaque-plain", position: [-2.1, 1.85, -1], rotation: [180, 0], scale: [0.6, 0.6, 0.6], tests: "a single-sided quad turned away: nothing is drawn (back-face culling)" });
  // The near row, low on the screen, below everything else.
  add({ id: "opaque-plain", name: "opaque-plain", parent: "near-row", mesh: CUBE, material: "opaque-plain", position: [0.9, 0.25, -4], rotation: [30, 0], scale: [0.5, 0.5, 0.5], tests: "opaque lit, no texture: colour, roughness, the sun and the ambient light on three faces" });
  add({ id: "mirrored-scale", name: "mirrored-scale", parent: "near-row", mesh: CUBE, material: "mirrored", position: [0, 0.3, -4], rotation: [30, 0], scale: [-0.55, 0.55, 0.55], tests: "a negative scale (x): the front face turned round, the glyph mirrored, the normal map's tangent frame mirrored" });
  add({ id: "mirrored-scale-reference", name: "mirrored-scale-reference", parent: "near-row", mesh: CUBE, material: "mirrored", position: [-0.9, 0.3, -4], rotation: [30, 0], scale: [0.55, 0.55, 0.55], tests: "the same cube unmirrored, for comparison" });
  // Turned so the scene's camera sees it at N·V 0.1 (about 84° off its normal), its face toward the sun's side.
  const card = [1.8, 0.5, -3.5];
  add({ id: "grazing-card", name: "grazing-card", parent: "near-row", mesh: QUAD, material: "grazing-card", position: card, rotation: [grazingYaw(card, 0.1), 0], scale: [2.5, 0.8, 1], tests: "a glossy card seen nearly edge-on and lit from the front: the specular lobe and the geometry term at N·V near 0" });
  return out;
}

/** The quad's normal (it faces -Z unturned) after a turn of `yaw` degrees about +Y. */
const quadNormal = (yaw) => [-Math.sin(deg(yaw)), 0, -Math.cos(deg(yaw))];

/**
 * The yaw (degrees, to 0.01) that turns a quad at `at` so the scene's camera sees it at `cosView` (N·V), with the sun
 * on its front (N·L > 0): searched, as the two conditions have no tidy closed form together.
 */
export function grazingYaw(at, cosView) {
  const v = unit(sub(CAMERA.position, at)), toSun = SUN_TRAVELS.map((c) => -c);
  let best = null;
  for (let i = -18000; i <= 18000; i++) {
    const yaw = i / 100, n = quadNormal(yaw);
    if (dot(n, toSun) <= 0) continue;
    const miss = Math.abs(dot(n, v) - cosView);
    if (best === null || miss < best.miss) best = { yaw, miss };
  }
  return best.yaw;
}

/** The groups (Transform-only parents at the origin), in the order the scene lists them. */
const GROUPS = ["metal-rough-steps", "textures-nomips", "textures-mips", "wrap", "near-row"];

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
    { id: "sun", name: "Sun", components: [transform([0, 6, 0], [r7(sun.yaw), r7(sun.pitch)]), { type: "engine.Light", data: { type: "directional", color: [1, 0.96, 0.9, 1], intensity: 1.4, castShadows: false } }] },
    { id: "ambient", name: "Ambient Light", components: [transform(), { type: "engine.Light", data: { type: "ambient", intensity: 0.3 } }] },
    // No image-based light: without an Environment, Babylon's path lights lit materials with the studio room at the
    // default rig's intensity (render/babylon/environmentRig.ts 110); an Environment with no map and intensity 0 sets
    // the scene's environment intensity to 0, which scales every image-based term (the README cites the lines).
    { id: "environment", name: "Environment", components: [transform(), { type: "engine.Environment", data: { map: "", intensity: 0, skybox: false } }] },
  ];
  for (const g of GROUPS) nodes.push({ id: g, name: g, components: [transform()] });
  for (const o of objects()) {
    const node = { id: o.id, name: o.name };
    if (o.parent) node.parent = o.parent;
    node.components = [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: o.mesh === WIDE_QUAD ? `asset:${WIDE_QUAD}` : o.mesh, material: `asset:materials/${o.material}.material.json`, castShadows: false, receiveShadows: false } }];
    nodes.push(node);
  }
  return { format: "myco.scene@5", nodes };
}

/** project.json: the size the harness draws at and the background colour; no bootstrap (the harness starts its World paused). */
export function project() {
  return {
    name: "Render core fixture: basic 3D",
    display: { width: 1280, height: 720, backgroundColor: "#6d7f94" },
    time: { fixedDeltaTime: 1 / 60 },
    render: { sortingLayers: ["Default"], pixelsPerUnit: 100 },
    autoload: [],
  };
}

// --- the layout check ---------------------------------------------------------------------------------------------------

/** The unit shape of a mesh, in its own space: `quad` (1 m, z 0), `box` (1 m cube) or `ball` (0.5 m radius). */
const SHAPE = { [QUAD]: "quad", [WIDE_QUAD]: "quad", [CUBE]: "box", [SPHERE]: "ball" };

/** Points of the unit shape the layout looks at: its corners (a ball: its six poles). */
function corners(shape, k = 1) {
  const h = 0.5 * k;
  if (shape === "quad") return [[-h, -h, 0], [h, -h, 0], [h, h, 0], [-h, h, 0]];
  if (shape === "ball") return [[h, 0, 0], [-h, 0, 0], [0, h, 0], [0, -h, 0], [0, 0, h], [0, 0, -h]];
  const out = [];
  for (const x of [-h, h]) for (const y of [-h, h]) for (const z of [-h, h]) out.push([x, y, z]);
  return out;
}

/** An object's point `p` (its own space) in the world: scaled, turned, moved. */
const place = (o, p) => {
  const t = turn([p[0] * o.scale[0], p[1] * o.scale[1], p[2] * o.scale[2]], o.rotation[0], o.rotation[1]);
  return [t[0] + o.position[0], t[1] + o.position[1], t[2] + o.position[2]];
};

/** A world point in an object's own space (the inverse of `place`). */
function unplace(o, p) {
  const v = sub(p, o.position);
  // turn back: undo the yaw, then the pitch
  const y = deg(-o.rotation[0]), x1 = v[0] * Math.cos(y) + v[2] * Math.sin(y), z1 = -v[0] * Math.sin(y) + v[2] * Math.cos(y);
  const pi = deg(-o.rotation[1]), y2 = v[1] * Math.cos(pi) - z1 * Math.sin(pi), z2 = v[1] * Math.sin(pi) + z1 * Math.cos(pi);
  return [x1 / o.scale[0], y2 / o.scale[1], z2 / o.scale[2]];
}

/** Whether the segment from `a` to `b` (world) passes through object `o`'s shape short of `b` (by 1%). */
function blocks(o, a, b) {
  const p = unplace(o, a), q = unplace(o, b), d = sub(q, p);
  const shape = SHAPE[o.mesh], end = 0.99;
  if (shape === "quad") {
    if (Math.abs(d[2]) < 1e-12) return false;
    const t = -p[2] / d[2];
    if (t <= 0 || t >= end) return false;
    return Math.abs(p[0] + t * d[0]) <= 0.5 && Math.abs(p[1] + t * d[1]) <= 0.5;
  }
  if (shape === "ball") {
    const A = dot(d, d), B = 2 * dot(p, d), C = dot(p, p) - 0.25, disc = B * B - 4 * A * C;
    if (disc < 0) return false;
    const t = (-B - Math.sqrt(disc)) / (2 * A);
    return t > 0 && t < end;
  }
  let lo = 0, hi = end;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-12) {
      if (Math.abs(p[i]) > 0.5) return false;
      continue;
    }
    let t0 = (-0.5 - p[i]) / d[i], t1 = (0.5 - p[i]) / d[i];
    if (t0 > t1) [t0, t1] = [t1, t0];
    lo = Math.max(lo, t0);
    hi = Math.min(hi, t1);
    if (lo > hi) return false;
  }
  return true;
}

/**
 * Where the layout fails at `stations` (stations.mjs's parsed stations): every corner of each object must lie inside
 * the camera's frame (with `margin`, a share of the half-size, to spare), and the lines from the camera to its centre
 * and to its corners pulled halfway in must not pass through a nearer object. The floor is left out (it fills the
 * frame's bottom behind everything). Returns the problems as sentences; none when the layout holds.
 */
export function layoutProblems(list = objects(), stations = parseStations(DEFAULT_STATIONS.join(",")), margin = 0.03) {
  const problems = [];
  const tanV = Math.tan(deg(CAMERA.fieldOfView) / 2), tanH = tanV * CAMERA.aspect;
  const drawn = list.filter((o) => SHAPE[o.mesh]);
  for (const s of stations) {
    // The station turns the camera about the world's vertical (page.mjs `holdStation`: `rotateY(yaw, "parent")`).
    const yaw = s.yaw, pitch = CAMERA.pitch + s.pitch;
    // The screen's right is the camera's +X (left-handed: instances3d.mjs `viewAt`); the test below is symmetric anyway.
    const forward = turn([0, 0, 1], yaw, pitch), up = turn([0, 1, 0], yaw, pitch), right = turn([1, 0, 0], yaw, pitch);
    for (const o of drawn) {
      const out = new Set();
      for (const c of corners(SHAPE[o.mesh])) {
        const v = sub(place(o, c), CAMERA.position);
        const z = dot(v, forward), x = dot(v, right), y = dot(v, up);
        if (z <= CAMERA.near) out.add("is behind the camera");
        else if (Math.abs(x) / z > tanH * (1 - margin)) out.add("leaves the frame at the side");
        else if (Math.abs(y) / z > tanV * (1 - margin)) out.add("leaves the frame at the top or bottom");
      }
      for (const why of out) problems.push(`${s.name}: ${o.name} ${why}`);
    }
  }
  for (const o of drawn) {
    const looks = [o.position, ...corners(SHAPE[o.mesh], 0.5).map((c) => place(o, c))];
    for (const b of drawn) if (b !== o && looks.some((p) => blocks(b, CAMERA.position, p))) problems.push(`${o.name} is hidden behind ${b.name}`);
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
  for (const t of textures()) {
    out.set(t.file, encodePng(t.image.width, t.image.height, t.image.rgba));
    out.set(`${t.file}.meta.json`, json({ format: "myco.import@1", ...t.settings }));
  }
  out.set(WIDE_QUAD, wideQuadObj());
  out.set(`${WIDE_QUAD}.meta.json`, json({ format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off" }));
  return out;
}

/** Decodes a PNG this script wrote (8-bit RGBA, no filter): `{ width, height, rgba }`. Throws for any other PNG. */
export async function decodeOwnPng(bytes) {
  const { inflateSync } = await import("node:zlib");
  const b = Buffer.from(bytes);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let at = 8, width = 0, height = 0;
  const idat = [];
  while (at < b.length) {
    const length = b.readUInt32BE(at), type = b.toString("latin1", at + 4, at + 8), data = b.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6) throw new Error("not 8-bit RGBA");
    } else if (type === "IDAT") idat.push(data);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat)), rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    if (raw[row] !== 0) throw new Error(`row ${y} is filtered`);
    rgba.set(raw.subarray(row + 1, row + 1 + width * 4), y * width * 4);
  }
  return { width, height, rgba };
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
    console.error(`[basic3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[basic3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  for (const [path, data] of files()) {
    const full = join(FIXTURE_DIR, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
  console.log(`[basic3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
