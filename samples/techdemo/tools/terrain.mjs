// The bay's terrain and the sea's shore map (docs/design/techdemo/plan.md §2.1). Run by hand, never by the build:
//
//   node samples/techdemo/tools/terrain.mjs
//
// Writes, from one seeded height function:
// - terrain/bay.heightmap.png: 513² 16-bit greyscale heights (ADR 0689 §2), and terrain/bay.splat.png: the RGBA8 weights
//   of the four layers (sand, grass, cliff rock, mossy ground) from height, slope and noise;
// - terrain/bay.terrain.json: the asset (1024 m square, 160 m of height range, the node sits at y = -45 so 0 is sea level);
// - scenes/main.water/sea.waterdepth: the sea's shore map (ADR 0663 §2), built from the same heights with the engine's
//   own `buildWaterDepthMap` (bundled from src/ with esbuild). The editor's "Bake shoreline" only casts against
//   MeshRenderers, so it would miss the terrain; this bake stands in for it.
//
// Sculpt by hand afterwards in the editor if wanted; re-running this tool overwrites the heights.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { SEA, TERRAIN, heightAt } from "./bay.mjs";
import { REPO, SAMPLE, encodePng, lerp, smoothstep, valueNoise } from "./lib.mjs";

const { fbm } = valueNoise(1871);

// --- Heights and splat ----------------------------------------------------------------------------------------------

const n = TERRAIN.resolution;
const cell = TERRAIN.size / (n - 1);
const heights = new Float64Array(n * n);
for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = heightAt(TERRAIN.origin[0] + i * cell, TERRAIN.origin[2] + j * cell);

const grey = new Uint16Array(n * n);
for (let k = 0; k < n * n; k++) grey[k] = Math.round(Math.min(1, Math.max(0, (heights[k] - TERRAIN.origin[1]) / TERRAIN.height)) * 65535);

const splat = new Uint8Array(n * n * 4);
for (let j = 0; j < n; j++) {
  for (let i = 0; i < n; i++) {
    const h = heights[j * n + i];
    const hx = heights[j * n + Math.min(n - 1, i + 1)] - heights[j * n + Math.max(0, i - 1)];
    const hz = heights[Math.min(n - 1, j + 1) * n + i] - heights[Math.max(0, j - 1) * n + i];
    const slope = (Math.atan(Math.hypot(hx, hz) / (2 * cell)) * 180) / Math.PI;
    const x = TERRAIN.origin[0] + i * cell, z = TERRAIN.origin[2] + j * cell;
    const patch = fbm(x / 18 + 40, z / 18, 4);
    const rock = smoothstep(30, 42, slope);
    const sand = (1 - smoothstep(2.6 + 1.2 * patch, 4.5 + 1.2 * patch, h)) * (1 - rock);
    const moss = (1 - rock) * (1 - sand) * Math.max(smoothstep(16, 30, slope), smoothstep(0.1, 0.45, patch) * 0.8);
    const grass = Math.max(0, 1 - rock - sand - moss);
    const sum = sand + grass + rock + moss || 1;
    const o = (j * n + i) * 4;
    splat[o] = Math.round((sand / sum) * 255);
    splat[o + 1] = Math.round((grass / sum) * 255);
    splat[o + 2] = Math.round((rock / sum) * 255);
    splat[o + 3] = 255 - splat[o] - splat[o + 1] - splat[o + 2];
  }
}

const terrainDir = join(SAMPLE, "terrain");
mkdirSync(terrainDir, { recursive: true });
writeFileSync(join(terrainDir, "bay.heightmap.png"), encodePng(n, n, 1, 16, grey));
writeFileSync(join(terrainDir, "bay.splat.png"), encodePng(n, n, 4, 8, splat));

const layer = (id, tiling) => ({ albedo: `asset:textures/terrain/${id}_color.jpg`, normal: `asset:textures/terrain/${id}_normal.jpg`, mask: `asset:textures/terrain/${id}_height.jpg`, tiling, tint: "#ffffff" });
// Plants (ADR 0761): grown by the layers' weights near the camera. Built-in grass blades everywhere grass is, tufts,
// flowers among them; ferns and shrubs on the mossy ground. The model plants are hundreds of triangles each.
const model = (name) => `asset:models/${name}.glb`;
// Poly Haven's plant packs lay several variants out in a row: each detail draws one (`#mesh`, in its node's space, so
// it stands at the instance's origin), as Unreal's grass varieties and Unity's detail prototypes each name one mesh. Each
// kind is a draw per 64 m chunk and pass, so a few kinds, dense, rather than many sparse ones.
const part = (name, mesh) => `${model(name)}#${mesh}`;
const GRASS_DETAILS = [
  { mesh: "builtin:grass", density: 6, minWeight: 0.35, scale: [0.7, 1.25], maxSlope: 32, alignToGround: 0.4, distance: 45, colors: ["#7a9a3e", "#c2b061"], wind: 1 },
  { mesh: part("grass_medium_01", "grass_medium_01_mid_a_LOD0"), density: 0.08, minWeight: 0.5, scale: [0.8, 1.3], maxSlope: 28, alignToGround: 0.3, distance: 40, wind: 0.8 },
  { mesh: part("grass_medium_01", "grass_medium_01_large_c_LOD0"), density: 0.03, minWeight: 0.5, scale: [0.8, 1.3], maxSlope: 28, alignToGround: 0.3, distance: 40, wind: 0.8 },
  { mesh: part("flower_gazania", "flower_gazania_d_LOD0"), density: 0.04, minWeight: 0.6, scale: [0.9, 1.4], maxSlope: 25, alignToGround: 0.3, distance: 30, wind: 0.6 },
];
const MOSS_DETAILS = [
  { mesh: part("fern_02", "fern_02_a"), density: 0.08, minWeight: 0.45, scale: [0.7, 1.2], maxSlope: 35, alignToGround: 0.5, distance: 45, wind: 0.7 },
  { mesh: part("fern_02", "fern_02_b"), density: 0.06, minWeight: 0.45, scale: [0.7, 1.2], maxSlope: 35, alignToGround: 0.5, distance: 45, wind: 0.7 },
  { mesh: part("shrub_03", "shrub_03_a"), density: 0.015, minWeight: 0.5, scale: [0.8, 1.3], maxSlope: 30, alignToGround: 0.2, distance: 60, wind: 0.4 },
];

const terrain = {
  format: "myco.terrain@1",
  size: [TERRAIN.size, TERRAIN.size],
  height: TERRAIN.height,
  heightmap: "asset:terrain/bay.heightmap.png",
  splat: ["asset:terrain/bay.splat.png"],
  layers: [layer("Ground054", 5), { ...layer("Grass004", 3.5), details: GRASS_DETAILS }, layer("Rock064", 10), { ...layer("Ground037", 4.5), details: MOSS_DETAILS }],
  triplanarAngle: 38,
};
writeFileSync(join(terrainDir, "bay.terrain.json"), JSON.stringify(terrain, null, 2) + "\n");

// --- The sea's shore map --------------------------------------------------------------------------------------------

const bundle = await build({ entryPoints: [join(REPO, "src/engine/render/water/depthMap.ts")], bundle: true, format: "esm", platform: "node", write: false, logLevel: "error" });
const { buildWaterDepthMap, encodeWaterDepthMap } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

/** Bilinear terrain height (above sea level) at world (x, z), or null off the terrain (open water). */
function terrainHeight(x, z) {
  const gx = (x - TERRAIN.origin[0]) / cell, gz = (z - TERRAIN.origin[2]) / cell;
  if (gx < 0 || gz < 0 || gx > n - 1 || gz > n - 1) return null;
  const i = Math.min(n - 2, Math.floor(gx)), j = Math.min(n - 2, Math.floor(gz));
  const fx = gx - i, fz = gz - j;
  const h = (a, b) => heights[b * n + a];
  return lerp(lerp(h(i, j), h(i + 1, j), fx), lerp(h(i, j + 1), h(i + 1, j + 1), fx), fz);
}

const map = buildWaterDepthMap({
  size: SEA.size,
  resolution: SEA.shoreResolution,
  groundAt: (lx, lz) => terrainHeight(lx + SEA.center[0], lz + SEA.center[2]) ?? null,
  hash: "techdemo-tools-terrain",
});
const waterDir = join(SAMPLE, "scenes", "main.water");
mkdirSync(waterDir, { recursive: true });
writeFileSync(join(waterDir, "sea.waterdepth"), encodeWaterDepthMap(map));

let land = 0, lo = Infinity, hi = -Infinity;
for (const v of heights) (land += v > 0 ? 1 : 0), (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
console.log(`terrain: ${n}², heights ${lo.toFixed(1)}..${hi.toFixed(1)} m, ${((100 * land) / heights.length).toFixed(0)}% land; shore map ${SEA.shoreResolution}², ${map.impactPoints.length} impact points`);
