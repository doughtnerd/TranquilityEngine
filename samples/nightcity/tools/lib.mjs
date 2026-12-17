// Helpers shared by the night city's tools (run by hand, never by the build): paths, a seeded random source, a PNG
// writer, plain glTF meshes built from boxes and cylinders, and the scene-data shapes the engine reads.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

/** The sample folder (samples/nightcity/). */
export const SAMPLE = fileURLToPath(new URL("../", import.meta.url));
/** The repository root. */
export const REPO = fileURLToPath(new URL("../../../", import.meta.url));

export const SCENE_FORMAT = "myco.scene@6";
export const D = Math.PI / 180;
export const r3 = (v) => +v.toFixed(3);
export const r6 = (v) => +v.toFixed(6);

// --- Files ----------------------------------------------------------------------------------------------------------

/** Every file a tool wrote, with a note for LICENSES.md. */
export const written = new Map();

/** Where `write` puts files: the sample, or the world mode's folder (ADR 0786 §1.10, world.mjs). */
let outRoot = SAMPLE;
/** Write files under `dir` from now on (world.mjs, before it builds its districts). */
export function writeTo(dir) {
  outRoot = dir;
}

/**
 * The world mode's hand-over with generate.mjs (ADR 0786 §1.10): world.mjs sets `district` before it imports the
 * generator for a district, and the generator, seeing it, builds that district's city and leaves its nodes in `built`
 * instead of writing the sample's scenes. Null `district`: the sample as it always was.
 */
export const world = { district: null, built: null };

/** Write `data` (bytes, a string, or JSON) to `rel` under the sample; `note` is its LICENSES.md line. */
export function write(rel, data, note) {
  const path = join(outRoot, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof data === "string" || data instanceof Uint8Array ? data : JSON.stringify(data, null, 2) + "\n");
  written.set(rel, note);
  return rel;
}

// --- Random ---------------------------------------------------------------------------------------------------------

/** A seeded generator (mulberry32), [0, 1), with helpers. */
export function rng(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (a, b) => a + (b - a) * next();
  next.int = (a, b) => a + Math.floor(next() * (b - a + 1));
  next.pick = (list) => list[Math.floor(next() * list.length)];
  next.chance = (p) => next() < p;
  return next;
}

/** A seeded 2D value noise in [0, 1] and its fractal sum, tileable with period `period` cells. */
export function tileNoise(seed, period) {
  const hash = (x, y) => {
    x = ((x % period) + period) % period;
    y = ((y % period) + period) % period;
    let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const smooth = (t) => t * t * (3 - 2 * t);
  const noise = (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = smooth(x - ix), fy = smooth(y - iy);
    const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  return noise;
}

// --- PNG ------------------------------------------------------------------------------------------------------------

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** An 8-bit PNG: `channels` 1 (grey), 3 (RGB) or 4 (RGBA); `data` row-major bytes. Rows use the Up filter. */
export function encodePng(width, height, channels, data) {
  const rowBytes = width * channels;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (rowBytes + 1);
    raw[o] = 2; // Up
    for (let i = 0; i < rowBytes; i++) raw[o + 1 + i] = (data[y * rowBytes + i] - (y > 0 ? data[(y - 1) * rowBytes + i] : 0)) & 0xff;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = { 1: 0, 3: 2, 4: 6 }[channels];
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
}

// --- Meshes ---------------------------------------------------------------------------------------------------------

/**
 * A mesh under construction: boxes and cylinders added in place. UVs are world metres divided by `uvMetres` (one
 * number, or [across, up]; a material's texture then tiles at a fixed size whatever the part's size), unless a part asks for `uv: "unit"` (0–1
 * across each face, for signs and screens) or `uv: [u, v]` (one texel, for flat-coloured caps).
 */
export class MeshBuilder {
  constructor(uvMetres = 1) {
    [this.uvU, this.uvV] = Array.isArray(uvMetres) ? uvMetres : [uvMetres, uvMetres];
    this.p = [];
    this.n = [];
    this.uv = [];
    this.i = [];
  }

  /** One quad: corner `o`, edges `a` (u) and `b` (v), normal `nrm`. */
  quad(o, a, b, nrm, uv) {
    const base = this.p.length / 3;
    const la = Math.hypot(...a), lb = Math.hypot(...b);
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (const [s, t] of corners) {
      this.p.push(o[0] + a[0] * s + b[0] * t, o[1] + a[1] * s + b[1] * t, o[2] + a[2] * s + b[2] * t);
      this.n.push(...nrm);
      if (uv === "unit") this.uv.push(s, 1 - t);
      else if (Array.isArray(uv)) this.uv.push(uv[0], uv[1]);
      else this.uv.push((s * la) / this.uvU, 1 - (t * lb + (uv?.v0 ?? 0)) / this.uvV);
    }
    // Counter-clockwise seen from the normal's side (glTF's front face): a × b points along the normal.
    const cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const ccw = cross[0] * nrm[0] + cross[1] * nrm[1] + cross[2] * nrm[2] > 0;
    if (ccw) this.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else this.i.push(base, base + 2, base + 1, base, base + 3, base + 2);
    return this;
  }

  /**
   * A box centred at (cx, cy, cz) with sizes (sx, sy, sz). `faces` leaves out faces by name ("bottom" by default);
   * `uv` as for {@link quad}; `topUv` the top's (flat-coloured roofs). Wall UVs start at the box's bottom, `v0` metres up.
   */
  box(cx, cy, cz, sx, sy, sz, { skip = ["bottom"], uv, topUv } = {}) {
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
    const wallUv = uv === undefined ? { v0: y0 } : uv;
    if (!skip.includes("front")) this.quad([x0, y0, z1], [sx, 0, 0], [0, sy, 0], [0, 0, 1], wallUv); // +Z
    if (!skip.includes("back")) this.quad([x1, y0, z0], [-sx, 0, 0], [0, sy, 0], [0, 0, -1], wallUv); // -Z
    if (!skip.includes("right")) this.quad([x1, y0, z1], [0, 0, -sz], [0, sy, 0], [1, 0, 0], wallUv); // +X
    if (!skip.includes("left")) this.quad([x0, y0, z0], [0, 0, sz], [0, sy, 0], [-1, 0, 0], wallUv); // -X
    if (!skip.includes("top")) this.quad([x0, y1, z1], [sx, 0, 0], [0, 0, -sz], [0, 1, 0], topUv ?? uv);
    if (!skip.includes("bottom")) this.quad([x0, y0, z0], [sx, 0, 0], [0, 0, sz], [0, -1, 0], uv);
    return this;
  }

  /** A cylinder along `axis` ("x", "y" or "z") centred at (cx, cy, cz): radius `r`, length `h`, `seg` sides, capped. */
  cylinder(cx, cy, cz, r, h, { axis = "y", seg = 12, caps = true } = {}) {
    const map = (u, v, w) => (axis === "y" ? [u, v, w] : axis === "x" ? [v, u, w] : [u, w, v]); // v runs along the axis
    const base = this.p.length / 3;
    for (let k = 0; k <= seg; k++) {
      const a = (k / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      for (const t of [-0.5, 0.5]) {
        const [x, y, z] = map(c * r, t * h, s * r);
        this.p.push(cx + x, cy + y, cz + z);
        this.n.push(...map(c, 0, s));
        this.uv.push(((k / seg) * (2 * Math.PI * r)) / this.uvU, 1 - ((t + 0.5) * h) / this.uvV);
      }
    }
    for (let k = 0; k < seg; k++) {
      const a = base + k * 2;
      this.i.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
    // The side's winding: check against the outward normal of the first triangle and flip if needed.
    this.fixWinding(base, this.i.length - seg * 6);
    if (caps)
      for (const t of [-0.5, 0.5]) {
        const centre = this.p.length / 3;
        const [nx, ny, nz] = map(0, t > 0 ? 1 : -1, 0);
        const [x, y, z] = map(0, t * h, 0);
        this.p.push(cx + x, cy + y, cz + z), this.n.push(nx, ny, nz), this.uv.push(0.5, 0.5);
        for (let k = 0; k <= seg; k++) {
          const a = (k / seg) * Math.PI * 2;
          const [px, py, pz] = map(Math.cos(a) * r, t * h, Math.sin(a) * r);
          this.p.push(cx + px, cy + py, cz + pz), this.n.push(nx, ny, nz), this.uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
        }
        const first = this.i.length;
        for (let k = 0; k < seg; k++) this.i.push(centre, centre + 1 + k, centre + 2 + k);
        this.fixWinding(centre, first);
      }
    return this;
  }

  /** Flip the triangles from index `from` when the first one winds against its vertices' normals. */
  fixWinding(_vertexBase, from) {
    const [a, b, c] = [this.i[from], this.i[from + 1], this.i[from + 2]];
    const P = (k, j) => this.p[k * 3 + j];
    const u = [P(b, 0) - P(a, 0), P(b, 1) - P(a, 1), P(b, 2) - P(a, 2)];
    const v = [P(c, 0) - P(a, 0), P(c, 1) - P(a, 1), P(c, 2) - P(a, 2)];
    const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const want = [this.n[a * 3] + this.n[b * 3] + this.n[c * 3], this.n[a * 3 + 1] + this.n[b * 3 + 1] + this.n[c * 3 + 1], this.n[a * 3 + 2] + this.n[b * 3 + 2] + this.n[c * 3 + 2]];
    if (nrm[0] * want[0] + nrm[1] * want[1] + nrm[2] * want[2] >= 0) return;
    for (let t = from; t < this.i.length; t += 3) [this.i[t + 1], this.i[t + 2]] = [this.i[t + 2], this.i[t + 1]];
  }

  get triangles() {
    return this.i.length / 3;
  }

  /** The mesh as a .glb (one node, one primitive, no material: the MeshRenderer's material asset draws it). */
  glb(name) {
    return glb(name, this.p, this.n, this.uv, this.i);
  }
}

/** A .glb with one mesh of one triangle primitive (positions, normals, UVs, indices), as the tech demo's meshkit writes. */
export function glb(name, positions, normals, uvs, indices) {
  const parts = [], views = [];
  let offset = 0;
  const push = (array, target) => {
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    parts.push(bytes);
    offset += bytes.length;
    const pad = (4 - (offset % 4)) % 4;
    if (pad) parts.push(Buffer.alloc(pad)), (offset += pad);
    return views.length - 1;
  };
  const count = positions.length / 3;
  const wide = count > 65535;
  const idx = wide ? Uint32Array.from(indices) : Uint16Array.from(indices);
  const pos = Float32Array.from(positions.map((v) => Math.fround(r6(v))));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k], pos[i * 3 + k])), (max[k] = Math.max(max[k], pos[i * 3 + k]));
  const accessors = [
    { bufferView: push(pos, 34962), componentType: 5126, count, type: "VEC3", min, max },
    { bufferView: push(Float32Array.from(normals), 34962), componentType: 5126, count, type: "VEC3" },
    { bufferView: push(Float32Array.from(uvs), 34962), componentType: 5126, count, type: "VEC2" },
    { bufferView: push(idx, 34963), componentType: wide ? 5125 : 5123, count: idx.length, type: "SCALAR" },
  ];
  const json = {
    asset: { version: "2.0", generator: "Myco night city tools (lib.mjs)", copyright: "CC0 1.0 (generated)" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: offset }],
  };
  let text = Buffer.from(JSON.stringify(json), "utf8");
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const ch = (type, data) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(data.length, 0);
    h.write(type, 4, "ascii");
    return Buffer.concat([h, data]);
  };
  return new Uint8Array(Buffer.concat([header, ch("JSON", text), ch("BIN\0", bin)]));
}

// --- Quaternions ([x, y, z, w]) and scene data -------------------------------------------------------------------------

export const ID = [0, 0, 0, 1];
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
/** Yaw in degrees about +Y (0 faces +Z, 90 faces +X). */
export const yawQ = (deg) => qAxis([0, 1, 0], deg);
/** A pose looking along yaw (degrees from +Z toward +X) and pitch (degrees, positive looks up). */
export const viewQ = (yaw, pitch) => qMul(yawQ(yaw), qAxis([1, 0, 0], -pitch));
/** The yaw and pitch (degrees) that look from `a` to `b`. */
export function lookAngles(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  return { yaw: Math.atan2(dx, dz) / D, pitch: Math.atan2(dy, Math.hypot(dx, dz)) / D };
}
const Q = (q) => q.map(r6);

export const T = (position = [0, 0, 0], rotation = ID, scale) => ({
  type: "engine.Transform",
  data: { position: position.map(r3), rotation: Q(rotation), ...(scale !== undefined ? { scale: (Array.isArray(scale) ? scale : [scale, scale, scale]).map(r3) } : {}) },
});
export const C = (type, data = {}) => ({ type, data });
export const matRef = (name) => `asset:materials/${name}.material.json`;
export const meshR = (meshRef, material, more = {}) => C("engine.MeshRenderer", { mesh: meshRef, ...(material ? { material: matRef(material) } : {}), ...more });
export const node = (id, name, parent, components) => ({ id, name, ...(parent ? { parent } : {}), components });

/** A prefab instance with name, position, rotation (and scale) overrides, plus `more` overrides. */
export function inst(id, name, prefab, parent, position, rotation = ID, scale, more = []) {
  const overrides = [
    { name },
    { component: "engine.Transform", field: "position", value: position.map(r3) },
    { component: "engine.Transform", field: "rotation", value: Q(rotation) },
  ];
  if (scale !== undefined) overrides.push({ component: "engine.Transform", field: "scale", value: (Array.isArray(scale) ? scale : [scale, scale, scale]).map(r3) });
  return { id, name, prefab: `prefabs/${prefab}.prefab.json`, ...(parent ? { parent } : {}), overrides: [...overrides, ...more] };
}

/**
 * A scene or prefab file as JSON with one node per line: the files hold thousands of nodes, and indenting every field
 * would make them several times larger without making them easier to read.
 */
export function sceneText(doc) {
  const { nodes, ...head } = doc;
  const top = JSON.stringify(head);
  return `${top.slice(0, -1)}${top.length > 2 ? "," : ""}"nodes":[\n${nodes.map((n) => JSON.stringify(n)).join(",\n")}\n]}\n`;
}
