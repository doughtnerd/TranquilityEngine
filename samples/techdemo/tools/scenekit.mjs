// Scene-data helpers shared by the M4 and M5 tools (`life.mjs`, `tavern.mjs`): quaternions, scene and prefab entries,
// material assets, generated textures and sounds, the scene merge by id prefix and a tool's own block of LICENSES.md.
// `village.mjs` keeps its own copies (it was written first); these follow its shapes so the files read the same.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { SAMPLE } from "./lib.mjs";
import { staticGI } from "./staticGI.mjs";

export const FORMAT = "myco.scene@6";
export const D = Math.PI / 180;
export const r3 = (v) => +v.toFixed(3);
export const r6 = (v) => +v.toFixed(6);

/**
 * Parallax occlusion per ambientCG set (M9, ADR 0691 §1): the `heightScale` of every material drawing the set, in UV
 * units of one tile. Small: a wall's plaster barely relief, the cobbles and roof tiles the most.
 */
export const PARALLAX_HEIGHTS = { PavingStones151: 0.05, RoofingTiles013A: 0.045, Bricks105: 0.04, Planks037A: 0.03, PaintedPlaster017: 0.025, Plaster001: 0.02 };

/** A material's maps for an ambientCG set from prepare-assets: colour, normal, packed ARM, and height where the set has one. */
export function pbrMaps(pbr) {
  const base = `asset:textures/materials/${pbr}`;
  if (!existsSync(join(SAMPLE, "textures", "materials", `${pbr}_color.jpg`))) throw new Error(`${pbr}: run prepare-assets.mjs first`);
  const maps = { texture: `${base}_color.jpg`, normalMap: `${base}_normal.jpg`, metalRoughMap: `${base}_arm.jpg`, occlusionMap: `${base}_arm.jpg`, roughness: 1, metalness: 1 };
  const height = PARALLAX_HEIGHTS[pbr];
  if (height !== undefined) {
    if (!existsSync(join(SAMPLE, "textures", "materials", `${pbr}_height.webp`))) throw new Error(`${pbr}: run prepare-assets.mjs first (no height map)`);
    Object.assign(maps, { heightMap: `${base}_height.webp`, heightScale: height });
  }
  return maps;
}

/** One tool's output: the files it writes (for its LICENSES.md block), its materials and its scene nodes. */
export class Tool {
  constructor(name, prefix) {
    this.name = name;
    this.prefix = prefix;
    this.written = [];
    this.materials = new Map();
    this.nodes = [];
  }

  write(rel, data, note) {
    const path = join(SAMPLE, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof data === "string" || data instanceof Uint8Array ? data : JSON.stringify(data, null, 2) + "\n");
    this.written.push([rel, note]);
    return rel;
  }

  /** A file written by something else this tool runs (a bake), listed in its licence block. */
  list(rel, note) {
    this.written.push([rel, note]);
  }

  prefab(rel, nodes, note) {
    return this.write(`prefabs/${rel}.prefab.json`, { format: FORMAT, nodes: staticGI(nodes, (m) => this.materials.get(m)) }, note);
  }

  /** A material asset; `pbr` names an ambientCG set from prepare-assets (colour, normal, packed ARM; height for parallax). */
  material(name, { pbr, ...settings }) {
    const m = { format: "myco.material@1", shader: "lit", ...settings };
    if (pbr) Object.assign(m, pbrMaps(pbr), settings);
    if (this.materials.has(name) && JSON.stringify(this.materials.get(name)) !== JSON.stringify(m)) throw new Error(`material ${name} defined twice differently`);
    this.materials.set(name, m);
    return name;
  }

  writeMaterials() {
    for (const [name, m] of this.materials) this.write(`materials/${name}.material.json`, m, m.texture?.includes("textures/materials/") ? "material: ambientCG maps (see Third-party art)" : "material");
  }

  add(node) {
    if (!node.id.startsWith(this.prefix)) throw new Error(`${this.name}: scene node ${node.id} doesn't start with "${this.prefix}"`);
    this.nodes.push(node);
    return node;
  }

  /** Replace this tool's nodes (ids starting with its prefix) in the main scene; `edit` may touch the rest first. */
  mergeScene(edit = () => {}) {
    const path = join(SAMPLE, "scenes/main.scene.json");
    const scene = JSON.parse(readFileSync(path, "utf8"));
    scene.nodes = scene.nodes.filter((x) => !x.id.startsWith(this.prefix));
    edit(scene);
    scene.nodes.push(...this.nodes);
    writeFileSync(path, JSON.stringify(scene, null, 2) + "\n");
  }

  /** Rewrite this tool's block of LICENSES.md (before the third-party section). */
  writeLicences(title) {
    const path = join(SAMPLE, "LICENSES.md");
    const begin = `<!-- ${this.name}:begin -->`, end = `<!-- ${this.name}:end -->`;
    const rows = [...new Map(this.written).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([f, note]) => `| \`${f}\` | \`tools/${this.name}.mjs\` | ${note} |`);
    const block = [begin, `### ${title} (written by \`tools/${this.name}.mjs\`)`, "", "| File | Made by | Notes |", "|---|---|---|", ...rows, end].join("\n");
    const text = readFileSync(path, "utf8");
    const at = text.indexOf(begin), to = text.indexOf(end);
    const anchor = "## Third-party art";
    writeFileSync(path, at >= 0 && to > at ? text.slice(0, at) + block + text.slice(to + end.length) : text.replace(anchor, `${block}\n\n${anchor}`));
  }
}

// --- Quaternions ([x, y, z, w]) --------------------------------------------------------------------------------------

export const qAxis = (axis, deg) => {
  const [x, y, z] = axis, l = Math.hypot(x, y, z), s = Math.sin((deg * D) / 2) / l;
  return [x * s, y * s, z * s, Math.cos((deg * D) / 2)];
};
export const qMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qConj = (q) => [-q[0], -q[1], -q[2], q[3]];
export const qRot = (q, v) => {
  const [x, y, z, w] = q;
  const u = [y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]];
  const uu = [y * u[2] - z * u[1], z * u[0] - x * u[2], x * u[1] - y * u[0]];
  return [v[0] + 2 * (w * u[0] + uu[0]), v[1] + 2 * (w * u[1] + uu[1]), v[2] + 2 * (w * u[2] + uu[2])];
};
export const qNorm = (q) => {
  const l = Math.hypot(...q);
  return q.map((c) => c / l);
};
export const yawQ = (deg) => qAxis([0, 1, 0], deg);
export const Q = (q) => q.map(r6);
export const ID = [0, 0, 0, 1];
/** A camera pose looking along yaw (degrees from +Z toward +X) and pitch (degrees up). */
export const viewQ = (yaw, pitch) => qMul(yawQ(yaw), qAxis([1, 0, 0], -pitch));

// --- Scene data ------------------------------------------------------------------------------------------------------

export const T = (position = [0, 0, 0], rotation = ID, scale) => ({ type: "engine.Transform", data: { position: position.map(r3), rotation: Q(rotation), ...(scale !== undefined ? { scale: (Array.isArray(scale) ? scale : [scale, scale, scale]).map(r3) } : {}) } });
export const C = (type, data = {}, extra = {}) => ({ type, data, ...extra });
export const mesh = (meshRef, material, more = {}) => C("engine.MeshRenderer", { mesh: meshRef, ...(material ? { material: `asset:materials/${material}.material.json` } : {}), ...more });
export const cube = (material, more) => mesh("builtin:cube", material, more);
export const cylinder = (material, more) => mesh("builtin:cylinder", material, more);
export const sphere = (material, more) => mesh("builtin:sphere", material, more);
export const ref = (id) => ({ $node: id });
export const n = (id, name, parent, components, extra = {}) => ({ id, name, ...(parent ? { parent } : {}), components, ...extra });

/** A prefab instance entry with name, position, rotation (and scale) overrides, plus more overrides. */
export function inst(id, name, prefabPath, parent, position, rotation = ID, scale, more = []) {
  const overrides = [
    { name },
    { component: "engine.Transform", field: "position", value: position.map(r3) },
    { component: "engine.Transform", field: "rotation", value: Q(rotation) },
  ];
  if (scale !== undefined) overrides.push({ component: "engine.Transform", field: "scale", value: (Array.isArray(scale) ? scale : [scale, scale, scale]).map(r3) });
  return { id, name, prefab: prefabPath, ...(parent ? { parent } : {}), overrides: [...overrides, ...more] };
}

/** A scene node's world position and yaw-only rotation, for top-level nodes and prefab instances under unmoved groups. */
export function placement(node) {
  let pos = [0, 0, 0], rot = ID;
  for (const c of node.components ?? []) if (c.type === "engine.Transform") (pos = c.data.position ?? pos), (rot = c.data.rotation ?? rot);
  for (const o of node.overrides ?? []) {
    if (o.target?.length || o.component !== "engine.Transform") continue;
    if (o.field === "position") pos = o.value;
    if (o.field === "rotation") rot = o.value;
  }
  return { pos, rot };
}

// --- Generated images (sharp; no source data, CC0) -------------------------------------------------------------------

export async function svgToPng(tool, rel, svg, note, { width, height } = {}) {
  let img = sharp(Buffer.from(svg));
  if (width) img = img.resize(width, height);
  return tool.write(rel, new Uint8Array(await img.png({ compressionLevel: 9 }).toBuffer()), note);
}

/** A soft round sprite: a radial falloff of `colour` (`[r, g, b]`), alpha `1 - d^power`. */
export async function softDot(tool, rel, size, [r, g, b], power, note) {
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.min(1, Math.hypot((x + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1));
      const o = (y * size + x) * 4;
      px[o] = r, px[o + 1] = g, px[o + 2] = b, px[o + 3] = Math.round(255 * Math.max(0, 1 - d) ** power);
    }
  return tool.write(rel, new Uint8Array(await sharp(px, { raw: { width: size, height: size, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer()), note);
}

// --- Generated sounds ------------------------------------------------------------------------------------------------

export const AUDIO_RATE = 22050;

/** A seeded generator (LCG), [0, 1). */
export function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000);
}

/** A mono 16-bit WAV of `samples` (floats; peak-normalised to `peak`). */
export function wav(samples, peak = 0.5, rate = AUDIO_RATE) {
  let max = 0;
  for (const v of samples) max = Math.max(max, Math.abs(v));
  const gain = max > 0 ? peak / max : 0;
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(samples[i] * gain * 32767))), 44 + i * 2);
  return new Uint8Array(buf);
}

/**
 * Speech-like syllables (as sound-lab's makeVoice.mjs): additive harmonics of a gliding pitch shaped by two moving
 * formants, `count` syllables from `start` seconds, added into `out`. Not words in any language: the subtitles say them.
 */
export function babble(out, rand, { start = 0.05, count = 6, pitch = 130, gain = 1, rate = AUDIO_RATE } = {}) {
  let t = start;
  for (let s = 0; s < count; s++) {
    const len = 0.11 + rand() * 0.1;
    const f0a = pitch * (0.85 + rand() * 0.35), f0b = f0a * (0.85 + rand() * 0.3);
    const f1 = 420 + rand() * 480, f2 = 1050 + rand() * 1300;
    const first = Math.floor(t * rate), n = Math.floor(len * rate);
    let phase = 0;
    for (let i = 0; i < n && first + i < out.length; i++) {
      const u = i / n, f0 = f0a + (f0b - f0a) * u;
      phase += (2 * Math.PI * f0) / rate;
      const env = Math.sin(Math.PI * u) ** 0.6;
      let v = 0;
      for (let h = 1; h * f0 < 3800; h++) {
        const f = h * f0;
        v += (1 / h + 2.2 * Math.exp(-(((f - f1) / 160) ** 2)) + 1.4 * Math.exp(-(((f - f2) / 260) ** 2))) * Math.sin(h * phase);
      }
      out[first + i] += gain * env * v;
    }
    t += len + 0.03 + rand() * 0.04 + (s % 3 === 2 ? 0.12 : 0);
  }
  return t;
}

/** Fade both ends of a loop over `seconds` into the other end (a seamless loop of length `out.length - fade`). */
export function loopCrossfade(samples, seconds, rate = AUDIO_RATE) {
  const f = Math.floor(seconds * rate);
  const out = samples.slice(0, samples.length - f);
  for (let i = 0; i < f; i++) {
    const a = i / f;
    out[i] = out[i] * a + samples[samples.length - f + i] * (1 - a);
  }
  return out;
}
