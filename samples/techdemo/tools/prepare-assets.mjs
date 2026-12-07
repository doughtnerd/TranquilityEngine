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
// 4. Rewrites the generated part of LICENSES.md: every file written here with its source, author and licence.
//
// meshoptimizer and sharp are the repository's own dependencies; nothing is added to package.json.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import { SAMPLE, arg, download, fetchJson, sourceDir } from "./lib.mjs";

sharp.concurrency(2);

/**
 * The models (Poly Haven, CC0). `tris`: LOD0 triangle budget for the whole model; `tex`: the largest texture side;
 * `lod`: generated levels (null: none, for small props); `occluder`: the sidecar's occluder stand-in;
 * `alpha`: a Poly Haven map merged into a material's base colour alpha (the 1k glTF ships it separately);
 * `mask`: materials drawn alpha-tested instead of blended.
 */
const LOD3 = { levels: [{ ratio: 0.5, error: 0.01 }, { ratio: 0.25, error: 0.02 }, { ratio: 0.1, error: 0.05 }], attributes: true, permissive: false, lockBorders: false, pixelError: 1 };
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
  { name: "island_tree_01", tris: 90000, tex: 1024, lod: LOD3, occluder: "none", alpha: { island_tree_01_leaves: "leaves_alpha" }, mask: ["island_tree_01_leaves"], prune: true },
  // Boats, pier, props (placed from M2 on).
  { name: "dutch_ship_medium", tris: 60000, tex: 1024, lod: LOD3, occluder: "auto" },
  { name: "ship_pinnace", tris: 70000, tex: 512, lod: LOD3, occluder: "auto" },
  { name: "modular_wooden_pier", tris: 50000, tex: 1024, lod: LOD2, occluder: "none" },
  { name: "Barrel_01", tris: 2700, tex: 512, lod: null, occluder: "none" },
  { name: "wooden_barrels_01", tris: 12000, tex: 512, lod: LOD2, occluder: "none" },
  { name: "wooden_crate_01", tris: 6600, tex: 512, lod: null, occluder: "none" },
  { name: "Lantern_01", tris: 8000, tex: 512, lod: null, occluder: "none" },
  { name: "street_lamp_01", tris: 12000, tex: 512, lod: LOD2, occluder: "none" },
  { name: "ocean_buoy", tris: 8000, tex: 512, lod: LOD2, occluder: "none" },
  { name: "lateral_sea_marker", tris: 8000, tex: 512, lod: LOD2, occluder: "none" },
  { name: "lifebuoy", tris: 6000, tex: 512, lod: null, occluder: "none" },
  { name: "fishermans_hat", tris: 6000, tex: 512, lod: null, occluder: "none" },
  { name: "wicker_basket_01", tris: 8000, tex: 512, lod: null, occluder: "none" },
  { name: "food_apple_01", tris: 3000, tex: 512, lod: null, occluder: "none" },
  { name: "lemon", tris: 2000, tex: 512, lod: null, occluder: "none" },
  { name: "marble_bust_01", tris: 17456, tex: 1024, lod: null, occluder: "none" },
];

/** Terrain splat layers (ambientCG, CC0): the zip's colour, OpenGL normal and displacement (the layer's height mask). */
export const TERRAIN_TEXTURES = [
  { id: "Ground054", use: "sand" },
  { id: "Grass004", use: "grass" },
  { id: "Rock064", use: "cliff rock" },
  { id: "Ground037", use: "mossy ground" },
];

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

async function processModel(spec) {
  const dir = join(src, "models", spec.name);
  const gltf = JSON.parse(readFileSync(join(dir, `${spec.name}.gltf`), "utf8"));
  const bin = new Uint8Array(readFileSync(join(dir, gltf.buffers[0].uri))); // own ArrayBuffer, offset 0: aligned views
  const total = gltf.meshes.reduce((s, m) => s + m.primitives.reduce((t, p) => t + gltf.accessors[p.indices].count / 3, 0), 0);
  const ratio = Math.min(1, spec.tris / total);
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

      if (ratio < 1) {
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
      img = sharp(file).resize(size, size, { fit: "fill" }).removeAlpha().joinChannel(a, { raw: { width: size, height: size, channels: 1 } });
    }
    const role = roles.get(i) ?? "color";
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
saveSources();
writeLicences();
