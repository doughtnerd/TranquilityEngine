// Lays out the tech demo's outdoor base (milestone M1: stations 1 and 10, docs/design/techdemo/plan.md §2): writes
// scenes/main.scene.json and the scan prefabs in prefabs/nature/. Run by hand, never by the build:
//
//   node samples/techdemo/tools/scene.mjs
//
// It reads the bay's height function (bay.mjs) to set cliffs, rocks and trees on the ground. It is the M1 layout's
// starting point: once the scene is edited by hand (or later milestones add their stations to it), don't re-run it
// over those edits; place new things in the editor or as prefabs instead.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SEA, TERRAIN, heightAt } from "./bay.mjs";
import { SAMPLE, valueNoise } from "./lib.mjs";

const FORMAT = "myco.scene@6";
const D = Math.PI / 180;
const round = (v, k = 4) => +v.toFixed(k);

/** A quaternion [x, y, z, w] from yaw (degrees about +Y, 0 = facing +Z), then pitch and roll (degrees). */
function quat(yaw, pitch = 0, roll = 0) {
  // Euler ZXY, as the engine's Quaternion.euler: roll about Z, then pitch about X, then yaw about Y.
  const [cy, sy] = [Math.cos((yaw * D) / 2), Math.sin((yaw * D) / 2)];
  const [cx, sx] = [Math.cos((pitch * D) / 2), Math.sin((pitch * D) / 2)];
  const [cz, sz] = [Math.cos((roll * D) / 2), Math.sin((roll * D) / 2)];
  // q = qY * qX * qZ
  const x = cy * sx * cz + sy * cx * sz;
  const y = sy * cx * cz - cy * sx * sz;
  const z = cy * cx * sz - sy * sx * cz;
  const w = cy * cx * cz + sy * sx * sz;
  return [round(x, 6), round(y, 6), round(z, 6), round(w, 6)];
}

const transform = (position, rotation = [0, 0, 0, 1], scale) => ({ type: "engine.Transform", data: { position: position.map((v) => round(v, 3)), rotation, ...(scale ? { scale: [scale, scale, scale] } : {}) } });

// --- Prefabs: one per scan, holding its renderer, LOD group and occlusion role ----------------------------------------

const SCANS = {
  coastal_cliff_01: { occlusion: "occluder", fade: 0.5 },
  coastal_cliff_02: { occlusion: "occluder", fade: 0.5 },
  coast_rocks_01: { occlusion: "auto", fade: 0.4 },
  coast_rocks_02: { occlusion: "auto", fade: 0.4 },
  coast_land_rocks_02: { occlusion: "occluder", fade: 0.4 },
  sand_rocks_small_01: { occlusion: "occludee", fade: 0.3 },
  island_tree_01: { occlusion: "occludee", fade: 0.4 },
};
const prefabDir = join(SAMPLE, "prefabs", "nature");
mkdirSync(prefabDir, { recursive: true });
for (const [name, s] of Object.entries(SCANS)) {
  const prefab = {
    format: FORMAT,
    nodes: [
      {
        id: name,
        name: name.replace(/(^|_)(\w)/g, (_, sep, c) => (sep ? " " : "") + c.toUpperCase()),
        components: [
          { type: "engine.Transform", data: {} },
          // Static: they shadow and bounce light in the bake, and are lit by the light probes (their LOD levels have no
          // lightmap of their own; Unity's Receive GI: Light Probes).
          { type: "engine.MeshRenderer", data: { mesh: `asset:models/${name}.glb`, castShadows: true, receiveShadows: true, occlusion: s.occlusion, contributeGI: true, receiveGI: "lightProbes" } },
          { type: "engine.LODGroup", data: { fade: "crossfade", fadeDuration: s.fade } },
        ],
      },
    ],
  };
  writeFileSync(join(prefabDir, `${name}.prefab.json`), JSON.stringify(prefab, null, 2) + "\n");
}

// --- Placement ------------------------------------------------------------------------------------------------------

const nodes = [];
const instance = (id, name, prefab, position, rotation, scale, parent) =>
  nodes.push({
    id,
    name,
    prefab: `prefabs/nature/${prefab}.prefab.json`,
    ...(parent ? { parent } : {}),
    overrides: [
      { name },
      { component: "engine.Transform", field: "position", value: position.map((v) => round(v, 3)) },
      { component: "engine.Transform", field: "rotation", value: rotation },
      { component: "engine.Transform", field: "scale", value: [round(scale, 3), round(scale, 3), round(scale, 3)] },
    ],
  });
const group = (id, name) => nodes.push({ id, name, components: [{ type: "engine.Transform", data: {} }] });

/** The shore (height 0) along a ray from `center` at `angle` degrees (0 = +Z, clockwise seen from above), and the outward direction there. */
function shoreAlong(center, angle) {
  const dx = Math.sin(angle * D), dz = Math.cos(angle * D);
  let r = 0;
  while (heightAt(center[0] + dx * r, center[1] + dz * r) > 0 && r < 600) r += 0.5;
  const x = center[0] + dx * r, z = center[1] + dz * r;
  // Outward: down the slope (the height gradient's opposite).
  const e = 2;
  const gx = heightAt(x + e, z) - heightAt(x - e, z), gz = heightAt(x, z + e) - heightAt(x, z - e);
  const len = Math.hypot(gx, gz) || 1;
  return { x, z, nx: -gx / len, nz: -gz / len };
}
const yawToward = (nx, nz) => Math.atan2(nx, nz) / D;

// Sea cliffs round both headlands: the scans' faces (their +Z) turned out to sea, their feet below the waterline.
group("cliffs", "Cliffs");
let k = 0;
for (const [center, from, to, step] of [
  [[-110, 195], 205, 345, 14],
  [[-80, -190], 195, 335, 16],
]) {
  for (let a = from; a <= to; a += step) {
    const s = shoreAlong(center, a);
    const long = k % 4 === 1;
    const scan = long ? "coastal_cliff_01" : "coastal_cliff_02";
    const scale = long ? 0.85 : 1.55 + 0.15 * Math.sin(k * 2.3);
    instance(`cliff-${k}`, `Sea Cliff ${k + 1}`, scan, [s.x + s.nx * 2.5, -2.2 - (k % 2) * 0.6, s.z + s.nz * 2.5], quat(yawToward(s.nx, s.nz) + Math.sin(k * 1.7) * 6, -4), scale, "cliffs");
    k++;
  }
}

// Sea stacks off the south headland (a scanned boulder stood on end), and rock shelves where headlands meet the beach.
group("rocks", "Rocks");
const stacks = [
  [-262, -196, 20, 2.6],
  [-281, -164, 115, 2.1],
  [-246, -238, 230, 2.3],
  [-298, -212, 300, 1.7],
];
// The boulder's long axis (its z, about 10.4 m) stands up after a 90° pitch; its origin is then mid-height.
stacks.forEach(([x, z, yaw, scale], i) => instance(`stack-${i}`, `Sea Stack ${i + 1}`, "coast_land_rocks_02", [x, 3 + 2 * scale, z], quat(yaw, 90, 8 * i), scale, "rocks"));
/** The first x west of `fromX` along row z where the ground drops below the sea. */
const shoreWestOf = (fromX, z) => {
  let x = fromX;
  while (heightAt(x, z) > 0 && x > -500) x -= 0.5;
  return x;
};
const shelves = [
  ["coast_rocks_01", -118, 35, 1, 14],
  ["coast_rocks_02", 112, 160, 1, 12],
  ["coast_rocks_02", -150, 250, 0.8, 10],
];
shelves.forEach(([scan, z, yaw, scale, out], i) => instance(`shelf-${i}`, `Rock Shelf ${i + 1}`, scan, [shoreWestOf(60, z) - out, -0.6, z], quat(yaw), scale, "rocks"));
const rnd = valueNoise(77).noise;
for (let i = 0; i < 9; i++) {
  const z = -70 + i * 17 + 6 * rnd(i, 3);
  let x = shoreWestOf(60, z) + 6 + 8 * Math.abs(rnd(i, 9));
  while (heightAt(x, z) < 0.5) x += 0.5;
  instance(`pebbles-${i}`, `Beach Rocks ${i + 1}`, "sand_rocks_small_01", [x, heightAt(x, z) - 0.1, z], quat(rnd(i, 1) * 180), 0.8 + 0.5 * Math.abs(rnd(i, 5)), "rocks");
}

// Clifftop meadow (station 10): a copse of trees on the north headland.
/** The trunk's flare radius per unit of scale (island_tree_01's base is about 0.9 m across at scale 1). */
const TRUNK_RADIUS = 0.45;
/**
 * A pivot height that roots a tree on a slope (the meadow reaches 22–26°): the lowest ground on a ring of 12 points
 * under its trunk, less 0.2 m, so no side of the flare floats above the ground.
 */
const rootedY = (x, z, radius) => {
  let low = heightAt(x, z);
  for (let k = 0; k < 12; k++) low = Math.min(low, heightAt(x + radius * Math.cos((k * Math.PI) / 6), z + radius * Math.sin((k * Math.PI) / 6)));
  return low - 0.2;
};
group("meadow", "Clifftop Meadow");
for (let i = 0; i < 14; i++) {
  const a = i * 137.5 * D, r = 9 + 5.5 * Math.sqrt(i);
  const x = -95 + Math.cos(a) * r * 1.4, z = 215 + Math.sin(a) * r;
  const scale = 2.3 + 0.5 * rnd(i, 13);
  instance(`tree-${i}`, `Tree ${i + 1}`, "island_tree_01", [x, rootedY(x, z, TRUNK_RADIUS * scale), z], quat(rnd(i, 21) * 180), scale, "meadow");
}

// --- The world: camera, sun, sky, fog, terrain, sea ------------------------------------------------------------------

const camera = {
  id: "camera",
  name: "Main Camera",
  components: [
    transform([60, 55, -150], quat(-50, 7)),
    { type: "engine.Camera", data: { projection: "perspective", fieldOfView: 55, near: 0.3, far: 6000, occlusionCulling: true } },
    {
      type: "engine.PostProcessing",
      data: {
        toneMapping: "agx",
        exposureMode: "automatic",
        exposureCompensation: 0,
        autoExposureMin: 4,
        autoExposureMax: 15,
        autoExposureLowPercent: 40,
        autoExposureHighPercent: 95,
        adaptationSpeedUp: 2,
        adaptationSpeedDown: 1,
        bloom: true,
        bloomIntensity: 0.6,
        bloomThreshold: 0.9,
        bloomRadius: 0.8,
        ambientOcclusion: true,
        aoIntensity: 1.4,
        aoRadius: 1.5,
        contrast: 0.06,
        saturation: 0.08,
        vignette: true,
        vignetteDarkness: 0.35,
        vignetteOffset: 0.6,
        depthOfField: false,
        focusDistance: 60,
        focusRange: 40,
        screenSpaceReflections: true,
        ssrIntensity: 1,
        ssrMaxDistance: 120,
        ssrThickness: 0.6,
        screenSpaceGI: true,
        ssgiIntensity: 0.8,
        ssgiRadius: 6,
      },
    },
    { type: "techdemo.FreeFlyCamera", data: { yaw: -50, pitch: -7, speed: 18 } },
  ],
};

const sun = {
  id: "sun",
  name: "Sun",
  components: [
    // The sky's sun 6° up in the west: the light shines east and slightly down. Its rotation places the sky's sun (ADR 0539).
    transform([0, 120, 0], quat(90, 6)),
    {
      type: "engine.Light",
      data: { type: "directional", unit: "lux", intensity: 12000, color: [1, 0.86, 0.7, 1], sun: true, castShadows: true, shadowArea: 250, shadowQuality: "pcss", lightSize: 0.53, shadowSoftness: 0.3, contactShadows: true, contactShadowLength: 0.4, volumetricIntensity: 1.2 },
    },
  ],
};

const environment = {
  id: "environment",
  name: "Sky and Environment",
  components: [
    { type: "engine.Transform", data: {} },
    { type: "engine.Environment", data: { map: "asset:skies/golden-hour.sky.json", intensity: 1, skybox: true } },
    { type: "engine.Sky", data: { timeOfDay: -1, daySpeed: 0 } },
  ],
};

const fog = {
  id: "fog",
  name: "Fog",
  components: [
    { type: "engine.Transform", data: {} },
    {
      type: "engine.Fog",
      data: {
        mode: "exponential",
        colorMode: "lit", // ADR 0701: the fog is lit by the sun and sky (the scene is lit in lux)
        color: [0.86, 0.68, 0.52, 1],
        density: 0.0009, // 0.0006 × √2.2: ADR 0708 took away Babylon's 2.2 power on the fog factor, which this was tuned under
        affectsSkybox: true,
        skyboxFog: 0.3,
        heightFog: true,
        heightFogDensity: 0.005, // a 200 m mean free path at sea level: haze on the far water (0.012, 80 m, drowned the bay; 0.0025 showed none)
        heightFogBase: 0,
        heightFogFalloff: 0.07,
        volumetric: true,
        volumetricDistance: 180,
        albedo: [1, 0.93, 0.84, 1],
        anisotropy: 0.6,
        ambient: 0.8,
        temporal: true,
        volumetricSampling: "jitteredSupersampled",
        noise: 0.35,
        noiseScale: 30,
        wind: [1.5, 0, 0.4],
      },
    },
  ],
};

// Sea mist banks: low, flat ellipsoids drifting at the cliffs' feet.
const mist = [
  ["mist-south", "Mist Bank (South Stacks)", [-255, 3, -205], [2.2, 0.18, 1.2], 45, 0.025],
  ["mist-north", "Mist Bank (North Cliffs)", [-235, 4, 235], [2.6, 0.16, 1], 50, 0.02],
  ["mist-sea", "Mist Bank (Open Sea)", [-520, 6, 40], [4, 0.12, 2.5], 70, 0.012],
].map(([id, name, position, scale, radius, density]) => ({
  id,
  name,
  parent: "fog",
  components: [
    { type: "engine.Transform", data: { position, scale } },
    { type: "engine.FogVolume", data: { density, color: [1, 0.9, 0.8, 1], falloff: 1, radius, noise: 0.6, noiseScale: 14, wind: [1.2, 0, 0.3] } },
  ],
}));

const terrain = {
  id: "terrain",
  name: "Bay Terrain",
  components: [
    transform(TERRAIN.origin),
    { type: "engine.Terrain", data: { terrain: "asset:terrain/bay.terrain.json", castShadows: true, lodBias: 1 } },
    { type: "engine.TerrainCollider", data: {} },
  ],
};

// The sea breeze (ADR 0761): blows onshore, east (the node's forward turned 90° from +Z), swaying the terrain's plants.
const wind = {
  id: "wind",
  name: "Sea Breeze",
  components: [transform([0, 20, 0], quat(90)), { type: "engine.WindZone", data: { strength: 3, turbulence: 0.5, pulseFrequency: 0.2 } }],
};

const sea = {
  id: "sea",
  name: "Sea",
  components: [
    transform(SEA.center),
    {
      type: "engine.WaterSurface",
      data: {
        size: SEA.size,
        resolution: SEA.resolution,
        // A calm swell rolling in from the open sea (west, +X travel) with crossing chop.
        waves: [
          { direction: 0, wavelength: 42, steepness: 0.1, speed: 0 },
          { direction: -18, wavelength: 25, steepness: 0.09, speed: 0 },
          { direction: 22, wavelength: 15, steepness: 0.08, speed: 0 },
          { direction: -55, wavelength: 10, steepness: 0.06, speed: 0 },
        ],
        waveScale: 1,
        deepColor: [0.03, 0.15, 0.22, 1],
        shallowColor: [0.15, 0.45, 0.47, 1],
        foamColor: [0.96, 0.94, 0.9, 1],
        foamAmount: 0.35,
        normalDetail: 0.6,
        roughness: 0.06,
        reflectivity: 0.7,
        interaction: "auto",
        farWakes: true,
        depthMap: "asset:scenes/main.water/sea.waterdepth",
        shoreResolution: SEA.shoreResolution,
        shoreFoam: 2.5,
        contactFoam: 0.5,
      },
    },
  ],
};

// Viewpoints for the stations this milestone covers (the fly-through and the station system use them later).
const viewpoints = [
  { id: "station-1", name: "Station 1: Bay Overview", components: [transform([60, 55, -150], quat(-50, 7))] },
  { id: "station-10", name: "Station 10: Clifftop Meadow", components: [transform([-40, heightAt(-40, 190) + 6, 190], quat(-75, 4))] },
];
const viewpointGroup = { id: "viewpoints", name: "Viewpoints", components: [{ type: "engine.Transform", data: {} }] };
for (const v of viewpoints) v.parent = "viewpoints";

const scene = {
  format: FORMAT,
  settings: { physics: "3d" },
  nodes: [camera, sun, environment, fog, ...mist, terrain, wind, sea, ...nodes, viewpointGroup, ...viewpoints],
};
writeFileSync(join(SAMPLE, "scenes", "main.scene.json"), JSON.stringify(scene, null, 2) + "\n");
console.log(`main.scene.json: ${scene.nodes.length} nodes (${k} sea cliffs)`);
