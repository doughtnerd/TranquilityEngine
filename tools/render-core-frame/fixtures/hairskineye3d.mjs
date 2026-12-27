#!/usr/bin/env node
// The reference harness's hair, skin and eye fixture (task D18′; ADR 0691): each of the three shading models drawn with
// its maps and without them, under the cascaded sun on a plain ground, so what the core frame's geometry halves
// (src/engine/render/core/frame/hairSkinEye.ts) write to the targets can be compared with Babylon's. This script makes
// every file of `fixtures/hairskineye3d/` but its README: the project, the scene, the materials, the textures (drawn
// here, pixel by pixel) with their import settings, and two models: `models/cards.gltf` (hair cards with UVs and
// tangents, the strands along u) and `models/eyeball.obj` (a ball whose UV centre is the pupil).
//
//   node tools/render-core-frame/fixtures/hairskineye3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1).
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { encodePng } from "../png.mjs";
import { CAMERA, STATIONS, baseNodes, baseProject, differencesOf, dot, inFrame, json, length, materialFiles, place, scale, sub, transform, view, writeFiles } from "./clusters3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./hairskineye3d/", import.meta.url));

const round = (v) => Math.round(v * 1e5) / 1e5;
const unit = (a) => scale(a, 1 / length(a));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// --- the hair cards ---------------------------------------------------------------------------------------------------

/** The cards: `COUNT` strips `WIDTH` m wide side by side, overlapping, hanging `LENGTH` m from y = 0 and curling towards -Z. */
export const CARDS = Object.freeze({ path: "models/cards.gltf", count: 5, width: 0.3, step: 0.2, length: 1.5, curl: 0.35, segments: 8 });

/**
 * The cards in the engine's space (left-handed, the cards facing -Z): `{ positions, normals, tangents, uvs, indices }`.
 * u runs down the strand from root to tip, v across the card to +X; the tangent runs along u, its w the sign that
 * makes `cross(normal, tangent) * w` run along v.
 */
export function cards() {
  const positions = [], normals = [], tangents = [], uvs = [], indices = [];
  for (let c = 0; c < CARDS.count; c++) {
    const middle = (c - (CARDS.count - 1) / 2) * CARDS.step, depth = (c % 2) * 0.03;
    for (let s = 0; s <= CARDS.segments; s++) {
      const u = s / CARDS.segments;
      const along = unit([0, -CARDS.length, -2 * CARDS.curl * u]), facing = cross(along, [1, 0, 0]);
      const normal = facing[2] < 0 ? facing : scale(facing, -1);
      const hand = dot(cross(normal, along), [1, 0, 0]) < 0 ? -1 : 1;
      for (const v of [0, 1]) {
        positions.push([middle + (v - 0.5) * CARDS.width, -CARDS.length * u, depth - CARDS.curl * u * u]);
        normals.push(normal);
        tangents.push([...along, hand]);
        uvs.push([u, v]);
      }
      if (s === CARDS.segments) continue;
      const at = positions.length - 2;
      indices.push([at, at + 1, at + 2], [at + 2, at + 1, at + 3]);
    }
  }
  return { positions, normals, tangents, uvs, indices };
}

/**
 * The cards as glTF text: the engine's space mirrored in x (the import mirrors it back: right-handed, so a triangle
 * winds the other way and a tangent's w turns), v downwards.
 */
export function cardsGltf() {
  const g = cards();
  const mirror = (p) => [-p[0], p[1], p[2]];
  const lists = {
    POSITION: { type: "VEC3", rows: g.positions.map(mirror) },
    NORMAL: { type: "VEC3", rows: g.normals.map(mirror) },
    TANGENT: { type: "VEC4", rows: g.tangents.map((t) => [...mirror(t), -t[3]]) },
    TEXCOORD_0: { type: "VEC2", rows: g.uvs.map(([u, v]) => [u, 1 - v]) },
  };
  const views = [], accessors = [], chunks = [];
  let at = 0;
  const add = (array, type, count, extra = {}) => {
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    views.push({ buffer: 0, byteOffset: at, byteLength: bytes.length });
    accessors.push({ bufferView: views.length - 1, componentType: array instanceof Float32Array ? 5126 : 5123, count, type, ...extra });
    const padded = Buffer.alloc(Math.ceil(bytes.length / 4) * 4);
    bytes.copy(padded);
    chunks.push(padded);
    at += padded.length;
    return accessors.length - 1;
  };
  const attributes = {};
  for (const [name, { type, rows }] of Object.entries(lists)) {
    const data = Float32Array.from(rows.flat().map((v) => round(v) + 0)); // + 0: no negative zero
    const column = (k) => rows.map((_, i) => data[i * 3 + k]);
    const extra = name === "POSITION" ? { min: [0, 1, 2].map((k) => Math.min(...column(k))), max: [0, 1, 2].map((k) => Math.max(...column(k))) } : {};
    attributes[name] = add(data, type, rows.length, extra);
  }
  // Clockwise seen from the front in the engine's space is counter-clockwise in the mirrored one.
  const front = g.indices.map(([a, b, c]) => {
    const n = cross(sub(g.positions[b], g.positions[a]), sub(g.positions[c], g.positions[a]));
    return dot(n, g.normals[a]) > 0 ? [a, c, b] : [a, b, c];
  });
  const indices = add(Uint16Array.from(front.flat()), "SCALAR", front.length * 3);
  const bytes = Buffer.concat(chunks);
  return json({
    asset: { version: "2.0", generator: "tools/render-core-frame/fixtures/hairskineye3d.mjs" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Cards", mesh: 0 }],
    meshes: [{ name: "Cards", primitives: [{ attributes, indices, material: 0 }] }],
    materials: [{ name: "Hair", doubleSided: true, pbrMetallicRoughness: { metallicFactor: 0 } }],
    accessors,
    bufferViews: views,
    buffers: [{ uri: `data:application/octet-stream;base64,${bytes.toString("base64")}`, byteLength: bytes.length }],
  });
}

// --- the eyeball ------------------------------------------------------------------------------------------------------

/** The eyeball: a ball of `radius` m whose pupil looks along -Z, `rings` rings of `sides` from the pupil to the back. */
export const EYEBALL = Object.freeze({ path: "models/eyeball.obj", radius: 0.5, rings: 32, sides: 48 });

/** The eyeball's point `angle` radians from the pupil, `turn` radians about the axis, in the engine's space, and its UV: the angle from (0.5, 0.5), the back's a circle of radius 0.5. */
export function eyePoint(angle, turn) {
  const s = Math.sin(angle), r = angle / Math.PI / 2;
  return { normal: [s * Math.cos(turn), s * Math.sin(turn), -Math.cos(angle)], uv: [0.5 + r * Math.cos(turn), 0.5 + r * Math.sin(turn)] };
}

/** The eyeball as a Wavefront OBJ (mirrored in x, as the import mirrors it back). */
export function eyeballObj() {
  const { radius, rings, sides } = EYEBALL;
  const v = [], vt = [], vn = [], f = [];
  for (let r = 0; r <= rings; r++) {
    for (let s = 0; s <= sides; s++) {
      const { normal, uv } = eyePoint((r / rings) * Math.PI, (s / sides) * 2 * Math.PI);
      const n = [-normal[0], normal[1], normal[2]];
      v.push(`v ${n.map((c) => (c * radius).toFixed(5)).join(" ")}`);
      vn.push(`vn ${n.map((c) => c.toFixed(5)).join(" ")}`);
      vt.push(`vt ${uv.map((c) => c.toFixed(5)).join(" ")}`);
    }
  }
  const corner = (r, s) => {
    const i = r * (sides + 1) + s + 1;
    return `${i}/${i}/${i}`;
  };
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < sides; s++) {
      // counter-clockwise seen from outside, in the file's space; the poles' quads are one triangle
      if (r > 0) f.push(`f ${corner(r, s)} ${corner(r + 1, s)} ${corner(r, s + 1)}`);
      if (r < rings - 1) f.push(`f ${corner(r, s + 1)} ${corner(r + 1, s)} ${corner(r + 1, s + 1)}`);
    }
  }
  return `${["# An eyeball whose UV centre is the pupil (made by fixtures/hairskineye3d.mjs)", "o Eyeball", ...v, ...vt, ...vn, ...f].join("\n").replaceAll("-0.00000", "0.00000")}\n`;
}

// --- the textures -----------------------------------------------------------------------------------------------------

function image(width, height, texel) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set(texel((x + 0.5) / width, 1 - (y + 0.5) / height).map((c) => Math.max(0, Math.min(255, Math.round(c)))), (y * width + x) * 4);
  }
  return { width, height, rgba };
}

/** How far the wavy strands swing across the card (in v), and how often down it. */
export const WAVE = Object.freeze({ swing: 0.08, times: 3 });
const swing = (u) => WAVE.swing * Math.sin(2 * Math.PI * WAVE.times * u);
/** The wavy strands' direction at `u` in the card's own metres, along u and along v. */
export const waveDirection = (u) => unit([CARDS.length, CARDS.width * WAVE.swing * 2 * Math.PI * WAVE.times * Math.cos(2 * Math.PI * WAVE.times * u), 0]).slice(0, 2);

/** The strands at (u, v): 14 across, opaque or cut out (alpha 255 or 0), fewer towards the tip. */
function strands(u, v) {
  const at = v * 14, strand = Math.floor(at), off = Math.abs(at - strand - 0.5);
  const shade = 0.7 + 0.3 * (((strand * 5) % 7) / 6);
  const inside = v > 0.03 && v < 0.97 && off < 0.42 - 0.3 * u && u < 1 - 0.04 * (strand % 5);
  return [200 * shade, 130 * shade, 70 * shade, inside ? 255 : 0];
}

/** The images by name, as functions of (u, v), v upwards. */
export function images() {
  const iris = (u, v) => {
    const x = u * 2 - 1, y = v * 2 - 1, r = Math.hypot(x, y), spoke = 0.75 + 0.25 * Math.sin(Math.atan2(y, x) * 24);
    if (r < 0.35) return [5, 5, 6, 255];
    return [60 * spoke, (110 + 60 * r) * spoke, 170 * spoke, 255];
  };
  return {
    strands: image(256, 128, strands),
    waves: image(256, 128, (u, v) => strands(u, v - swing(u))),
    // the wavy strands' direction, red along u and green along v
    "waves-flow": image(256, 4, (u) => [...waveDirection(u).map((c) => (c * 0.5 + 0.5) * 255), 0, 255]),
    // specular strength in red: bands from none to full
    "skin-specular": image(64, 64, (u, v) => [255 * (Math.floor(v * 8) / 7), 0, 0, 255]),
    // curvature in red: 0 to 0.5 per mm around the ball
    "skin-curvature": image(64, 4, (u) => [255 * Math.abs(u * 2 - 1), 0, 0, 255]),
    iris: image(128, 128, iris),
    // the white with veins thickening away from the iris
    sclera: image(128, 128, (u, v) => {
      const x = u - 0.5, y = v - 0.5, r = Math.hypot(x, y), a = Math.atan2(y, x);
      const vein = Math.abs(Math.sin(a * 7 + 6 * r)) < 0.35 * r ? 1 : 0;
      return [235, 225 - 120 * vein, 215 - 120 * vein, 255];
    }),
  };
}

/** Each texture's import settings: no mips (a cutout's mips keep their coverage on Babylon's path alone, ADR 0760), clamped. */
const TEXTURE_META = json({ format: "myco.import@1", mipmaps: false, wrap: "clamp" });
const MODEL_META = json({ format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off" });

// --- the scene --------------------------------------------------------------------------------------------------------

const tex = (name) => `asset:textures/${name}.png`;

/** The materials by name. The eye's iris lies 30 mm behind its cornea: the ball is 40 times an eye's size, less than to scale so the parallax stays inside the iris. */
export function materials() {
  const hair = { shader: "hair", color: "#ffffff", alphaCutoff: 0.5, doubleSided: true, primaryRoughness: 0.35, secondaryRoughness: 0.55 };
  const skin = { shader: "skin", color: "#d8a488", roughness: 0.5 };
  const eye = { shader: "eye", color: "#ffffff", roughness: 0.4, irisRadius: 0.1, irisDepth: 30, limbalRingWidth: 0.12 };
  return {
    floor: { color: "#8a8a8a", roughness: 0.8 },
    "hair-flow": { ...hair, texture: tex("waves"), flowMap: tex("waves-flow") },
    "hair-tangent": { ...hair, texture: tex("strands") },
    "skin-maps": { ...skin, specularMap: tex("skin-specular"), curvatureMap: tex("skin-curvature") },
    "skin-plain": skin,
    "eye-maps": { ...eye, irisTexture: tex("iris"), scleraTexture: tex("sclera") },
    "eye-plain": { ...eye, color: "#e8e0d8", pupilScale: 1.4, limbalRingColor: "#402010", limbalRingWidth: 0.3 },
  };
}

/** The scene's objects, left to right: `{ name, mesh, material, position, rotation (yaw, pitch degrees), scale }`. */
export function objects() {
  const ball = [1.2, 1.2, 1.2];
  return [
    { name: "hair-flow", mesh: `asset:${CARDS.path}`, material: "hair-flow", position: [-3.2, 1.85, 1], rotation: [0, 0], scale: [1, 1, 1] },
    { name: "hair-tangent", mesh: `asset:${CARDS.path}`, material: "hair-tangent", position: [-1.8, 1.85, 1], rotation: [15, 0], scale: [1, 1, 1] },
    { name: "skin-maps", mesh: "builtin:sphere", material: "skin-maps", position: [-0.4, 1, 1], rotation: [0, 0], scale: ball },
    { name: "skin-plain", mesh: "builtin:sphere", material: "skin-plain", position: [1, 1, 1], rotation: [0, 0], scale: ball },
    { name: "eye-maps", mesh: `asset:${EYEBALL.path}`, material: "eye-maps", position: [2.4, 1, 1], rotation: [25, 0], scale: ball },
    { name: "eye-plain", mesh: `asset:${EYEBALL.path}`, material: "eye-plain", position: [3.8, 1, 1], rotation: [0, 0], scale: ball },
  ];
}

export function scene() {
  const nodes = baseNodes({ floor: { position: [0, 0, 20], scale: [8, 1, 8] } });
  for (const o of objects()) {
    nodes.push({ id: o.name, name: o.name, components: [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: o.mesh, material: `asset:materials/${o.material}.material.json`, castShadows: true, receiveShadows: true } }] });
  }
  return { format: "myco.scene@5", nodes };
}

export const project = () => baseProject("Render core fixture: hair, skin and eye 3D");

// --- the layout -------------------------------------------------------------------------------------------------------

/** An object's own points: its model's vertices, or a ball's extremes. */
function ownPoints(o) {
  if (o.mesh === `asset:${CARDS.path}`) return cards().positions;
  const out = [];
  for (let r = 0; r <= 8; r++) for (let s = 0; s < 16; s++) out.push(scale(eyePoint((r / 8) * Math.PI, (s / 8) * Math.PI).normal, 0.5));
  return out;
}
const worldPoints = (o) => ownPoints(o).map((p) => place(o, p));

/** What is wrong with the layout: an object outside a station's frame, under the floor, or against another on the screen's x; an eye whose iris the camera does not see. */
export function layoutProblems(list = objects()) {
  const problems = [];
  for (const station of STATIONS) {
    const v = view(station, CAMERA);
    for (const o of list) if (!worldPoints(o).every((p) => inFrame(v, p, 0.02))) problems.push(`${station.name}: ${o.name} leaves the frame`);
    for (const o of list.filter((x) => x.name.startsWith("eye"))) {
      const axis = unit(sub(place(o, [0, 0, -1]), o.position)), to = unit(sub(v.eye, o.position));
      if (dot(axis, to) < 0.7) problems.push(`${station.name}: ${o.name} looks away from the camera`);
    }
  }
  const spans = list.map((o) => ({ name: o.name, xs: worldPoints(o).map((p) => p[0]), low: Math.min(...worldPoints(o).map((p) => p[1])) }));
  for (const s of spans) if (s.low < 0.05) problems.push(`${s.name} touches the floor`);
  for (let i = 1; i < spans.length; i++) if (Math.max(...spans[i - 1].xs) > Math.min(...spans[i].xs) - 0.05) problems.push(`${spans[i - 1].name} and ${spans[i].name} overlap`);
  return problems;
}

// --- the files --------------------------------------------------------------------------------------------------------

/** Every file the script makes: project path → its text or bytes. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  out.set(CARDS.path, cardsGltf());
  out.set(`${CARDS.path}.meta.json`, MODEL_META);
  out.set(EYEBALL.path, eyeballObj());
  out.set(`${EYEBALL.path}.meta.json`, MODEL_META);
  for (const [path, value] of Object.entries(materialFiles(materials()))) out.set(path, json(value));
  for (const [name, { width, height, rgba }] of Object.entries(images())) {
    out.set(`textures/${name}.png`, encodePng(width, height, rgba));
    out.set(`textures/${name}.png.meta.json`, TEXTURE_META);
  }
  return out;
}

/** The committed files that differ from what the script makes. */
export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[hairskineye3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[hairskineye3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[hairskineye3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
