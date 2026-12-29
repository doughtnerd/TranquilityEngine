#!/usr/bin/env node
// The reference harness's terrain fixture (task S0d-1; serves core-frame task D17a): a project whose picture on Babylon's
// path uses only what the core frame draws at this milestone, with the built-in terrain: a 2 × 2 grid of terrain tiles
// (ADR 0786 §1.9: `Terrain.tile`, each node placed at its key × the tile's size) with relief, two splat layers and a
// grass detail on the first (on one tile it sways in a wind zone's wind and casts, and stones stand on the second
// layer: task D17a part 2), a camera low enough that the tiles near it and the ones far from it draw at other levels
// of detail. A terrain is a `Terrain` component on a node, naming a `*.terrain.json` (`myco.terrain@1`,
// `src/plugins/terrain/runtime/format.ts`): its size, its height range, a 16-bit greyscale heightmap png and RGBA8 splat
// pngs (four layers each) the same size in samples as the heightmap, and layers (colour map, tiling, tint, and `details`:
// what grows where the layer weighs). This script writes all of them from numbers (a sum of sines, sampled on one global
// grid so the tiles share their edge samples) and the scene, the materials and the layers' two small colour textures.
//
//   node tools/render-core-frame/fixtures/terrain3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). It refuses a layout in which
// an object meant to be seen leaves the camera's frame at a harness station, no caster's shadow falls in view, or the
// terrain's levels of detail, estimated with this script's port of `quadtree.ts`'s split rule (`lodLevels`), are all one
// level, or no two neighbouring patches differ (`layoutProblems`).
import { deflateSync, inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import { crc32 } from "../png.mjs";
import { SUN_TRAVELS, add, corners, differencesOf, json, place, projectJson, r3, random, scale3, sceneHead, stations, sub, transform, viewAt, writeFiles } from "./instances3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./terrain3d/", import.meta.url));

/** The tiles: a 2 × 2 grid, each 128 m a side on a heightmap of 129 samples (1 m cells; the quadtree has 4 × 4 leaf patches of 32 cells). */
export const TILE = Object.freeze({ size: 128, resolution: 129, count: 2, height: 30 });
/** The grid's samples a side: tiles share their edge samples. */
const GRID = TILE.size * TILE.count + 1;

/** The camera: 2.5 m over the ground at the middle of the south edge, looking along +Z, 10° down. */
export const CAMERA = { position: [128, 0, 6], pitch: 10, fieldOfView: 55, aspect: 16 / 9, near: 0.1 };

// --- the ground -------------------------------------------------------------------------------------------------------------

/** The ground's height in metres at world (x, z): broad hills, rolling swells, and ripples a few metres across (the detail a coarse patch loses). */
export function groundHeight(x, z) {
  return 11.5 + 6 * Math.sin(x / 41 + 0.7) * Math.cos(z / 53) + 4 * Math.sin((x + z) / 23) + 1.5 * Math.sin(x / 9.1 + z / 7.3) + 0.45 * Math.sin(x / 4.3 - z / 5.1) + 0.25 * Math.sin(z / 3.1 + x / 6.7);
}

/** The whole terrain's height samples (16-bit), `GRID` a side: row j along +z. */
function heightGrid() {
  const out = new Uint16Array(GRID * GRID);
  for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) out[j * GRID + i] = Math.max(0, Math.min(65535, Math.round((groundHeight(i, j) / TILE.height) * 65535)));
  return out;
}
const GRID_DATA = heightGrid();

/** The ground's height at world (x, z) as the engine reads it: bilinear over the 16-bit samples (`heightmap.ts` `sampleGrid`). */
export function groundAt(x, z) {
  const gx = Math.max(0, Math.min(GRID - 1, x)), gz = Math.max(0, Math.min(GRID - 1, z));
  const i = Math.min(Math.floor(gx), GRID - 2), j = Math.min(Math.floor(gz), GRID - 2), fx = gx - i, fz = gz - j, d = GRID_DATA, k = j * GRID + i;
  return (((d[k] + (d[k + 1] - d[k]) * fx) * (1 - fz) + (d[k + GRID] + (d[k + GRID + 1] - d[k + GRID]) * fx) * fz) / 65535) * TILE.height;
}
CAMERA.position[1] = r3(groundAt(CAMERA.position[0], CAMERA.position[2]) + 2.5);

/** The first layer's weight at world (x, z): 1 on grass, falling to 0 on the rocky patches (smooth, so the seams between tiles don't show). */
export function grassWeight(x, z) {
  const t = 0.5 + 0.5 * Math.sin(x / 29 + 1.3) * Math.cos(z / 23 - 0.4) + 0.25 * Math.sin(x / 11 + z / 13) - 0.1;
  const s = Math.max(0, Math.min(1, (t - 0.35) / 0.3));
  return 1 - s * s * (3 - 2 * s);
}

// --- PNG (16-bit grey and 8-bit RGBA, filter "up") ------------------------------------------------------------------------------

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/**
 * A PNG: `channels` 1 (greyscale) or 4 (RGBA), `depth` 8 or 16 bits, `samples` row by row (top row first). Every row but the
 * first is filtered "up", so smooth data deflates well. The terrain loader reads either (`engine/core/png.ts`).
 */
export function encodeSamples(width, height, channels, depth, samples) {
  const bpp = (channels * depth) / 8, stride = width * bpp, bytes = Buffer.alloc(height * stride);
  for (let i = 0; i < samples.length; i++) {
    if (depth === 16) bytes.writeUInt16BE(samples[i], i * 2);
    else bytes[i] = samples[i];
  }
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = y ? 2 : 0;
    for (let x = 0; x < stride; x++) raw[y * (stride + 1) + 1 + x] = (bytes[y * stride + x] - (y ? bytes[(y - 1) * stride + x] : 0)) & 0xff;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = channels === 1 ? 0 : 6;
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0))]);
}

/** A PNG this script wrote, read back: `{ width, height, channels, depth, samples, rgba }` (`rgba`: the unfiltered bytes, what two files are compared by). */
export async function decodeSamples(file) {
  const b = Buffer.from(file);
  if (b.compare(SIGNATURE, 0, 8, 0, 8) !== 0) throw new Error("not a PNG");
  let at = 8, width = 0, height = 0, depth = 0, colour = 0;
  const idat = [];
  while (at < b.length) {
    const length = b.readUInt32BE(at), type = b.toString("latin1", at + 4, at + 8), data = b.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") (width = data.readUInt32BE(0), (height = data.readUInt32BE(4)), (depth = data[8]), (colour = data[9]));
    else if (type === "IDAT") idat.push(data);
    at += 12 + length;
  }
  const channels = colour === 0 ? 1 : 4, bpp = (channels * depth) / 8, stride = width * bpp, raw = inflateSync(Buffer.concat(idat)), bytes = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter !== (y ? 2 : 0)) throw new Error(`row ${y} has filter ${filter}`);
    for (let x = 0; x < stride; x++) bytes[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + (y ? bytes[(y - 1) * stride + x] : 0)) & 0xff;
  }
  const samples = depth === 16 ? Array.from({ length: width * height * channels }, (_, i) => bytes.readUInt16BE(i * 2)) : Array.from(bytes);
  return { width, height, channels, depth, samples, rgba: bytes };
}

// --- the tiles' files ------------------------------------------------------------------------------------------------------------

/** A tile's name: `tile-<ix>-<iz>`. */
export const tileName = (ix, iz) => `tile-${ix}-${iz}`;
const KEYS = [[0, 0], [1, 0], [0, 1], [1, 1]];

/** A tile's height samples: its window of the global grid (its last row and column are its neighbours' first). */
function tileHeights(ix, iz) {
  const out = new Uint16Array(TILE.resolution * TILE.resolution);
  for (let j = 0; j < TILE.resolution; j++) for (let i = 0; i < TILE.resolution; i++) out[j * TILE.resolution + i] = GRID_DATA[(iz * TILE.size + j) * GRID + ix * TILE.size + i];
  return out;
}

/** A tile's splat map: red the grass layer's weight, green the rock layer's (they sum to 255), blue and alpha nothing. */
function tileSplat(ix, iz) {
  const out = new Uint8Array(TILE.resolution * TILE.resolution * 4);
  for (let j = 0; j < TILE.resolution; j++) {
    for (let i = 0; i < TILE.resolution; i++) {
      const g = Math.round(255 * grassWeight(ix * TILE.size + i, iz * TILE.size + j)), k = (j * TILE.resolution + i) * 4;
      out[k] = g;
      out[k + 1] = 255 - g;
    }
  }
  return out;
}

/** The layers' colour textures (64 × 64, drawn here from seeded noise, tiled): grass and rock. */
function layerTexture(kind) {
  const rnd = random(kind === "grass" ? 0x6a55 : 0x70c4), cell = [];
  for (let i = 0; i < 16 * 16; i++) cell.push(rnd());
  const noise = (x, y, f) => {
    const gx = (x / 64) * f, gy = (y / 64) * f, x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0;
    const at = (a, b) => cell[((b % 16) + 16) % 16 * 16 + (((a % 16) + 16) % 16)];
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
  };
  const out = new Uint8Array(64 * 64 * 4);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const n = 0.55 * noise(x, y, 8) + 0.3 * noise(x, y, 16) + 0.15 * rnd();
      const [r, g, b] = kind === "grass" ? [60 + 70 * n, 110 + 90 * n, 40 + 40 * n] : [105 + 80 * n, 98 + 72 * n, 90 + 62 * n];
      out.set([Math.round(r), Math.round(g), Math.round(b), 255], (y * 64 + x) * 4);
    }
  }
  return out;
}

/**
 * The grass every tile's first layer grows: still (wind 0), casting nothing. The tile at the screen's right, `WINDY`,
 * grows it swaying with the wind and casting, and stones on its second layer (core-frame task D17a part 2: a terrain's
 * details): one half of the picture holds what does not move and casts nothing, the other what does.
 */
export const GRASS = Object.freeze({ mesh: "builtin:grass", material: "", density: 6, minWeight: 0.35, scale: [0.8, 1.2], maxSlope: 32, alignToGround: 0.3, distance: 30, colors: ["#7fae4a", "#b9b565"], castShadows: false, wind: 0 });
/** The stones of `WINDY`'s rock: small cubes with the boulders' material, a few a square metre, casting, to 40 m. */
export const STONES = Object.freeze({ mesh: "builtin:cube", material: "asset:materials/boulder.material.json", density: 0.2, minWeight: 0.6, scale: [0.25, 0.5], maxSlope: 40, alignToGround: 1, distance: 40, colors: ["#ffffff", "#ffffff"], castShadows: true, wind: 0 });
/** The key of the tile whose details sway and cast: the near tile at x 128 to 256. */
export const WINDY = Object.freeze([1, 0]);
/** The wind: along +X (the screen's right), 4 m/s, gusts half as strong, a swell every 5 s. */
export const WIND = Object.freeze({ yaw: 90, strength: 4, turbulence: 0.5, pulseFrequency: 0.2 });

/** A tile's `myco.terrain@1` JSON (the key order `formatTerrain` writes). */
function tileTerrain(ix, iz) {
  const name = tileName(ix, iz), windy = ix === WINDY[0] && iz === WINDY[1];
  const rock = { albedo: "asset:textures/rock-mips.png", normal: "", mask: "", tiling: 4, tint: "#ffffff" };
  return {
    format: "myco.terrain@1",
    size: [TILE.size, TILE.size],
    height: TILE.height,
    heightmap: `asset:terrain/${name}.heightmap.png`,
    splat: [`asset:terrain/${name}.splat.png`],
    layers: [
      {
        albedo: "asset:textures/grass-mips.png",
        normal: "",
        mask: "",
        tiling: 6,
        tint: "#ffffff",
        details: [windy ? { ...GRASS, castShadows: true, wind: 1 } : { ...GRASS }],
      },
      windy ? { ...rock, details: [{ ...STONES }] } : rock,
    ],
    triplanarAngle: 45,
  };
}

// --- the outcrop: a terrain turned and scaled by its node -------------------------------------------------------------------

/**
 * The outcrop (CM3 seam S0j; the core's layout revision 13: a terrain follows its node's whole matrix): a fifth
 * terrain, no tile of the grid (a tile stands at its key × the size and its patches take its neighbours' levels: turning
 * one would break what the four are there to show). 8 × 8 m of its own with a 2.4 m height range, on 65 samples (2 × 2
 * leaf patches of 32 cells); its node turns it 35° about the up axis and tips its far edge 12° up, and scales it by
 * axis: 1.5 along its x, 1.25 up, 0.75 along its z, so it is 12 × 6 m on the ground with a mound 3 m tall. `centre` is
 * where the middle of its sheet (its own (4, 0, 4)) stands, `sink` metres under the ground there: 34 m from the camera,
 * inside the 40 m the harness's shadows reach, in the picture's right half. It grows grass that sways and casts, to
 * `grassDistance` (far enough that none of it fades where it stands).
 */
export const OUTCROP = Object.freeze({ name: "outcrop", size: 8, resolution: 65, height: 2.4, centre: [144, 36], sink: 0.4, rotation: [35, -12], scale: [1.5, 1.25, 0.75], grassDistance: 120 });

/** The outcrop's height, 0 to 1 of its range, at its own (u, v) metres: a mound off its middle with a ridge running from it, and ripples. */
export function outcropHeight(u, v) {
  // (in sixteenths of its side)
  const a = (u / OUTCROP.size) * 16, b = (v / OUTCROP.size) * 16;
  const mound = Math.exp(-((a - 9) ** 2 + (b - 7) ** 2) / 14);
  const ridge = 0.45 * Math.exp(-((b - 7 - 0.5 * (a - 9)) ** 2) / 3) * Math.max(0, Math.min(1, (9 - a) / 6));
  const ripples = 0.04 * Math.sin(a / 0.7) * Math.cos(b / 0.9);
  return Math.max(0, Math.min(1, 0.1 + 0.8 * Math.max(mound, ridge) + ripples));
}

/** The outcrop's height samples (16-bit), row j along its +z. */
function outcropHeights() {
  const n = OUTCROP.resolution, cell = OUTCROP.size / (n - 1), out = new Uint16Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out[j * n + i] = Math.round(outcropHeight(i * cell, j * cell) * 65535);
  return out;
}

/** The outcrop's splat map: rock where it is high, grass around (they sum to 255). */
function outcropSplat() {
  const n = OUTCROP.resolution, cell = OUTCROP.size / (n - 1), out = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const s = Math.max(0, Math.min(1, (outcropHeight(i * cell, j * cell) - 0.4) / 0.25)), rock = Math.round(255 * s * s * (3 - 2 * s)), k = (j * n + i) * 4;
      out[k] = 255 - rock;
      out[k + 1] = rock;
    }
  }
  return out;
}

/** The outcrop's `myco.terrain@1` JSON. */
function outcropTerrain() {
  return {
    format: "myco.terrain@1",
    size: [OUTCROP.size, OUTCROP.size],
    height: OUTCROP.height,
    heightmap: `asset:terrain/${OUTCROP.name}.heightmap.png`,
    splat: [`asset:terrain/${OUTCROP.name}.splat.png`],
    layers: [
      { albedo: "asset:textures/grass-mips.png", normal: "", mask: "", tiling: 4, tint: "#ffffff", details: [{ ...GRASS, distance: OUTCROP.grassDistance, castShadows: true, wind: 1 }] },
      { albedo: "asset:textures/rock-mips.png", normal: "", mask: "", tiling: 3, tint: "#ffffff" },
    ],
    triplanarAngle: 45,
  };
}

/** The outcrop's node as `place` reads one: where its own origin (its sheet's least x and z, height 0) stands, its turn and its scale. */
export function outcropNode() {
  const half = OUTCROP.size / 2, turned = { position: [0, 0, 0], rotation: OUTCROP.rotation, scale: OUTCROP.scale };
  const [cx, cz] = OUTCROP.centre, middle = place(turned, [half, 0, half]);
  return { position: [r3(cx - middle[0]), r3(groundAt(cx, cz) - OUTCROP.sink - middle[1]), r3(cz - middle[2])], rotation: OUTCROP.rotation, scale: OUTCROP.scale };
}

/** The outcrop's point at its own (u, v) metres, on its surface, in the world. */
export const outcropAt = (u, v) => place(outcropNode(), [u, outcropHeight(u, v) * OUTCROP.height, v]);

// --- materials and the scene ------------------------------------------------------------------------------------------------

const MATERIAL = "myco.material@1";

/** The material files: lit, opaque. */
export function materials() {
  const m = { boulder: { color: "#9a8f84", roughness: 0.9 }, post: { color: "#c0a060", roughness: 0.6 } };
  return Object.fromEntries(Object.entries(m).map(([name, fields]) => [`materials/${name}.material.json`, { format: MATERIAL, ...fields }]));
}

const CUBE = "builtin:cube", SPHERE = "builtin:sphere";
const SHAPE = { [CUBE]: "box", [SPHERE]: "ball" };

/**
 * The objects standing on the terrain: `{ id, name, mesh, material, position, rotation, scale, tests }`, in world space. Each
 * stands on the ground as the engine reads it (`groundAt`), so a caster's shadow falls on the relief.
 */
export function objects() {
  const out = [];
  const stand = (name, mesh, material, x, z, scale, lift, tests, rotation = [0, 0]) => out.push({ id: name, name, mesh, material, position: [r3(x), r3(groundAt(x, z) + lift), r3(z)], rotation, scale, casts: true, receives: true, tests });
  stand("near-block", CUBE, "boulder", 125, 15, [1.4, 1.4, 1.4], 0.55, "a 1.4 m block 9 m from the camera, on the nearest tile's finest patches", [30, 0]);
  stand("post", CUBE, "post", 123, 24, [0.8, 5, 0.8], 2.2, "a 5 m post: a long shadow across the relief");
  stand("boulder", SPHERE, "boulder", 134, 28, [2.4, 2.4, 2.4], 0.7, "a 2.4 m boulder");
  stand("mid-block", CUBE, "boulder", 114, 46, [3, 3, 3], 1.2, "a 3 m block 40 m out, where the tile's patches are coarser", [-20, 0]);
  stand("far-boulder", SPHERE, "boulder", 142, 70, [5, 5, 5], 1.8, "a 5 m boulder 64 m out, on the far tile's coarse patches");
  stand("far-post", CUBE, "post", 108, 96, [2, 14, 2], 6, "a 14 m post 90 m out, on the far tiles: a shadow in the farthest cascade");
  return out;
}

/** The scene file's JSON. */
export function scene() {
  const nodes = sceneHead(CAMERA);
  // The wind (a `WindZone` blows along its node's +Z, the same everywhere): what a detail kind with `wind` sways in.
  nodes.push({ id: "wind", name: "Wind", components: [transform([0, 0, 0], [WIND.yaw, 0]), { type: "engine.WindZone", data: { strength: WIND.strength, turbulence: WIND.turbulence, pulseFrequency: WIND.pulseFrequency } }] });
  for (const [ix, iz] of KEYS) {
    nodes.push({
      id: tileName(ix, iz),
      name: tileName(ix, iz),
      components: [
        transform([ix * TILE.size, 0, iz * TILE.size]),
        { type: "engine.Terrain", data: { terrain: `asset:terrain/${tileName(ix, iz)}.terrain.json`, castShadows: true, lodBias: 1, contributeGI: false, tile: [ix, iz] } },
      ],
    });
  }
  // The outcrop: a terrain on its own (no `tile`), turned and scaled by its node.
  const outcrop = outcropNode();
  nodes.push({
    id: OUTCROP.name,
    name: OUTCROP.name,
    components: [
      transform(outcrop.position, outcrop.rotation, outcrop.scale),
      { type: "engine.Terrain", data: { terrain: `asset:terrain/${OUTCROP.name}.terrain.json`, castShadows: true, lodBias: 1, contributeGI: false } },
    ],
  });
  for (const o of objects()) {
    nodes.push({ id: o.id, name: o.name, components: [transform(o.position, o.rotation, o.scale), { type: "engine.MeshRenderer", data: { mesh: o.mesh, material: `asset:materials/${o.material}.material.json`, castShadows: true, receiveShadows: true } }] });
  }
  return { format: "myco.scene@5", nodes };
}

/** project.json. */
export const project = () => projectJson("Render core fixture: terrain 3D");

// --- the levels of detail, estimated -----------------------------------------------------------------------------------------

const PATCH_CELLS = 32;

/**
 * The finest-cell grid of leaf levels one tile's patches would take for the eye at `eye` (world metres): this script's port
 * of `quadtree.ts` (`TerrainTree.update`'s error from the child grids, `PatchSelection.select`'s split on screen-space
 * error: a node splits while its error in metres times the view's pixels per metre, over its distance from the eye, is
 * over `threshold` pixels), without the balancing pass and the frustum cull. Each entry the level of the leaf over that
 * cell: 0 (the whole tile one patch) to the tree's depth (2). An estimate for the layout; the engine's selection decides.
 */
export function lodLevels(ix, iz, eye = CAMERA.position, { threshold = 2, height = 720, fov = CAMERA.fieldOfView } = {}) {
  const n = TILE.resolution, d = tileHeights(ix, iz), D = Math.round(Math.log2((n - 1) / PATCH_CELLS)), side = 1 << D;
  const index = (level, a, b) => ((1 << (2 * level)) - 1) / 3 + b * (1 << level) + a;
  const total = index(D + 1, 0, 0), min = new Float64Array(total), max = new Float64Array(total), error = new Float64Array(total);
  for (let level = D; level >= 0; level--) {
    const span = (n - 1) >> level;
    for (let b = 0; b < 1 << level; b++) {
      for (let a = 0; a < 1 << level; a++) {
        const id = index(level, a, b), sx = a * span, sz = b * span;
        if (level === D) {
          let lo = 65535, hi = 0;
          for (let j = sz; j <= sz + span; j++) for (let i = sx; i <= sx + span; i++) (lo = Math.min(lo, d[j * n + i]), (hi = Math.max(hi, d[j * n + i])));
          [min[id], max[id], error[id]] = [lo / 65535, hi / 65535, 0];
          continue;
        }
        let lo = Infinity, hi = -Infinity, err = 0;
        for (let c = 0; c < 4; c++) {
          const child = index(level + 1, a * 2 + (c & 1), b * 2 + (c >> 1));
          [lo, hi, err] = [Math.min(lo, min[child]), Math.max(hi, max[child]), Math.max(err, error[child])];
        }
        const step = span / PATCH_CELLS, half = step >> 1;
        let dev = 0;
        for (let j = sz; j <= sz + span; j += half) {
          const oddZ = (j - sz) % step !== 0, j0 = oddZ ? j - half : j, j1 = oddZ ? j + half : j;
          for (let i = sx; i <= sx + span; i += half) {
            const oddX = (i - sx) % step !== 0;
            if (!oddX && !oddZ) continue;
            const i0 = oddX ? i - half : i, i1 = oddX ? i + half : i;
            dev = Math.max(dev, Math.abs(d[j * n + i] - (d[j0 * n + i0] + d[j0 * n + i1] + d[j1 * n + i0] + d[j1 * n + i1]) * 0.25));
          }
        }
        [min[id], max[id], error[id]] = [lo, hi, err + dev / 65535];
      }
    }
  }
  const out = new Uint8Array(side * side), ppm = height / (2 * Math.tan((fov * Math.PI) / 360));
  const local = [eye[0] - ix * TILE.size, eye[1], eye[2] - iz * TILE.size];
  const walk = (level, a, b) => {
    const id = index(level, a, b), span = (n - 1) >> level;
    let split = false;
    if (level < D) {
      const x0 = a * span, x1 = x0 + span, z0 = b * span, z1 = z0 + span, y0 = min[id] * TILE.height, y1 = max[id] * TILE.height;
      const dist = Math.hypot(local[0] < x0 ? x0 - local[0] : local[0] > x1 ? local[0] - x1 : 0, local[1] < y0 ? y0 - local[1] : local[1] > y1 ? local[1] - y1 : 0, local[2] < z0 ? z0 - local[2] : local[2] > z1 ? local[2] - z1 : 0);
      split = (error[id] * TILE.height * ppm) / Math.max(dist, 1e-3) > threshold;
    }
    if (split) for (let c = 0; c < 4; c++) walk(level + 1, a * 2 + (c & 1), b * 2 + (c >> 1));
    else {
      const w = side >> level;
      for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) out[(b * w + j) * side + a * w + i] = level;
    }
  };
  walk(0, 0, 0);
  return out;
}

/** The whole terrain's grid of leaf levels (`TILE.count × 4` cells a side) and the tile edges' level differences. */
export function lodMap(eye = CAMERA.position) {
  const side = 4, n = side * TILE.count, grid = new Uint8Array(n * n);
  for (const [ix, iz] of KEYS) {
    const levels = lodLevels(ix, iz, eye);
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) grid[(iz * side + j) * n + ix * side + i] = levels[j * side + i];
  }
  const seams = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      for (const [di, dj] of [[1, 0], [0, 1]]) {
        if (i + di >= n || j + dj >= n) continue;
        const a = grid[j * n + i], b = grid[(j + dj) * n + i + di];
        if (a !== b) seams.push({ at: [i, j], to: [i + di, j + dj], difference: Math.abs(a - b), betweenTiles: Math.floor(i / side) !== Math.floor((i + di) / side) || Math.floor(j / side) !== Math.floor((j + dj) / side) });
      }
    }
  }
  return { grid, side: n, seams };
}

// --- the layout check ----------------------------------------------------------------------------------------------------------

/** The outcrop's summit, in its own (u, v) metres: the highest of its samples. */
export function outcropSummit() {
  const n = OUTCROP.resolution, cell = OUTCROP.size / (n - 1);
  let best = [0, 0], high = -1;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (outcropHeight(i * cell, j * cell) > high) (high = outcropHeight(i * cell, j * cell)), (best = [i * cell, j * cell]);
  return best;
}

/**
 * Where the outcrop fails at `stations`: a corner of its sheet or its summit outside the frame; a summit the ground
 * hides from the camera, or one that does not stand clear of the ground; a sheet all under the ground or all over it
 * (it is meant to rise out of the ground: one edge up, one down); an object of the scene standing in it; or a node whose
 * turn and scale would not show (no turn about each axis, or two axes scaled alike). Returns sentences.
 */
export function outcropProblems(sts = stations(), margin = 0.03, outcrop = OUTCROP, node = outcropNode()) {
  const problems = [], size = outcrop.size, at = (u, v) => place(node, [u, outcropHeight(u, v) * outcrop.height, v]);
  const sheet = [[0, 0], [size, 0], [0, size], [size, size]].map(([u, v]) => place(node, [u, 0, v]));
  const [su, sv] = outcropSummit(), summit = at(su, sv);
  for (const s of sts) {
    const v = viewAt(s, CAMERA);
    sheet.forEach((p, i) => v.inFrame(p, margin) || problems.push(`${s.name}: the outcrop's corner ${i} leaves the frame`));
    if (!v.inFrame(summit, margin)) problems.push(`${s.name}: the outcrop's summit leaves the frame`);
  }
  // The sight line from the camera to the summit, and to the middle of the sheet's near half, clears the tiles' ground.
  for (const [what, p] of [["summit", summit], ["near slope", at(size / 2, size / 4)]]) {
    for (let k = 1; k < 64; k++) {
      const q = add(CAMERA.position, scale3(sub(p, CAMERA.position), k / 64));
      if (groundAt(q[0], q[2]) > q[1]) {
        problems.push(`the ground hides the outcrop's ${what} from the camera`);
        break;
      }
    }
  }
  if (summit[1] - groundAt(summit[0], summit[2]) < 2) problems.push(`the outcrop's summit stands ${r3(summit[1] - groundAt(summit[0], summit[2]))} m over the ground: under 2`);
  const clear = sheet.map((p) => p[1] - groundAt(p[0], p[2]));
  if (Math.max(...clear) < 0.5 || Math.min(...clear) > -0.5) problems.push(`the outcrop's sheet does not rise out of the ground: its corners stand ${clear.map(r3).join(", ")} m off it`);
  // No object of the scene stands in its box on the ground, and it hides no object's upper half from the camera: no
  // point of the sight lines to an object's middle and to its top is under its surface (the point in the outcrop's
  // own metres, by its three axes, which stand square to each other).
  const xs = sheet.map((p) => p[0]), zs = sheet.map((p) => p[2]);
  const origin = place(node, [0, 0, 0]), axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((e) => sub(place(node, e), origin));
  const own = (p) => axes.map((e) => (e[0] * (p[0] - origin[0]) + e[1] * (p[1] - origin[1]) + e[2] * (p[2] - origin[2])) / (e[0] * e[0] + e[1] * e[1] + e[2] * e[2]));
  for (const o of objects()) {
    if (o.position[0] > Math.min(...xs) - 2 && o.position[0] < Math.max(...xs) + 2 && o.position[2] > Math.min(...zs) - 2 && o.position[2] < Math.max(...zs) + 2) problems.push(`${o.name} stands in the outcrop's box`);
    const hidden = (target) => {
      for (let k = 1; k < 256; k++) {
        const [u, h, v] = own(add(CAMERA.position, scale3(sub(target, CAMERA.position), k / 256)));
        if (u >= 0 && u <= size && v >= 0 && v <= size && h <= outcropHeight(u, v) * outcrop.height + 0.25) return true;
      }
      return false;
    };
    if (hidden(o.position) || hidden(place(o, [0, 0.5, 0]))) problems.push(`the outcrop hides ${o.name} from the camera`);
  }
  const [yaw, pitch] = node.rotation, [sx, sy, sz] = node.scale;
  if (Math.abs(yaw) < 10 || Math.abs(pitch) < 5) problems.push("the outcrop is not turned about two axes");
  if (Math.min(Math.abs(sx - sy), Math.abs(sy - sz), Math.abs(sx - sz)) < 0.2) problems.push("the outcrop's axes are not each scaled apart from the others");
  return problems;
}

/**
 * Where the layout fails at `stations`: an object with a corner outside the frame (with `margin` to spare), a caster whose
 * top's shadow on the ground at its foot falls outside the frame, an object that sinks into the ground or floats clear of
 * it, a camera under the ground, or levels of detail that are all one level, or none of whose neighbouring patches differ,
 * or none across a tile's edge. Returns sentences.
 */
export function layoutProblems(list = objects(), sts = stations(), margin = 0.03) {
  const problems = [];
  for (const s of sts) {
    const v = viewAt(s, CAMERA);
    for (const o of list) {
      if (!corners(SHAPE[o.mesh]).map((c) => place(o, c)).every((p) => v.inFrame(p, margin))) problems.push(`${s.name}: ${o.name} leaves the frame`);
      const top = place(o, [0, 0.5, 0]), ground = groundAt(top[0], top[2]);
      const tip = add(top, scale3(SUN_TRAVELS, (top[1] - ground) / -SUN_TRAVELS[1]));
      if (!v.inFrame([tip[0], groundAt(tip[0], tip[2]), tip[2]], margin)) problems.push(`${s.name}: the shadow of ${o.name}'s top is outside the frame`);
    }
  }
  for (const o of list) {
    const low = Math.min(...corners(SHAPE[o.mesh]).map((c) => place(o, c)[1] - groundAt(place(o, c)[0], place(o, c)[2])));
    if (SHAPE[o.mesh] === "box" && (low > 1.5 || low < -2.5)) problems.push(`${o.name} stands ${r3(low)} m off the ground`);
  }
  if (CAMERA.position[1] < groundAt(CAMERA.position[0], CAMERA.position[2]) + 1) problems.push("the camera is under the ground");
  problems.push(...outcropProblems(sts, margin));
  const { grid, seams } = lodMap();
  const levels = new Set(grid);
  if (levels.size < 2) problems.push(`every patch is at one level (${[...levels]}): near and far tiles must differ`);
  if (!seams.length) problems.push("no neighbouring patches differ in level: nothing for a seam to show");
  if (!seams.some((x) => x.betweenTiles)) problems.push("no patches differ in level across a tile's edge");
  const near = lodLevels(0, 0), far = lodLevels(1, 1);
  if (!(Math.max(...near) > Math.max(...far))) problems.push(`the nearest tile's finest level (${Math.max(...near)}) is not finer than the farthest tile's (${Math.max(...far)})`);
  return problems;
}

// --- the files ----------------------------------------------------------------------------------------------------------------

/** Every file the script makes: project path → its text or bytes. */
export function files() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  for (const [ix, iz] of KEYS) {
    const name = tileName(ix, iz);
    out.set(`terrain/${name}.terrain.json`, json(tileTerrain(ix, iz)));
    out.set(`terrain/${name}.heightmap.png`, encodeSamples(TILE.resolution, TILE.resolution, 1, 16, tileHeights(ix, iz)));
    out.set(`terrain/${name}.splat.png`, encodeSamples(TILE.resolution, TILE.resolution, 4, 8, tileSplat(ix, iz)));
  }
  out.set(`terrain/${OUTCROP.name}.terrain.json`, json(outcropTerrain()));
  out.set(`terrain/${OUTCROP.name}.heightmap.png`, encodeSamples(OUTCROP.resolution, OUTCROP.resolution, 1, 16, outcropHeights()));
  out.set(`terrain/${OUTCROP.name}.splat.png`, encodeSamples(OUTCROP.resolution, OUTCROP.resolution, 4, 8, outcropSplat()));
  for (const kind of ["grass", "rock"]) {
    out.set(`textures/${kind}-mips.png`, encodeSamples(64, 64, 4, 8, layerTexture(kind)));
    out.set(`textures/${kind}-mips.png.meta.json`, json({ format: "myco.import@1", wrap: "repeat", filter: "linear", mipmaps: true }));
  }
  return out;
}

/** The files under `dir` that differ from what the script makes (a PNG is compared by its samples). */
export const differences = (dir = FIXTURE_DIR) => differencesOf(files(), dir, decodeSamples);

export async function main(argv) {
  const problems = layoutProblems();
  if (problems.length) {
    console.error(`[terrain3d] the layout does not hold:\n  ${problems.slice(0, 30).join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[terrain3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  writeFiles(files(), FIXTURE_DIR);
  console.log(`[terrain3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
