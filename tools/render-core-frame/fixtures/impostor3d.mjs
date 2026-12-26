#!/usr/bin/env node
// The reference harness's impostor fixture (task S0d-2, for D24 and D14; core-frame.md §3 f3): three LOD groups of one
// model, a capsule whose last level is its octahedral impostor (ADR 0770), under the cascaded sun on a plain ground. One
// group is near enough to draw its mesh, one far enough to draw the impostor card, and the third, `fade`, stands just
// past the threshold with a long crossfade, for the crossfade the harness must start itself (a still capture can't hold
// one; see the README). This script makes every file of `fixtures/impostor3d/` but its README.
//
//   node tools/render-core-frame/fixtures/impostor3d.mjs [--check]
//
// The impostor's atlases are procedural (route 2 of the S0d-2 brief: the baker needs a GPU): `bakeAtlases` renders the
// capsule by formula, a ray-capsule intersection per sample, into the baker's stored format exactly as
// src/engine/render/babylon/previews/impostorBaker.ts stores it (frame directions and axes from the engine's own
// `impostorFrame`, render/impostorShading.ts; 4× supersampling averaged down; albedo sRGB with coverage, model-space
// normal with the depth along the frame's direction; dilation by the colour's coverage with the engine's
// `dilateTransparent`; rows flipped, `encodePng`). The capsule's mesh is the same shape, so the impostor matches it.
//
// The layout check takes each group's screen height by the selection's formula (render/visibility/select.ts
// `screenHeightOf`, the level by the group's `levels`; the harness's tiers set lodBias 1, lodFirstLevel 0).
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { STATIONS, baseNodes, baseProject, deg, differencesOf, engine, inFrame, json, materialFiles, sub, transform, view, writeFiles, length } from "./clusters3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./impostor3d/", import.meta.url));

/** The camera: 2 m up, 6 m behind the origin, looking along +Z, 6° down (+X is the screen's right). */
export const CAMERA = Object.freeze({ position: [0, 2, -6], pitch: 6, fieldOfView: 55, aspect: 16 / 9, near: 0.1 });

/** The model: a vertical capsule standing on y 0, `radius` round, `height` tall, `segments` around, `rings` a cap. */
export const CAPSULE = Object.freeze({ path: "models/capsule.obj", radius: 0.5, height: 2.5, segments: 32, rings: 8 });

/** The impostor's settings (the model's import settings and the description must agree, models/impostor.ts `impostorMatches`). */
export const IMPOSTOR = Object.freeze({ layout: "hemisphere", frames: 8, resolution: 512 });

/** The capsule's material; the impostor's albedo is its colour, its roughness and metallic the description's defaults. */
export const COLOR = "#c8743c";
export const ROUGHNESS = 0.8;

/** The model's import settings: the impostor, nothing generated beside it (no LOD levels: the mesh is level 0, the impostor 1). */
export const IMPORT = Object.freeze({ format: "myco.import@1", occluder: "none", lightmapUVs: "off", distanceField: "off", impostor: { ...IMPOSTOR } });

/**
 * Every group's `LODGroup`: level 0 (the mesh) while its screen height is at least 0.2, the impostor below that and
 * never culled; its size given (the capsule's height) so the height is plain to compute.
 */
export const LEVELS = Object.freeze([0.2, 0]);
export const SIZE = CAPSULE.height;

/**
 * The groups: `[name, position, fadeDuration]`. `mesh` is 8 m from the camera, `card` 25 m; `fade` stands 12.9 m out,
 * just past the 0.2 threshold (12.0 m), drawing the impostor, its crossfade 8 s long so a capture taken while it runs
 * has a wide window (the harness's step, the README).
 */
export const GROUPS = Object.freeze([
  ["mesh", [1.8, 0, 1.4], 0.3],
  ["fade", [-2.6, 0, 6.3], 8],
  ["card", [0.8, 0, 18.4], 0.3],
]);

/** The floor: 20 × 40 m. */
export const FLOOR = Object.freeze({ position: [0, 0, 12], scale: [2, 1, 4] });

export function scene() {
  const nodes = baseNodes({ camera: CAMERA, floor: FLOOR });
  for (const [name, position, fadeDuration] of GROUPS) {
    nodes.push({
      id: name,
      name,
      components: [
        transform(position),
        { type: "engine.MeshRenderer", data: { mesh: `asset:${CAPSULE.path}`, material: "asset:materials/capsule.material.json", castShadows: true, receiveShadows: true } },
        { type: "engine.LODGroup", data: { levels: [...LEVELS], fade: "crossfade", fadeDuration, forceLevel: -1, size: SIZE } },
      ],
    });
  }
  return { format: "myco.scene@5", nodes };
}

export const materials = () => materialFiles({ floor: { color: "#8a8a8a", roughness: 0.8 }, capsule: { color: COLOR, roughness: ROUGHNESS, metalness: 0 } });
export const project = () => baseProject("Render core fixture: impostors 3D");

// --- the capsule ------------------------------------------------------------------------------------------------------

/** The capsule's axis: from the lower cap's centre to the upper's. */
const AXIS = [[0, CAPSULE.radius, 0], [0, CAPSULE.height - CAPSULE.radius, 0]];

/** The capsule's vertices and normals: `rings` rings a cap, the two equator rings joined by the cylinder. */
export function capsuleVertices() {
  const { radius: a, segments: n, rings: m } = CAPSULE;
  const positions = [];
  const normals = [];
  const ring = (y, phi) => {
    const r = Math.sin(phi), ny = Math.cos(phi);
    for (let k = 0; k < n; k++) {
      const t = (k / n) * 2 * Math.PI;
      const nx = r * Math.cos(t), nz = r * Math.sin(t);
      positions.push([nx * a, y + ny * a, nz * a]);
      normals.push([nx, ny, nz]);
    }
  };
  positions.push([0, AXIS[1][1] + a, 0]);
  normals.push([0, 1, 0]);
  for (let i = 1; i <= m; i++) ring(AXIS[1][1], (i / m) * (Math.PI / 2));
  for (let i = 0; i < m; i++) ring(AXIS[0][1], Math.PI / 2 + (i / m) * (Math.PI / 2));
  positions.push([0, 0, 0]);
  normals.push([0, -1, 0]);
  return { positions, normals };
}

const f6 = (v) => (Math.abs(v) < 5e-7 ? "0" : String(+v.toFixed(6)));

/** The capsule as OBJ: vertices with normals, triangles wound counter-clockwise seen from outside. */
export function capsuleObj() {
  const { positions, normals } = capsuleVertices();
  const n = CAPSULE.segments, rings = 2 * CAPSULE.rings;
  const lines = ["# A capsule, made by tools/render-core-frame/fixtures/impostor3d.mjs"];
  for (const p of positions) lines.push(`v ${p.map(f6).join(" ")}`);
  for (const v of normals) lines.push(`vn ${v.map(f6).join(" ")}`);
  const face = (...ids) => lines.push(`f ${ids.map((i) => `${i + 1}//${i + 1}`).join(" ")}`);
  const at = (r, k) => 1 + r * n + (k % n);
  const last = positions.length - 1;
  for (let k = 0; k < n; k++) face(0, at(0, k + 1), at(0, k));
  for (let r = 0; r < rings - 1; r++) for (let k = 0; k < n; k++) face(at(r, k), at(r, k + 1), at(r + 1, k + 1), at(r + 1, k));
  for (let k = 0; k < n; k++) face(last, at(rings - 1, k), at(rings - 1, k + 1));
  return `${lines.join("\n")}\n`;
}

/** The smallest sphere about the vertices' bounds' centre holding every vertex (the baker's `boundingSphere`). */
export function boundingSphere() {
  const { positions } = capsuleVertices();
  const lo = [0, 1, 2].map((k) => Math.min(...positions.map((p) => p[k])));
  const hi = [0, 1, 2].map((k) => Math.max(...positions.map((p) => p[k])));
  const center = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
  const radius = Math.max(...positions.map((p) => length(sub(p, center))));
  return { center, radius };
}

/** Where a ray (`ro`, unit `rd`) first meets the capsule, or −1. */
function hitCapsule(ro, rd) {
  const [pa, pb] = AXIS, r = CAPSULE.radius;
  const ba = sub(pb, pa), oa = sub(ro, pa);
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const baba = dot(ba, ba), bard = dot(ba, rd), baoa = dot(ba, oa), rdoa = dot(rd, oa), oaoa = dot(oa, oa);
  const a = baba - bard * bard;
  let y = NaN;
  if (Math.abs(a) > 1e-12) {
    const b = baba * rdoa - baoa * bard, c = baba * oaoa - baoa * baoa - r * r * baba;
    const h = b * b - a * c;
    if (h < 0) return -1;
    const t = (-b - Math.sqrt(h)) / a;
    y = baoa + t * bard;
    if (y > 0 && y < baba) return t;
  }
  const oc = Number.isNaN(y) ? (dot(rd, ba) < 0 ? sub(ro, pb) : oa) : y <= 0 ? oa : sub(ro, pb);
  const b = dot(rd, oc), c = dot(oc, oc) - r * r;
  const h = b * b - c;
  return h > 0 ? -b - Math.sqrt(h) : -1;
}

/** The capsule's outward normal at `p` on it. */
function capsuleNormal(p) {
  const [pa, pb] = AXIS;
  const ba = sub(pb, pa), pp = sub(p, pa);
  const t = Math.min(1, Math.max(0, (pp[0] * ba[0] + pp[1] * ba[1] + pp[2] * ba[2]) / (ba[0] * ba[0] + ba[1] * ba[1] + ba[2] * ba[2])));
  const q = sub(pp, [ba[0] * t, ba[1] * t, ba[2] * t]);
  const l = length(q);
  return [q[0] / l, q[1] / l, q[2] / l];
}

const unorm = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);

/** The baker's `downsample`, for a frame of `px` square rendered at `ss`× (colour: coverage-weighted; normal: covered samples' means). */
function downsample(src, px, ss, normal) {
  if (ss === 1) return src;
  const n = px / ss;
  const out = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let r = 0, g = 0, b = 0, a = 0, w = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const k = ((y * ss + sy) * px + x * ss + sx) * 4;
          const cover = normal ? (src[k + 3] > 0 ? 1 : 0) : src[k + 3] / 255;
          r += src[k] * cover;
          g += src[k + 1] * cover;
          b += src[k + 2] * cover;
          a += normal ? src[k + 3] * cover : src[k + 3];
          w += cover;
        }
      }
      const o = (y * n + x) * 4;
      if (w > 0) {
        out[o] = Math.round(r / w);
        out[o + 1] = Math.round(g / w);
        out[o + 2] = Math.round(b / w);
      }
      out[o + 3] = normal ? (w > 0 ? Math.round(a / w) : 0) : Math.round(a / (ss * ss));
    }
  }
  return out;
}

/**
 * The impostor, rendered by formula in the baker's stored format: `{ description, color, normal }` (the PNGs' bytes).
 * Each frame (i, j) is an orthographic view of the bounding sphere from `impostorFrame(i, j)`'s direction, `ss`× the
 * frame's texels a side; a sample's ray starts 3 radii out along the direction and runs back along it.
 */
export async function bakeAtlases() {
  const src = await engine();
  const { impostorFrame } = await src("engine/render/impostorShading.ts");
  const { dilateTransparent } = await src("engine/render/textures/dilate.ts");
  const { encodePng } = await src("engine/core/png.ts");
  const { frames, resolution, layout } = IMPOSTOR;
  const framePx = Math.floor(resolution / frames);
  const size = framePx * frames;
  const ss = Math.max(1, Math.min(4, Math.floor(1024 / framePx)));
  const renderPx = framePx * ss;
  const { center, radius } = boundingSphere();
  const albedo = [1, 3, 5].map((i) => parseInt(COLOR.slice(i, i + 2), 16));
  const pass = (normalPass) => {
    const atlas = new Uint8Array(size * size * 4);
    for (let j = 0; j < frames; j++) {
      for (let i = 0; i < frames; i++) {
        const f = impostorFrame(i, j, frames, layout);
        const rd = f.dir.map((v) => -v);
        const px = new Uint8Array(renderPx * renderPx * 4);
        for (let y = 0; y < renderPx; y++) {
          // Row y counts up from the frame's bottom (v up), as the target's rows come back.
          const v = ((y + 0.5) / renderPx - 0.5) * 2 * radius;
          for (let x = 0; x < renderPx; x++) {
            const u = ((x + 0.5) / renderPx - 0.5) * 2 * radius;
            const ro = [0, 1, 2].map((k) => center[k] + f.right[k] * u + f.up[k] * v + f.dir[k] * 3 * radius);
            const t = hitCapsule(ro, rd);
            if (t < 0) continue;
            const p = [0, 1, 2].map((k) => ro[k] + rd[k] * t);
            const o = (y * renderPx + x) * 4;
            if (normalPass) {
              const nrm = capsuleNormal(p);
              const h = (p[0] - center[0]) * f.dir[0] + (p[1] - center[1]) * f.dir[1] + (p[2] - center[2]) * f.dir[2];
              px.set([unorm(nrm[0] * 0.5 + 0.5), unorm(nrm[1] * 0.5 + 0.5), unorm(nrm[2] * 0.5 + 0.5), unorm(h / (2 * radius) + 0.5)], o);
            } else px.set([...albedo, 255], o);
          }
        }
        const down = downsample(px, renderPx, ss, normalPass);
        for (let y = 0; y < framePx; y++) atlas.set(down.subarray(y * framePx * 4, (y + 1) * framePx * 4), ((j * framePx + y) * size + i * framePx) * 4);
      }
    }
    return atlas;
  };
  const color = pass(false);
  const normal = pass(true);
  // The baker's dilation: both atlases by the colour's coverage, each keeping its own alpha.
  const nrm = new Uint8Array(normal);
  const depth = new Uint8Array(normal);
  for (let k = 3; k < nrm.length; k += 4) {
    nrm[k] = color[k];
    depth[k - 3] = depth[k - 2] = depth[k - 1] = normal[k];
    depth[k] = color[k];
  }
  dilateTransparent(size, size, color);
  dilateTransparent(size, size, nrm);
  dilateTransparent(size, size, depth);
  for (let k = 3; k < nrm.length; k += 4) nrm[k] = depth[k - 3];
  const png = (data) => {
    const flipped = new Uint8Array(data.length);
    const row = size * 4;
    for (let y = 0; y < size; y++) flipped.set(data.subarray(y * row, (y + 1) * row), (size - 1 - y) * row);
    return encodePng({ width: size, height: size, channels: 4, depth: 8, data: flipped });
  };
  const r6 = (v) => +v.toFixed(6);
  return {
    description: { layout, frames, resolution, center: center.map(r6), radius: r6(radius), roughness: ROUGHNESS, metallic: 0, key: "" },
    color: Buffer.from(await png(color)),
    normal: Buffer.from(await png(nrm)),
  };
}

// --- the files --------------------------------------------------------------------------------------------------------

/** Every file the script makes. */
export async function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  out.set(CAPSULE.path, capsuleObj());
  out.set(`${CAPSULE.path}.meta.json`, json(IMPORT));
  const baked = await bakeAtlases();
  out.set(`${CAPSULE.path}.impostor.json`, json(baked.description));
  out.set(`${CAPSULE.path}.impostor.color.png`, baked.color);
  out.set(`${CAPSULE.path}.impostor.normal.png`, baked.normal);
  return out;
}

export const differences = async (dir = FIXTURE_DIR) => differencesOf(await files(), dir);

// --- the layout check -------------------------------------------------------------------------------------------------

/** A group's world bounding-sphere centre (the capsule's bounds' centre placed). */
export const groupCenter = (position) => [position[0], position[1] + CAPSULE.height / 2, position[2]];

/**
 * Each group's selection at the camera: `{ name: { distance, height, level } }`, the screen height h = size × lodBias /
 * (2 · d · tan(fovY / 2)) (render/visibility/select.ts `screenHeightOf`, d to the group's sphere centre) and the level
 * the first whose height h reaches (`pick`; the impostor is level 1, the mesh having no generated levels:
 * models/impostor.ts `withImpostor`). A station only turns the camera, so the distances and levels are both stations'.
 */
export function selections(groups = GROUPS) {
  const out = {};
  for (const [name, position] of groups) {
    const distance = length(sub(groupCenter(position), CAMERA.position));
    const height = (SIZE * 1) / (2 * Math.tan(deg(CAMERA.fieldOfView) / 2) * distance);
    const index = LEVELS.findIndex((t) => height >= t);
    out[name] = { distance, height, level: index < 0 ? "culled" : index === 0 ? "mesh" : "impostor" };
  }
  return out;
}

/** The levels the fixture is for. */
export const WANTED = Object.freeze({ mesh: "mesh", fade: "impostor", card: "impostor" });

/** Where the layout fails: a group's top or bottom out of frame at a station, or a group on another level than wanted. */
export function layoutProblems(groups = GROUPS) {
  const problems = [];
  for (const s of STATIONS) {
    const v = view(s, CAMERA);
    for (const [name, p] of groups) {
      for (const dy of [0, CAPSULE.height]) for (const dx of [-CAPSULE.radius, CAPSULE.radius]) if (!inFrame(v, [p[0] + dx, p[1] + dy, p[2]], 0.03)) problems.push(`${s.name}: ${name} leaves the frame`);
    }
  }
  const sel = selections(groups);
  for (const [name, level] of Object.entries(WANTED)) if (sel[name].level !== level) problems.push(`${name} draws ${sel[name].level}, not ${level}`);
  return [...new Set(problems)];
}

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[impostor3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[impostor3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  const all = await files();
  writeFiles(all, FIXTURE_DIR);
  const sel = Object.entries(selections()).map(([n, s]) => `${n} ${s.distance.toFixed(2)} m h ${s.height.toFixed(3)} ${s.level}`);
  console.log(`[impostor3d] wrote ${all.size} files to ${FIXTURE_DIR}: ${sel.join("; ")}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
