// Milestone M9, materials (docs/design/techdemo/plan.md §1.3, §2.2 rows 4 and 11, §5; ADR 0691). Run by hand, never by
// the build, after prepare-assets.mjs (the height maps) and before ui.mjs (which places station 4's plaque at the
// viewpoint written here):
//
//   node samples/techdemo/tools/materials.mjs
//
// It writes:
// - parallax occlusion on every material drawing an ambientCG set with a height map (cobbles, bricks, plaster, roof
//   tiles, planks): `heightMap` and the set's `heightScale` from `PARALLAX_HEIGHTS` (scenekit.mjs), added to material
//   files other tools wrote before M9 (their generators now add the same through `pbrMaps`, so a re-run keeps it);
// - the project's tiers' `parallaxSteps`, `subsurface` and `hairQuality` (plan §3; ADR 0691 §3);
// - station 4, the close-up, as a placeholder until the owner picks a head (plan §4.4 option D): at the pier's end,
//   Poly Haven's marble bust on a plinth, and beside it a "character material study" showing every ADR 0691 shader:
//   - a skin bust (the marble bust's mesh drawn with the `skin` shader): scattering colour and radius, translucency
//     with a thickness map, curvature and specular maps, all baked here from the bust's mesh or generated;
//   - a pair of eyeballs (`eye` shader) on a stand: a generated eyeball mesh whose UV centre is the pupil, procedural
//     iris and sclera textures, iris depth, the limbal ring;
//   - a tuft of hair cards (`hair` shader) on a stand: a generated card mesh, a strand texture strip with alpha and a
//     flow map;
//   - a fill area light with contact shadows (the low sun is behind the study, so ears, hair and the eyes' rims are
//     backlit);
// - scene nodes with ids starting "c-" (re-running replaces them) and its block of LICENSES.md.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";
import { SAMPLE, smoothstep, valueNoise } from "./lib.mjs";
import { C, ID, PARALLAX_HEIGHTS, T, Tool, inst, mesh, n, qAxis, qMul, qRot, r3, seeded, viewQ, yawQ } from "./scenekit.mjs";

const tool = new Tool("materials", "c-");

// =====================================================================================================================
// Parallax occlusion on the village's surfaces
// =====================================================================================================================

let migrated = 0;
for (const file of readdirSync(join(SAMPLE, "materials")).filter((f) => f.endsWith(".material.json"))) {
  const path = join(SAMPLE, "materials", file);
  const m = JSON.parse(readFileSync(path, "utf8"));
  const set = /^asset:textures\/materials\/(\w+)_color\.jpg$/.exec(m.texture ?? "")?.[1];
  if (!set || PARALLAX_HEIGHTS[set] === undefined || m.heightMap) continue;
  m.heightMap = `asset:textures/materials/${set}_height.webp`;
  m.heightScale ??= PARALLAX_HEIGHTS[set];
  writeFileSync(path, JSON.stringify(m, null, 2) + "\n");
  migrated++;
}

// =====================================================================================================================
// Quality tiers (plan §3): parallax steps and subsurface scattering, off on Low, the most on Ultra and Cinematic
// =====================================================================================================================

const TIER_MATERIALS = {
  Low: { subsurface: "off", parallaxSteps: 0, hairQuality: "low" },
  Medium: { subsurface: "low", parallaxSteps: 8, hairQuality: "high" },
  High: { subsurface: "medium", parallaxSteps: 16, hairQuality: "high" },
  Ultra: { subsurface: "high", parallaxSteps: 32, hairQuality: "high" },
  Cinematic: { subsurface: "high", parallaxSteps: 64, hairQuality: "high" },
};
{
  const path = join(SAMPLE, "project.json");
  const project = JSON.parse(readFileSync(path, "utf8"));
  for (const tier of project.graphics.tiers) Object.assign(tier, TIER_MATERIALS[tier.name] ?? {});
  writeFileSync(path, JSON.stringify(project, null, 2) + "\n");
}

// =====================================================================================================================
// Generated meshes: a minimal glTF binary writer (positions, normals, UVs, 16-bit indices; no material)
// =====================================================================================================================

function glb(name, positions, normals, uvs, indices) {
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
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k], positions[i * 3 + k])), (max[k] = Math.max(max[k], positions[i * 3 + k]));
  const accessors = [
    { bufferView: push(positions, 34962), componentType: 5126, count, type: "VEC3", min, max },
    { bufferView: push(normals, 34962), componentType: 5126, count, type: "VEC3" },
    { bufferView: push(uvs, 34962), componentType: 5126, count, type: "VEC2" },
    { bufferView: push(indices, 34963), componentType: 5123, count: indices.length, type: "SCALAR" },
  ];
  const json = {
    asset: { version: "2.0", generator: "Myco tech demo materials.mjs" },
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
  const chunk = (type, data) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(data.length, 0);
    h.write(type, 4, "ascii");
    return Buffer.concat([h, data]);
  };
  return new Uint8Array(Buffer.concat([header, chunk("JSON", text), chunk("BIN\0", bin)]));
}

/** Vertex normals from area-weighted face normals. */
function vertexNormals(positions, indices) {
  const nrm = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1], uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1], vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) (nrm[v * 3] += nx), (nrm[v * 3 + 1] += ny), (nrm[v * 3 + 2] += nz);
  }
  for (let i = 0; i < nrm.length; i += 3) {
    const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1;
    (nrm[i] /= l), (nrm[i + 1] /= l), (nrm[i + 2] /= l);
  }
  return nrm;
}

// =====================================================================================================================
// The eyeball: a 12 mm sphere looking along +Z with a cornea bulge; UVs an azimuthal equidistant projection about the
// pupil, so UV (0.5, 0.5) is the pupil and the UV radius grows with the angle from it (ADR 0691 §4's eye mesh)
// =====================================================================================================================

const EYE_RADIUS = 0.012;
/** The iris's edge: 31° from the pupil, so its UV radius (θ/π · 0.5). */
const IRIS_ANGLE = 31;
const IRIS_UV = r3((IRIS_ANGLE / 180) * 0.5);
const eyeMesh = (() => {
  const RINGS = 48, SECTORS = 64;
  const pos = [], uv = [], idx = [];
  const radius = (theta) => {
    // The cornea: a dome over the iris, 0.7 mm proud at the apex, blending into the sclera past the limbus.
    const c = theta / ((IRIS_ANGLE + 6) * (Math.PI / 180));
    return EYE_RADIUS + (c < 1 ? 0.0007 * Math.cos((c * Math.PI) / 2) ** 2 : 0);
  };
  pos.push(0, 0, radius(0)), uv.push(0.5, 0.5);
  for (let r = 1; r < RINGS; r++) {
    const theta = (r / RINGS) * Math.PI, rad = radius(theta), rho = (theta / Math.PI) * 0.5;
    for (let s = 0; s < SECTORS; s++) {
      const phi = (s / SECTORS) * 2 * Math.PI;
      pos.push(rad * Math.sin(theta) * Math.cos(phi), rad * Math.sin(theta) * Math.sin(phi), rad * Math.cos(theta));
      uv.push(0.5 + rho * Math.cos(phi), 0.5 - rho * Math.sin(phi));
    }
  }
  const back = pos.length / 3;
  pos.push(0, 0, -EYE_RADIUS), uv.push(0.5, 1); // unseen: the back of the eye
  const ring = (r, s) => 1 + (r - 1) * SECTORS + (s % SECTORS);
  // Triangles wind counter-clockwise seen from outside (glTF's front face).
  for (let s = 0; s < SECTORS; s++) idx.push(0, ring(1, s), ring(1, s + 1));
  for (let r = 1; r < RINGS - 1; r++)
    for (let s = 0; s < SECTORS; s++) idx.push(ring(r, s), ring(r + 1, s), ring(r + 1, s + 1), ring(r, s), ring(r + 1, s + 1), ring(r, s + 1));
  for (let s = 0; s < SECTORS; s++) idx.push(ring(RINGS - 1, s), back, ring(RINGS - 1, s + 1));
  const positions = Float32Array.from(pos), indices = Uint16Array.from(idx);
  return glb("closeup_eyeball", positions, vertexNormals(positions, indices), Float32Array.from(uv), indices);
})();

// =====================================================================================================================
// The hair tuft: cards hanging from a clamp, two layers; each card one column of the strand strip, root at V 0
// =====================================================================================================================

const STRIP_COLUMNS = 4;
const hairMesh = (() => {
  const rand = seeded(0x4a1f);
  const SEGMENTS = 10;
  const pos = [], uv = [], idx = [];
  const cards = [];
  for (let i = 0; i < 18; i++) cards.push({ layer: 0, angle: (i / 18) * 2 * Math.PI + rand() * 0.2 });
  for (let i = 0; i < 12; i++) cards.push({ layer: 1, angle: ((i + 0.5) / 12) * 2 * Math.PI + rand() * 0.3 });
  for (const card of cards) {
    const out = [Math.cos(card.angle), 0, Math.sin(card.angle)];
    const side = [-Math.sin(card.angle), 0, Math.cos(card.angle)];
    const r0 = 0.012 + card.layer * 0.006;
    const length = (card.layer ? 0.17 : 0.24) * (0.85 + rand() * 0.3);
    const flare = (card.layer ? 0.05 : 0.08) * (0.7 + rand() * 0.6);
    const width = 0.024 + rand() * 0.012;
    const twist = (rand() - 0.5) * 0.6;
    const column = Math.floor(rand() * STRIP_COLUMNS);
    const first = pos.length / 3;
    for (let k = 0; k <= SEGMENTS; k++) {
      const t = k / SEGMENTS;
      // The card falls from the clamp, flaring out and curling slightly, its edge turning with `twist`.
      const reach = r0 + flare * Math.sin(t * Math.PI * 0.6) + 0.015 * t * t;
      const centre = [out[0] * reach, -length * t, out[2] * reach];
      const a = twist * t;
      const s = [side[0] * Math.cos(a) + out[0] * Math.sin(a), 0, side[2] * Math.cos(a) + out[2] * Math.sin(a)];
      const w = (width * (1 - 0.45 * t)) / 2;
      pos.push(centre[0] - s[0] * w, centre[1], centre[2] - s[2] * w, centre[0] + s[0] * w, centre[1], centre[2] + s[2] * w);
      uv.push((column + 0.03) / STRIP_COLUMNS, t, (column + 0.97) / STRIP_COLUMNS, t);
    }
    for (let k = 0; k < SEGMENTS; k++) {
      const a = first + k * 2;
      // Front faces outward (away from the clamp's axis).
      idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  const positions = Float32Array.from(pos), indices = Uint16Array.from(idx);
  return glb("closeup_hair_tuft", positions, vertexNormals(positions, indices), Float32Array.from(uv), indices);
})();

const EYE_MODEL = tool.write("models/closeup_eyeball.glb", eyeMesh, "station 4: eyeball mesh (12 mm, cornea bulge, UV centre at the pupil), generated");
tool.write(`${EYE_MODEL}.meta.json`, { format: "myco.import@1", occluder: "none" }, "import settings");
const HAIR_MODEL = tool.write("models/closeup_hair_tuft.glb", hairMesh, "station 4: hair card tuft (30 cards in two layers), generated");
tool.write(`${HAIR_MODEL}.meta.json`, { format: "myco.import@1", occluder: "none" }, "import settings");

// =====================================================================================================================
// Generated textures
// =====================================================================================================================

const png = async (rel, raw, w, h, channels, note) => tool.write(rel, new Uint8Array(await sharp(raw, { raw: { width: w, height: h, channels } }).png({ compressionLevel: 9 }).toBuffer()), note);
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));

// --- The iris: its texture covers the iris disc, its edge the limbus; the pupil black in the middle ---------------------
{
  const S = 512, px = Buffer.alloc(S * S * 3);
  const { fbm, noise } = valueNoise(17);
  const PUPIL = 0.27;
  const inner = hex("#7d5428"), outer = hex("#5d7f8f"), deep = hex("#34505e"), edge = hex("#2a2a2c");
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const dx = ((x + 0.5) / S) * 2 - 1, dy = ((y + 0.5) / S) * 2 - 1;
      const r = Math.min(1, Math.hypot(dx, dy)), a = Math.atan2(dy, dx);
      // Radial stroma fibres, crypts near the collarette, a ragged collarette ring between the two colours.
      const fibre = fbm(Math.cos(a) * 30 + 40, Math.sin(a) * 30 + r * 4, 4) * 0.5 + 0.5 * noise(a * 60, r * 3);
      const collarette = 0.42 + 0.05 * fbm(a * 5, 3.1, 3);
      let c = mix(inner, outer, smoothstep(collarette - 0.04, collarette + 0.06, r));
      c = mix(c, deep, Math.max(0, -fibre) * 0.8);
      c = c.map((v) => v * (1 + 0.35 * Math.max(0, fibre)));
      const crypt = smoothstep(0.55, 0.85, fbm(Math.cos(a) * 9 + 11, Math.sin(a) * 9 + r * 7, 3)) * smoothstep(0.32, 0.45, r) * (1 - smoothstep(0.6, 0.75, r));
      c = c.map((v) => v * (1 - 0.6 * crypt));
      c = mix(c, edge, smoothstep(0.82, 1, r));
      c = c.map((v) => v * smoothstep(PUPIL - 0.02, PUPIL + 0.03, r) + 6 * (1 - smoothstep(PUPIL - 0.02, PUPIL + 0.03, r)));
      const o = (y * S + x) * 3;
      for (let k = 0; k < 3; k++) px[o + k] = Math.max(0, Math.min(255, Math.round(c[k])));
    }
  await png("textures/closeup/iris.png", px, S, S, 3, "station 4: procedural iris (stroma fibres, collarette, crypts, pupil)");
}

// --- The sclera: the whole eye in its mesh UVs, warmer and veined toward the back ---------------------------------------
{
  const S = 512, px = Buffer.alloc(S * S * 3);
  const { fbm } = valueNoise(23);
  const white = hex("#f1ebe3"), warm = hex("#e6c9bc");
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S, v = (y + 0.5) / S, rho = Math.hypot(u - 0.5, v - 0.5);
      const c = mix(white, warm, smoothstep(0.12, 0.4, rho) * (0.7 + 0.3 * fbm(u * 12, v * 12, 3)));
      const o = (y * S + x) * 3;
      for (let k = 0; k < 3; k++) px[o + k] = Math.round(c[k]);
    }
  // Vessels: branching random walks from the back toward the limbus, thinning and fading as they go.
  const rand = seeded(0x51c1);
  let paths = "";
  const vessel = (rho, phi, width, depth) => {
    let d = `M${(0.5 + rho * Math.cos(phi)) * S} ${(0.5 - rho * Math.sin(phi)) * S}`;
    const steps = 8 + Math.floor(rand() * 6);
    for (let i = 0; i < steps && rho > IRIS_UV + 0.03; i++) {
      rho -= 0.012 + rand() * 0.012;
      phi += (rand() - 0.5) * 0.18;
      d += ` L${((0.5 + rho * Math.cos(phi)) * S).toFixed(1)} ${((0.5 - rho * Math.sin(phi)) * S).toFixed(1)}`;
      if (depth < 2 && rand() < 0.12) vessel(rho, phi + (rand() - 0.5) * 0.6, width * 0.6, depth + 1);
    }
    paths += `<path d="${d}" fill="none" stroke="#a8382f" stroke-opacity="${(0.35 + rand() * 0.25).toFixed(2)}" stroke-width="${width.toFixed(2)}" stroke-linecap="round"/>`;
  };
  for (let i = 0; i < 44; i++) vessel(0.3 + rand() * 0.15, rand() * 2 * Math.PI, 1.2 + rand() * 1.4, 0);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><defs><filter id="b"><feGaussianBlur stdDeviation="0.6"/></filter></defs><g filter="url(#b)">${paths}</g></svg>`;
  const veins = await sharp(Buffer.from(svg)).png().toBuffer();
  const out = await sharp(px, { raw: { width: S, height: S, channels: 3 } }).composite([{ input: veins }]).png({ compressionLevel: 9 }).toBuffer();
  tool.write("textures/closeup/sclera.png", new Uint8Array(out), "station 4: procedural sclera (warmer toward the back, branching vessels)");
}

// --- The hair strip: four card variants side by side, strands from the root (top) to tapering tips -----------------------
{
  const W = 512, H = 1024, colW = W / STRIP_COLUMNS;
  const col = new Float32Array(W * H * 3), alpha = new Float32Array(W * H), flow = new Float32Array(W * H * 2);
  const rand = seeded(0x7a12);
  const roots = [hex("#2e1a10"), hex("#4b2a17"), hex("#5e3720")], tips = [hex("#8a5a34"), hex("#a8784a"), hex("#6f4528")];
  for (let c = 0; c < STRIP_COLUMNS; c++) {
    for (let s = 0; s < 70; s++) {
      const x0 = c * colW + 6 + rand() * (colW - 12);
      const len = H * (0.6 + rand() * 0.4);
      const amp = 2 + rand() * 6, freq = 2 + rand() * 4, phase = rand() * 6.28, drift = (rand() - 0.5) * 16;
      const w0 = 1.2 + rand() * 1.6;
      const shade = Math.floor(rand() * 3), bright = 0.8 + rand() * 0.4;
      for (let y = 0; y < len; y++) {
        const t = y / len;
        const x = x0 + amp * Math.sin(t * freq * Math.PI + phase) + drift * t;
        const dxdy = (amp * freq * Math.PI * Math.cos(t * freq * Math.PI + phase) + drift) / len;
        const w = w0 * (1 - 0.7 * t), a = (1 - smoothstep(0.75, 1, t)) * (0.85 + 0.15 * rand());
        const cc = mix(roots[shade], tips[shade], t ** 0.8).map((v) => v * bright);
        const l = Math.hypot(dxdy, 1);
        for (let xi = Math.floor(x - w - 1); xi <= Math.ceil(x + w + 1); xi++) {
          if (xi < c * colW || xi >= (c + 1) * colW) continue;
          const cover = Math.max(0, Math.min(1, w + 0.5 - Math.abs(xi + 0.5 - x))) * a;
          if (cover <= 0) continue;
          const i = y * W + xi;
          const keep = 1 - cover;
          for (let k = 0; k < 3; k++) col[i * 3 + k] = col[i * 3 + k] * keep + cc[k] * cover;
          alpha[i] = 1 - (1 - alpha[i]) * keep;
          flow[i * 2] = flow[i * 2] * keep + (dxdy / l) * cover;
          flow[i * 2 + 1] = flow[i * 2 + 1] * keep + (1 / l) * cover;
        }
      }
    }
  }
  const rgba = Buffer.alloc(W * H * 4), rgb = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    // Colour where there's no strand is the nearby hair's (so filtering at the cut-out edge doesn't darken it).
    const a = alpha[i];
    for (let k = 0; k < 3; k++) rgba[i * 4 + k] = Math.round(a > 0.01 ? col[i * 3 + k] / a : 70);
    rgba[i * 4 + 3] = Math.round(255 * a);
    // Flow: the strand direction in tangent space, RG around 0.5; straight down the card (+V) where no strand is.
    const fx = a > 0.01 ? flow[i * 2] / a : 0, fy = a > 0.01 ? flow[i * 2 + 1] / a : 1, l = Math.hypot(fx, fy) || 1;
    rgb[i * 3] = Math.round(127.5 + 127.5 * (fx / l));
    rgb[i * 3 + 1] = Math.round(127.5 + 127.5 * (fy / l));
    rgb[i * 3 + 2] = 128;
  }
  await png("textures/closeup/hair_strands.png", rgba, W, H, 4, "station 4: hair card strand strip (four variants, colour with alpha)");
  await png("textures/closeup/hair_flow.png", rgb, W, H, 3, "station 4: hair card flow map (strand direction, RG)");
}

// --- The skin bust's maps, baked from the marble bust's mesh ------------------------------------------------------------
await MeshoptDecoder.ready;
function glbJson(path) {
  const b = readFileSync(path);
  const len = b.readUInt32LE(12);
  const json = JSON.parse(b.subarray(20, 20 + len).toString("utf8"));
  const binLen = b.readUInt32LE(20 + len);
  return { json, bin: b.subarray(28 + len, 28 + len + binLen) };
}
/** An accessor's values as floats (normalized integers scaled), from a meshopt-compressed stream. */
function decode({ json, bin }, index) {
  const a = json.accessors[index];
  const ext = json.bufferViews[a.bufferView].extensions.EXT_meshopt_compression;
  const raw = new Uint8Array(ext.count * ext.byteStride);
  MeshoptDecoder.decodeGltfBuffer(raw, ext.count, ext.byteStride, bin.subarray(ext.byteOffset, ext.byteOffset + ext.byteLength), ext.mode, ext.filter ?? "NONE");
  const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  const Arr = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
  const scale = a.normalized ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] : 1;
  const view = new Arr(raw.buffer, 0, (ext.count * ext.byteStride) / Arr.BYTES_PER_ELEMENT);
  const per = ext.byteStride / Arr.BYTES_PER_ELEMENT;
  const out = new Float32Array(a.count * n);
  for (let i = 0; i < a.count; i++) for (let k = 0; k < n; k++) out[i * n + k] = a.normalized ? Math.max(-1, view[i * per + k] / scale) : view[i * per + k];
  return out;
}
const BUST = glbJson(join(SAMPLE, "models/marble_bust_01.glb"));
const bustPrim = BUST.json.meshes[0].primitives[0];
const P = decode(BUST, bustPrim.attributes.POSITION), N = decode(BUST, bustPrim.attributes.NORMAL), UV = decode(BUST, bustPrim.attributes.TEXCOORD_0);
const I = Uint32Array.from(decode(BUST, bustPrim.indices));
const VCOUNT = P.length / 3;
for (let i = 0; i < VCOUNT; i++) {
  const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1;
  (N[i * 3] /= l), (N[i * 3 + 1] /= l), (N[i * 3 + 2] /= l);
}
// Weld UV-seam copies by position, so curvature and thickness don't break along seams.
const weld = new Uint32Array(VCOUNT);
{
  const keys = new Map();
  for (let i = 0; i < VCOUNT; i++) {
    const k = `${Math.round(P[i * 3] * 1e4)},${Math.round(P[i * 3 + 1] * 1e4)},${Math.round(P[i * 3 + 2] * 1e4)}`;
    if (!keys.has(k)) keys.set(k, i);
    weld[i] = keys.get(k);
  }
}
// Curvature (1/m): the mean over edges of how fast the normal turns, |Δn| / |Δp|.
const curvature = new Float32Array(VCOUNT), edges = new Float32Array(VCOUNT);
for (let t = 0; t < I.length; t += 3)
  for (let e = 0; e < 3; e++) {
    const a = weld[I[t + e]], b = weld[I[t + ((e + 1) % 3)]];
    if (a === b) continue;
    const dp = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
    if (dp < 1e-6) continue;
    const dn = Math.hypot(N[a * 3] - N[b * 3], N[a * 3 + 1] - N[b * 3 + 1], N[a * 3 + 2] - N[b * 3 + 2]);
    for (const v of [a, b]) (curvature[v] += dn / dp), (edges[v] += 1);
  }
// Thickness (m): how far a ray into the surface (against the normal) travels before it leaves the head again.
const thickness = new Float32Array(VCOUNT).fill(-1);
{
  const hit = (ox, oy, oz, dx, dy, dz) => {
    let best = Infinity;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) continue;
      const inv = 1 / det;
      const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2];
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (d > 1e-4 && d < best) best = d;
    }
    return best;
  };
  for (let i = 0; i < VCOUNT; i++) {
    const w = weld[i];
    if (thickness[w] >= 0) continue;
    const nx = N[w * 3], ny = N[w * 3 + 1], nz = N[w * 3 + 2];
    const d = hit(P[w * 3] - nx * 2e-4, P[w * 3 + 1] - ny * 2e-4, P[w * 3 + 2] - nz * 2e-4, -nx, -ny, -nz);
    thickness[w] = Number.isFinite(d) ? d : 0.2;
  }
}
/** Rasterise per-vertex values into the bust's UV space (S × S), then grow the islands a few texels past their edges. */
function bakeUv(S, value) {
  const out = new Float32Array(S * S), set = new Uint8Array(S * S);
  for (let t = 0; t < I.length; t += 3) {
    const v = [I[t], I[t + 1], I[t + 2]];
    const xs = v.map((i) => UV[i * 2] * S), ys = v.map((i) => UV[i * 2 + 1] * S);
    const vals = v.map((i) => value(weld[i]));
    const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(S - 1, Math.ceil(Math.max(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(S - 1, Math.ceil(Math.max(...ys)));
    const area = (xs[1] - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (ys[1] - ys[0]);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((xs[1] - px) * (ys[2] - py) - (xs[2] - px) * (ys[1] - py)) / area;
        const w1 = ((xs[2] - px) * (ys[0] - py) - (xs[0] - px) * (ys[2] - py)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
        out[y * S + x] = w0 * vals[0] + w1 * vals[1] + w2 * vals[2];
        set[y * S + x] = 1;
      }
  }
  for (let pass = 0; pass < 6; pass++) {
    const grow = [];
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        if (set[y * S + x]) continue;
        let sum = 0, cnt = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < S && yy < S && set[yy * S + xx]) (sum += out[yy * S + xx]), cnt++;
        }
        if (cnt) grow.push([y * S + x, sum / cnt]);
      }
    for (const [i, v] of grow) (out[i] = v), (set[i] = 1);
  }
  return out;
}
const SKIN_MAP = 512;
{
  // Curvature map: red, 0 … 1 = 0 … 0.5 per mm (ADR 0691: the pre-integrated fallback's input).
  const k = bakeUv(SKIN_MAP, (v) => (edges[v] ? curvature[v] / edges[v] : 0) / 1000 / 0.5);
  const px = Buffer.alloc(SKIN_MAP * SKIN_MAP);
  for (let i = 0; i < px.length; i++) px[i] = Math.round(255 * Math.min(1, Math.max(0, k[i])));
  await png("textures/closeup/skin_curvature.png", px, SKIN_MAP, SKIN_MAP, 1, "station 4: skin curvature map (red), baked from marble_bust_01's mesh");
}
{
  // Thickness map: green (glTF's layout), 0 … 1 over 0 … 8 cm: ears, nostrils and lips are thin.
  const th = bakeUv(SKIN_MAP, (v) => thickness[v]);
  const px = Buffer.alloc(SKIN_MAP * SKIN_MAP * 3);
  for (let i = 0; i < SKIN_MAP * SKIN_MAP; i++) px[i * 3 + 1] = Math.round(255 * Math.min(1, th[i] / 0.08));
  await png("textures/closeup/skin_thickness.png", px, SKIN_MAP, SKIN_MAP, 3, "station 4: skin thickness map (green), ray-cast through marble_bust_01's mesh");
}
{
  // Specular map: red; broad oily and dry patches, pores (small dark dots) and a little fine noise.
  const S = SKIN_MAP, px = Buffer.alloc(S * S);
  const { fbm, noise } = valueNoise(31);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S;
      const patches = 0.72 + 0.22 * fbm(u * 6, v * 6, 3);
      const pore = smoothstep(0.55, 0.8, noise(u * 180, v * 180)) * 0.35;
      px[y * S + x] = Math.round(255 * Math.min(1, Math.max(0, patches - pore + 0.05 * noise(u * 400, v * 400))));
    }
  await png("textures/closeup/skin_specular.png", px, S, S, 1, "station 4: skin specular strength (red): oily patches and pores");
}
{
  // The bust's own normal map (its carved features) under the skin, copied out of the .glb unchanged.
  const m = BUST.json.materials[0];
  const img = BUST.json.images[BUST.json.textures[m.normalTexture.index].extensions?.EXT_texture_webp?.source ?? BUST.json.textures[m.normalTexture.index].source];
  const view = BUST.json.bufferViews[img.bufferView];
  tool.write("textures/closeup/bust_normal.webp", new Uint8Array(BUST.bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength)), "station 4: marble_bust_01's normal map, copied out of models/marble_bust_01.glb (Poly Haven, CC0; see Third-party art)");
}

// =====================================================================================================================
// Materials
// =====================================================================================================================

const M = {
  skin: tool.material("c_skin", {
    shader: "skin", color: "#d9a487", roughness: 0.46, normalMap: "asset:textures/closeup/bust_normal.webp", normalScale: 0.6,
    scatteringColor: "#d1593a", scatteringRadius: 3, translucency: 0.7, thicknessMap: "asset:textures/closeup/skin_thickness.png",
    curvatureMap: "asset:textures/closeup/skin_curvature.png", specularMap: "asset:textures/closeup/skin_specular.png",
    specularIntensity: 0.7, secondaryRoughness: 0.6, lobeMix: 0.15,
  }),
  eye: tool.material("c_eye", {
    shader: "eye", color: "#ffffff", roughness: 0.25, irisTexture: "asset:textures/closeup/iris.png", scleraTexture: "asset:textures/closeup/sclera.png",
    irisRadius: IRIS_UV, irisDepth: 2.5, pupilScale: 1.1, corneaIOR: 1.376, corneaRoughness: 0.02, limbalRingWidth: 0.12, limbalRingColor: "#1f1712",
  }),
  hair: tool.material("c_hair", {
    shader: "hair", color: "#ffffff", texture: "asset:textures/closeup/hair_strands.png", flowMap: "asset:textures/closeup/hair_flow.png",
    alphaCutoff: 0.4, doubleSided: true, primaryShift: -0.1, secondaryShift: 0.12, primaryRoughness: 0.28, secondaryRoughness: 0.5, transmission: 0.65, rimTint: "#ffc890",
  }),
  plinth: tool.material("c_plinth", { pbr: "Plaster001", color: "#d8d2c8", tiling: [1, 2] }),
  wood: tool.material("c_stand_wood", { pbr: "Wood098", color: "#5a3c28", tiling: [1, 1] }),
  brass: tool.material("c_brass", { shader: "physical", color: "#c39a4a", metalness: 1, roughness: 0.3, clearcoat: 0.3, clearcoatRoughness: 0.1 }),
  velvet: tool.material("c_velvet", { pbr: "Fabric085", shader: "physical", color: "#2b1d3a", sheen: 1, sheenColor: "#9c86c8", sheenRoughness: 0.4, tiling: [0.5, 0.5] }),
};
tool.writeMaterials();

// =====================================================================================================================
// The study (prefab, local frame: origin on the pier deck at the display's middle, +Z toward the viewer, +Y up)
// =====================================================================================================================

const nodes = [];
const add = (id, name, parent, components, extra) => nodes.push(n(id, name, parent, components, extra));
const part = (id, name, parent, pos, scale, components, rot = ID) => add(id, name, parent, [T(pos, rot, scale), ...components]);
const BACK_Z = -0.85, FRONT_Z = 0.05, BUST_PLINTH = 1.15, STAND = 0.95;

add("study", "Character Study (station 4)", null, [T()]);

// Back row: the skin bust (left) and the marble bust (right), both on plinths, both facing the viewer.
add("skin-bust", "Skin Bust", "study", [T([-0.45, 0, BACK_Z])]);
part("skin-plinth", "Plinth", "skin-bust", [0, BUST_PLINTH / 2, 0], [0.42, BUST_PLINTH, 0.42], [mesh("builtin:cube", M.plinth)]);
part("skin-head", "Bust (skin shader)", "skin-bust", [0, BUST_PLINTH, 0], 1, [mesh("asset:models/marble_bust_01.glb", M.skin)], yawQ(-12));
add("marble-bust", "Marble Bust", "study", [T([0.45, 0, BACK_Z])]);
part("marble-plinth", "Plinth", "marble-bust", [0, BUST_PLINTH / 2, 0], [0.42, BUST_PLINTH, 0.42], [mesh("builtin:cube", M.plinth)]);
part("marble-head", "Marble Bust (placeholder)", "marble-bust", [0, BUST_PLINTH, 0], 1, [mesh("asset:models/marble_bust_01.glb")], yawQ(12));

// Front row: the eyes on a velvet cushion (left), the hair tuft on a brass clamp (right).
add("eyes", "Eyes", "study", [T([-0.42, 0, FRONT_Z])]);
part("eyes-stand", "Stand", "eyes", [0, STAND / 2, 0], [0.36, STAND, 0.3], [mesh("builtin:cube", M.wood)]);
part("eyes-cushion", "Cushion", "eyes", [0, STAND + 0.03, 0], [0.32, 0.06, 0.24], [mesh("builtin:cube", M.velvet)]);
const EYE_SCALE = 3; // a 36 mm eyeball: the shader's iris depth scales with it (ADR 0691 §4)
for (const [side, x] of [["left", -0.055], ["right", 0.055]]) {
  part(`eye-cup-${side}`, `Cup (${side})`, "eyes", [x, STAND + 0.075, 0], [0.034, 0.03, 0.034], [mesh("builtin:cylinder", M.brass)]);
  // The eyes converge a little on the viewpoint, about 4 m away.
  part(`eye-${side}`, `Eyeball (${side})`, "eyes", [x, STAND + 0.13, 0], EYE_SCALE, [mesh(`asset:${EYE_MODEL}`, M.eye)], yawQ(x > 0 ? -0.8 : 0.8));
}
add("hair", "Hair Tuft", "study", [T([0.42, 0, FRONT_Z])]);
part("hair-stand", "Stand", "hair", [0, STAND / 2, 0], [0.3, STAND, 0.3], [mesh("builtin:cube", M.wood)]);
part("hair-rod", "Rod", "hair", [0, STAND + 0.2, 0], [0.012, 0.2, 0.012], [mesh("builtin:cylinder", M.brass)]);
part("hair-clamp", "Clamp", "hair", [0, STAND + 0.4, 0], [0.04, 0.025, 0.04], [mesh("builtin:cylinder", M.brass)]);
part("hair-tuft", "Hair Cards", "hair", [0, STAND + 0.395, 0], 1, [mesh(`asset:${HAIR_MODEL}`, M.hair)]);

// The fill: a soft area light from the viewer's left, above, toward the busts; contact shadows for the creases the
// shadow maps miss. The sun behind the study is the key and the rim.
const FILL_FROM = [-0.95, 2.3, 1.6], FILL_AT = [0, 1.35, -0.4];
const fillYaw = (Math.atan2(FILL_AT[0] - FILL_FROM[0], FILL_AT[2] - FILL_FROM[2]) * 180) / Math.PI;
const fillPitch = (Math.atan2(FILL_AT[1] - FILL_FROM[1], Math.hypot(FILL_AT[0] - FILL_FROM[0], FILL_AT[2] - FILL_FROM[2])) * 180) / Math.PI;
add("fill", "Fill Light (area)", "study", [
  T(FILL_FROM, viewQ(fillYaw, fillPitch)),
  C("engine.Light", { type: "area", unit: "nits", intensity: 15000, color: [1, 0.95, 0.9, 1], width: 0.9, height: 0.6, contactShadows: true, contactShadowLength: 0.15 }),
]);

const studyPrefab = tool.prefab("closeup/character_study", nodes, "station 4: the character material study (placeholder for the fisherman: marble bust, skin bust, eyes, hair tuft, fill area light)");

// =====================================================================================================================
// Scene: at the pier's end (the pier runs west along z 12 to x -67.5, its deck at y 1.75), facing east along the pier,
// so a viewer walking out sees the study against the low sun
// =====================================================================================================================

const AT = [-66.3, 1.75, 12], FACING = yawQ(90);
const world = (p) => {
  const r = qRot(FACING, p);
  return [AT[0] + r[0], AT[1] + r[1], AT[2] + r[2]];
};
tool.add(inst("c-study", "Character Study (station 4)", studyPrefab, null, AT, FACING));
// The viewpoint: on the deck 4 m back, at standing eye height, looking west along the pier and a little down.
tool.add(n("c-station-4", "Station 4: The Character Study", "viewpoints", [T(world([0, 1.6, 4]), qMul(FACING, qMul(yawQ(180), qAxis([1, 0, 0], 7))))]));
tool.mergeScene((scene) => {
  if (!scene.nodes.some((x) => x.id === "viewpoints")) throw new Error("the scene has no viewpoints group");
});
tool.writeLicences("Materials and the character study (M9)");
console.log(`${migrated} materials given parallax; ${tool.written.length} files, ${tool.nodes.length} scene nodes, ${nodes.length} prefab nodes; viewpoint at ${world([0, 1.6, 4]).map(r3)}`);
