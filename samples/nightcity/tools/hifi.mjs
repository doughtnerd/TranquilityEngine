// The night city's third-party models: game-ready glTF assets with PBR textures, in models/hifi/<folder>/, fetched
// by prepare-assets.mjs (Poly Haven at 2k, CC0; Khronos's Car Concept, CC BY 4.0) and copied unchanged. The generator
// draws them through the engine's ordinary model pipeline: a MeshRenderer naming the file (every mesh, in model space)
// or one of its meshes (`#node`, in its node's space; `#node#model`, in model space, ADR 0118), with LOD levels the
// import generates from each model's sidecar (ADR 0542), written here.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { SAMPLE, write } from "./lib.mjs";

/** Poly Haven's licence and its assets' page; every Poly Haven asset is CC0. */
const PH = (id, author) => ({ source: "Poly Haven", url: `https://polyhaven.com/a/${id}`, author, licence: "CC0 1.0" });

/**
 * Each model: its folder and glTF file under models/hifi/, where it came from, and its import settings' LOD levels
 * (`[triangle ratio, error]`, each from the level before; ADR 0542). Detailed meshes get three levels.
 */
const LOD3 = [[0.35, 0.004], [0.1, 0.015], [0.03, 0.04]];
const LOD2 = [[0.4, 0.006], [0.12, 0.025]];
export const HIFI = {
  car: { dir: "CarConcept", file: "CarConcept.gltf", what: "Car Concept", source: "Khronos glTF Sample Assets", url: "https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept", author: "Eric Chadwick (© 2024 Darmstadt Graphics Group GmbH)", licence: "CC BY 4.0", use: "the parked cars (glTF-JPG variant)", lod: LOD3 },
  streetLamp: { dir: "street_lamp_01", file: "street_lamp_01_2k.gltf", what: "Street Lamp 01", ...PH("street_lamp_01", "Josh Dean"), use: "the street lamps", lod: LOD3 },
  wallLamp: { dir: "street_lamp_02", file: "street_lamp_02_2k.gltf", what: "Street Lamp 02", ...PH("street_lamp_02", "Josh Dean"), use: "wall lamps over the corner shutters", lod: LOD3 },
  hydrant: { dir: "fire_hydrant", file: "fire_hydrant_2k.gltf", what: "Fire Hydrant", ...PH("fire_hydrant", "Gonçalo Felício"), use: "the hydrants (new and aged)", lod: LOD3 },
  bin: { dir: "metal_trash_can", file: "metal_trash_can_2k.gltf", what: "Metal Trash Can", ...PH("metal_trash_can", "GurJas Studios"), use: "the bins (clean and rusted)", lod: LOD3 },
  barrier: { dir: "concrete_road_barrier", file: "concrete_road_barrier_2k.gltf", what: "Concrete Road Barrier", ...PH("concrete_road_barrier", "Amal Kumar"), use: "road barriers: closed street ends and roadworks round steam vents", lod: LOD3 },
  barrier2: { dir: "concrete_road_barrier_02", file: "concrete_road_barrier_02_2k.gltf", what: "Concrete Road Barrier 02", ...PH("concrete_road_barrier_02", "Amal Kumar"), use: "road barriers (second shape)", lod: LOD3 },
  seating: { dir: "modular_street_seating", file: "modular_street_seating_2k.gltf", what: "Modular Street Seating", ...PH("modular_street_seating", "Stuart Attenborrow"), use: "the benches", lod: LOD2 },
  utilityBox: { dir: "utility_box_02", file: "utility_box_02_2k.gltf", what: "Utility Box 02", ...PH("utility_box_02", "James Ray Cock"), use: "street utility boxes", lod: LOD2 },
  trashbag: { dir: "trashbag", file: "trashbag_2k.gltf", what: "Trash Bag", ...PH("trashbag", "Benny Weimer"), use: "rubbish bags beside the bins", lod: LOD2 },
  kiosk: { dir: "CoffeeCart_01", file: "CoffeeCart_01_2k.gltf", what: "Coffee Cart 01", ...PH("CoffeeCart_01", "Joe Seabuhr"), use: "street kiosks (coffee carts) in the plaza and on sidewalks", lod: LOD3 },
  apartments: { dir: "modular_urban_apartments_facade", file: "modular_urban_apartments_facade_2k.gltf", what: "Modular Urban Apartments Facade", ...PH("modular_urban_apartments_facade", "James Ray Cock"), use: "kit facades on the low tenement buildings' street faces", lod: LOD2 },
  factory: { dir: "modular_factory_facade", file: "modular_factory_facade_2k.gltf", what: "Modular Factory Facade", ...PH("modular_factory_facade", "James Ray Cock"), use: "kit facades on the low neon buildings' street faces", lod: LOD2 },
  fireEscape: { dir: "modular_fire_escape", file: "modular_fire_escape_2k.gltf", what: "Modular Fire Escape", ...PH("modular_fire_escape", "Juniix"), use: "fire escapes on kit facades", lod: LOD2 },
  gutter: { dir: "modular_metal_gutter", file: "modular_metal_gutter_2k.gltf", what: "Modular Metal Gutter", ...PH("modular_metal_gutter", "Maxim Domnin"), use: "downpipes on the buildings' sides", lod: LOD2 },
  shutterDoor: { dir: "rollershutter_door", file: "rollershutter_door_2k.gltf", what: "Rollershutter Door", ...PH("rollershutter_door", "MP"), use: "shutter doors on corner buildings' side streets", lod: null },
  shutterWindow: { dir: "rollershutter_window_01", file: "rollershutter_window_01_2k.gltf", what: "Rollershutter Window 01", ...PH("rollershutter_window_01", "MP"), use: "shutter windows on corner buildings' side streets", lod: null },
};

const rel = (key) => `models/hifi/${HIFI[key].dir}/${HIFI[key].file}`;
/** The asset reference of model `key`: the whole file, one node's mesh in its node's space, or (`model`) in model space. */
export const hifiRef = (key, node, { model = false } = {}) => `asset:${rel(key)}${node ? `#${node}${model ? "#model" : ""}` : ""}`;

const gltfs = new Map();
/** The model's glTF document (its JSON). */
export function gltfOf(key) {
  if (!gltfs.has(key)) gltfs.set(key, JSON.parse(readFileSync(join(SAMPLE, rel(key)), "utf8")));
  return gltfs.get(key);
}

/** The material slots of node `name`'s mesh (its materials' names in the order its primitives first use them, ADR 0089). */
export function slotsOf(key, name) {
  const j = gltfOf(key);
  const n = j.nodes.find((x) => x.name === name);
  if (!n || n.mesh == null) throw new Error(`${key}: no mesh node "${name}"`);
  const seen = [];
  for (const p of j.meshes[n.mesh].primitives) if (!seen.includes(p.material)) seen.push(p.material);
  return seen.map((m) => j.materials[m]?.name ?? "");
}

/** The material slots of the whole model: its materials' names in the order its meshes (depth first) first use them. */
function modelSlots(key) {
  const j = gltfOf(key);
  const seen = [];
  const visit = (i) => {
    const n = j.nodes[i];
    if (n.mesh != null) for (const p of j.meshes[n.mesh].primitives) if (!seen.includes(p.material)) seen.push(p.material);
    for (const c of n.children ?? []) visit(c);
  };
  for (const i of j.scenes[j.scene ?? 0].nodes) visit(i);
  return seen.map((m) => j.materials[m]?.name ?? "");
}

/** A `materials` list for a whole-model MeshRenderer: `ref` on the slots named exactly `name`. */
export function modelSlotOverride(key, name, ref) {
  const slots = modelSlots(key);
  const k = slots.indexOf(name);
  if (k < 0) throw new Error(`${key}: no slot "${name}"`);
  return slots.slice(0, k + 1).map((s, i) => (i === k ? ref : ""));
}

/** A node's translation in the file (its parents have none in these files). */
export function nodeAt(key, name) {
  const n = gltfOf(key).nodes.find((x) => x.name === name);
  if (!n) throw new Error(`${key}: no node "${name}"`);
  return n.translation ?? [0, 0, 0];
}

/** Write each model's import settings: generated LOD levels, no occluder stand-in (props and facade dressing hide little). */
export function writeHifiMeta() {
  for (const [key, m] of Object.entries(HIFI)) {
    const meta = { format: "myco.import@1" };
    if (m.lod) meta.lod = { levels: m.lod.map(([ratio, error]) => ({ ratio, error })), attributes: true, permissive: false, lockBorders: false, pixelError: 1 };
    meta.occluder = "none";
    write(`${rel(key)}.meta.json`, meta, `import settings for ${m.what} (${m.source}, ${m.licence})`);
  }
}

/** A `materials` list for node `name`'s mesh: for each `[re, ref]`, material asset `ref` on the slots whose names match `re`. */
export function slotMaterials(key, name, pairs) {
  const slots = slotsOf(key, name);
  const list = slots.map((s) => pairs.find(([re]) => re.test(s))?.[1] ?? "");
  for (const [re] of pairs) if (!slots.some((s) => re.test(s))) throw new Error(`${key}#${name}: no slot matches ${re}`);
  while (list.length && !list[list.length - 1]) list.pop();
  return list;
}

/** Every file of model `key`'s folder (the sidecar included), as sample paths, sorted. */
function filesOf(key) {
  const root = join(SAMPLE, "models/hifi", HIFI[key].dir);
  const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
  return walk(root).map((f) => relative(SAMPLE, f).split(sep).join("/")).sort();
}

/** LICENSES.md's third-party model sections: Poly Haven's (CC0) and Khronos's Car Concept (CC BY 4.0), every file listed. */
export function hifiLicences() {
  const table = (keys) =>
    ["| File | Source | Author | Licence | Notes |", "|---|---|---|---|---|", ...keys.flatMap((k) => {
      const m = HIFI[k];
      return filesOf(k).map((f) => `| \`${f}\` | [${m.what}](${m.url}) | ${m.author} | ${m.licence} | ${f.endsWith(".meta.json") ? "import settings (tools/hifi.mjs)" : `unchanged: ${m.use}`} |`);
    })].join("\n");
  const keys = Object.keys(HIFI);
  const ph = keys.filter((k) => HIFI[k].source === "Poly Haven"), car = keys.filter((k) => HIFI[k].source !== "Poly Haven");
  return `### Poly Haven (CC0 1.0)

Fetched by \`tools/prepare-assets.mjs\` (glTF, 2k textures) and copied unchanged into \`models/hifi/\`. Poly Haven's
assets are CC0 (<https://polyhaven.com/license>); each is credited to its author anyway.

${table(ph)}

### Khronos glTF Sample Assets: Car Concept (CC BY 4.0)

**Attribution required:** the parked cars are the Khronos glTF sample model *Car Concept* by Eric Chadwick, © 2024
Darmstadt Graphics Group GmbH, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The Khronos
and 3D Commerce logos on it are trademarks of the Khronos Group, not covered by that licence. Fetched by
\`tools/prepare-assets.mjs\` (its glTF-JPG variant) and copied unchanged. See CREDITS.md.

${table(car)}
`;
}
