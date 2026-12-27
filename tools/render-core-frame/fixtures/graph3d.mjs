#!/usr/bin/env node
// The reference harness's shader graph fixture (task D6; core-frame.md): one lit graph with a texture, three properties
// and a vertex displacement, drawn by three materials that differ only in their properties, beside a sphere of the plain
// lit material, under the cascaded sun on a plain ground. This script makes every file of `fixtures/graph3d/` but its
// README: the project, the scene, the graph, the materials and the texture with its import settings.
//
//   node tools/render-core-frame/fixtures/graph3d.mjs [--check]
//
// The displacement stands still on purpose: it reads the object's own position and normal and a property, never the
// time (a caster has no time, so a moving displacement's shadow would stand where the clock was 0) and never the
// texture coordinate (a solid caster's vertex shader has none). So the shadow set compares it as any mesh's.
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { encodePng } from "../png.mjs";
import { STATIONS, baseNodes, baseProject, boxCorners, differencesOf, inFrame, json, materialFiles, place, transform, view, writeFiles } from "./clusters3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./graph3d/", import.meta.url));

/** The camera: 3.5 m up, 9 m before the row, looking along +Z, 16° down (+X is the screen's right). */
export const CAMERA = Object.freeze({ position: [0, 3.5, -9], pitch: 16, fieldOfView: 50, aspect: 16 / 9, near: 0.1 });

export const GRAPH = "shaders/ripple.shadergraph.json";
export const TEXTURE = "textures/checks.png";

/** The ripples up an object: `sin(object y × RIPPLES)`, radians a metre. */
export const RIPPLES = 24;

/**
 * The graph, a lit one: base colour = the texture × Tint; roughness 0.6; the vertex moved along the object's normal by
 * Bulge × sin(y × Ripples) (all in the object's space, metres before its scale).
 */
export function graph() {
  const node = (id, type, position, extra = {}) => ({ id, type, position, ...extra });
  const property = (name, position) => node(name.toLowerCase(), "property", position, { settings: { property: name } });
  const edge = (from, to) => ({ from, to });
  return {
    format: "myco.shadergraph@1",
    properties: [
      { name: "Map", type: "texture", value: TEXTURE },
      { name: "Tint", type: "color", value: "#ffffff" },
      { name: "Bulge", type: "float", value: 0 },
    ],
    nodes: [
      node("output", "output", [900, 0], { inputs: { roughness: 0.6 } }),
      property("Map", [0, 0]),
      node("texel", "sampleTexture", [200, 0]),
      property("Tint", [200, 160]),
      node("colour", "multiply", [500, 0]),
      node("position", "position", [0, 320], { settings: { space: "object" } }),
      node("parts", "split", [160, 320]),
      node("angle", "multiply", [320, 320], { inputs: { b: RIPPLES } }),
      node("wave", "sine", [460, 320]),
      property("Bulge", [460, 440]),
      node("height", "multiply", [600, 320]),
      node("normal", "normal", [460, 540], { settings: { space: "object" } }),
      node("push", "multiply", [740, 320]),
    ],
    edges: [
      edge("map.out", "texel.texture"),
      edge("texel.rgb", "colour.a"),
      edge("tint.out", "colour.b"),
      edge("colour.out", "output.baseColor"),
      edge("position.out", "parts.in"),
      edge("parts.g", "angle.a"),
      edge("angle.out", "wave.in"),
      edge("wave.out", "height.a"),
      edge("bulge.out", "height.b"),
      edge("normal.out", "push.a"),
      edge("height.out", "push.b"),
      edge("push.out", "output.vertexOffset"),
    ],
  };
}

/** The largest Bulge of the materials: how far a vertex may leave its shape. */
export const BULGE_MOST = 0.06;

/**
 * The objects: `[name, mesh, material, position, rotation, scale]`. `still` and `ripple` share the graph and differ in
 * Bulge and Tint alone; `mirrored` is `ripple`'s material under a negative scale.
 */
const ROW = [
  ["plain", "builtin:sphere", "plain", [-2.6, 0.75, 1], [0, 0], [1.5, 1.5, 1.5]],
  ["still", "builtin:sphere", "still", [-1, 0.75, -0.5], [0, 0], [1.5, 1.5, 1.5]],
  ["ripple", "builtin:sphere", "ripple", [0.9, 0.9, 0], [25, 0], [1.7, 1.7, 1.7]],
  ["mirrored", "builtin:sphere", "ripple", [2.6, 0.75, 1], [35, 0], [-1.5, 1.5, 1.5]],
  ["high", "builtin:sphere", "cold", [0, 0.9, 3.2], [0, 0], [1.2, 1.8, 1.2]],
];

export const objects = () => ROW.map(([name, mesh, material, position, rotation, scale]) => ({ name, mesh, material, position, rotation, scale }));

export const FLOOR = Object.freeze({ position: [0, 0, 4], scale: [4, 1, 4] });

export function scene() {
  const nodes = baseNodes({ camera: CAMERA, floor: FLOOR });
  for (const o of objects()) nodes.push({ id: o.name, name: o.name, components: [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: o.mesh, material: `asset:materials/${o.material}.material.json`, castShadows: true, receiveShadows: true } }] });
  return { format: "myco.scene@5", nodes };
}

export const materials = () =>
  materialFiles({
    floor: { color: "#8a8a8a", roughness: 0.8 },
    plain: { color: "#d8c27a", roughness: 0.6 },
    still: { shader: GRAPH, properties: { Tint: "#8fd18a" } },
    ripple: { shader: GRAPH, properties: { Tint: "#f0a070", Bulge: BULGE_MOST } },
    cold: { shader: GRAPH, properties: { Tint: "#78a8f0", Bulge: 0.03 } },
  });
export const project = () => baseProject("Render core fixture: shader graphs 3D");

/** The texture: 64 × 64, checks of 8 texels, light and mid grey, its first check red (a flip or a swap of the axes shows). */
export function texture() {
  const size = 64, rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const light = ((x >> 3) + (y >> 3)) % 2 === 0, first = x < 8 && y < 8;
      rgba.set(first ? [220, 40, 40, 255] : light ? [240, 240, 240, 255] : [150, 150, 150, 255], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, rgba };
}

/** Every file the script makes. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  out.set(GRAPH, json(graph()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  const t = texture();
  out.set(TEXTURE, encodePng(t.width, t.height, t.rgba));
  out.set(`${TEXTURE}.meta.json`, json({ format: "myco.import@1", wrap: "repeat", filter: "linear", mipmaps: true }));
  return out;
}

export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

/** Where the plain layout fails: an object, with its ripples, with a corner of its box outside the frame at a station. */
export function layoutProblems(list = objects()) {
  const problems = [];
  const r = 0.5 + BULGE_MOST;
  for (const s of STATIONS) {
    const v = view(s, CAMERA);
    for (const o of list) if (!boxCorners([-r, -r, -r, r, r, r]).every((c) => inFrame(v, place(o, c), 0.03))) problems.push(`${s.name}: ${o.name} leaves the frame`);
  }
  return problems;
}

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[graph3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[graph3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[graph3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
