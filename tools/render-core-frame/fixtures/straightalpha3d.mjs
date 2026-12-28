#!/usr/bin/env node
// The reference harness's straight alpha fixture (task FX8, finding P3): cards whose textures have a colour under an
// alpha of 0, each above a twin whose texture has the same colour and an alpha of 255, on opaque materials. A texture's
// bytes are its file's, so a card and its twin look the same; a decode through a 2D canvas turns the first black. This
// script makes every file of `fixtures/straightalpha3d/` but its README.
//
//   node tools/render-core-frame/fixtures/straightalpha3d.mjs [--check]
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { encodePng } from "../png.mjs";
import { STATIONS, baseNodes, baseProject, boxCorners, differencesOf, inFrame, json, materialFiles, place, transform, view, writeFiles } from "./clusters3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./straightalpha3d/", import.meta.url));

/** The camera: 2 m up, 9 m before the cards, level, looking along +Z (+X is the screen's right). */
export const CAMERA = Object.freeze({ position: [0, 2, -9], pitch: 0, fieldOfView: 50, aspect: 16 / 9, near: 0.1 });

/** The register's colour, sRGB bytes. */
export const COLOUR = Object.freeze([200, 100, 50]);

/**
 * The columns, left to right: what the texture is to its material, its texel's colour, and the material's fields given
 * the texture's path. `normal` leans the surface 35° to the texture's +U; `metal` is all metal, rough 0.9.
 */
export const COLUMNS = Object.freeze([
  { name: "unlit", colour: COLOUR, fields: (map) => ({ shader: "unlit", roughness: 1, texture: map }) },
  { name: "emission", colour: COLOUR, fields: (map) => ({ color: "#000000", roughness: 1, emission: "#ffffff", emissionMap: map }) },
  { name: "normal", colour: [201, 128, 232], fields: (map) => ({ color: "#c0c0c0", roughness: 0.8, normalMap: map }) },
  { name: "metal", colour: [255, 230, 255], fields: (map) => ({ color: "#d0b070", metalness: 1, roughness: 1, metalRoughMap: map }) },
]);

/** The rows: a column's card `hidden` (alpha 0) above its twin `shown` (alpha 255). */
export const ROWS = Object.freeze([
  { name: "hidden", alpha: 0, y: 3 },
  { name: "shown", alpha: 255, y: 1 },
]);

const SIZE = 1.6;
const COLUMN_X = [-2.85, -0.95, 0.95, 2.85];

/** The cards, 1.6 m quads facing the camera: `{ name, material, texture, position, rotation, scale }`. */
export const objects = () =>
  COLUMNS.flatMap((c, i) =>
    ROWS.map((r) => ({ name: `${c.name}-${r.name}`, material: `${c.name}-${r.name}`, texture: `textures/${c.name}-${r.name}.png`, position: [COLUMN_X[i], r.y, 0], rotation: [0, 0], scale: [SIZE, SIZE, 1] })),
  );

export const FLOOR = Object.freeze({ position: [0, 0, 4], scale: [4, 1, 4] });

/** The scene: the other fixtures' camera, sun and floor, with no tone curve, so that an emission is seen as its texels are. */
export function scene() {
  const nodes = baseNodes({ camera: CAMERA, floor: FLOOR });
  nodes.find((n) => n.id === "camera").components.find((c) => c.type === "engine.PostProcessing").data = { toneMapping: "none" };
  for (const o of objects()) nodes.push({ id: o.name, name: o.name, components: [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: "builtin:quad", material: `asset:materials/${o.material}.material.json`, castShadows: false, receiveShadows: false } }] });
  return { format: "myco.scene@5", nodes };
}

export const materials = () =>
  materialFiles({
    floor: { color: "#8a8a8a", roughness: 0.8 },
    ...Object.fromEntries(COLUMNS.flatMap((c) => ROWS.map((r) => [`${c.name}-${r.name}`, { ...c.fields(`asset:textures/${c.name}-${r.name}.png`), alphaMode: "opaque" }]))),
  });

export const project = () => baseProject("Render core fixture: straight alpha 3D");

/** A card's texture: 16 × 16 texels of one colour and alpha. */
export function texture(colour, alpha) {
  const size = 16, rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([...colour, alpha], i);
  return { width: size, height: size, rgba };
}

/** Every file the script makes. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  for (const c of COLUMNS) {
    for (const r of ROWS) {
      const t = texture(c.colour, r.alpha);
      out.set(`textures/${c.name}-${r.name}.png`, encodePng(t.width, t.height, t.rgba));
    }
  }
  return out;
}

export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir);

/** Where the plain layout fails: a card with a corner outside the frame at a station. */
export function layoutProblems(list = objects()) {
  const problems = [];
  for (const s of STATIONS) {
    const v = view(s, CAMERA);
    for (const o of list) if (!boxCorners([-0.5, -0.5, 0, 0.5, 0.5, 0]).every((c) => inFrame(v, place(o, c), 0.03))) problems.push(`${s.name}: ${o.name} leaves the frame`);
  }
  return problems;
}

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[straightalpha3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[straightalpha3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[straightalpha3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
