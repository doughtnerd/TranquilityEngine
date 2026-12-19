// Lays out the tech demo's village and harbour (milestones M2 and M3, docs/design/techdemo/plan.md §2, §5): stations
// 2 (boats on the water), 3 (the pier), 5 (the cargo yard), 6 (the market square, its static part) and 11 (the curio
// shop's material gallery). Run by hand, never by the build:
//
//   node samples/techdemo/tools/village.mjs
//
// It writes the material assets, the prefabs (every component lives on a prefab or on scene data; scripts only tune),
// the generated textures (posters, bunting, wet patches, tar, rope, the hull footprints baked from the ship models),
// the input action set and context, the villager's animation graph, and merges its nodes into scenes/main.scene.json.
// It owns only scene nodes whose id starts with "v-" (and the camera's CameraShake): re-running it replaces those and
// leaves the M1 layout (and anything else edited by hand) alone. It also rewrites its block of LICENSES.md.
//
// It reads the bay's height function (bay.mjs) to set houses, the pier and the yard on the ground, and the committed
// models (decoded with meshoptimizer) for the footprints. Needs the ambientCG textures prepare-assets.mjs writes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";
import { heightAt } from "./bay.mjs";
import { REPO, SAMPLE } from "./lib.mjs";
import { pbrMaps } from "./scenekit.mjs";
import { staticGI } from "./staticGI.mjs";

const FORMAT = "myco.scene@6";
const D = Math.PI / 180;
const r3 = (v) => +v.toFixed(3);
const r6 = (v) => +v.toFixed(6);
const written = []; // [path, maker note]

function write(rel, data, note) {
  const path = join(SAMPLE, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof data === "string" || data instanceof Uint8Array ? data : JSON.stringify(data, null, 2) + "\n");
  written.push([rel, note]);
}

// --- Quaternions ([x, y, z, w]) --------------------------------------------------------------------------------------

const qAxis = (axis, deg) => {
  const [x, y, z] = axis, l = Math.hypot(x, y, z), s = Math.sin((deg * D) / 2) / l;
  return [x * s, y * s, z * s, Math.cos((deg * D) / 2)];
};
const qMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qRot = (q, v) => {
  const [x, y, z, w] = q;
  const u = [y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]];
  const uu = [y * u[2] - z * u[1], z * u[0] - x * u[2], x * u[1] - y * u[0]];
  return [v[0] + 2 * (w * u[0] + uu[0]), v[1] + 2 * (w * u[1] + uu[1]), v[2] + 2 * (w * u[2] + uu[2])];
};
const yawQ = (deg) => qAxis([0, 1, 0], deg);
const Q = (q) => q.map(r6);
const ID = [0, 0, 0, 1];

// --- Scene data helpers --------------------------------------------------------------------------------------------

const T = (position = [0, 0, 0], rotation = ID, scale) => ({ type: "engine.Transform", data: { position: position.map(r3), rotation: Q(rotation), ...(scale ? { scale: (Array.isArray(scale) ? scale : [scale, scale, scale]).map(r3) } : {}) } });
const C = (type, data = {}, extra = {}) => ({ type, data, ...extra });
const mesh = (meshRef, material, more = {}) => C("engine.MeshRenderer", { mesh: meshRef, ...(material ? { material: `asset:materials/${material}.material.json` } : {}), ...more });
const cube = (material, more) => mesh("builtin:cube", material, more);
const ref = (id) => ({ $node: id });
const n = (id, name, parent, components, extra = {}) => ({ id, name, ...(parent ? { parent } : {}), components, ...extra });

function prefab(rel, nodes, note) {
  write(`prefabs/${rel}.prefab.json`, { format: FORMAT, nodes: staticGI(nodes, (m) => materials.get(m)) }, note);
  return `prefabs/${rel}.prefab.json`;
}

/** The scene's nodes this tool adds (ids "v-…"). */
const sceneNodes = [];
const add = (node) => (sceneNodes.push(node), node);
const group = (id, name, parent, position = [0, 0, 0], rotation = ID) => add(n(id, name, parent, [T(position, rotation)]));
function inst(id, name, prefabPath, parent, position, rotation = ID, scale, more = []) {
  const overrides = [
    { name },
    { component: "engine.Transform", field: "position", value: position.map(r3) },
    { component: "engine.Transform", field: "rotation", value: Q(rotation) },
  ];
  if (scale !== undefined) overrides.push({ component: "engine.Transform", field: "scale", value: (Array.isArray(scale) ? scale : [scale, scale, scale]).map(r3) });
  return add({ id, name, prefab: prefabPath, ...(parent ? { parent } : {}), overrides: [...overrides, ...more] });
}

// --- Materials -----------------------------------------------------------------------------------------------------

const materials = new Map();
/** A material asset; `pbr` names an ambientCG set from prepare-assets (colour, normal, packed ARM). */
function material(name, { pbr, ...settings }) {
  const m = { format: "myco.material@1", shader: "lit", ...settings };
  if (pbr) Object.assign(m, pbrMaps(pbr), settings);
  if (materials.has(name) && JSON.stringify(materials.get(name)) !== JSON.stringify(m)) throw new Error(`material ${name} defined twice differently`);
  materials.set(name, m);
  return name;
}
const tiling = (a, b) => [r3(a), r3(b)];

// Shared village materials.
material("plinth_stone", { pbr: "Bricks105", color: "#8c8579", tiling: [3, 2] });
material("wood_door", { pbr: "Wood098", color: "#7a5236", tiling: [1, 2] });
material("wood_frame", { pbr: "Wood098", color: "#efe6d6", tiling: [1, 1] });
material("wood_beam", { pbr: "Wood098", color: "#5c3d28", tiling: [4, 0.5] });
material("wood_shelf", { pbr: "Wood098", color: "#8a5f3f", tiling: [3, 1] });
material("window_lit", { color: "#3a2a18", roughness: 0.15, emission: "#ffb35c", emissionIntensity: 2500 });
material("window_dark", { shader: "physical", color: "#1d2630", roughness: 0.04, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02 });
material("chimney_brick", { pbr: "Bricks105", tiling: [0.8, 2] });
material("lamp_post", { color: "#2d2a26", roughness: 0.55, metalness: 0.8 });
// The flame inside each Lantern_01 (the model has no emission: unlit, its glass shows a black inside).
material("lantern_flame", { color: "#ffe2b0", roughness: 1, emission: "#ffb060", emissionIntensity: 12000 });
// Lines take lit materials: the built-in line material is unlit, about one nit, which draws black in this physically lit scene.
material("rope_line", { color: "#c8c0b4", roughness: 0.95, texture: "asset:textures/generated/rope.png", doubleSided: true });
material("bunting_line", { roughness: 0.8, texture: "asset:textures/generated/bunting.png", alphaMode: "cutout", alphaCutoff: 0.5, doubleSided: true });
const ROPE_LINE = "asset:materials/rope_line.material.json";
material("gull_body", { color: "#f4f1ea", roughness: 0.7 });
material("gull_wing", { color: "#9aa0a6", roughness: 0.7 });
material("rope", { color: "#b49b72", roughness: 0.95 });
material("iron", { color: "#3b3631", roughness: 0.6, metalness: 0.9 });
material("fender", { color: "#2b2b2b", roughness: 0.8 });
material("sack_net", { pbr: "Fabric085", shader: "physical", color: "#b8a27a", sheen: 0.6, sheenColor: "#e8d8b0", sheenRoughness: 0.6, tiling: [2, 2] });

// --- Generated textures (sharp; no source data, CC0) ------------------------------------------------------------------

async function svgToPng(rel, svg, note, { width, height } = {}) {
  let img = sharp(Buffer.from(svg));
  if (width) img = img.resize(width, height);
  write(rel, new Uint8Array(await img.png({ compressionLevel: 9, palette: false }).toBuffer()), note);
}

/** A blob of soft noise in a disc: alpha from a radial falloff broken by value noise (wet patches, tar). */
async function blob(rel, size, seed, [r, g, b], { edge = 0.35, noise = 0.45, scale = 6 } = {}, note) {
  const px = Buffer.alloc(size * size * 4);
  const hash = (x, y) => {
    let h = (x * 374761393 + y * 668265263 + seed * 69069) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const vnoise = (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy), b2 = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
    return a + (b2 - a) * sx + (c - a) * sy + (a - b2 - c + d) * sx * sy;
  };
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = (x / size) * 2 - 1, v = (y / size) * 2 - 1;
      const f = vnoise(x / (size / scale), y / (size / scale)) * 0.6 + vnoise(x / (size / scale / 2.3), y / (size / scale / 2.3)) * 0.4;
      const d = Math.hypot(u, v) + (f - 0.5) * noise;
      const a = Math.max(0, Math.min(1, (1 - d) / edge));
      const o = (y * size + x) * 4;
      px[o] = r, px[o + 1] = g, px[o + 2] = b, px[o + 3] = Math.round(a * a * (3 - 2 * a) * 255);
    }
  write(rel, new Uint8Array(await sharp(px, { raw: { width: size, height: size, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer()), note);
}

const POSTERS = [
  { id: "regatta", bg: "#f1e3c3", ink: "#1f3a5f", accent: "#c8442f", title: "REGATTA", line1: "SATURDAY", line2: "AT HIGH TIDE", art: "sail" },
  { id: "fish", bg: "#e7efe9", ink: "#24453f", accent: "#d08a2a", title: "FRESH", line1: "CATCH", line2: "DAILY AT DAWN", art: "fish" },
  { id: "cat", bg: "#f4ecdc", ink: "#3a2b22", accent: "#8a3b2e", title: "LOST", line1: "SHIP'S CAT", line2: "ASK AT THE PIER", art: "cat" },
];
function posterSvg(p) {
  const art = {
    sail: `<path d="M256 150 L256 470 L130 470 Z" fill="${p.accent}"/><path d="M270 170 L270 470 L380 470 Z" fill="${p.ink}"/><path d="M110 490 L400 490 L360 540 L150 540 Z" fill="${p.ink}"/>`,
    fish: `<ellipse cx="250" cy="340" rx="140" ry="70" fill="${p.accent}"/><path d="M380 340 L460 280 L460 400 Z" fill="${p.accent}"/><circle cx="170" cy="325" r="12" fill="${p.ink}"/>`,
    cat: `<circle cx="256" cy="360" r="110" fill="${p.ink}"/><path d="M165 290 L185 200 L230 262 Z M347 290 L327 200 L282 262 Z" fill="${p.ink}"/><circle cx="215" cy="345" r="14" fill="#e8c34a"/><circle cx="297" cy="345" r="14" fill="#e8c34a"/>`,
  }[p.art];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="724" viewBox="0 0 512 724">
  <rect width="512" height="724" fill="${p.bg}"/><rect x="20" y="20" width="472" height="684" fill="none" stroke="${p.ink}" stroke-width="8"/>
  <text x="256" y="120" font-family="DejaVu Serif, serif" font-weight="bold" font-size="80" text-anchor="middle" fill="${p.ink}">${p.title}</text>
  ${art}
  <text x="256" y="610" font-family="DejaVu Sans, sans-serif" font-weight="bold" font-size="54" text-anchor="middle" fill="${p.accent}">${p.line1}</text>
  <text x="256" y="668" font-family="DejaVu Sans, sans-serif" font-size="34" text-anchor="middle" fill="${p.ink}">${p.line2}</text>
</svg>`;
}

function buntingSvg() {
  const colours = ["#c8442f", "#f0c23b", "#2f6e9e", "#f4f1ea", "#4f8a4b"];
  const flags = colours.map((c, i) => `<path d="M${i * 128 + 8} 6 L${i * 128 + 120} 6 L${i * 128 + 64} 118 Z" fill="${c}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="128" viewBox="0 0 640 128"><rect x="0" y="0" width="640" height="8" fill="#ece3cf"/>${flags}</svg>`;
}
function ropeSvg() {
  const twists = Array.from({ length: 8 }, (_, i) => `<path d="M${i * 16 - 6} 0 L${i * 16 + 10} 16 L${i * 16 + 18} 16 L${i * 16 + 2} 0 Z" fill="#8f7650"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="16" viewBox="0 0 128 16"><rect width="128" height="16" fill="#c2a97c"/>${twists}</svg>`;
}
function signSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="256" viewBox="0 0 1024 256"><rect width="1024" height="256" rx="18" fill="#203c38"/><rect x="14" y="14" width="996" height="228" rx="12" fill="none" stroke="#d9b45a" stroke-width="6"/>
  <text x="512" y="168" font-family="DejaVu Serif, serif" font-weight="bold" font-size="120" text-anchor="middle" fill="#e9cf86" letter-spacing="10">CURIOSITIES</text></svg>`;
}

// --- Hull footprints (ADR 0665): the committed models' hull meshes rasterised top-down ---------------------------------

function glbJson(path) {
  const b = readFileSync(path);
  const len = b.readUInt32LE(12);
  const json = JSON.parse(b.subarray(20, 20 + len).toString("utf8"));
  const binLen = b.readUInt32LE(20 + len);
  return { json, bin: b.subarray(28 + len, 28 + len + binLen) };
}
function decodeAccessor({ json, bin }, index) {
  const a = json.accessors[index];
  const view = json.bufferViews[a.bufferView];
  const ext = view.extensions?.EXT_meshopt_compression;
  if (!ext) throw new Error("footprint: expected EXT_meshopt_compression streams");
  const out = new Uint8Array(ext.count * ext.byteStride);
  MeshoptDecoder.decodeGltfBuffer(out, ext.count, ext.byteStride, bin.subarray(ext.byteOffset, ext.byteOffset + ext.byteLength), ext.mode, ext.filter ?? "NONE");
  return { a, data: out, stride: ext.byteStride };
}
/**
 * The footprint image of `meshName` in `model`: for each texel the hull's depth below `waterline` (model units, white at
 * `draft`), in the wake node's frame (`toNode` maps model x, z to node x, z), covering `size` (across, along) metres.
 */
async function footprint(rel, model, meshNames, { waterline, draft, size, offset = [0, 0], toNode, scale = 1, res = [64, 192] }, note) {
  const glb = glbJson(join(SAMPLE, "models", `${model}.glb`));
  const [W, H] = res;
  const depth = new Float32Array(W * H);
  for (const node of glb.json.nodes) {
    if (node.mesh === undefined || !meshNames.includes(node.name)) continue;
    for (const prim of glb.json.meshes[node.mesh].primitives) {
      const pos = decodeAccessor(glb, prim.attributes.POSITION);
      const idx = decodeAccessor(glb, prim.indices);
      const f = new Float32Array(pos.data.buffer);
      const fs = pos.stride / 4;
      const ix = idx.a.componentType === 5125 ? new Uint32Array(idx.data.buffer) : new Uint16Array(idx.data.buffer);
      const t = node.translation ?? [0, 0, 0];
      const P = (i) => {
        const x = (f[i * fs] + t[0]) * scale, y = (f[i * fs + 1] + t[1]) * scale, z = (f[i * fs + 2] + t[2]) * scale;
        const [nx, nz] = toNode(x, z);
        // Texel space: u across (node -X at 0), v along (bow, +Z, at 0).
        return [((nx - offset[0]) / size[0] + 0.5) * W, (0.5 - (nz - offset[1]) / size[1]) * H, waterline - y];
      };
      for (let k = 0; k < ix.length; k += 3) {
        const [a, b, c] = [P(ix[k]), P(ix[k + 1]), P(ix[k + 2])];
        const d = Math.max(a[2], b[2], c[2]);
        if (d <= 0) continue;
        const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), maxX = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
        const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), maxY = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
        const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        if (Math.abs(area) < 1e-9) continue;
        for (let y = minY; y <= maxY; y++)
          for (let x = minX; x <= maxX; x++) {
            const px = x + 0.5, py = y + 0.5;
            const w0 = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) / area;
            const w1 = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) / area;
            const w2 = 1 - w0 - w1;
            if (w0 < -0.01 || w1 < -0.01 || w2 < -0.01) continue;
            const dd = w0 * a[2] + w1 * b[2] + w2 * c[2];
            if (dd > depth[y * W + x]) depth[y * W + x] = dd;
          }
      }
    }
  }
  const px = Buffer.alloc(W * H);
  let lit = 0;
  for (let i = 0; i < W * H; i++) (px[i] = Math.round(255 * Math.min(1, Math.max(0, depth[i] / draft)))), (lit += px[i] > 0 ? 1 : 0);
  if (lit < W * H * 0.05) throw new Error(`${rel}: the footprint is nearly empty (${lit} texels): check the hull mesh names and the waterline`);
  write(rel, new Uint8Array(await sharp(px, { raw: { width: W, height: H, channels: 1 } }).blur(1.2).png({ compressionLevel: 9 }).toBuffer()), note);
}

// =====================================================================================================================
// Prefabs
// =====================================================================================================================

// --- Houses (station 3's backdrop, station 6's square): built-in shapes with ambientCG materials -----------------------
//
// Square footprint (so one cube's four faces share a tiling), a 45° gable from a cube turned on its edge, two roof
// slabs, a chimney, a stone plinth that reaches into the slope, windows (some lit for the evening), a door, a wall
// lantern (a clustered point light) and a dirt decal under the eaves. The prefab's origin is the ground at the front
// door's wall centre line; +Z is the front.
const HOUSES = {
  a: { w: 6, h: 5.0, walls: { pbr: "Plaster001", color: "#f2e4c8" }, tile: 2.5, roof: "#b5654a", chimney: true },
  b: { w: 7, h: 6.6, walls: { pbr: "PaintedPlaster017", color: "#f0bf82" }, tile: 2.5, roof: "#a9583f", chimney: true },
  c: { w: 8, h: 7.6, walls: { pbr: "Bricks105", color: "#ffffff" }, tile: 1.4, roof: "#8f4f3c", chimney: true },
  d: { w: 6.5, h: 5.6, walls: { pbr: "PaintedPlaster017", color: "#b3cad6" }, tile: 2.5, roof: "#b26a4f", chimney: false },
};
const PLINTH = 0.35;

function houseNodes(key, spec, { shop = false } = {}) {
  const { w, h } = spec;
  const top = PLINTH + h;
  const wallMat = material(`house_${key}_walls`, { ...spec.walls, tiling: tiling(w / spec.tile, h / spec.tile) });
  const over = 0.45;
  const slope = (w / 2) * Math.SQRT2 + over;
  const roofMat = material(`house_${key}_roof`, { pbr: "RoofingTiles013A", color: spec.roof, tiling: tiling((w + 2 * over) / 1.6, slope / 1.6) });
  const gableMat = material(`house_${key}_gable`, { ...spec.walls, tiling: tiling(w / spec.tile, (w / Math.SQRT2) / spec.tile) });
  const nodes = [];
  const root = `house`;
  nodes.push(n(root, `House ${key.toUpperCase()}`, null, [T()]));
  const part = (id, name, components) => nodes.push(n(id, name, root, components));
  part("plinth", "Plinth", [T([0, PLINTH - 2.5, 0], ID, [w + 0.3, 5, w + 0.3]), cube("plinth_stone")]);
  part("body", "Walls", [T([0, PLINTH + h / 2, 0], ID, [w, h, w]), cube(wallMat, { occlusion: "occluder" })]);
  const s = w / Math.SQRT2;
  part("gable", "Gable", [T([0, top, 0], qAxis([1, 0, 0], 45), [w - 0.02, s, s]), cube(gableMat)]);
  for (const side of [1, -1]) {
    const nrm = [0, Math.SQRT1_2, side * Math.SQRT1_2];
    const down = [0, -Math.SQRT1_2, side * Math.SQRT1_2];
    const c = [0, top + w / 4, (side * w) / 4];
    const pos = [0, c[1] + nrm[1] * 0.07 + (down[1] * over) / 2, c[2] + nrm[2] * 0.07 + (down[2] * over) / 2];
    part(`roof-${side > 0 ? "front" : "back"}`, side > 0 ? "Roof (front)" : "Roof (back)", [T(pos, qAxis([1, 0, 0], side * 45), [w + 2 * over, 0.14, slope]), cube(roofMat)]);
  }
  // Ridge beam.
  part("ridge", "Ridge", [T([0, top + w / 2 + 0.08, 0], qAxis([1, 0, 0], 45), [w + 2 * over, 0.22, 0.22]), cube("wood_beam")]);
  if (spec.chimney) part("chimney", "Chimney", [T([w * 0.28, top + w / 4 + 0.6, -w * 0.18], ID, [0.75, w / 2 + 1.6, 0.75]), cube("chimney_brick")]);
  // Door and windows. Floors are about 2.8 m.
  const floors = Math.max(1, Math.round(h / 2.8));
  const doorX = shop ? -w * 0.3 : -w * 0.18;
  part("door", "Door", [T([doorX, PLINTH + 1.08, w / 2 + 0.05], ID, [1.1, 2.16, 0.1]), cube("wood_door")]);
  part("door-frame", "Door Frame", [T([doorX, PLINTH + 1.15, w / 2 + 0.02], ID, [1.32, 2.36, 0.06]), cube("wood_frame")]);
  let wi = 0;
  const windowAt = (x, y, face) => {
    // face: 0 front (+Z), 1 back, 2 east (+X), 3 west.
    const lit = (wi * 7 + key.charCodeAt(0)) % 3 !== 0;
    const rot = [ID, yawQ(180), yawQ(90), yawQ(-90)][face];
    const out = (d) => qRot(rot, [x, y, w / 2 + d]);
    part(`window-${wi}`, `Window ${wi + 1}`, [T(out(0.05), rot, [0.95, 1.25, 0.06]), cube(lit ? "window_lit" : "window_dark", { castShadows: false })]);
    part(`window-${wi}-frame`, `Window ${wi + 1} Frame`, [T(out(0.025), rot, [1.15, 1.45, 0.05]), cube("wood_frame")]);
    part(`window-${wi}-sill`, `Window ${wi + 1} Sill`, [T(out(0.1), rot, [1.3, 0.08, 0.2]), cube("wood_frame")]);
    wi++;
  };
  for (let f = 0; f < floors; f++) {
    const y = PLINTH + 1.55 + f * 2.8;
    if (y + 0.7 > top) break;
    for (const x of f === 0 ? (shop ? [] : [w * 0.22]) : [-w * 0.22, w * 0.22]) windowAt(x, y, 0);
    for (const x of [-w * 0.22, w * 0.22]) windowAt(x, y, 1);
    windowAt(0, y, 2);
    windowAt(0, y, 3);
  }
  // Wall lantern beside the door: Lantern_01 on an iron bracket, a warm point light (clustered, no shadows).
  // The curio shop's bay window fills the wall right of its door: its lantern hangs left of the door.
  const lx = shop ? doorX - 0.9 : doorX + 0.95;
  part("lantern-bracket", "Lantern Bracket", [T([lx, PLINTH + 2.55, w / 2 + 0.18], ID, [0.05, 0.05, 0.36]), cube("iron")]);
  part("lantern", "Lantern", [T([lx, PLINTH + 2.12, w / 2 + 0.34], ID, 1.6), mesh("asset:models/Lantern_01.glb", null, { castShadows: false })]);
  // Lantern_01's glass spans 0.061..0.13 m up (×1.6 here): the flame sits in it, the light just above the flame.
  part("lantern-flame", "Lantern Flame", [T([lx, PLINTH + 2.12 + 0.15, w / 2 + 0.34], ID, [0.028, 0.06, 0.028]), mesh("builtin:sphere", "lantern_flame", { castShadows: false })]);
  part("lantern-light", "Lantern Light", [
    T([lx, PLINTH + 2.12 + 0.2, w / 2 + 0.34]),
    C("engine.Light", { type: "point", unit: "lumen", intensity: 220, color: [1, 0.72, 0.42, 1], range: 7, castShadows: false, volumetricIntensity: 0.6 }),
  ]);
  // Dirt streaks under the front eaves and above the back windows (DecalProjector, projecting into the wall: -Z). The
  // node is 0.25 m out from the wall and the box 0.5 deep centred 0.25 in (pivot z 0.25): the wall runs through the
  // box's middle. (A pivot of 0.5 put the wall exactly on the box's face, so the in-box test flipped the whole stain on
  // and off with the view.) Stains darken what is under them (multiply), so they read as grime on pale plaster and dark
  // timber alike, in the eaves' shadow too (an alpha decal is lit without shadows); they fade raggedly down the wall and
  // in at the sides (ADR 0775) rather than ending along the box's edges.
  const dirt = { texture: "asset:textures/decals/Leaking012A.webp", pivot: [0, 0, 0.25], uvScale: [w / 3, 1], blend: "multiply", edgeFade: [0.08, 0.7, 0.04], drawDistance: 120, fadeRange: 30 };
  part("dirt-front", "Dirt Streaks (front)", [
    T([0, top - 1.0, w / 2 + 0.25], yawQ(180)),
    C("engine.DecalProjector", { ...dirt, size: [w * 0.95, 2.0, 0.5], opacity: 0.6 }),
  ]);
  part("dirt-back", "Dirt Streaks (back)", [
    T([0, top - 1.1, -w / 2 - 0.25]),
    C("engine.DecalProjector", { ...dirt, size: [w * 0.95, 2.2, 0.5], opacity: 0.65 }),
  ]);
  // Lightmaps (M8, ADR 0690): a house's built-in shapes bake (bounce light and sky occlusion, the sun being mixed) at a
  // quarter of the scene's texel density; the plinth, mostly underground, lower still. The curio shop's shell doesn't.
  if (!shop) for (const node of nodes) {
    const r = node.components.find((c) => c.type === "engine.MeshRenderer");
    if (r?.data.mesh.startsWith("builtin:")) Object.assign(r.data, { contributeGI: true, lightmapScale: node.id === "plinth" ? 0.15 : 0.25 });
  }
  return nodes;
}
const housePrefab = {};
for (const [key, spec] of Object.entries(HOUSES)) housePrefab[key] = prefab(`village/house_${key}`, houseNodes(key, spec), "house blockout: built-in shapes, ambientCG materials, lantern light, dirt decals");

// --- The curio shop (station 11): a house with a bay window holding the material gallery ------------------------------
//
// Physical materials on built-in shapes (no Khronos models were needed): solid glass with transmission and a tinted
// attenuation, car paint (metallic base under a clear coat), velvet (sheen over ambientCG Fabric085), an iridescent
// shell, anisotropic brushed metal (ambientCG Metal049A), plus the marble bust; a ReflectionProbe over the bay.
// M9: two cobble tiles side by side on the bay's floor, the same maps with parallax occlusion and without (ADR 0691 §1).
material("gallery_pom", { pbr: "PavingStones151", color: "#d8d0c4", heightScale: 0.08, tiling: [1, 1] });
material("gallery_pom_flat", { pbr: "PavingStones151", color: "#d8d0c4", heightScale: 0.08, parallax: "off", tiling: [1, 1] });
material("gallery_glass", { shader: "physical", color: "#ffffff", roughness: 0.02, metalness: 0, transmission: 1, thickness: 0.3, ior: 1.5, attenuationColor: "#bfe8d6", attenuationDistance: 0.6 });
material("gallery_carpaint", { shader: "physical", color: "#8e0f16", roughness: 0.38, metalness: 0.65, clearcoat: 1, clearcoatRoughness: 0.03 });
material("gallery_velvet", { pbr: "Fabric085", shader: "physical", color: "#5b1a3a", sheen: 1, sheenColor: "#ff9cc4", sheenRoughness: 0.35, tiling: [1, 1] });
material("gallery_iridescent", { shader: "physical", color: "#1b1d22", roughness: 0.12, metalness: 1, iridescence: 1, iridescenceIOR: 1.3, iridescenceThicknessMin: 180, iridescenceThicknessMax: 620 });
material("gallery_brushed", { pbr: "Metal049A", shader: "physical", color: "#d6d2cc", roughness: 0.32, anisotropy: 0.85, anisotropyRotation: 90, tiling: [1, 2] });
material("gallery_gold", { shader: "physical", color: "#f2c46b", roughness: 0.22, metalness: 1, specularIntensity: 1 });
// The shopfront's paint: a deep green over the wood's grain (its normal map), satin.
material("shop_paint", { color: "#2f5446", roughness: 0.45, metalness: 0, normalMap: "asset:textures/materials/Wood098_normal.jpg", normalScale: 0.6, tiling: [1, 1] });
// The stall riser under the bay: the plinth's brick at the plinth's brick size.
material("curio_riser", { pbr: "Bricks105", color: "#8c8579", tiling: [1.71, 0.97] });
material("shop_window", { shader: "physical", color: "#ffffff", roughness: 0.01, transmission: 1, thickness: 0.006, ior: 1.52, doubleSided: true });
material("sign_board", { texture: "asset:textures/generated/sign_curiosities.png", roughness: 0.6 });
const curioPrefab = (() => {
  const spec = { w: 7, h: 6.2, walls: { pbr: "PaintedPlaster017", color: "#6f9a95" }, tile: 2.5, roof: "#9e5a43", chimney: true };
  const nodes = houseNodes("shop", spec, { shop: true });
  nodes[0].name = "Curio Shop";
  const root = "house";
  const bayW = 4.2, bayD = 1.5, bayH = 2.3, bx = spec.w * 0.14, z0 = spec.w / 2;
  const y0 = PLINTH + 0.45;
  const part = (id, name, components, parent = "bay") => nodes.push(n(id, name, parent, components));
  nodes.push(n("bay", "Bay Window (station 11)", root, [T([bx, y0, z0 + bayD / 2])]));
  // A shopfront bay, built as one: the bay's origin is its display floor, its back the shop's wall (z = -bayD / 2).
  // A brick stall riser reaching into the slope as the plinth does, under a painted sill, painted corner posts and wall jambs with the glass
  // set in them, a transom with glazing bars over the top lights, and a fascia carrying the sign under a cornice. Inside,
  // a dark wooden display floor and backboard, two shelves. Every piece sits on the box (±bayW / 2, ±bayD / 2), so the
  // frame is flush with the wall and the posts, sill and fascia line up.
  const hw = bayW / 2, front = bayD / 2, back = -bayD / 2, fr = 0.1, glassZ = front - fr / 2, glassX = hw - fr / 2;
  const sillD = 0.22, sillOut = glassZ + sillD / 2 + 0.03, transomY = 1.93, fasciaH = 0.7, sideLen = glassZ - fr / 2 - back;
  part("bay-riser", "Stall Riser", [T([0, -1.29, (back + front + 0.03) / 2], ID, [bayW - 0.04, 2.42, bayD + 0.03]), cube("curio_riser")]);
  part("bay-floor", "Display Floor", [T([0, -0.02, (back + glassZ - 0.08) / 2], ID, [bayW - 0.3, 0.04, glassZ - 0.08 - back]), cube("wood_shelf")]);
  part("bay-sill", "Sill", [T([0, -0.04, sillOut - sillD / 2], ID, [bayW + 0.1, 0.08, sillD]), cube("shop_paint")]);
  for (const [k, sx] of [["l", -1], ["r", 1]]) {
    const side = k === "l" ? "left" : "right";
    part(`bay-sill-${k}`, `Sill (${side})`, [T([sx * glassX, -0.04, (back + glassZ - 0.08) / 2], ID, [0.2, 0.08, glassZ - 0.08 - back]), cube("shop_paint")]);
    part(`bay-post-${k}`, `Corner Post (${side})`, [T([sx * glassX, bayH / 2, glassZ], ID, [fr, bayH, fr]), cube("shop_paint")]);
    part(`bay-jamb-${k}`, `Wall Jamb (${side})`, [T([sx * glassX, bayH / 2, back + 0.04], ID, [fr, bayH, 0.08]), cube("shop_paint")]);
    part(`bay-side-${k}`, `Side Glass (${side})`, [T([sx * glassX, bayH / 2, back + sideLen / 2], yawQ(90), [sideLen + 0.02, bayH, 0.012]), cube("shop_window", { castShadows: false })]);
    part(`bay-transom-${k}`, `Side Transom (${side})`, [T([sx * glassX, transomY, back + 0.08 + (sideLen - 0.08) / 2], ID, [0.06, 0.06, sideLen - 0.08]), cube("shop_paint")]);
  }
  part("bay-glass", "Window Glass", [T([0, bayH / 2, glassZ], ID, [bayW - 2 * fr + 0.02, bayH, 0.012]), cube("shop_window", { castShadows: false })]);
  part("bay-transom", "Transom", [T([0, transomY, glassZ], ID, [bayW - 2 * fr, 0.06, 0.06]), cube("shop_paint")]);
  for (const [i, x] of [-1, 0, 1].entries()) part(`bay-bar-${i}`, `Glazing Bar ${i + 1}`, [T([x * bayW / 3, (transomY + bayH) / 2, glassZ], ID, [0.045, bayH - transomY, 0.045]), cube("shop_paint")]);
  part("bay-fascia", "Fascia", [T([0, bayH + fasciaH / 2, (back + sillOut) / 2], ID, [bayW + 0.1, fasciaH, sillOut - back]), cube("shop_paint")]);
  part("bay-cornice", "Cornice", [T([0, bayH + fasciaH + 0.04, (back + sillOut + 0.08) / 2], ID, [bayW + 0.24, 0.08, sillOut + 0.08 - back]), cube("shop_paint")]);
  part("bay-back", "Display Backboard", [T([0, bayH / 2, back + 0.01], ID, [bayW - 2 * fr, bayH, 0.02]), cube("wood_shelf")]);
  for (const [i, y] of [0.78, 1.5].entries()) part(`bay-shelf-${i}`, `Shelf ${i + 1}`, [T([0, y, back + 0.02 + 0.55], ID, [bayW - 0.4, 0.05, 1.1]), cube("wood_shelf")]);
  part("sign", "Sign", [T([0, bayH + fasciaH / 2, sillOut + 0.02], ID, [2.2, 0.55, 0.04]), cube("sign_board", { castShadows: false })]);
  // The gallery. Floor of the bay (y 0): the bust and the velvet cushion; shelf 1 (0.78): glass, car paint, iridescent;
  // shelf 2 (1.5): brushed metal and gold.
  part("bust", "Marble Bust", [T([-1.35, 0, -0.15], yawQ(25), 1.1), mesh("asset:models/marble_bust_01.glb")]);
  part("cushion", "Velvet Cushion (sheen)", [T([0.2, 0.08, -0.1], yawQ(12), [0.55, 0.16, 0.55]), cube("gallery_velvet")]);
  part("cushion-orb", "Gold Orb", [T([0.2, 0.27, -0.1], ID, 0.2), mesh("builtin:sphere", "gallery_gold")]);
  part("glass-orb", "Glass Orb (transmission)", [T([-1.2, 0.78 + 0.2, -0.15], ID, 0.38), mesh("builtin:sphere", "gallery_glass")]);
  part("glass-block", "Glass Block (transmission)", [T([-0.6, 0.78 + 0.13, -0.2], yawQ(30), [0.22, 0.26, 0.22]), cube("gallery_glass")]);
  part("carpaint", "Car Paint Capsule (clear coat)", [T([0.25, 0.78 + 0.14, -0.15], qMul(yawQ(70), qAxis([0, 0, 1], 90)), [0.28, 0.32, 0.28]), mesh("builtin:capsule", "gallery_carpaint")]);
  part("iridescent", "Iridescent Shell", [T([1.3, 0.78 + 0.17, -0.15], ID, [0.34, 0.26, 0.34]), mesh("builtin:sphere", "gallery_iridescent")]);
  part("brushed", "Brushed Metal Cylinder (anisotropy)", [T([-0.9, 1.5 + 0.2, -0.15], ID, [0.24, 0.2, 0.24]), mesh("builtin:cylinder", "gallery_brushed")]);
  part("brushed-disc", "Brushed Metal Disc (anisotropy)", [T([0.1, 1.5 + 0.17, -0.25], qAxis([1, 0, 0], -75), [0.32, 0.02, 0.32]), mesh("builtin:cylinder", "gallery_brushed")]);
  part("gold-vase", "Gold Vase", [T([1.1, 1.5 + 0.18, -0.15], ID, [0.16, 0.18, 0.16]), mesh("builtin:cylinder", "gallery_gold")]);
  part("pom-tile", "Cobble Tile (parallax occlusion)", [T([0.95, 0.24, -0.3], qAxis([1, 0, 0], -15), [0.5, 0.5, 0.03]), cube("gallery_pom")]);
  part("pom-tile-flat", "Cobble Tile (normal map only)", [T([1.6, 0.24, -0.3], qAxis([1, 0, 0], -15), [0.5, 0.5, 0.03]), cube("gallery_pom_flat")]);
  part("bay-light", "Display Light", [T([0, bayH - 0.12, 0.1], qAxis([1, 0, 0], 90)), C("engine.Light", { type: "spot", unit: "lumen", intensity: 420, color: [1, 0.86, 0.7, 1], range: 4, spotAngle: 110, spotSoftness: 0.6, castShadows: true, shadowQuality: "pcf" })]);
  part("bay-probe", "Reflection Probe", [T([0, bayH / 2, 0]), C("engine.ReflectionProbe", { size: [bayW + 0.4, bayH + 0.4, bayD + 0.6], refresh: "baked", bakedMap: "asset:scenes/main.probes/curio_shop.env", boxProjection: true, blendDistance: 0.3 })]);
  return prefab("village/curio_shop", nodes, "station 11: curio shop with the material gallery bay window");
})();

// --- Street furniture and props ----------------------------------------------------------------------------------------

/** Draws the levels its model was imported with. */
const lodGroup = () => C("engine.LODGroup", { fade: "crossfade", fadeDuration: 0.4 });

// street_lamp_01 ships no emission, so its glass box and bulb draw black against the golden-hour exposure.
// Its slots are body, glass, bulb; the glass and bulb get glowing materials (emission in nits).
material("street_lamp_glass", { color: "#fff1d866", roughness: 0.05, emission: "#ffb868", emissionIntensity: 3000, doubleSided: true });
material("street_lamp_bulb", { color: "#fff4e0", roughness: 0.3, emission: "#ffc878", emissionIntensity: 40000 });
const streetLampPrefab = prefab("village/street_lamp", [
  n("lamp", "Street Lamp", null, [T(), mesh("asset:models/street_lamp_01.glb", null, { materials: ["", "asset:materials/street_lamp_glass.material.json", "asset:materials/street_lamp_bulb.material.json"] }), lodGroup()]),
  n("light", "Lamp Light", "lamp", [T([0, 3.42, 0]), C("engine.Light", { type: "point", unit: "lumen", intensity: 900, color: [1, 0.74, 0.46, 1], range: 14, castShadows: false, volumetricIntensity: 1 })]),
], "street_lamp_01 with its clustered point light");

material("lantern_post", { pbr: "Wood098", color: "#4e3626", tiling: [0.3, 2] });
const pierLanternPrefab = prefab("pier/pier_lantern", [
  n("lantern-post", "Pier Lantern", null, [T()]),
  n("post", "Post", "lantern-post", [T([0, 0.8, 0], ID, [0.14, 1.6, 0.14]), cube("lantern_post")]),
  n("arm", "Arm", "lantern-post", [T([0, 1.55, 0.18], ID, [0.06, 0.06, 0.4]), cube("iron")]),
  n("lantern", "Lantern", "lantern-post", [T([0, 1.08, 0.36], ID, 1.7), mesh("asset:models/Lantern_01.glb", null, { castShadows: false })]),
  n("flame", "Lantern Flame", "lantern-post", [T([0, 1.08 + 0.16, 0.36], ID, [0.03, 0.064, 0.03]), mesh("builtin:sphere", "lantern_flame", { castShadows: false })]),
  n("light", "Lantern Light", "lantern-post", [T([0, 1.3, 0.38]), C("engine.Light", { type: "point", unit: "lumen", intensity: 320, color: [1, 0.7, 0.4, 1], range: 9, castShadows: false, volumetricIntensity: 0.8 })]),
], "pier lantern post with a clustered point light");

/** The props whose models are imported with levels. */
const LOD_PROPS = new Set(["wooden_barrels_01"]);
/** A prop prefab: a model, optionally scaled. Repeated props draw through automatic instancing (ADR 0108, 0544). */
const propPrefab = (name, scale, more) => prefab(`props/${name}`, [n(name, name, null, [T([0, 0, 0], ID, scale), mesh(`asset:models/${name}.glb`, null, more), ...(LOD_PROPS.has(name) ? [lodGroup()] : [])])], `prop: ${name}`);
/** The market's static props bake into the lightmaps (M8); their models get a second UV set on import (`lightmapUVs` auto). */
const BAKED_PROPS = new Set(["Barrel_01", "wooden_crate_01", "wicker_basket_01"]);
const props = Object.fromEntries(["Barrel_01", "wooden_barrels_01", "wooden_crate_01", "wicker_basket_01", "food_apple_01", "lemon"].map((p) => [p, propPrefab(p, undefined, BAKED_PROPS.has(p) ? { contributeGI: true } : {})]));

// Market stall: wood frame (cylinders), a sheen cloth awning, a counter.
for (const [key, colour] of [["red", "#a3262a"], ["blue", "#2b4f7c"], ["ochre", "#c98d2b"]])
  material(`awning_${key}`, { pbr: "Fabric085", shader: "physical", color: colour, sheen: 0.8, sheenColor: "#ffe9cf", sheenRoughness: 0.45, tiling: [2, 1.5], doubleSided: true });
function stallPrefab(key) {
  const nodes = [n("stall", `Market Stall (${key})`, null, [T()])];
  const p = (id, name, comps) => nodes.push(n(id, name, "stall", comps));
  for (const [i, [x, z, hh]] of [[-1.4, 0.9, 2.4], [1.4, 0.9, 2.4], [-1.4, -0.9, 2.1], [1.4, -0.9, 2.1]].entries()) p(`pole-${i}`, "Pole", [T([x, hh / 2, z], ID, [0.09, hh / 2, 0.09]), mesh("builtin:cylinder", "wood_beam")]);
  p("awning", "Awning (sheen cloth)", [T([0, 2.35, 0.05], qAxis([1, 0, 0], 8), [3.3, 0.04, 2.3]), cube(`awning_${key}`)]);
  p("valance", "Valance", [T([0, 2.27, 1.2], ID, [3.3, 0.3, 0.03]), cube(`awning_${key}`)]);
  p("counter", "Counter", [T([0, 0.45, 0.45], ID, [2.9, 0.9, 0.8]), cube("wood_shelf")]);
  p("counter-top", "Counter Top", [T([0, 0.92, 0.5], ID, [3.0, 0.05, 0.9]), cube("wood_beam")]);
  for (const node of nodes) for (const c of node.components) if (c.type === "engine.MeshRenderer") c.data.contributeGI = true; // M8: lightmapped
  return prefab(`market/stall_${key}`, nodes, "market stall: wood frame, sheen awning");
}
const stalls = { red: stallPrefab("red"), blue: stallPrefab("blue"), ochre: stallPrefab("ochre") };

// Gulls (station 3): a little body, two wings, a trail; `techdemo.Glide` moves them.
const gullPrefab = prefab("harbour/gull", [
  n("gull", "Gull", null, [
    T(),
    C("techdemo.Glide", {}),
    C("engine.TrailRenderer", { lifetime: 1.4, minVertexDistance: 0.3, width: 0.06, colorGradient: { colors: [[0, "#ffffff"]], alphas: [[0, 0.5], [1, 0]] } }),
  ]),
  n("body", "Body", "gull", [T([0, 0, 0], qAxis([1, 0, 0], 90), [0.16, 0.22, 0.16]), mesh("builtin:capsule", "gull_body", { castShadows: false })]),
  n("wing-l", "Wing", "gull", [T([-0.42, 0.03, 0], qAxis([0, 0, 1], 8), [0.7, 0.02, 0.2]), cube("gull_wing", { castShadows: false })]),
  n("wing-r", "Wing", "gull", [T([0.42, 0.03, 0], qAxis([0, 0, 1], -8), [0.7, 0.02, 0.2]), cube("gull_wing", { castShadows: false })]),
], "a gull: built-in shapes, a TrailRenderer, the Glide script");

// =====================================================================================================================
// M3 prefabs: boats, buoys, the yard
// =====================================================================================================================

// Bow spray (copied from King of Pirates with its smoke texture).
{
  const spray = JSON.parse(readFileSync(join(REPO, "samples/pirates/effects/bowspray.particles.json"), "utf8").replaceAll("asset:textures/smoke.png", "asset:textures/generated/smoke.png"));
  // ADR 0706: lit by the sun and sky (this scene is lit in lux; unlit, the spray drew black).
  for (const s of spray.systems) for (const o of [s.output, ...(s.extraOutputs ?? [])]) if (o?.settings && o.type !== "volumetricFog") o.settings.lighting = "lit";
  write("effects/bowspray.particles.json", JSON.stringify(spray, null, 2) + "\n", "copied from samples/pirates (King of Pirates' bow spray), lit");
  write("textures/generated/smoke.png", new Uint8Array(readFileSync(join(REPO, "samples/pirates/textures/smoke.png"))), "copied from samples/pirates (generated by its tools/textures.mjs)");
}

// The moored Dutch ship: its model's bow is +X, so the visual turns -90° under the node whose +Z is the bow (WaterWake).
const DUTCH = { scale: 1, wake: { width: 7, bow: 11.6, stern: -10.3, footprintSize: [6, 24], footprintOffset: [0, 0.6] } };
const dutchPrefab = prefab("boats/dutch_ship_medium", [
  n("ship", "Dutch Ship (moored)", null, [
    T(),
    C("engine.Buoyancy", { mode: "kinematic", points: [[-2, 0, -8], [2, 0, -8], [-2.4, 0, 0], [2.4, 0, 0], [-1.6, 0, 9], [1.6, 0, 9]], follow: 1.5 }),
    C("engine.WaterWake", { fullSpeed: 4, ...DUTCH.wake, footprint: "asset:textures/generated/dutch_ship_footprint.png", draft: 1.2, feather: 0.4 }),
    C("engine.WaterDisturber", { strength: 0.6, radius: 3, depth: 0.4, foam: 0.3, splash: 0, impactSpray: 0.35 }),
  ]),
  n("visual", "Visual", "ship", [T([0, 0.4, 0], yawQ(-90)), mesh("asset:models/dutch_ship_medium.glb", null, { occlusion: "occludee" }), C("engine.LODGroup", { fade: "crossfade", fadeDuration: 0.5 })]),
], "station 2: the moored Dutch ship (kinematic buoyancy, wake, footprint, disturber)");

// The pinnace sailing the bay: model bow is +Z already; scaled to about 20 m.
const PIN = 0.6;
const pinnacePrefab = prefab("boats/ship_pinnace", [
  n("ship", "Pinnace (sailing)", null, [
    T(),
    C("engine.Buoyancy", { mode: "kinematic", points: [[-1.8, 0, -8], [1.8, 0, -8], [-2.4, 0, 0], [2.4, 0, 0], [-1.2, 0, 8], [1.2, 0, 8]], follow: 2.5 }),
    C("engine.WaterWake", { fullSpeed: 6, width: 6.5, life: 3.2, bow: 10, stern: -10, foam: 0.7, ripples: 0.7, footprint: "asset:textures/generated/ship_pinnace_footprint.png", draft: 1, feather: 0.35, footprintSize: [6, 22], footprintOffset: [0, 0] }),
    C("techdemo.PathSailer", { sprays: [ref("spray-port"), ref("spray-starboard")] }),
  ]),
  n("visual", "Visual", "ship", [T([0, 0.35, 0], ID, PIN), mesh("asset:models/ship_pinnace.glb", null, { occlusion: "occludee" }), C("engine.LODGroup", { fade: "crossfade", fadeDuration: 0.5 })]),
  n("spray-port", "Bow Spray (port)", "ship", [T([-0.9, 0.3, 9.4], qAxis([0, 0, 1], 25)), C("engine.ParticleSystem", { effect: "asset:effects/bowspray.particles.json", emissionScale: 0 })]),
  n("spray-starboard", "Bow Spray (starboard)", "ship", [T([0.9, 0.3, 9.4], qAxis([0, 0, 1], -25)), C("engine.ParticleSystem", { effect: "asset:effects/bowspray.particles.json", emissionScale: 0 })]),
], "station 2: the pinnace on its scripted course (kinematic buoyancy, wake, footprint, spray)");

// Buoys and markers: dynamic bodies floated by Buoyancy (physics mode), each tethered to the seabed by a RopeJoint.
function buoyPrefab(name, { mass, collider, points, strength, visualY = 0 }) {
  return prefab(`harbour/${name}`, [
    n(name, name, null, [
      T(),
      C("engine.RigidBody", { mass, angularDrag: 0.5, drag: 0.2 }),
      collider,
      C("engine.Buoyancy", { mode: "physics", points, strength, drag: 1.2, angularDrag: 1.5 }),
      C("engine.RopeJoint", { anchor: [0, -0.6, 0], autoConfigureConnectedAnchor: false, connectedAnchor: [0, 0, 0], autoConfigureDistance: false, maxDistance: 6 }),
    ]),
    n("visual", "Visual", name, [T([0, visualY, 0]), mesh(`asset:models/${name}.glb`), lodGroup()]),
  ], `station 2: ${name}, floating on its tether (physics buoyancy, rope joint)`);
}
const ring = (r, y = 0) => [[r, y, 0], [-r, y, 0], [0, y, r], [0, y, -r]];
const buoyPrefabs = {
  ocean_buoy: buoyPrefab("ocean_buoy", { mass: 120, collider: C("engine.SphereCollider", { radius: 0.55, center: [0, -0.35, 0] }), points: ring(0.45, -0.1), strength: 2.2 }),
  lateral_sea_marker: buoyPrefab("lateral_sea_marker", { mass: 900, collider: C("engine.BoxCollider", { size: [2.6, 1.4, 2.6], center: [0, -0.55, 0] }), points: ring(1.25, -0.2), strength: 1.8 }),
};
const lifebuoyPrefab = prefab("harbour/lifebuoy_floating", [
  n("lifebuoy", "Lifebuoy (floating)", null, [T(), C("engine.Buoyancy", { mode: "kinematic", size: [0.7, 0.7], follow: 4 })]),
  n("visual", "Visual", "lifebuoy", [T([0, 0.02, 0], qAxis([1, 0, 0], 90)), mesh("asset:models/lifebuoy.glb")]),
], "station 2: a lifebuoy riding the waves (kinematic buoyancy)");

// Crates. The yard's stacks and the floating ones share the model; the collider matches the scaled crate.
const CRATE = 1.4; // the model is 0.82 × 0.35 × 0.41 m
const crateSize = [0.82 * CRATE, 0.35 * CRATE, 0.41 * CRATE];
const shake = (force, minImpactSpeed) => C("engine.ShakeImpulseSource", { preset: "bump", force, trigger: "collision", minImpactSpeed, radius: 12, dissipationDistance: 40 });
const cratePrefab = prefab("yard/crate", [
  n("crate", "Crate", null, [T(), C("engine.RigidBody", { mass: 18, angularDrag: 0.2 }), C("engine.BoxCollider", { size: crateSize, center: [0, crateSize[1] / 2, 0], material: { friction: 0.7, bounciness: 0.05 } }), shake(0.25, 4)]),
  n("visual", "Visual", "crate", [T([0, 0, 0], ID, CRATE), mesh("asset:models/wooden_crate_01.glb")]),
], "station 5: a crate with a rigid body, collider and a collision camera-shake source");
const thrownCratePrefab = prefab("yard/thrown_crate", [
  n("crate", "Thrown Crate", null, [T(), C("engine.RigidBody", { mass: 14, collisionDetection: "continuous", angularDrag: 0.1 }), C("engine.BoxCollider", { size: crateSize, center: [0, 0, 0], material: { friction: 0.6, bounciness: 0.1 } }), shake(0.5, 3), C("engine.WaterDisturber", { strength: 1, foam: 0.6, splash: 1 })]),
  n("visual", "Visual", "crate", [T([0, -crateSize[1] / 2, 0], ID, CRATE), mesh("asset:models/wooden_crate_01.glb")]),
], "station 5: the crate thrown with F (rigid body, continuous collision, camera shake, water splash)");
const floatingCratePrefab = prefab("harbour/floating_crate", [
  n("crate", "Floating Crate", null, [T(), C("engine.RigidBody", { mass: 25, angularDrag: 0.3 }), C("engine.BoxCollider", { size: crateSize, center: [0, 0, 0] }), C("engine.Buoyancy", { mode: "physics", size: [crateSize[0] * 0.8, crateSize[2] * 0.8], strength: 3, drag: 1, angularDrag: 1 })]),
  n("visual", "Visual", "crate", [T([0, -crateSize[1] / 2, 0], ID, CRATE), mesh("asset:models/wooden_crate_01.glb")]),
], "station 2: a crate adrift (physics buoyancy)");
const barrelPrefab = prefab("yard/barrel", [
  n("barrel", "Barrel", null, [T(), C("engine.RigidBody", { mass: 30, angularDrag: 0.3 }), C("engine.CapsuleCollider", { radius: 0.28, height: 0.88, center: [0, 0.44, 0] }), shake(0.2, 4)]),
  n("visual", "Visual", "barrel", [T(), mesh("asset:models/Barrel_01.glb")]),
], "station 5: a barrel with a rigid body and capsule collider");

// The crane: a static post, a jib on a motorised HingeJoint (G reverses it), a hook on a RopeJoint, a load on another.
material("crane_wood", { pbr: "Wood098", color: "#6b4a33", tiling: [1, 4] });
const JIB = 7;
const cranePrefab = prefab("yard/crane", [
  n("crane", "Cargo Crane", null, [T()]),
  n("post", "Post", "crane", [T([0, 3.2, 0]), C("engine.RigidBody", { bodyType: "static" }), C("engine.BoxCollider", { size: [0.5, 6.4, 0.5] })]),
  n("post-mesh", "Post", "post", [T([0, 0, 0], ID, [0.5, 6.4, 0.5]), cube("crane_wood")]),
  n("jib", "Jib", "crane", [
    T([JIB / 2 - 0.4, 6.2, 0]),
    C("engine.RigidBody", { mass: 60, angularDrag: 2 }),
    C("engine.BoxCollider", { size: [JIB, 0.35, 0.35] }),
    C("engine.HingeJoint", { connectedBody: ref("post"), anchor: [-(JIB / 2 - 0.4), 0, 0], axis: [0, 1, 0], useLimits: true, limits: { min: -75, max: 75 }, useMotor: true, motor: { targetVelocity: 12, force: 4000 } }),
  ]),
  n("jib-mesh", "Jib", "jib", [T([0, 0, 0], ID, [JIB, 0.35, 0.35]), cube("crane_wood")]),
  n("jib-brace", "Brace", "jib", [T([-JIB / 2 + 1.6, -0.9, 0], qAxis([0, 0, 1], 45), [2.6, 0.18, 0.18]), cube("crane_wood")]),
  n("hook", "Hook", "crane", [
    T([JIB - 0.6, 3.6, 0]),
    C("engine.RigidBody", { mass: 8, drag: 0.1 }),
    C("engine.SphereCollider", { radius: 0.18 }),
    C("engine.RopeJoint", { connectedBody: ref("jib"), anchor: [0, 0, 0], autoConfigureConnectedAnchor: false, connectedAnchor: [JIB / 2 - 0.2, 0, 0], autoConfigureDistance: false, maxDistance: 2.8 }),
    C("engine.LineRenderer", { positions: [[0, 0, 0], [0, 2.6, 0]], useWorldSpace: true, width: 0.05, material: ROPE_LINE, texture: "asset:textures/generated/rope.png", textureMode: "tile", textureScale: [6, 1] }),
    C("techdemo.RopeLine", { from: ref("jib"), fromOffset: [JIB / 2 - 0.2, 0, 0] }),
  ]),
  n("hook-mesh", "Hook", "hook", [T([0, 0, 0], ID, 0.36), mesh("builtin:sphere", "iron")]),
  n("load", "Load (crate)", "crane", [
    T([JIB - 0.6, 2.2, 0]),
    C("engine.RigidBody", { mass: 40, angularDrag: 0.3 }),
    C("engine.BoxCollider", { size: crateSize }),
    C("engine.RopeJoint", { connectedBody: ref("hook"), anchor: [0, crateSize[1] / 2, 0], autoConfigureConnectedAnchor: false, connectedAnchor: [0, 0, 0], autoConfigureDistance: false, maxDistance: 1 }),
    C("engine.LineRenderer", { positions: [[0, 0, 0], [0, 1, 0]], useWorldSpace: true, width: 0.04, material: ROPE_LINE, texture: "asset:textures/generated/rope.png", textureMode: "tile", textureScale: [3, 1] }),
    C("techdemo.RopeLine", { from: ref("hook"), toOffset: [0, crateSize[1] / 2, 0] }),
    shake(0.3, 3),
  ]),
  n("load-mesh", "Load", "load", [T([0, -crateSize[1] / 2, 0], ID, CRATE), mesh("asset:models/wooden_crate_01.glb")]),
], "station 5: crane (hinge joint with motor, rope joints, rope lines)");

// The yard gate: two leaves on HingeJoints with springs that swing them shut again.
material("gate_planks", { pbr: "Planks037A", color: "#c9b08e", tiling: [1, 1] });
const gatePrefab = prefab("yard/gate", [
  n("gate", "Yard Gate", null, [T()]),
  ...[-1, 1].flatMap((s) => [
    n(`post-${s > 0 ? "r" : "l"}`, "Gate Post", "gate", [T([s * 2.0, 1.1, 0]), C("engine.RigidBody", { bodyType: "static" }), C("engine.BoxCollider", { size: [0.25, 2.2, 0.25] })]),
    n(`post-${s > 0 ? "r" : "l"}-mesh`, "Gate Post", `post-${s > 0 ? "r" : "l"}`, [T([0, 0, 0], ID, [0.25, 2.2, 0.25]), cube("crane_wood")]),
    n(`leaf-${s > 0 ? "r" : "l"}`, "Gate Leaf", "gate", [
      T([s * 1.0, 0.95, 0]),
      C("engine.RigidBody", { mass: 25, angularDrag: 0.6 }),
      C("engine.BoxCollider", { size: [1.7, 1.5, 0.08] }),
      C("engine.HingeJoint", { connectedBody: ref(`post-${s > 0 ? "r" : "l"}`), anchor: [s * 0.95, 0, 0], axis: [0, 1, 0], useLimits: true, limits: { min: -100, max: 100 }, useSpring: true, spring: { spring: 120, damper: 18, targetPosition: 0 } }),
    ]),
    n(`leaf-${s > 0 ? "r" : "l"}-mesh`, "Gate Leaf", `leaf-${s > 0 ? "r" : "l"}`, [T([0, 0, 0], ID, [1.7, 1.5, 0.08]), cube("gate_planks")]),
  ]),
], "station 5: gate leaves on spring hinges");

// A shed with a sliding door (SliderJoint with limits).
const shedPrefab = prefab("yard/shed", [
  n("shed", "Yard Shed", null, [T()]),
  n("walls", "Walls", "shed", [T([0, 1.5, -1.6]), C("engine.BoxCollider", { size: [5, 3, 0.2] })]),
  n("walls-mesh", "Back Wall", "walls", [T([0, 0, 0], ID, [5, 3, 0.2]), cube("gate_planks")]),
  n("side-l", "Side Wall", "shed", [T([-2.4, 1.5, 0], ID, [0.2, 3, 3.2]), cube("gate_planks"), C("engine.BoxCollider", { size: [1, 1, 1] })]),
  n("side-r", "Side Wall", "shed", [T([2.4, 1.5, 0], ID, [0.2, 3, 3.2]), cube("gate_planks"), C("engine.BoxCollider", { size: [1, 1, 1] })]),
  n("roof", "Roof", "shed", [T([0, 3.15, 0], qAxis([1, 0, 0], -6), [5.4, 0.15, 3.8]), cube("house_a_roof")]),
  n("rail", "Door Rail", "shed", [T([0, 2.75, 1.75], ID, [5.2, 0.1, 0.1]), cube("iron"), C("engine.BoxCollider", { size: [1, 1, 1] })]),
  n("door", "Sliding Door", "shed", [
    T([-1.1, 1.35, 1.65]),
    C("engine.RigidBody", { mass: 40, drag: 1.5 }),
    C("engine.BoxCollider", { size: [2.3, 2.6, 0.1] }),
    C("engine.SliderJoint", { axis: [1, 0, 0], useLimits: true, limits: { min: 0, max: 2.2 } }),
  ]),
  n("door-mesh", "Sliding Door", "door", [T([0, 0, 0], ID, [2.3, 2.6, 0.1]), cube("gate_planks")]),
], "station 5: shed with a sliding door (slider joint with limits)");

// Fenders on the quay wall: hung on SpringJoints from the wall top.
const fenderPrefab = prefab("yard/fender", [
  n("fender", "Fender", null, [
    T(),
    C("engine.RigidBody", { mass: 12, drag: 0.4, angularDrag: 0.6 }),
    C("engine.CapsuleCollider", { radius: 0.22, height: 0.9 }),
    C("engine.SpringJoint", { anchor: [0, 0.45, 0], autoConfigureConnectedAnchor: true, autoConfigureDistance: false, restLength: 0.2, spring: 900, damper: 20 }),
  ]),
  n("visual", "Visual", "fender", [T([0, 0, 0], ID, [0.44, 0.45, 0.44]), mesh("builtin:capsule", "fender")]),
], "station 5: a fender hung on a spring joint");

// A cargo net bag on a BallJoint with a drive back to hanging.
const netPrefab = prefab("yard/net_bag", [
  n("net", "Net Bag Stand", null, [T()]),
  n("pole", "Pole", "net", [T([0, 1.6, 0]), C("engine.RigidBody", { bodyType: "static" }), C("engine.BoxCollider", { size: [0.2, 3.2, 0.2] })]),
  n("pole-mesh", "Pole", "pole", [T([0, 0, 0], ID, [0.2, 3.2, 0.2]), cube("crane_wood")]),
  n("arm", "Arm", "net", [T([0.6, 3.1, 0], ID, [1.4, 0.15, 0.15]), cube("crane_wood")]),
  n("bag", "Net Bag", "net", [
    T([1.2, 2.0, 0]),
    C("engine.RigidBody", { mass: 15, angularDrag: 0.4 }),
    C("engine.SphereCollider", { radius: 0.45 }),
    C("engine.BallJoint", { connectedBody: ref("pole"), anchor: [0, 1.05, 0], useLimits: true, swing: { y: 70, z: 70 }, twistLimits: { min: -30, max: 30 }, useDrive: true, drive: { targetRotation: [0, 0, 0, 1], stiffness: 40, damping: 6, maxForce: 300 } }),
  ]),
  n("bag-mesh", "Net Bag", "bag", [T([0, 0, 0], ID, [0.9, 0.8, 0.9]), mesh("builtin:sphere", "sack_net")]),
  n("bag-rope", "Bag Rope", "bag", [T([0, 0.75, 0], ID, [0.04, 0.32, 0.04]), mesh("builtin:cylinder", "rope")]),
], "station 5: a net bag on a ball joint with swing limits and a drive");

// The ragdoll villager: Khronos RiggedFigure (CC-BY 4.0), a Ragdoll with explicit bodies, a trigger sensor.
const cap = (bone, length, radius, mass, extra = {}) => ({ bone, shape: "capsule", size: { x: radius, y: length, z: radius }, center: { x: 0, y: length / 2, z: 0 }, axis: "y", mass, swing: { y: 50, z: 50 }, twist: { min: -25, max: 25 }, stiffness: 300, damping: 30, maxForce: 800, strength: 1, pin: 0, ...extra });
const RAGDOLL_BONES = [
  { ...cap("torso_joint_1", 0.16, 0.1, 10), shape: "box", size: { x: 0.24, y: 0.16, z: 0.16 }, center: { x: 0, y: 0, z: 0.06 }, pin: 1 },
  cap("torso_joint_2", 0.2, 0.09, 8, { swing: { y: 30, z: 30 } }),
  cap("torso_joint_3", 0.14, 0.1, 6, { swing: { y: 25, z: 25 } }),
  { ...cap("neck_joint_1", 0.1, 0.09, 3, { swing: { y: 40, z: 40 } }), shape: "sphere", size: { x: 0.095, y: 0, z: 0 }, center: { x: 0, y: 0.12, z: 0 } },
  cap("arm_joint_L_1", 0.22, 0.04, 2, { swing: { y: 80, z: 80 } }),
  cap("arm_joint_L_2", 0.17, 0.035, 1.5, { swing: { y: 70, z: 10 } }),
  cap("arm_joint_R_1", 0.22, 0.04, 2, { swing: { y: 80, z: 80 } }),
  cap("arm_joint_R_2", 0.17, 0.035, 1.5, { swing: { y: 70, z: 10 } }),
  cap("leg_joint_L_1", 0.25, 0.055, 5, { swing: { y: 60, z: 40 } }),
  cap("leg_joint_L_2", 0.25, 0.045, 3.5, { swing: { y: 70, z: 8 } }),
  cap("leg_joint_R_1", 0.25, 0.055, 5, { swing: { y: 60, z: 40 } }),
  cap("leg_joint_R_2", 0.25, 0.045, 3.5, { swing: { y: 70, z: 8 } }),
];
const villagerPrefab = prefab("yard/villager_ragdoll", [
  n("villager", "Villager (ragdoll)", null, [
    T(),
    C("engine.Skeleton", { skeleton: "asset:models/RiggedFigure.glb#Skeleton" }),
    C("engine.Animator", { graph: "asset:graphs/villager.animgraph.json", updateMode: "fixed" }),
    C("engine.Ragdoll", { mode: "off", bones: RAGDOLL_BONES, pelvis: "torso_joint_1", front: "-y", autoGetUp: true }),
  ]),
  n("body", "Body", "villager", [T(), C("engine.SkinnedMeshRenderer", { mesh: "asset:models/RiggedFigure.glb" })]),
  n("sensor", "Knock Sensor", "villager", [
    T([0, 0.65, 0]),
    C("engine.RigidBody", { bodyType: "kinematic" }),
    C("engine.BoxCollider", { size: [0.9, 1.3, 0.9], isTrigger: true }),
    C("techdemo.KnockSensor", { villager: ref("villager") }),
  ]),
], "station 5: the ragdoll villager (RiggedFigure, Ragdoll, knock sensor)");

// =====================================================================================================================
// The layout
// =====================================================================================================================

const ground = (x, z) => heightAt(x, z);
/** The highest and lowest ground under a square of half-size `r` turned by `yaw` at (x, z). */
function groundRange(x, z, r) {
  let hi = -Infinity, lo = Infinity;
  for (const u of [-1, -0.5, 0, 0.5, 1]) for (const v of [-1, -0.5, 0, 0.5, 1]) {
    const h = ground(x + u * r, z + v * r);
    hi = Math.max(hi, h), lo = Math.min(lo, h);
  }
  return { hi, lo };
}

// --- The pier (station 3): instanced sections of modular_wooden_pier --------------------------------------------------
//
// The model's sections sit 2.9 m apart along its Z; each prefab shifts its section to the origin with the deck's top at
// y 0. The pier runs west from the beach along z = PIER_Z; outer sections stretch their piles down to the seabed.
const SECTIONS = [
  { name: "modular_wooden_pier_section_01", center: [0.05, -1.33] },
  { name: "modular_wooden_pier_section_02", center: [0.0, -4.21] },
  { name: "modular_wooden_pier_section_03", center: [0.0, -7.1] },
];
const DECK_TOP = 2.67; // the planks' top in model space
const sectionPrefabs = SECTIONS.map((s, i) =>
  prefab(`pier/pier_section_${i + 1}`, [
    n("section", `Pier Section ${i + 1}`, null, [T()]),
    n("mesh", "Section", "section", [T([-s.center[0], -DECK_TOP, -s.center[1]]), mesh(`asset:models/modular_wooden_pier.glb#${s.name}`, null, { occlusion: "occludee" }), lodGroup()]),
  ], "pier section (modular_wooden_pier), repeated through automatic instancing"),
);
const PIER_Z = 12, PIER_X0 = 18, PIER_DECK = 1.75, SPACING = 2.9, PIER_N = 30;
group("v-pier", "Pier (station 3)", null);
const pierX = (i) => PIER_X0 - i * SPACING;
for (let i = 0; i < PIER_N; i++) {
  const x = pierX(i);
  const depth = Math.max(0, -ground(x, PIER_Z));
  const sy = Math.max(1, (PIER_DECK + depth + 0.4) / 3.6);
  inst(`v-pier-${i}`, `Pier Section ${i + 1}`, sectionPrefabs[(i * 7) % 3], "v-pier", [x, PIER_DECK, PIER_Z], yawQ(-90), [1, sy, 1]);
}
const PIER_END = pierX(PIER_N - 1) - SPACING / 2;
// Lanterns along both edges, every third section.
for (let i = 1, k = 0; i < PIER_N; i += 3, k++) {
  const side = k % 2 ? 1 : -1;
  inst(`v-pier-lantern-${k}`, `Pier Lantern ${k + 1}`, pierLanternPrefab, "v-pier", [pierX(i), PIER_DECK, PIER_Z + side * 1.15], yawQ(side > 0 ? 0 : 180));
}
// Rope rails along both sides, sagging between the lantern posts' line.
for (const side of [-1, 1]) {
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const x = PIER_X0 - 1 + ((PIER_END + 1 - (PIER_X0 - 1)) * i) / 40;
    const t = (i % 4) / 4;
    pts.push([r3(x), r3(PIER_DECK + 0.95 - 0.12 * Math.sin(Math.PI * t)), r3(PIER_Z + side * 1.18)]);
  }
  add(n(`v-pier-rail-${side > 0 ? "n" : "s"}`, `Rope Rail (${side > 0 ? "north" : "south"})`, "v-pier", [T(), C("engine.LineRenderer", { positions: pts, useWorldSpace: true, width: 0.045, material: ROPE_LINE, texture: "asset:textures/generated/rope.png", textureMode: "tile", textureScale: [120, 1], cornerVertices: 1 })]));
}
// Tar stains and wet planks on the deck (decals projecting down).
for (let k = 0; k < 9; k++) {
  const x = PIER_X0 - 6 - k * 8.7 + Math.sin(k * 2.1) * 2;
  const z = PIER_Z + Math.sin(k * 1.3) * 0.5;
  const wet = k % 3 === 0;
  add(n(`v-pier-decal-${k}`, wet ? `Wet Planks ${k + 1}` : `Tar Stain ${k + 1}`, "v-pier", [
    T([x, PIER_DECK + 0.4, z], qAxis([1, 0, 0], 90)),
    C("engine.DecalProjector", { texture: `asset:textures/generated/${wet ? "wet_patch" : "tar_stain"}.png`, size: wet ? [2.2, 1.6, 0.8] : [1.1, 0.9, 0.8], blend: wet ? "multiply" : "alpha", color: wet ? [0.55, 0.5, 0.45, 1] : [1, 1, 1, 1], opacity: wet ? 0.8 : 0.9, drawDistance: 80, fadeRange: 20 }),
  ]));
}
// Gulls over the pier (trails).
group("v-gulls", "Gulls", null);
for (let k = 0; k < 4; k++) inst(`v-gull-${k}`, `Gull ${k + 1}`, gullPrefab, "v-gulls", [0, 20, 0], ID, undefined, [
  { component: "techdemo.Glide", field: "centerX", value: -25 - k * 9 },
  { component: "techdemo.Glide", field: "centerY", value: 14 + k * 3 },
  { component: "techdemo.Glide", field: "centerZ", value: 8 + (k % 2) * 10 },
  { component: "techdemo.Glide", field: "radius", value: 16 + k * 5 },
  { component: "techdemo.Glide", field: "degreesPerSecond", value: k % 2 ? -14 : 11 },
  { component: "techdemo.Glide", field: "phase", value: k * 83 },
]);

// --- The village and the market square (stations 3, 6, 11) -----------------------------------------------------------
//
// The square is a paved terrace (its top at the ground's highest point, a stone retaining wall where the slope falls
// away to the west); the houses ring it, a few more stand down toward the beach road.
const SQ = { x0: 50, x1: 80, z0: 0, z1: 28 };
const sqTop = groundRange((SQ.x0 + SQ.x1) / 2, (SQ.z0 + SQ.z1) / 2, 15).hi + 0.05;
group("v-village", "Village", null);
group("v-market", "Market Square (station 6)", null);
material("paving_square", { pbr: "PavingStones151", tiling: tiling((SQ.x1 - SQ.x0) / 2.2, (SQ.z1 - SQ.z0) / 2.2) });
material("retaining_wall", { pbr: "Bricks105", color: "#a49b8c", tiling: tiling((SQ.z1 - SQ.z0) / 1.4, 6 / 1.4) });
{
  const cx = (SQ.x0 + SQ.x1) / 2, cz = (SQ.z0 + SQ.z1) / 2, wx = SQ.x1 - SQ.x0, wz = SQ.z1 - SQ.z0;
  add(n("v-square", "Square Paving", "v-market", [T([cx, sqTop - 3, cz], ID, [wx, 6, wz]), cube("paving_square", { contributeGI: true, lightmapScale: 0.25 }), C("engine.BoxCollider", { size: [1, 1, 1] })]));
  // The paving's sides read as a retaining wall: a brick skin a hand's breadth outside the west face.
  add(n("v-square-wall", "Retaining Wall", "v-market", [T([SQ.x0 - 0.06, sqTop - 3.05, cz], ID, [0.1, 6, wz]), cube("retaining_wall", { contributeGI: true, lightmapScale: 0.35 })]));
  // Steps down from the west side toward the pier road.
  const drop = sqTop - ground(SQ.x0 - 4, cz);
  const steps = Math.max(2, Math.ceil(drop / 0.3));
  for (let s = 0; s < steps; s++) {
    const y = sqTop - (s + 1) * (drop / steps);
    add(n(`v-step-${s}`, `Step ${s + 1}`, "v-market", [T([SQ.x0 - 0.2 - s * 0.35, y - 1.5, cz], ID, [0.4 + s * 0.0, 3 + drop / steps, 5]), cube("plinth_stone", { contributeGI: true, lightmapScale: 0.5 }), C("engine.BoxCollider", { size: [1, 1, 1] })]));
  }
}
const HOUSE_SPOTS = [
  // North side of the square, facing south.
  ["a", 54, 36, 180], ["b", 63.5, 36.5, 180], ["d", 72, 36, 180],
  // East side, facing west.
  ["c", 89, 20, -90], ["a", 88, 10, -90], ["b", 89, 1, -90],
  // South side, facing north.
  ["d", 56, -8, 0], ["c", 66, -9, 0], ["a", 76, -8, 0],
  // Down toward the beach road.
  ["b", 32, 34, -100], ["a", 30, -48, -80], ["d", 40, -56, -60], ["c", 104, 32, -120],
];
const CURIO = { x: 44, z: 36, yaw: 150 };
HOUSE_SPOTS.forEach(([key, x, z, yaw], i) => {
  const w = HOUSES[key].w;
  const { hi } = groundRange(x, z, w * 0.75);
  const nearSquare = x >= SQ.x0 - 2 && x <= SQ.x1 + 12 && z >= SQ.z0 - 12 && z <= SQ.z1 + 12;
  const y = nearSquare ? Math.max(hi, sqTop) : hi;
  inst(`v-house-${i}`, `House ${i + 1}`, housePrefab[key], "v-village", [x, y - 0.05, z], yawQ(yaw));
});
{
  const { hi } = groundRange(CURIO.x, CURIO.z, 5);
  inst("v-curio", "Curio Shop (station 11)", curioPrefab, "v-village", [CURIO.x, Math.max(hi, sqTop) - 0.05, CURIO.z], yawQ(CURIO.yaw));
}
// Stalls, crates, baskets and produce on the square (repeated props draw instanced).
const STALLS = [["red", 58, 20, 180], ["blue", 66, 21, 180], ["ochre", 74, 20, 200], ["blue", 60, 7, 10], ["red", 70, 6, 0]];
STALLS.forEach(([key, x, z, yaw], i) => {
  inst(`v-stall-${i}`, `Stall ${i + 1}`, stalls[key], "v-market", [x, sqTop, z], yawQ(yaw));
  const q = yawQ(yaw);
  const at = (dx, dy, dz) => {
    const o = qRot(q, [dx, dy, dz]);
    return [x + o[0], sqTop + o[1], z + o[2]];
  };
  for (let b = 0; b < 3; b++) {
    inst(`v-stall-${i}-basket-${b}`, "Basket", props.wicker_basket_01, "v-market", at(-0.9 + b * 0.9, 0.95, 0.5), yawQ(yaw + b * 37), 1.6);
    const fruit = (i + b) % 2 ? props.food_apple_01 : props.lemon;
    for (let f = 0; f < 4; f++) inst(`v-stall-${i}-fruit-${b}-${f}`, "Fruit", fruit, "v-market", at(-0.9 + b * 0.9 + (f % 2 ? 0.08 : -0.08), 1.1, 0.5 + (f < 2 ? 0.06 : -0.06)), yawQ(f * 71 + b * 13));
  }
  inst(`v-stall-${i}-crate`, "Crate", props.wooden_crate_01, "v-market", at(1.9, 0, 0.2), yawQ(yaw + 15), 1.4);
  inst(`v-stall-${i}-barrel`, "Barrel", props.Barrel_01, "v-market", at(-2.0, 0, -0.3), yawQ(i * 47));
});
for (let k = 0; k < 10; k++) {
  const x = SQ.x0 + 2 + ((k * 7.3) % 26), z = SQ.z0 + 1 + ((k * 5.9) % 26);
  if (Math.abs(z - 13.5) < 4) continue;
  inst(`v-sq-barrel-${k}`, "Barrel", props.Barrel_01, "v-market", [x, sqTop, z], yawQ(k * 33));
}
inst("v-sq-barrels", "Barrel Stack", props.wooden_barrels_01, "v-market", [SQ.x1 - 3, sqTop, SQ.z0 + 2.5], yawQ(30));
// Street lamps round the square and down the road to the pier.
const LAMPS = [[SQ.x0 + 1, SQ.z0 + 1], [SQ.x0 + 1, SQ.z1 - 1], [SQ.x1 - 1, SQ.z0 + 1], [SQ.x1 - 1, SQ.z1 - 1], [65, SQ.z0 + 1], [65, SQ.z1 - 1], [SQ.x0 + 1, 13.5 - 4.5], [SQ.x1 - 1, 13.5]];
LAMPS.forEach(([x, z], i) => inst(`v-lamp-sq-${i}`, `Street Lamp ${i + 1}`, streetLampPrefab, "v-market", [x, sqTop, z], yawQ(i * 45)));
for (let k = 0; k < 5; k++) {
  const x = 42 - k * 7, z = 16.5;
  inst(`v-lamp-road-${k}`, `Road Lamp ${k + 1}`, streetLampPrefab, "v-village", [x, ground(x, z), z], yawQ(90));
}
// Bunting across the square and between the houses (LineRenderer with a flag texture), sagging as a catenary-ish curve.
function sag(a, b, drop, steps = 16) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push([r3(a[0] + (b[0] - a[0]) * t), r3(a[1] + (b[1] - a[1]) * t - drop * 4 * t * (1 - t)), r3(a[2] + (b[2] - a[2]) * t)]);
  }
  return pts;
}
const BUNTING = [
  [[SQ.x0 + 1, sqTop + 4.6, SQ.z0 + 1], [SQ.x1 - 1, sqTop + 4.6, SQ.z1 - 1], 1.4],
  [[SQ.x0 + 1, sqTop + 4.6, SQ.z1 - 1], [SQ.x1 - 1, sqTop + 4.6, SQ.z0 + 1], 1.4],
  [[SQ.x0 + 1, sqTop + 4.4, 13.5 - 4.5], [SQ.x1 - 1, sqTop + 4.4, 13.5], 1.0],
  [[54, sqTop + 5.2, 32.5], [72, sqTop + 5.2, 32.5], 0.9],
];
BUNTING.forEach(([a, b, d], i) =>
  add(n(`v-bunting-${i}`, `Bunting ${i + 1}`, "v-market", [T(), C("engine.LineRenderer", { positions: sag(a, b, d, 20), useWorldSpace: true, width: 0.32, material: "asset:materials/bunting_line.material.json", texture: "asset:textures/generated/bunting.png", textureMode: "tile", textureScale: [1 / 1.6, 1], alignment: "view" })])),
);
// Puddles on the paving (multiply decals) and posters on the houses facing the square.
for (let k = 0; k < 7; k++) {
  const x = SQ.x0 + 3 + ((k * 11.7) % 24), z = SQ.z0 + 2 + ((k * 8.3) % 24);
  add(n(`v-puddle-${k}`, `Puddle ${k + 1}`, "v-market", [
    T([x, sqTop + 0.4, z], qMul(yawQ(k * 47), qAxis([1, 0, 0], 90))),
    C("engine.DecalProjector", { texture: "asset:textures/generated/wet_patch.png", size: [1.6 + (k % 3) * 0.7, 1.2 + (k % 2) * 0.6, 0.8], blend: "multiply", color: [0.5, 0.48, 0.45, 1], opacity: 0.85, drawDistance: 90, fadeRange: 20 }),
  ]));
}
// Posters: on the walls of the houses facing the square (house i at its front wall, beside the door).
[[0, "regatta"], [4, "fish"], [7, "cat"], [1, "regatta"], [10, "fish"]].forEach(([i, poster], k) => {
  const [key, x, z, yaw] = HOUSE_SPOTS[i];
  const w = HOUSES[key].w;
  const q = yawQ(yaw);
  const o = qRot(q, [w * 0.22, 0, w / 2 + 0.25]);
  const { hi } = groundRange(x, z, w * 0.75);
  const nearSquare = x >= SQ.x0 - 2 && x <= SQ.x1 + 12 && z >= SQ.z0 - 12 && z <= SQ.z1 + 12;
  const y = (nearSquare ? Math.max(hi, sqTop) : hi) - 0.05 + PLINTH + 1.55;
  add(n(`v-poster-${k}`, `Poster (${poster})`, "v-village", [
    T([x + o[0], y, z + o[2]], qMul(q, yawQ(180 + (k % 2 ? 3 : -4)))),
    // Pivot z 0.25: the wall, 0.25 m behind the node, runs through the box's middle rather than along its face.
    C("engine.DecalProjector", { texture: `asset:textures/generated/poster_${poster}.png`, size: [0.62, 0.88, 0.5], pivot: [0, 0, 0.25], opacity: 0.95, drawDistance: 60, fadeRange: 15 }),
  ]));
});

// --- Harbour (station 2): boats, buoys, flotsam -------------------------------------------------------------------------

group("v-harbour", "Harbour (station 2)", null);
const SHIP = { x: -56, z: PIER_Z - 1.25 - 0.5 - 2.6 };
inst("v-dutch-ship", "Dutch Ship (moored)", dutchPrefab, "v-harbour", [SHIP.x, 0, SHIP.z], yawQ(-90));
inst("v-pinnace", "Pinnace (sailing)", pinnacePrefab, "v-harbour", [-200, 0, 0], ID, undefined, [
  { component: "techdemo.PathSailer", field: "centerX", value: -205 },
  { component: "techdemo.PathSailer", field: "centerZ", value: 0 },
  { component: "techdemo.PathSailer", field: "radiusX", value: 65 },
  { component: "techdemo.PathSailer", field: "radiusZ", value: 115 },
  { component: "techdemo.PathSailer", field: "speed", value: 5.5 },
  { component: "techdemo.PathSailer", field: "startAt", value: 0.08 },
]);
// Mooring lines from the ship's bow and stern to pier piles (world-space lines; the ship's bob is small).
for (const [k, dx] of [[0, -10], [1, 9]]) {
  const shipEnd = [SHIP.x + dx, 3.2, SHIP.z + 0.6];
  const pile = [SHIP.x + dx * 1.25, PIER_DECK + 0.25, PIER_Z - 1.2];
  add(n(`v-mooring-${k}`, k ? "Mooring Line (stern)" : "Mooring Line (bow)", "v-harbour", [T(), C("engine.LineRenderer", { positions: sag(shipEnd, pile, 0.6, 12), useWorldSpace: true, width: 0.06, material: ROPE_LINE, texture: "asset:textures/generated/rope.png", textureMode: "tile", textureScale: [24, 1] })]));
}
const BUOYS = [
  ["lateral_sea_marker", -112, 28], ["lateral_sea_marker", -112, -26], ["lateral_sea_marker", -170, 64],
  ["ocean_buoy", -92, 2], ["ocean_buoy", -236, -64], ["ocean_buoy", -150, -90],
];
BUOYS.forEach(([name, x, z], i) => {
  const floor = ground(x, z);
  inst(`v-buoy-${i}`, `${name === "ocean_buoy" ? "Ocean Buoy" : "Sea Marker"} ${i + 1}`, buoyPrefabs[name], "v-harbour", [x, 0, z], yawQ(i * 61), undefined, [
    { component: "engine.RopeJoint", field: "connectedAnchor", value: [r3(x), r3(floor), r3(z)] },
    { component: "engine.RopeJoint", field: "maxDistance", value: r3(-floor + 1.5) },
  ]);
});
[[-40, 22], [-66, 18], [-84, 2]].forEach(([x, z], i) => inst(`v-flotsam-${i}`, `Floating Crate ${i + 1}`, floatingCratePrefab, "v-harbour", [x, 0.2, z], yawQ(i * 77)));
inst("v-lifebuoy", "Lifebuoy (floating)", lifebuoyPrefab, "v-harbour", [-30, 0, 6], ID);
// Fenders hung from the pier's south edge where the ship lies.
[-48, -54, -60, -66].forEach((x, i) => inst(`v-fender-pier-${i}`, `Pier Fender ${i + 1}`, fenderPrefab, "v-harbour", [x, PIER_DECK - 1.0, PIER_Z - 1.35], ID));

// --- The cargo yard (station 5) ------------------------------------------------------------------------------------------
//
// A paved quay on the beach south of the pier: its top at YARD.top, its west face a quay wall over the sand.
const YARD = { x0: 4, x1: 32, z0: -38, z1: -10 };
YARD.top = groundRange((YARD.x0 + YARD.x1) / 2, (YARD.z0 + YARD.z1) / 2, 14).hi + 0.1;
material("paving_yard", { pbr: "PavingStones151", color: "#cfc6b8", tiling: tiling((YARD.x1 - YARD.x0) / 2.2, (YARD.z1 - YARD.z0) / 2.2) });
material("quay_wall", { pbr: "Bricks105", color: "#9a948a", tiling: tiling((YARD.z1 - YARD.z0) / 1.4, 5 / 1.4) });
group("v-yard", "Cargo Yard (station 5)", null);
{
  add(n("v-yard-root", "Yard Interaction", "v-yard", [
    T([(YARD.x0 + YARD.x1) / 2, YARD.top, (YARD.z0 + YARD.z1) / 2]),
    C("engine.InputContext", { context: "input/yard.input.json", priority: 20 }),
    C("techdemo.CargoYard", { crane: ref("v-crane-inst") }),
  ]));
  const cx = (YARD.x0 + YARD.x1) / 2, cz = (YARD.z0 + YARD.z1) / 2, wx = YARD.x1 - YARD.x0, wz = YARD.z1 - YARD.z0;
  add(n("v-yard-floor", "Yard Paving", "v-yard", [T([cx, YARD.top - 2.5, cz], ID, [wx, 5, wz]), cube("paving_yard"), C("engine.BoxCollider", { size: [1, 1, 1] })]));
  add(n("v-yard-wall", "Quay Wall", "v-yard", [T([YARD.x0 - 0.06, YARD.top - 2.55, cz], ID, [0.1, 5, wz]), cube("quay_wall")]));
}
const ya = (x, z) => [x, YARD.top, z];
// The crane on the quay's west edge, its jib over the beach.
add({ id: "v-crane-inst", name: "Cargo Crane", prefab: cranePrefab, parent: "v-yard", overrides: [
  { name: "Cargo Crane" },
  { component: "engine.Transform", field: "position", value: ya(YARD.x0 + 1.2, -24).map(r3) },
  { component: "engine.Transform", field: "rotation", value: Q(yawQ(150)) },
] });
// Stacks of crates (pyramids) and barrels.
let stack = 0;
for (const [sx, sz, yaw, levels] of [[12, -16, 10, 3], [20, -30, -20, 3], [26, -18, 35, 2]]) {
  const q = yawQ(yaw);
  for (let l = 0; l < levels; l++)
    for (let c = 0; c < levels - l; c++) {
      const o = qRot(q, [(c - (levels - l - 1) / 2) * (crateSize[0] + 0.04), l * (crateSize[1] + 0.005), 0]);
      for (const row of [0, 1]) {
        const o2 = qRot(q, [0, 0, row * (crateSize[2] + 0.04)]);
        inst(`v-crate-${stack}`, `Crate ${stack + 1}`, cratePrefab, "v-yard", [sx + o[0] + o2[0], YARD.top + 0.002 + o[1], sz + o[2] + o2[2]], q);
        stack++;
      }
    }
}
let barrel = 0;
for (const [bx, bz] of [[9, -33], [9.7, -33.2], [9.35, -32.4], [16, -12.5], [16.65, -12.7], [28, -34]]) inst(`v-barrel-${barrel}`, `Barrel ${barrel + 1}`, barrelPrefab, "v-yard", ya(bx, bz), yawQ(barrel++ * 53));
inst("v-yard-gate", "Yard Gate", gatePrefab, "v-yard", ya(YARD.x1 - 0.4, -24), yawQ(90));
inst("v-yard-shed", "Yard Shed", shedPrefab, "v-yard", ya(22, YARD.z0 + 2.2), ID);
inst("v-yard-net", "Net Bag Stand", netPrefab, "v-yard", ya(14, -36), yawQ(-30));
inst("v-villager", "Villager (ragdoll)", villagerPrefab, "v-yard", ya(18, -23), yawQ(-90));
// Fenders on the quay wall's sea face.
[-16, -22, -28, -34].forEach((z, i) => inst(`v-fender-${i}`, `Quay Fender ${i + 1}`, fenderPrefab, "v-yard", [YARD.x0 - 0.3, YARD.top - 0.9, z], ID));
// Lamps in the yard.
[[YARD.x0 + 2, -12], [YARD.x1 - 2, -36], [YARD.x0 + 2, -36]].forEach(([x, z], i) => inst(`v-lamp-yard-${i}`, `Yard Lamp ${i + 1}`, streetLampPrefab, "v-yard", ya(x, z), yawQ(i * 90)));

// --- Viewpoints for the stations (camera poses; the fly-through arrives in M7) ------------------------------------------

const viewQ = (yaw, pitch) => qMul(yawQ(yaw), qAxis([1, 0, 0], -pitch));
for (const [id, name, pos, yaw, pitch] of [
  ["v-station-2", "Station 2: Boats on the Water", [-20, 9, -18], -70, -6],
  ["v-station-3", "Station 3: Pier", [26, 6, 4], -78, -8],
  ["v-station-5", "Station 5: Cargo Yard", [36, YARD.top + 6, -8], -125, -16],
  ["v-station-6", "Station 6: Market Square", [46, sqTop + 4, 3], 55, -10],
  ["v-station-11", "Station 11: Curio Shop", [CURIO.x - 4.5, sqTop + 1.8, CURIO.z - 7.5], 25, -6],
]) add(n(id, name, "viewpoints", [T(pos, viewQ(yaw, pitch))]));

// =====================================================================================================================
// Input, animation graph, textures, scene merge, licences
// =====================================================================================================================

write("input/techdemo.actions.json", {
  id: "techdemo.Actions",
  actions: [
    { name: "throwCrate", type: "button" },
    { name: "swingCrane", type: "button" },
  ],
}, "the tech demo's action set (ADR 0433)");
write("input/yard.input.json", {
  name: "yard",
  mappings: [
    { action: "throwCrate", control: "<Keyboard>/f" },
    { action: "throwCrate", control: "<Gamepad>/buttonWest" },
    { action: "swingCrane", control: "<Keyboard>/g" },
    { action: "swingCrane", control: "<Gamepad>/buttonNorth" },
  ],
}, "the cargo yard's input context (ADR 0336): F throws a crate, G swings the crane");

const gnode = (id, family, kind, extra = {}) => ({ id, family, kind, ...extra });
write("graphs/villager.animgraph.json", {
  format: "myco.animgraph-source@1",
  name: "Villager (ragdoll)",
  skeleton: "asset:models/RiggedFigure.glb#Skeleton",
  output: "blend",
  parameters: [{ name: "ragdollBlend", type: "float", default: 0 }],
  nodes: [
    gnode("idle", "sources", "referencePose"),
    gnode("front", "sources", "referencePose"),
    gnode("fallback", "sources", "referencePose"),
    gnode("snapshot", "sources", "poseSnapshot", { params: { mode: "onEnter" } }),
    gnode("physical", "physics", "physicalPose", { inputs: ["fallback"] }),
    gnode("machine", "logic", "stateMachine", {
      name: "Base",
      machine: {
        entry: "Idle",
        states: [
          { name: "Idle", root: "idle", transitions: [{ to: "GetUpFromBack", if: { request: "Back" }, how: "cut" }, { to: "GetUpFromFront", if: { request: "Front" }, how: "cut" }] },
          { name: "GetUpFromBack", root: "snapshot", transitions: [{ to: "Idle", if: { operand: "stateTime", op: ">=", value: 0.2 }, how: "crossfade", duration: 1.4, shape: "smoothstep" }] },
          { name: "GetUpFromFront", root: "front", transitions: [{ to: "Idle", if: { operand: "stateTime", op: ">=", value: 0.2 }, how: "crossfade", duration: 1.0, shape: "smoothstep" }] },
        ],
        anyState: [],
      },
    }),
    gnode("blend", "physics", "physicsBlend", { inputs: ["machine", "physical"], params: { weight: "ragdollBlend" } }),
  ],
}, "the ragdoll villager's graph: reference pose, physical pose blend, get-up states");

for (const p of POSTERS) await svgToPng(`textures/generated/poster_${p.id}.png`, posterSvg(p), "poster decal (SVG drawn by tools/village.mjs)", { width: 256, height: 362 });
await svgToPng("textures/generated/bunting.png", buntingSvg(), "bunting flags for the LineRenderers (SVG)", { width: 320, height: 64 });
await svgToPng("textures/generated/rope.png", ropeSvg(), "rope texture for LineRenderers (SVG)");
// Tiled along the lines (textureMode "tile"): they repeat, as Unity's line renderers need their textures' wrap mode Repeat.
for (const t of ["bunting", "rope"]) write(`textures/generated/${t}.png.meta.json`, { format: "myco.import@1", wrap: "repeat" }, "import settings: repeats along a tiled line");
// The eaves' dirt decal repeats across a wide wall (uvScale above 1).
write("textures/decals/Leaking012A.webp.meta.json", { format: "myco.import@1", wrap: "repeat" }, "import settings: repeats across a wide wall (DecalProjector uvScale)");
await svgToPng("textures/generated/sign_curiosities.png", signSvg(), "the curio shop's sign (SVG)", { width: 512, height: 128 });
await blob("textures/generated/wet_patch.png", 256, 7, [255, 255, 255], { edge: 0.45, noise: 0.55, scale: 5 }, "wet patch decal: noise blob");
await blob("textures/generated/tar_stain.png", 256, 13, [24, 20, 16], { edge: 0.18, noise: 0.7, scale: 7 }, "tar stain decal: noise blob");
await MeshoptDecoder.ready;
await footprint("textures/generated/dutch_ship_footprint.png", "dutch_ship_medium", ["dutch_ship_medium_hull"], { waterline: -0.4, draft: 1.6, size: DUTCH.wake.footprintSize, offset: DUTCH.wake.footprintOffset, toNode: (x, z) => [-z, x], res: [48, 192] }, "hull footprint baked from the model (ADR 0665)");
await footprint("textures/generated/ship_pinnace_footprint.png", "ship_pinnace", ["ship_pinnace_hull"], { waterline: -0.35, draft: 1.2, size: [6, 22], toNode: (x, z) => [x, z], scale: PIN, res: [48, 176] }, "hull footprint baked from the model (ADR 0665)");

for (const [name, m] of materials) write(`materials/${name}.material.json`, m, m.texture?.includes("textures/materials/") ? "material: ambientCG maps (see below)" : "material");

// Scene merge: drop this tool's nodes, add them again; give the camera a CameraShake listener.
const scenePath = join(SAMPLE, "scenes/main.scene.json");
const scene = JSON.parse(readFileSync(scenePath, "utf8"));
scene.nodes = scene.nodes.filter((x) => !x.id.startsWith("v-"));
const camera = scene.nodes.find((x) => x.id === "camera");
camera.components = camera.components.filter((c) => c.type !== "engine.CameraShake");
camera.components.push(C("engine.CameraShake", { noise: "none", impulseGain: 1, rotationScale: [1, 1, 0.5] }));
scene.nodes.push(...sceneNodes);
writeFileSync(scenePath, JSON.stringify(scene, null, 2) + "\n");

// LICENSES.md: this tool's block.
{
  const path = join(SAMPLE, "LICENSES.md");
  const begin = "<!-- village:begin -->", end = "<!-- village:end -->";
  const rows = written.filter(([f]) => !f.endsWith(".tmp")).sort(([a], [b]) => a.localeCompare(b)).map(([f, note]) => `| \`${f}\` | \`tools/village.mjs\` | ${note} |`);
  const block = [begin, "### Village and harbour (M2, M3; written by `tools/village.mjs`)", "", "| File | Made by | Notes |", "|---|---|---|", ...rows, end].join("\n");
  const text = readFileSync(path, "utf8");
  const at = text.indexOf(begin), to = text.indexOf(end);
  const anchor = "## Third-party art";
  writeFileSync(path, at >= 0 && to > at ? text.slice(0, at) + block + text.slice(to + end.length) : text.replace(anchor, `${block}\n\n${anchor}`));
}
console.log(`${written.length} files, ${sceneNodes.length} scene nodes, ${materials.size} materials; square top ${sqTop.toFixed(2)} m, yard top ${YARD.top.toFixed(2)} m`);
