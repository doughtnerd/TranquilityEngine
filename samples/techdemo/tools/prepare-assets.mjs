// Prepares the tech demo's third-party art (docs/design/techdemo/plan.md §4.5). Run by hand, never by the build:
//
//   node samples/techdemo/tools/prepare-assets.mjs [--src DIR] [--only name,name] [--skip-download]
//
// 1. Downloads what's missing into the source folder (`--src`, `$TECHDEMO_ASSETS`, or a temp folder) with plain curl:
//    Poly Haven models as glTF at 1k (models/<name>/), ambientCG materials as 1K-JPG zips (textures/<id>/).
// 2. Models: decimates each mesh to the triangle budget below with meshoptimizer (positions and normals weighed, UV
//    seams kept), reorders for the vertex cache, compresses vertex and index streams with EXT_meshopt_compression
//    (exponential filter on positions and UVs, octahedral 8-bit normals: KHR_mesh_quantization), re-encodes textures
//    as WebP (EXT_texture_webp) at the size below with sharp, and writes one .glb plus its import sidecar (LOD levels
//    the importer generates from the decimated LOD0, ADR 0542; occluder stand-in, ADR 0543) to models/.
// 3. Terrain layers: colour, normal and height maps from the ambientCG zips, resized to 1k JPG in textures/terrain/.
//    Surface materials (village, M2): colour, OpenGL normal and a packed ARM map (red ambient occlusion, green
//    roughness, blue metalness: glTF's layout, so one texture feeds a material's `occlusionMap` and `metalRoughMap`),
//    1k JPG in textures/materials/. Sets with `height` (parallax occlusion, ADR 0691 §1, M9) also get the zip's
//    displacement map as a greyscale 1k WebP (`<id>_height.webp`, white high). Decal sheets: colour with the zip's
//    opacity as alpha, WebP in textures/decals/.
//    Khronos glTF sample models (CC0 or CC-BY 4.0 only, checked in their metadata.json) are copied as they are.
//    Model surfaces drawn with parallax (M9): Poly Haven publishes no displacement map for the pier or the Dutch ship,
//    so their height is derived from the surface's ambient-occlusion map (dark gaps between planks are low); the
//    surface's own colour, normal and metal/rough images are copied out of the committed .glb unchanged, a material
//    asset draws them with that height, and the model's sidecar `materials` maps the surface to it (ADR 0089).
//    Station 4's head (M9b, `--only makehuman`): MakeHuman's CC0 base mesh and two macro targets (from MakeHuman's
//    repository at a pinned commit) and its system assets pack (eyes, eyebrows, eyelashes, a hair cap, a skin texture),
//    each file's CC0 statement checked; makehuman.mjs crops the body to a head-and-shoulders bust, fits the proxies,
//    repacks the skin's UV islands, re-cuts the eye texture for the eye shader and derives the strands' flow maps.
// 4. Rewrites the generated part of LICENSES.md: every file written here with its source, author and licence.
//
// meshoptimizer and sharp are the repository's own dependencies; nothing is added to package.json.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import { SAMPLE, arg, download, fetchJson, sourceDir } from "./lib.mjs";
import { bleedColour, buildBust, eyeTextures, packAtlas, strandFlow } from "./makehuman.mjs";
import { glb, irisUv } from "./meshkit.mjs";

sharp.concurrency(2);

/** `img` (a roughness map) with its red channel copied into green, where glTF reads roughness. */
async function redIntoGreen(img) {
  const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let k = 0; k < info.width * info.height; k++) data[k * info.channels + 1] = data[k * info.channels];
  return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
}

/**
 * The models (Poly Haven, CC0). `tris`: LOD0 triangle budget for the whole model; `tex`: the largest texture side;
 * `lod`: generated levels (null: none, for small props); `occluder`: the sidecar's occluder stand-in;
 * `alpha`: a Poly Haven map merged into a material's base colour alpha (the 1k glTF ships it separately);
 * `mask`: materials drawn alpha-tested instead of blended; `cards`: leaf surfaces thinned by whole card to a triangle budget (counted in `tris`); `surfaces`: surfaces drawn with one of the sample's material assets;
 * `redRoughness`: the glTF's roughness map holds the roughness in red with green black, where glTF reads green, so the
 * model drew as a mirror (the lemon, whose screen-space reflections copied its neighbours): red is copied to green.
 */
const LOD3 = { levels: [{ ratio: 0.5, error: 0.01 }, { ratio: 0.25, error: 0.02 }, { ratio: 0.1, error: 0.05 }], attributes: true, permissive: false, lockBorders: false, pixelError: 1 };
/** Model surfaces drawn with parallax (M9, below): the model's sidecar maps each one to its material asset. */
const surfaceMaterials = (model) => Object.fromEntries(MODEL_PARALLAX.filter((p) => p.model === model).map((p) => [`${model}_${p.surface}`, `asset:materials/${p.material}.material.json`]));
const LOD2 = { levels: [{ ratio: 0.4, error: 0.015 }, { ratio: 0.15, error: 0.04 }], attributes: true, permissive: false, lockBorders: false, pixelError: 1 };
export const MODELS = [
  // Bay and cliffs (M1): the heroes, at 1k.
  { name: "coastal_cliff_01", tris: 120000, tex: 1024, lod: LOD3, occluder: "lod" },
  { name: "coastal_cliff_02", tris: 120000, tex: 1024, lod: LOD3, occluder: "lod" },
  { name: "coast_rocks_01", tris: 90000, tex: 1024, lod: LOD3, occluder: "lod" },
  { name: "coast_rocks_02", tris: 60000, tex: 1024, lod: LOD3, occluder: "lod" },
  { name: "coast_land_rocks_02", tris: 50000, tex: 1024, lod: LOD3, occluder: "lod" },
  { name: "sand_rocks_small_01", tris: 16000, tex: 512, lod: LOD2, occluder: "none" },
  // Meadow (M1, station 10).
  { name: "island_tree_01", tris: 140000, tex: 1024, lod: LOD3, occluder: "none", alpha: { island_tree_01_leaves: "leaves_alpha" }, mask: ["island_tree_01_leaves"], cards: { island_tree_01_leaves: 110000 }, prune: true },
  // Terrain details (ADR 0761): plants grown on the grass and moss layers, thin-instanced by the thousand, so small.
  { name: "grass_medium_01", tris: 3000, tex: 512, lod: LOD2, occluder: "none", alpha: { grass_medium_01: "Alpha" }, mask: ["grass_medium_01"] },
  { name: "flower_gazania", tris: 1200, tex: 512, lod: LOD2, occluder: "none", alpha: { flower_gazania: "Alpha" }, mask: ["flower_gazania"] },
  { name: "fern_02", tris: 2000, tex: 512, lod: LOD2, occluder: "none", alpha: { fern_02: "Alpha" }, mask: ["fern_02"] },
  { name: "shrub_03", tris: 3000, tex: 512, lod: LOD2, occluder: "none", alpha: { shrub_03: "Alpha" }, mask: ["shrub_03"] },
  // Boats, pier, props (placed from M2 on).
  { name: "dutch_ship_medium", tris: 60000, tex: 1024, lod: LOD3, occluder: "auto" },
  { name: "ship_pinnace", tris: 70000, tex: 512, lod: LOD3, occluder: "auto" },
  { name: "modular_wooden_pier", tris: 50000, tex: 1024, lod: LOD2, occluder: "none" },
  { name: "Barrel_01", tris: 2700, tex: 512, lod: null, occluder: "none" },
  { name: "wooden_barrels_01", tris: 12000, tex: 512, lod: LOD2, occluder: "none" },
  { name: "wooden_crate_01", tris: 6600, tex: 512, lod: null, occluder: "none" },
  { name: "Lantern_01", tris: 8000, tex: 512, lod: null, occluder: "none", surfaces: { Lantern_01_glass: "street_lamp_glass" } }, // its glass shares the brass maps (metal, opaque): lit glass instead
  { name: "street_lamp_01", tris: 12000, tex: 512, lod: LOD2, occluder: "none" },
  { name: "ocean_buoy", tris: 8000, tex: 512, lod: LOD2, occluder: "none" },
  { name: "lateral_sea_marker", tris: 8000, tex: 512, lod: LOD2, occluder: "none" },
  { name: "lifebuoy", tris: 6000, tex: 512, lod: null, occluder: "none" },
  { name: "fishermans_hat", tris: 6000, tex: 512, lod: null, occluder: "none" },
  { name: "wicker_basket_01", tris: 8000, tex: 512, lod: null, occluder: "none" },
  { name: "food_apple_01", tris: 3000, tex: 512, lod: null, occluder: "none" },
  { name: "lemon", tris: 2000, tex: 512, lod: null, occluder: "none", redRoughness: true },
  { name: "marble_bust_01", tris: 17456, tex: 1024, lod: null, occluder: "none" },
];

/** Terrain splat layers (ambientCG, CC0): the zip's colour, OpenGL normal and displacement (the layer's height mask). */
export const TERRAIN_TEXTURES = [
  { id: "Ground054", use: "sand" },
  { id: "Grass004", use: "grass" },
  { id: "Rock064", use: "cliff rock" },
  { id: "Ground037", use: "mossy ground" },
];

/** Surface materials (ambientCG, CC0) for the village's built-in-shape blockouts (M2): colour, normal, packed ARM. */
export const MATERIAL_TEXTURES = [
  { id: "Plaster001", use: "house walls (lime plaster)", height: true },
  { id: "PaintedPlaster017", use: "house walls (painted plaster)", height: true },
  { id: "Bricks105", use: "house walls, plinths and chimneys (bricks)", height: true },
  { id: "RoofingTiles013A", use: "roofs (clay tiles)", height: true },
  { id: "Wood098", use: "doors, shutters, beams, stall frames, shelves, crane" },
  { id: "PavingStones151", use: "market square and cargo yard paving", height: true },
  { id: "Planks037A", use: "yard decking, gate and hatch planks, boat decks", height: true },
  { id: "Fabric085", use: "stall awnings and the curio shop's cushion (sheen cloth)" },
  { id: "Metal049A", use: "the curio shop's brushed (anisotropic) metal" },
];

/**
 * Decal sheets (ambientCG, CC0): colour with the opacity map as alpha. A set without an opacity map (the Leaking sets
 * are a clean metal with streaks only in its roughness) gives `alpha`: the map whose values below `below` become
 * opaque over `range`, and `tint`, the sheet's flat colour.
 */
export const DECAL_TEXTURES = [{ id: "Leaking012A", use: "dirt and damp streaks under eaves and windows (DecalProjector)", alpha: { map: "Roughness", below: 34, range: 18 }, tint: [46, 38, 28] }];

/**
 * Model surfaces drawn with parallax occlusion (M9). `ao`: the Poly Haven map the height comes from (1k JPG) and its
 * channel (an ARM map's red is occlusion); `blur`: its softening in pixels; `heightScale`: the material's.
 */
export const MODEL_PARALLAX = [
  { key: "pier_planks", model: "modular_wooden_pier", surface: "planks", ao: "planks_ao", channel: 0, blur: 0.8, material: "pier_planks", heightScale: 0.015, use: "the pier's deck planks" },
  { key: "ship_hull", model: "dutch_ship_medium", surface: "hull", ao: "hull_arm", channel: 0, blur: 1, material: "ship_hull", heightScale: 0.008, use: "the Dutch ship's hull and deck planks" },
];

/** Khronos glTF sample models: copied as they are (already small). `licence` is checked against the model's metadata.json. */
export const KHRONOS_MODELS = [{ name: "RiggedFigure", licence: "CC-BY-4.0", use: "the cargo yard's ragdoll villager (a stand-in until M4's characters)" }];

/**
 * Station 4's head (M9b, plan §4.4 option B): MakeHuman's CC0 assets. The hm08 base mesh and two macro targets (a
 * young, average, caucasian male: MakeHuman's own weights for gender 1, age 25, muscle and weight 0.5) come from
 * MakeHuman's repository at a pinned commit; the eyes, eyebrows, eyelashes, hair cap and skin texture from MakeHuman's
 * "system assets" pack (the assets MakeHuman ships, CC0 since September 2020). Each text file is checked for its CC0
 * statement, and each image for the CC0 statement of the material file beside it. `keep(x, y)` (decimetres) crops
 * the body to head, neck and the top of the shoulders, the cut rising over the shoulders like a sculpted bust.
 */
export const MAKEHUMAN = {
  commit: "a8bc2d54ff0ac92e78ff71431b1023eda42bf482",
  base: "3dobjs/base.obj",
  targets: [["targets/macrodetails/caucasian-male-young.target", 1], ["targets/macrodetails/universal-male-young-averagemuscle-averageweight.target", 1]],
  pack: "https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip",
  packPage: "http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html",
  eyes: "eyes/high-poly/high-poly",
  eyebrows: "eyebrows/eyebrow001/eyebrow001",
  eyelashes: "eyelashes/eyelashes02/eyelashes02",
  hair: "hair/short02/short02",
  skin: ["skins/young_caucasian_male/young_lightskinned_male_diffuse.png", "skins/young_caucasian_male/young_caucasian_male.mhmat"],
  eyeTexture: ["eyes/materials/brown_eye.png", "eyes/materials/brown.mhmat", [300, 724]],
  keep: (x, y) => y > 6.0 + 0.55 * Math.max(0, Math.abs(x) - 1.15),
};
const MAKEHUMAN_RAW = `https://raw.githubusercontent.com/makehumancommunity/makehuman/${MAKEHUMAN.commit}/makehuman/data`;
const MAKEHUMAN_AUTHORS = ["MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier)"];

const KHRONOS_RAW = "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models";
const POLYHAVEN_API = "https://api.polyhaven.com";
const AMBIENTCG_API = "https://ambientcg.com/api/v2/full_json";
const CC0 = "CC0 1.0";

const src = sourceDir();
const only = arg("only", "")?.split(",").filter(Boolean) ?? [];
const skipDownload = process.argv.includes("--skip-download");
const sources = loadSources();


// --- Downloads ------------------------------------------------------------------------------------------------------

/** What each source is (URL, author), cached beside the tools so LICENSES.md can be rewritten offline. */
function loadSources() {
  const path = join(SAMPLE, "tools", "sources.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}
function saveSources() {
  const sorted = Object.fromEntries(Object.entries(sources).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(join(SAMPLE, "tools", "sources.json"), JSON.stringify(sorted, null, 2) + "\n");
}

function fetchPolyHavenModel(name, extraMaps) {
  const dir = join(src, "models", name);
  if (!sources[name]) {
    const info = fetchJson(`${POLYHAVEN_API}/info/${name}`);
    sources[name] = { kind: "model", title: info.name, url: `https://polyhaven.com/a/${name}`, authors: Object.keys(info.authors ?? {}), licence: CC0, site: "Poly Haven" };
  }
  const gltfPath = join(dir, `${name}.gltf`);
  const needMaps = extraMaps.filter((m) => !existsSync(join(dir, "textures", `${name}_${m}_1k.png`)));
  if (existsSync(gltfPath) && needMaps.length === 0) return;
  const files = fetchJson(`${POLYHAVEN_API}/files/${name}`);
  const gltf = files.gltf["1k"].gltf;
  download(gltf.url, gltfPath);
  for (const [rel, f] of Object.entries(gltf.include ?? {})) download(f.url, join(dir, rel));
  for (const m of extraMaps) {
    const f = files[m]?.["1k"]?.png ?? files[m]?.["1k"]?.jpg;
    if (!f) throw new Error(`${name}: Poly Haven has no 1k "${m}" map`);
    download(f.url, join(dir, "textures", `${name}_${m}_1k.png`));
  }
}

function fetchAmbientCg(id) {
  const dir = join(src, "textures", id);
  if (!sources[id]) sources[id] = { kind: "texture", title: id, url: `https://ambientcg.com/view?id=${id}`, authors: ["ambientCG (Lennart Demes)"], licence: CC0, site: "ambientCG" };
  if (existsSync(dir) && readdirSync(dir).some((f) => f.endsWith("_Color.jpg"))) return;
  const json = fetchJson(`${AMBIENTCG_API}?id=${id}&include=downloadData`);
  const zips = json.foundAssets[0].downloadFolders.default.downloadFiletypeCategories.zip.downloads;
  const zip = zips.find((d) => d.attribute === "1K-JPG");
  const zipPath = join(src, "textures", `${id}_1K-JPG.zip`);
  download(zip.fullDownloadPath, zipPath);
  mkdirSync(dir, { recursive: true });
  execFileSync("unzip", ["-oq", zipPath, "-d", dir], { stdio: "inherit" });
}

// --- Terrain textures -----------------------------------------------------------------------------------------------

async function processTerrainTexture({ id }) {
  const dir = join(src, "textures", id);
  const files = readdirSync(dir);
  const pick = (suffix) => files.find((f) => f.endsWith(`_${suffix}.jpg`));
  const out = join(SAMPLE, "textures", "terrain");
  mkdirSync(out, { recursive: true });
  for (const [suffix, name, quality] of [["Color", "color", 82], ["NormalGL", "normal", 88], ["Displacement", "height", 80]]) {
    const file = pick(suffix);
    if (!file) throw new Error(`${id}: no ${suffix} map in the zip`);
    const img = sharp(join(dir, file)).resize(1024, 1024, { fit: "fill" });
    await (name === "height" ? img.greyscale() : img).jpeg({ quality, mozjpeg: true }).toFile(join(out, `${id}_${name}.jpg`));
  }
}

// --- Surface materials and decals ----------------------------------------------------------------------------------

async function processMaterialTexture({ id, height }) {
  const dir = join(src, "textures", id);
  const files = readdirSync(dir);
  const pick = (suffix) => files.find((f) => f.endsWith(`_${suffix}.jpg`));
  const out = join(SAMPLE, "textures", "materials");
  mkdirSync(out, { recursive: true });
  const size = 1024;
  const fit = (file) => sharp(join(dir, file)).resize(size, size, { fit: "fill" });
  if (!pick("Color") || !pick("NormalGL") || !pick("Roughness")) throw new Error(`${id}: the zip lacks a colour, normal or roughness map`);
  await fit(pick("Color")).jpeg({ quality: 82, mozjpeg: true }).toFile(join(out, `${id}_color.jpg`));
  await fit(pick("NormalGL")).jpeg({ quality: 88, mozjpeg: true }).toFile(join(out, `${id}_normal.jpg`));
  // ARM: occlusion (white when the zip has none), roughness, metalness (black when none).
  const grey = async (file, fill) => (file ? fit(file).greyscale().raw().toBuffer() : Buffer.alloc(size * size, fill));
  const [ao, rough, metal] = await Promise.all([grey(pick("AmbientOcclusion"), 255), grey(pick("Roughness"), 255), grey(pick("Metalness"), 0)]);
  const arm = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) (arm[i * 3] = ao[i]), (arm[i * 3 + 1] = rough[i]), (arm[i * 3 + 2] = metal[i]);
  await sharp(arm, { raw: { width: size, height: size, channels: 3 } }).jpeg({ quality: 85, mozjpeg: true }).toFile(join(out, `${id}_arm.jpg`));
  if (height) {
    // Parallax occlusion (ADR 0691 §1): height in red, white high, greyscale.
    const disp = pick("Displacement");
    if (!disp) throw new Error(`${id}: the zip has no displacement map`);
    await fit(disp).greyscale().webp({ quality: 85, effort: 6 }).toFile(join(out, `${id}_height.webp`));
  }
}

// --- Model surfaces with parallax (M9) -----------------------------------------------------------------------------

/** One material's images in a committed .glb, by role, as their encoded bytes. */
function glbSurfaceImages(path, materialName) {
  const b = readFileSync(path);
  const jsonLength = b.readUInt32LE(12);
  const gltf = JSON.parse(b.subarray(20, 20 + jsonLength).toString("utf8"));
  const binStart = 20 + jsonLength + 8;
  const m = gltf.materials.find((x) => x.name === materialName);
  if (!m) throw new Error(`${path}: no material ${materialName}`);
  const image = (t) => {
    if (!t) return null;
    const tex = gltf.textures[t.index];
    const img = gltf.images[tex.source ?? tex.extensions?.EXT_texture_webp?.source];
    const view = gltf.bufferViews[img.bufferView];
    const at = binStart + (view.byteOffset ?? 0);
    return { bytes: b.subarray(at, at + view.byteLength), mime: img.mimeType };
  };
  return { color: image(m.pbrMetallicRoughness?.baseColorTexture), normal: image(m.normalTexture), metalRough: image(m.pbrMetallicRoughness?.metallicRoughnessTexture), doubleSided: !!m.doubleSided };
}

function fetchPolyHavenMap(model, map) {
  const path = join(src, "models", model, "textures", `${model}_${map}_1k.jpg`);
  if (existsSync(path) || skipDownload) return path;
  const files = fetchJson(`${POLYHAVEN_API}/files/${model}`);
  const f = files[map]?.["1k"]?.jpg;
  if (!f) throw new Error(`${model}: Poly Haven has no 1k "${map}" map`);
  return download(f.url, path);
}

async function processModelParallax(spec) {
  const name = `${spec.model}_${spec.surface}`;
  const images = glbSurfaceImages(join(SAMPLE, "models", `${spec.model}.glb`), name);
  if (!images.color || !images.normal) throw new Error(`${name}: the model's material has no colour or normal image`);
  mkdirSync(join(SAMPLE, "textures", "models"), { recursive: true });
  const ext = (img) => (img.mime === "image/webp" ? "webp" : img.mime === "image/png" ? "png" : "jpg");
  const rel = {};
  for (const [role, suffix] of [["color", "color"], ["normal", "normal"], ["metalRough", "mr"]]) {
    const img = images[role];
    if (!img) continue;
    rel[role] = `textures/models/${name}_${suffix}.${ext(img)}`;
    writeFileSync(join(SAMPLE, rel[role]), img.bytes);
  }
  // Height from occlusion at half the colour's size: the channel, softened, stretched over its 2nd–98th percentile (gaps low).
  // Both surfaces are atlases of small UV islands, so their scales stay small: a large shift would sample a neighbour.
  const size = (await sharp(images.color.bytes).metadata()).width >> 1;
  const ao = await sharp(fetchPolyHavenMap(spec.model, spec.ao)).resize(size, size, { fit: "fill" }).extractChannel(spec.channel).blur(spec.blur).raw().toBuffer();
  const sorted = Uint8Array.from(ao).sort();
  const lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  const h = Buffer.alloc(size * size);
  for (let i = 0; i < h.length; i++) h[i] = Math.round(255 * Math.min(1, Math.max(0, (ao[i] - lo) / Math.max(1, hi - lo))) ** 0.8);
  rel.height = `textures/models/${name}_height.webp`;
  await sharp(h, { raw: { width: size, height: size, channels: 1 } }).webp({ quality: 85, effort: 6 }).toFile(join(SAMPLE, rel.height));
  // The material: the model's own look plus the height (the tiling is the model's UVs).
  const material = { format: "myco.material@1", shader: "lit", texture: `asset:${rel.color}`, normalMap: `asset:${rel.normal}` };
  if (rel.metalRough) Object.assign(material, { metalRoughMap: `asset:${rel.metalRough}`, roughness: 1, metalness: 1 });
  Object.assign(material, { heightMap: `asset:${rel.height}`, heightScale: spec.heightScale });
  if (images.doubleSided) material.doubleSided = true;
  const materialPath = `materials/${spec.material}.material.json`;
  writeFileSync(join(SAMPLE, materialPath), JSON.stringify(material, null, 2) + "\n");
  // The model's sidecar draws the surface with it (processModel writes the same `materials` from MODEL_PARALLAX).
  const sidecarPath = join(SAMPLE, "models", `${spec.model}.glb.meta.json`);
  const sidecar = JSON.parse(readFileSync(sidecarPath, "utf8"));
  sidecar.materials = surfaceMaterials(spec.model);
  writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 2) + "\n");
  sources[`${spec.model}:${spec.surface}`] = {
    ...sources[spec.model],
    files: [...Object.values(rel), materialPath],
    settings: `${spec.use}: the model's own ${spec.surface} images copied out of its .glb, height derived from Poly Haven's ${spec.ao} map, drawn with parallax occlusion`,
  };
}

async function processDecalTexture({ id, alpha: from, tint }) {
  const dir = join(src, "textures", id);
  const files = readdirSync(dir);
  const pick = (suffix) => files.find((f) => f.endsWith(`_${suffix}.jpg`));
  const alphaMap = from ? pick(from.map) : pick("Opacity");
  if (!pick("Color") || !alphaMap) throw new Error(`${id}: the zip lacks a colour or opacity map`);
  const out = join(SAMPLE, "textures", "decals");
  mkdirSync(out, { recursive: true });
  const meta = await sharp(join(dir, pick("Color"))).metadata();
  const w = Math.min(1024, meta.width), h = Math.round((w * meta.height) / meta.width);
  const alpha = await sharp(join(dir, alphaMap)).resize(w, h, { fit: "fill" }).greyscale().raw().toBuffer();
  if (from) for (let i = 0; i < alpha.length; i++) alpha[i] = Math.round(255 * Math.min(1, Math.max(0, (from.below - alpha[i]) / from.range)));
  const color = tint
    ? sharp(Buffer.alloc(w * h * 3).map((_, i) => tint[i % 3]), { raw: { width: w, height: h, channels: 3 } })
    : sharp(join(dir, pick("Color"))).resize(w, h, { fit: "fill" }).removeAlpha();
  await color.joinChannel(alpha, { raw: { width: w, height: h, channels: 1 } }).webp({ quality: 80, alphaQuality: 85, effort: 6 }).toFile(join(out, `${id}.webp`));
}

// --- Khronos glTF sample models -------------------------------------------------------------------------------------

function processKhronosModel(spec) {
  const meta = fetchJson(`${KHRONOS_RAW}/${spec.name}/metadata.json`);
  const legal = meta.legal ?? [];
  if (!legal.length || !legal.every((l) => l.spdx === spec.licence || l.license === spec.licence)) throw new Error(`${spec.name}: metadata.json doesn't list ${spec.licence} for every part (${legal.map((l) => l.license).join(", ")})`);
  if (!["CC0-1.0", "CC-BY-4.0"].includes(spec.licence)) throw new Error(`${spec.name}: only CC0 and CC-BY 4.0 models are used (plan §4.3)`);
  const out = join(SAMPLE, "models");
  download(`${KHRONOS_RAW}/${spec.name}/glTF-Binary/${spec.name}.glb`, join(src, "khronos", `${spec.name}.glb`));
  writeFileSync(join(out, `${spec.name}.glb`), readFileSync(join(src, "khronos", `${spec.name}.glb`)));
  writeFileSync(join(out, `${spec.name}.glb.meta.json`), JSON.stringify({ format: "myco.import@1" }, null, 2) + "\n");
  const l = legal[0];
  sources[spec.name] = {
    kind: "model",
    title: meta.name ?? spec.name,
    url: `https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/${spec.name}`,
    authors: [`${l.artist} (© ${l.year} ${l.owner})`],
    licence: spec.licence === "CC-BY-4.0" ? "CC BY 4.0 (attribution required)" : CC0,
    site: "Khronos glTF Sample Assets",
    files: [`models/${spec.name}.glb`, `models/${spec.name}.glb.meta.json`],
    settings: `copied unchanged: ${spec.use}`,
  };
}

// --- MakeHuman (M9b) -----------------------------------------------------------------------------------------------

const CC0_STATEMENT = /released as CC0/;

async function processMakeHuman() {
  const dir = join(src, "makehuman");
  const repoFile = (rel) => {
    const path = join(dir, "repo", rel);
    if (!skipDownload) download(`${MAKEHUMAN_RAW}/${rel}`, path);
    return path;
  };
  const zip = join(dir, "makehuman_system_assets_cc0.zip");
  if (!skipDownload) download(MAKEHUMAN.pack, zip);
  const packDir = join(dir, "pack");
  const names = [MAKEHUMAN.eyes, MAKEHUMAN.eyebrows, MAKEHUMAN.eyelashes, MAKEHUMAN.hair];
  const packFiles = [...names.flatMap((n) => [`${n}.mhclo`, `${n}.obj`]), ...MAKEHUMAN.skin, ...MAKEHUMAN.eyeTexture.slice(0, 2), `${MAKEHUMAN.eyebrows}.png`, `${MAKEHUMAN.eyebrows}.mhmat`, `${MAKEHUMAN.eyelashes}.png`, `${MAKEHUMAN.eyelashes}.mhmat`, `${MAKEHUMAN.hair}_diffuse.png`, `${MAKEHUMAN.hair}_normal.png`, `${MAKEHUMAN.hair}.mhmat`];
  if (!packFiles.every((f) => existsSync(join(packDir, f)))) {
    mkdirSync(packDir, { recursive: true });
    execFileSync("unzip", ["-oq", zip, ...packFiles, "-d", packDir], { stdio: "inherit" });
  }
  const text = (path) => {
    const t = readFileSync(path, "utf8");
    if (!CC0_STATEMENT.test(t)) throw new Error(`${path}: no CC0 statement in the file`);
    return t;
  };
  const pack = (rel) => join(packDir, rel);
  for (const f of packFiles.filter((f) => f.endsWith(".mhmat"))) text(pack(f)); // the images' licences
  const proxy = (n) => ({ mhclo: text(pack(`${n}.mhclo`)), obj: text(pack(`${n}.obj`)) });

  const [eyePng, , seed] = MAKEHUMAN.eyeTexture;
  const eyeTex = await eyeTextures(pack(eyePng), { seed });
  const skinPath = pack(MAKEHUMAN.skin[0]);
  const skinSize = (await sharp(skinPath).metadata()).width;
  const bust = buildBust({
    base: text(repoFile(MAKEHUMAN.base)),
    targets: MAKEHUMAN.targets.map(([rel, weight]) => [text(repoFile(rel)), weight]),
    skinSize,
    eyes: proxy(MAKEHUMAN.eyes),
    eyebrows: proxy(MAKEHUMAN.eyebrows),
    eyelashes: proxy(MAKEHUMAN.eyelashes),
    hair: proxy(MAKEHUMAN.hair),
    irisAngle: eyeTex.irisAngle,
    keep: MAKEHUMAN.keep,
  });

  const written = { base: {}, pack: {} };
  const out = (rel, data, from, note) => {
    mkdirSync(join(SAMPLE, rel, ".."), { recursive: true });
    writeFileSync(join(SAMPLE, rel), data);
    written[from][rel] = note;
  };
  const copyright = "MakeHuman (makehumancommunity.org) assets, CC0 1.0";
  const model = (name, m, from, note, extras) => {
    out(`models/makehuman_${name}.glb`, glb(`makehuman_${name}`, m.positions, m.normals, m.uvs, m.indices, { copyright, extras }), from, note);
    out(`models/makehuman_${name}.glb.meta.json`, JSON.stringify({ format: "myco.import@1", occluder: "none" }, null, 2) + "\n", from, "import settings");
  };
  const tris = (m) => m.indices.length / 3;
  model("head", bust.head, "base", `station 4's bust: hm08 with the young male macro targets, cropped to head, neck and shoulder tops (${tris(bust.head)} of the body's ${bust.bodyTriangles} triangles, no decimation needed), UVs repacked into the skin atlas`);
  model("eyes", bust.eyes, "pack", `the eyes: the eye shader's eyeball mesh (pupil at UV 0.5, 0.5; iris edge ${eyeTex.irisAngle.toFixed(1)}° from it) fitted to the boxes of the high-poly eye proxy's cornea shells`, { irisUv: irisUv(eyeTex.irisAngle) });
  model("eyebrows", bust.eyebrows, "pack", `the eyebrow001 proxy fitted to the bust (${tris(bust.eyebrows)} triangles)`);
  model("eyelashes", bust.eyelashes, "pack", `the eyelashes02 proxy fitted to the bust (${tris(bust.eyelashes)} triangles)`);
  model("hair", bust.hair, "pack", `the short02 hair cap proxy fitted to the bust (${tris(bust.hair)} triangles)`);

  const tex = "textures/makehuman";
  out(`${tex}/skin_color.jpg`, await (await packAtlas(skinPath, bust.atlas)).jpeg({ quality: 88, mozjpeg: true }).toBuffer(), "pack", `young_caucasian_male skin: the bust's UV islands cut from the ${skinSize}² texture and repacked at full resolution into ${bust.atlas.side}² (JPG)`);
  out(`${tex}/iris.png`, eyeTex.iris, "pack", "brown eye: the iris disc cut from brown_eye.png (centred on the measured pupil, edge at the limbus)");
  out(`${tex}/sclera.png`, eyeTex.sclera, "pack", "brown eye: brown_eye.png's painted eyeball re-projected into the eyeball mesh's UVs (azimuthal about the pupil)");
  // Strand textures: colour bled under the transparent texels, a flow map from the strands' structure tensor.
  const strands = async (srcRel, name, size, sigma, note) => {
    const { data, info } = await sharp(pack(srcRel)).ensureAlpha().resize(size, size, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
    const bled = await bleedColour(data, info.width, info.height);
    out(`${tex}/${name}.webp`, await sharp(bled, { raw: { width: size, height: size, channels: 4 } }).webp({ quality: 88, alphaQuality: 100, effort: 6 }).toBuffer(), "pack", `${note}: colour and alpha, ${size}² WebP`);
    out(`${tex}/${name}_flow.png`, await sharp(strandFlow(data, size, size, sigma), { raw: { width: size, height: size, channels: 3 } }).png({ compressionLevel: 9 }).toBuffer(), "pack", `${note}: flow map (strand direction from the texture's structure tensor, RG)`);
  };
  await strands(`${MAKEHUMAN.eyebrows}.png`, "eyebrows", 512, 3, "eyebrow001");
  await strands(`${MAKEHUMAN.eyelashes}.png`, "eyelashes", 512, 2, "eyelashes02");
  await strands(`${MAKEHUMAN.hair}_diffuse.png`, "hair", 1024, 10, "short02 hair");
  out(`${tex}/hair_normal.webp`, await sharp(pack(`${MAKEHUMAN.hair}_normal.png`)).resize(1024, 1024).webp({ quality: 88, effort: 6 }).toBuffer(), "pack", "short02 hair: normal map, 1024² WebP");

  sources["makehuman"] = {
    kind: "model",
    title: "MakeHuman base mesh hm08 and macro targets",
    url: `https://github.com/makehumancommunity/makehuman/tree/${MAKEHUMAN.commit}/makehuman/data`,
    authors: [...MAKEHUMAN_AUTHORS, "originally Manuel Bastioni"],
    licence: CC0,
    site: "MakeHuman",
    files: Object.keys(written.base),
    notes: written.base,
  };
  sources["makehuman:system-assets"] = {
    kind: "model",
    title: "MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)",
    url: MAKEHUMAN.packPage,
    authors: MAKEHUMAN_AUTHORS,
    licence: CC0,
    site: "MakeHuman",
    files: Object.keys(written.pack),
    notes: written.pack,
  };
  console.log(`  head ${tris(bust.head)} triangles, atlas ${bust.atlas.side}², iris edge ${eyeTex.irisAngle.toFixed(1)}° (iris ${eyeTex.irisRadius.toFixed(0)} px, ball ${eyeTex.ballRadius.toFixed(0)} px)`);
}

// --- Models ---------------------------------------------------------------------------------------------------------

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const NORMALIZE = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

/** An accessor's values as floats (indices as Uint32), tightly packed. */
function readAccessor(gltf, bin, index, asIndices = false) {
  const a = gltf.accessors[index];
  const view = gltf.bufferViews[a.bufferView];
  const n = COMPONENTS[a.type];
  const Type = ARRAYS[a.componentType];
  const stride = view.byteStride ?? n * Type.BYTES_PER_ELEMENT;
  const base = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const out = asIndices ? new Uint32Array(a.count * n) : new Float32Array(a.count * n);
  const scale = a.normalized ? 1 / NORMALIZE[a.componentType] : 1;
  for (let i = 0; i < a.count; i++) {
    const src = new Type(bin.buffer, bin.byteOffset + base + i * stride, n);
    for (let k = 0; k < n; k++) out[i * n + k] = asIndices ? src[k] : a.normalized ? Math.max(-1, src[k] * scale) : src[k];
  }
  return { data: out, n, count: a.count };
}

/** A GLB being assembled: compressed streams in buffer 0 (the BIN chunk), their decoded layout in fallback buffer 1. */
class GlbWriter {
  chunks = [];
  size = 0;
  fallback = 0;
  views = [];
  accessors = [];
  push(bytes) {
    const offset = this.size;
    this.chunks.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    this.size += bytes.byteLength;
    const pad = (4 - (this.size % 4)) % 4;
    if (pad) (this.chunks.push(Buffer.alloc(pad)), (this.size += pad));
    return offset;
  }
  /** A meshopt-compressed stream: `bytes` holds `count` elements of `stride` bytes (already filtered when `filter`). */
  stream(bytes, count, stride, mode, filter, target) {
    const encoded = MeshoptEncoder.encodeGltfBuffer(bytes, count, stride, mode);
    const byteOffset = this.push(encoded);
    const fallbackOffset = this.fallback;
    this.fallback += count * stride;
    this.fallback += (4 - (this.fallback % 4)) % 4;
    const ext = { buffer: 0, byteOffset, byteLength: encoded.byteLength, byteStride: stride, mode, count };
    if (filter) ext.filter = filter;
    const view = { buffer: 1, byteOffset: fallbackOffset, byteLength: count * stride, target, extensions: { EXT_meshopt_compression: ext } };
    if (mode === "ATTRIBUTES") view.byteStride = stride;
    this.views.push(view);
    return this.views.length - 1;
  }
  accessor(def) {
    this.accessors.push(def);
    return this.accessors.length - 1;
  }
  /** A plain buffer view in buffer 0 (images). */
  raw(bytes) {
    const byteOffset = this.push(bytes);
    this.views.push({ buffer: 0, byteOffset, byteLength: bytes.byteLength });
    return this.views.length - 1;
  }
  write(json, path) {
    json.bufferViews = this.views;
    json.accessors = this.accessors;
    json.buffers = [{ byteLength: this.size }, { byteLength: this.fallback, extensions: { EXT_meshopt_compression: { fallback: true } } }];
    let text = Buffer.from(JSON.stringify(json), "utf8");
    text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
    const binChunk = Buffer.concat(this.chunks);
    const header = Buffer.alloc(12);
    header.writeUInt32LE(0x46546c67, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + 8 + text.length + 8 + binChunk.length, 8);
    const jh = Buffer.alloc(8);
    jh.writeUInt32LE(text.length, 0);
    jh.writeUInt32LE(0x4e4f534a, 4);
    const bh = Buffer.alloc(8);
    bh.writeUInt32LE(binChunk.length, 0);
    bh.writeUInt32LE(0x004e4942, 4);
    writeFileSync(path, Buffer.concat([header, jh, text, bh, binChunk]));
  }
}

/** Positions or UVs through the exponential filter (stays FLOAT in the accessor). */
function expStream(w, data, n, count, bits, mode) {
  const stride = n * 4;
  const filtered = MeshoptEncoder.encodeFilterExp(data, count, stride, bits, mode);
  return w.stream(filtered, count, stride, "ATTRIBUTES", "EXPONENTIAL", 34962);
}

/**
 * Keep about `budget` triangles of a surface made of separate cards (leaves), choosing whole cards (connected pieces)
 * by a fixed hash and growing each kept card about its centre so the crown keeps roughly its cover (SpeedTree's leaf
 * reduction does the same). Scales `pos` in place.
 */
function thinCards(indices, pos, budget) {
  const tris = indices.length / 3;
  if (budget >= tris) return indices;
  const parent = new Int32Array(pos.length / 3).map((_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (let t = 0; t < tris; t++) {
    const a = find(indices[t * 3]);
    for (let k = 1; k < 3; k++) {
      const b = find(indices[t * 3 + k]);
      if (a !== b) parent[b] = a;
    }
  }
  const keep = budget / tris;
  const grow = Math.min(3, 1 / Math.sqrt(keep));
  const hash = (n) => {
    let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const kept = [];
  const centre = new Map(); // root -> [x, y, z, n]
  for (let t = 0; t < tris; t++) {
    const root = find(indices[t * 3]);
    if (hash(root) >= keep) continue;
    kept.push(indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]);
  }
  const used = new Set(kept);
  for (const v of used) {
    const root = find(v);
    const c = centre.get(root) ?? [0, 0, 0, 0];
    c[0] += pos[v * 3]; c[1] += pos[v * 3 + 1]; c[2] += pos[v * 3 + 2]; c[3]++;
    centre.set(root, c);
  }
  for (const v of used) {
    const c = centre.get(find(v));
    for (let k = 0; k < 3; k++) pos[v * 3 + k] = c[k] / c[3] + (pos[v * 3 + k] - c[k] / c[3]) * grow;
  }
  return Uint32Array.from(kept);
}

async function processModel(spec) {
  const dir = join(src, "models", spec.name);
  const gltf = JSON.parse(readFileSync(join(dir, `${spec.name}.gltf`), "utf8"));
  const bin = new Uint8Array(readFileSync(join(dir, gltf.buffers[0].uri))); // own ArrayBuffer, offset 0: aligned views
  const total = gltf.meshes.reduce((s, m) => s + m.primitives.reduce((t, p) => t + gltf.accessors[p.indices].count / 3, 0), 0);
  // Leaf cards (`cards`: surface -> triangle budget) are thinned by whole card, not simplified: meshopt collapses or
  // prunes a four-triangle card, which left the island tree's crown bare. The rest share what is left of `tris`.
  const cards = spec.cards ?? {};
  const surfaceOf = (prim) => gltf.materials?.[prim.material]?.name;
  const cardTris = gltf.meshes.reduce((s, m) => s + m.primitives.reduce((t, p) => t + (cards[surfaceOf(p)] !== undefined ? gltf.accessors[p.indices].count / 3 : 0), 0), 0);
  const cardBudget = Object.values(cards).reduce((a, b) => a + b, 0);
  const ratio = Math.min(1, Math.max(0, spec.tris - cardBudget) / Math.max(1, total - cardTris));
  const w = new GlbWriter();
  let kept = 0;

  for (const mesh of gltf.meshes) {
    for (const prim of mesh.primitives) {
      if ((prim.mode ?? 4) !== 4) throw new Error(`${spec.name}: only triangle lists are handled`);
      const pos = readAccessor(gltf, bin, prim.attributes.POSITION).data;
      const count = pos.length / 3;
      const nrm = prim.attributes.NORMAL !== undefined ? readAccessor(gltf, bin, prim.attributes.NORMAL).data : null;
      const uvs = ["TEXCOORD_0", "TEXCOORD_1"].filter((k) => prim.attributes[k] !== undefined).map((k) => [k, readAccessor(gltf, bin, prim.attributes[k]).data]);
      let col = null;
      if (prim.attributes.COLOR_0 !== undefined) {
        const c = readAccessor(gltf, bin, prim.attributes.COLOR_0);
        col = new Float32Array(count * 4);
        for (let i = 0; i < count; i++) for (let k = 0; k < 4; k++) col[i * 4 + k] = k < c.n ? c.data[i * c.n + k] : 1;
      }
      let indices = readAccessor(gltf, bin, prim.indices, true).data;

      const cardBudgetHere = cards[surfaceOf(prim)];
      if (cardBudgetHere !== undefined) indices = thinCards(indices, pos, cardBudgetHere);
      else if (ratio < 1) {
        // Normals (and vertex colours) weigh in; UV seams are kept because seam vertices share positions.
        const an = (nrm ? 3 : 0) + (col ? 4 : 0);
        const attrs = new Float32Array(Math.max(1, an) * count);
        const weights = [];
        if (nrm) weights.push(0.5, 0.5, 0.5);
        if (col) weights.push(1, 1, 1, 1);
        for (let i = 0; i < count; i++) {
          let o = i * Math.max(1, an);
          if (nrm) for (let k = 0; k < 3; k++) attrs[o++] = nrm[i * 3 + k];
          if (col) for (let k = 0; k < 4; k++) attrs[o++] = col[i * 4 + k];
        }
        const target = Math.max(3, Math.floor((indices.length * ratio) / 3) * 3);
        const flags = spec.prune ? ["Prune"] : [];
        const [simplified] = MeshoptSimplifier.simplifyWithAttributes(indices, pos, 3, attrs, Math.max(1, an), weights, null, target, 0.08, flags);
        indices = simplified;
      }
      // Vertex cache and fetch order, dropping vertices no triangle uses.
      const [remap, unique] = MeshoptEncoder.reorderMesh(indices, true, false);
      const pack = (data, n) => {
        const out = new Float32Array(unique * n);
        for (let i = 0; i < count; i++) {
          const j = remap[i];
          if (j !== 0xffffffff) for (let k = 0; k < n; k++) out[j * n + k] = data[i * n + k];
        }
        return out;
      };
      const p = pack(pos, 3);
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < unique; i++) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k], p[i * 3 + k])), (max[k] = Math.max(max[k], p[i * 3 + k]));
      const attributes = {};
      attributes.POSITION = w.accessor({ bufferView: expStream(w, p, 3, unique, 15, "SharedVector"), componentType: 5126, count: unique, type: "VEC3", min, max });
      if (nrm) {
        const n3 = pack(nrm, 3);
        const n4 = new Float32Array(unique * 4);
        for (let i = 0; i < unique; i++) for (let k = 0; k < 3; k++) n4[i * 4 + k] = n3[i * 3 + k];
        const oct = MeshoptEncoder.encodeFilterOct(n4, unique, 4, 8);
        attributes.NORMAL = w.accessor({ bufferView: w.stream(oct, unique, 4, "ATTRIBUTES", "OCTAHEDRAL", 34962), componentType: 5120, normalized: true, count: unique, type: "VEC3" });
      }
      for (const [key, data] of uvs) attributes[key] = w.accessor({ bufferView: expStream(w, pack(data, 2), 2, unique, 14, "Separate"), componentType: 5126, count: unique, type: "VEC2" });
      if (col) {
        const c = pack(col, 4);
        const u8 = new Uint8Array(unique * 4);
        for (let i = 0; i < c.length; i++) u8[i] = Math.round(Math.min(1, Math.max(0, c[i])) * 255);
        attributes.COLOR_0 = w.accessor({ bufferView: w.stream(u8, unique, 4, "ATTRIBUTES", null, 34962), componentType: 5121, normalized: true, count: unique, type: "VEC4" });
      }
      const wide = unique > 65535;
      const idx = wide ? Uint32Array.from(indices) : Uint16Array.from(indices);
      const indexView = w.stream(new Uint8Array(idx.buffer), idx.length, wide ? 4 : 2, "TRIANGLES", null, 34963);
      prim.indices = w.accessor({ bufferView: indexView, componentType: wide ? 5125 : 5123, count: idx.length, type: "SCALAR" });
      prim.attributes = attributes;
      kept += idx.length / 3;
    }
  }

  // Textures: WebP at the model's size (alpha merged where asked), embedded.
  const roles = new Map(); // image index -> "color" | "normal" | "data"
  for (const m of gltf.materials ?? []) {
    const role = (t, r) => t && roles.set(gltf.textures[t.index].source, roles.get(gltf.textures[t.index].source) ?? r);
    role(m.pbrMetallicRoughness?.baseColorTexture, "color");
    role(m.normalTexture, "normal");
    role(m.pbrMetallicRoughness?.metallicRoughnessTexture, "data");
    role(m.occlusionTexture, "data");
    role(m.emissiveTexture, "color");
    if (spec.mask?.includes(m.name)) {
      m.alphaMode = "MASK";
      m.alphaCutoff = 0.5;
    }
  }
  const alphaFor = new Map();
  for (const [material, map] of Object.entries(spec.alpha ?? {})) {
    const m = gltf.materials.find((x) => x.name === material);
    const t = m?.pbrMetallicRoughness?.baseColorTexture;
    if (t) alphaFor.set(gltf.textures[t.index].source, join(dir, "textures", `${spec.name}_${map}_1k.png`));
  }
  for (const [i, image] of gltf.images.entries()) {
    const file = join(dir, decodeURIComponent(image.uri));
    let img = sharp(file).resize(spec.tex, spec.tex, { fit: "inside", withoutEnlargement: true });
    const alpha = alphaFor.get(i);
    if (alpha) {
      const meta = await sharp(file).metadata();
      const size = Math.min(spec.tex, meta.width);
      const a = await sharp(alpha).resize(size, size, { fit: "fill" }).greyscale().raw().toBuffer();
      // Interleaved by hand: sharp's joinChannel of a raw band encoded no alpha in the WebP (the lantern's glass drew opaque).
      const rgb = await sharp(file).resize(size, size, { fit: "fill" }).removeAlpha().raw().toBuffer();
      const rgba = Buffer.alloc(size * size * 4);
      for (let k = 0; k < size * size; k++) (rgba[k * 4] = rgb[k * 3]), (rgba[k * 4 + 1] = rgb[k * 3 + 1]), (rgba[k * 4 + 2] = rgb[k * 3 + 2]), (rgba[k * 4 + 3] = a[k]);
      img = sharp(rgba, { raw: { width: size, height: size, channels: 4 } });
    }
    const role = roles.get(i) ?? "color";
    if (spec.redRoughness && role === "data") img = await redIntoGreen(img);
    const webp = await img.webp({ quality: role === "normal" ? 85 : role === "data" ? 78 : 80, alphaQuality: 90, effort: 6 }).toBuffer();
    gltf.images[i] = { name: image.name, mimeType: "image/webp", bufferView: w.raw(new Uint8Array(webp)) };
  }
  for (const t of gltf.textures ?? []) {
    t.extensions = { ...(t.extensions ?? {}), EXT_texture_webp: { source: t.source } };
    delete t.source;
  }

  const used = new Set([...(gltf.extensionsUsed ?? []), "EXT_meshopt_compression", "KHR_mesh_quantization", "EXT_texture_webp"]);
  gltf.extensionsUsed = [...used].sort();
  gltf.extensionsRequired = ["EXT_meshopt_compression", "KHR_mesh_quantization", "EXT_texture_webp"];
  gltf.asset = { version: "2.0", generator: "Myco tech demo prepare-assets.mjs (meshoptimizer, sharp)", copyright: `${sources[spec.name]?.title ?? spec.name}, Poly Haven, CC0` };
  const out = join(SAMPLE, "models");
  mkdirSync(out, { recursive: true });
  w.write(gltf, join(out, `${spec.name}.glb`));
  const sidecar = { format: "myco.import@1" };
  if (spec.lod) sidecar.lod = spec.lod;
  sidecar.occluder = spec.occluder;
  const own = Object.entries(spec.surfaces ?? {}).map(([surface, material]) => [surface, `asset:materials/${material}.material.json`]);
  const surfaces = { ...surfaceMaterials(spec.name), ...Object.fromEntries(own) };
  if (Object.keys(surfaces).length) sidecar.materials = surfaces;
  writeFileSync(join(out, `${spec.name}.glb.meta.json`), JSON.stringify(sidecar, null, 2) + "\n");
  const kb = (statSync(join(out, `${spec.name}.glb`)).size / 1024).toFixed(0);
  console.log(`  ${total} -> ${kept} triangles, ${kb} KB`);
  sources[spec.name].files = [`models/${spec.name}.glb`, `models/${spec.name}.glb.meta.json`];
  sources[spec.name].settings = `LOD0 ${kept} triangles (from ${total}), textures WebP ≤ ${spec.tex}px`;
}

// --- LICENSES.md ----------------------------------------------------------------------------------------------------

function writeLicences() {
  const path = join(SAMPLE, "LICENSES.md");
  const begin = "<!-- prepare-assets:begin -->";
  const end = "<!-- prepare-assets:end -->";
  const rows = [];
  for (const spec of MODELS) {
    const s = sources[spec.name];
    if (!s?.files || !existsSync(join(SAMPLE, s.files[0]))) continue;
    for (const f of s.files) rows.push(`| \`${f}\` | [${s.title}](${s.url}) (${s.site}) | ${s.authors.join(", ")} | ${s.licence} | ${f.endsWith(".glb") ? s.settings : "import settings"} |`);
  }
  for (const t of TERRAIN_TEXTURES) {
    const s = sources[t.id];
    if (!s) continue;
    for (const kind of ["color", "normal", "height"]) {
      const f = `textures/terrain/${t.id}_${kind}.jpg`;
      if (existsSync(join(SAMPLE, f))) rows.push(`| \`${f}\` | [${s.title}](${s.url}) (${s.site}) | ${s.authors.join(", ")} | ${s.licence} | terrain layer (${t.use}), 1k JPG |`);
    }
  }
  for (const spec of KHRONOS_MODELS) {
    const s = sources[spec.name];
    if (!s?.files || !existsSync(join(SAMPLE, s.files[0]))) continue;
    for (const f of s.files) rows.push(`| \`${f}\` | [${s.title}](${s.url}) (${s.site}) | ${s.authors.join(", ")} | ${s.licence} | ${f.endsWith(".glb") ? s.settings : "import settings"} |`);
  }
  for (const t of MATERIAL_TEXTURES) {
    const s = sources[t.id];
    if (!s) continue;
    for (const kind of ["color", "normal", "arm"]) {
      const f = `textures/materials/${t.id}_${kind}.jpg`;
      if (existsSync(join(SAMPLE, f))) rows.push(`| \`${f}\` | [${s.title}](${s.url}) (${s.site}) | ${s.authors.join(", ")} | ${s.licence} | ${t.use}; ${kind === "arm" ? "AO/roughness/metalness packed" : kind}, 1k JPG |`);
    }
    const height = `textures/materials/${t.id}_height.webp`;
    if (t.height && existsSync(join(SAMPLE, height))) rows.push(`| \`${height}\` | [${s.title}](${s.url}) (${s.site}) | ${s.authors.join(", ")} | ${s.licence} | ${t.use}; displacement (parallax occlusion height), 1k WebP |`);
  }
  for (const t of DECAL_TEXTURES) {
    const s = sources[t.id];
    const f = `textures/decals/${t.id}.webp`;
    if (s && existsSync(join(SAMPLE, f))) rows.push(`| \`${f}\` | [${s.title}](${s.url}) (${s.site}) | ${s.authors.join(", ")} | ${s.licence} | ${t.use}; colour + opacity, WebP |`);
  }
  for (const p of MODEL_PARALLAX) {
    const s = sources[`${p.model}:${p.surface}`];
    for (const f of s?.files ?? []) if (existsSync(join(SAMPLE, f))) rows.push(`| \`${f}\` | [${s.title}](${s.url}) (${s.site}) | ${s.authors.join(", ")} | ${s.licence} | ${s.settings} |`);
  }
  for (const key of ["makehuman", "makehuman:system-assets"]) {
    const s = sources[key];
    for (const f of s?.files ?? []) if (existsSync(join(SAMPLE, f))) rows.push(`| \`${f}\` | [${s.title}](${s.url}) (${s.site}) | ${s.authors.join(", ")} | ${s.licence} | ${s.notes[f]} |`);
  }
  const table = [begin, "| File | Source | Author | Licence | Notes |", "|---|---|---|---|---|", ...rows, end].join("\n");
  const text = existsSync(path) ? readFileSync(path, "utf8") : `# Tech demo: asset licences\n\n${begin}\n${end}\n`;
  const at = text.indexOf(begin), to = text.indexOf(end);
  writeFileSync(path, at >= 0 && to > at ? text.slice(0, at) + table + text.slice(to + end.length) : `${text.trimEnd()}\n\n${table}\n`);
}

// --- Run ---------------------------------------------------------------------------------------------------------------

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

for (const spec of MODELS) {
  if (only.length && !only.includes(spec.name)) continue;
  console.log(spec.name);
  if (!skipDownload) fetchPolyHavenModel(spec.name, Object.values(spec.alpha ?? {}));
  await processModel(spec);
}
for (const t of TERRAIN_TEXTURES) {
  if (only.length && !only.includes(t.id)) continue;
  console.log(t.id);
  if (!skipDownload) fetchAmbientCg(t.id);
  await processTerrainTexture(t);
}
for (const t of MATERIAL_TEXTURES) {
  if (only.length && !only.includes(t.id)) continue;
  console.log(t.id);
  if (!skipDownload) fetchAmbientCg(t.id);
  await processMaterialTexture(t);
}
for (const t of DECAL_TEXTURES) {
  if (only.length && !only.includes(t.id)) continue;
  console.log(t.id);
  if (!skipDownload) fetchAmbientCg(t.id);
  await processDecalTexture(t);
}
for (const spec of KHRONOS_MODELS) {
  if (only.length && !only.includes(spec.name)) continue;
  console.log(spec.name);
  processKhronosModel(spec);
}
// After the models: these surfaces' images come out of the committed .glb files.
for (const spec of MODEL_PARALLAX) {
  if (only.length && !only.includes(spec.key)) continue;
  console.log(spec.key);
  await processModelParallax(spec);
}
if (!only.length || only.includes("makehuman")) {
  console.log("makehuman");
  await processMakeHuman();
}
saveSources();
writeLicences();
