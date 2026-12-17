// Builds the tavern, real-time (milestone M5, docs/design/techdemo/plan.md §2.2 station 7). Run by hand, never by the
// build, after life.mjs (it reuses the brazier's fire effect, its crackle, the coals material, the townsfolk figure and
// the chimney smoke prefab):
//
//   node samples/techdemo/tools/tavern.mjs
//
// It writes:
// - the tavern prefab: a room of cubes and cylinders (stone plinth, polished plank floor for SSR, whitewashed walls with
//   three west windows the low sun shines through, beams, a crow-stepped gable roof, a hearth, a bar with shelves and
//   bottles, tables, stools and barrels); every static mesh contributes to GI (lightmap-ready);
// - its lighting: a LightProbeVolume baked when the scene loads, a box-projected reflection probe, an area light in each
//   window, an IES-profiled spot over the bar (a generated LM-63 file), the hearth's flickering light, fog volumes in
//   the window shafts and a faint room haze; every light's bakeMode is mixed or baked (the bake itself is the next step);
// - candle and lantern prefabs (point lights) placed on the tables, the bar and the beams;
// - sound: walls and windows as audio occluders on the "Walls" layer, a "room" reverb zone, the hearth's crackle, the
//   room's murmur, and a fiddler playing a generated jig (diegetic music, a spatial source on the Music bus);
// - scene nodes with ids starting "t-" (re-running replaces them), the sun's bakeMode, and its block of LICENSES.md.
import { heightAt } from "./bay.mjs";
import { AUDIO_RATE, C, ID, T, Tool, babble, cube, cylinder, inst, loopCrossfade, mesh, n, placement, qAxis, r3, ref, seeded, sphere, viewQ, wav, yawQ } from "./scenekit.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SAMPLE } from "./lib.mjs";

const tool = new Tool("tavern", "t-");
const scene = JSON.parse(readFileSync(join(SAMPLE, "scenes/main.scene.json"), "utf8"));
if (!scene.nodes.some((x) => x.id === "l-market-life")) throw new Error("run life.mjs first: the tavern reuses its fire, figure and smoke");

// The site: east of the cargo yard, south-west of the square. Its floor sits above the highest ground under it.
const CX = 45, CZ = -28, HALF_X = 7, HALF_Z = 6;
let groundMax = -Infinity, groundMin = Infinity;
for (let x = CX - HALF_X - 1; x <= CX + HALF_X + 1; x += 0.5)
  for (let z = CZ - HALF_Z - 1; z <= CZ + HALF_Z + 1; z += 0.5) {
    const h = heightAt(x, z);
    groundMax = Math.max(groundMax, h);
    groundMin = Math.min(groundMin, h);
  }
const FLOOR = r3(Math.ceil((groundMax + 0.15) * 20) / 20);
for (const x of scene.nodes.filter((nd) => /^v-house-\d+$/.test(nd.id))) {
  const { pos } = placement(x);
  if (Math.abs(pos[0] - CX) < HALF_X + 5 && Math.abs(pos[2] - CZ) < HALF_Z + 5) throw new Error(`the tavern site overlaps ${x.id}`);
}

// =====================================================================================================================
// Materials
// =====================================================================================================================

const M = {
  floor: tool.material("tavern_floor", { pbr: "Planks037A", shader: "physical", color: "#8a5a3a", roughness: 0.3, clearcoat: 0.75, clearcoatRoughness: 0.05, tiling: [5, 4] }),
  plaster: tool.material("tavern_plaster", { pbr: "Plaster001", color: "#efe0c4", tiling: [4, 1.5] }),
  stone: tool.material("tavern_stone", { pbr: "Bricks105", color: "#cfc4b6", tiling: [6, 1.5] }),
  beam: tool.material("tavern_beam", { pbr: "Wood098", color: "#4a3324", tiling: [1, 6] }),
  wood: tool.material("tavern_wood", { pbr: "Wood098", color: "#6b4a33", tiling: [2, 1] }),
  barTop: tool.material("tavern_bar_top", { pbr: "Wood098", shader: "physical", color: "#5a3a26", roughness: 0.25, clearcoat: 0.9, clearcoatRoughness: 0.04, tiling: [4, 1] }),
  roof: tool.material("tavern_roof", { pbr: "RoofingTiles013A", color: "#9a5440", tiling: [6, 8] }),
  glass: tool.material("tavern_glass", { shader: "physical", color: "#e6eee4", roughness: 0.04, metalness: 0, transmission: 0.92, ior: 1.5, thickness: 0.01 }),
  bottle: tool.material("tavern_bottle", { shader: "physical", color: "#3f6b45", roughness: 0.08, metalness: 0, transmission: 0.6, ior: 1.5, thickness: 0.05 }),
  bottleAmber: tool.material("tavern_bottle_amber", { shader: "physical", color: "#9a5a1c", roughness: 0.08, metalness: 0, transmission: 0.6, ior: 1.5, thickness: 0.05 }),
  wax: tool.material("candle_wax", { color: "#efe6d0", roughness: 0.6 }),
  flame: tool.material("candle_flame", { color: "#ffe2b0", roughness: 1, emission: "#ffb060", emissionIntensity: 12000 }),
  iron: tool.material("lantern_iron", { pbr: "Metal049A", color: "#3a332d", tiling: [1, 1] }),
  glow: tool.material("lantern_glow", { color: "#ffe2b0", roughness: 0.4, emission: "#ffc070", emissionIntensity: 20000 }),
  barrel: tool.material("tavern_barrel", { pbr: "Wood098", color: "#7a5234", tiling: [2, 1] }),
  coals: "coals", // life.mjs's
};
tool.writeMaterials();

/** A static mesh: lightmapped (contributes to GI) once the bake runs. */
const solid = (meshRef, material, scaleShare = 1) => mesh(meshRef, material, { contributeGI: true, ...(scaleShare !== 1 ? { lightmapScale: scaleShare } : {}) });
const box = (material, share) => solid("builtin:cube", material, share);
const cyl = (material, share) => solid("builtin:cylinder", material, share);
/** A wall or window: blocks sound on the "Walls" layer (audio.json's occlusion layer). */
const wall = (occluder) => [C("engine.BoxCollider", { layer: "Walls" }), C("engine.AudioOccluder", { material: occluder })];

// =====================================================================================================================
// The room (prefab, local frame: origin on the floor's centre, +X east, +Z north toward the square)
// =====================================================================================================================

const IN_X = 6.6, IN_Z = 5.6, H = 3.6, WT = 0.4, TOP = H + 0.25; // interior half-sizes, ceiling height, wall thickness, wall top
const OUT_X = IN_X + WT, OUT_Z = IN_Z + WT;
const WX = -(IN_X + WT / 2); // the west wall's centre line
const WINDOWS = [-3.4, 0, 3.4], WIN_W = 1.2, SILL = 0.9, LINTEL = 2.4;
const DOOR = { x0: 2.4, x1: 3.6, h: 2.2 };
const HEARTH_X = IN_X - 0.35;

const room = [];
const add = (id, name, parent, components) => room.push(n(id, name, parent, components));
const part = (id, name, parent, pos, scale, components, rot = ID) => add(id, name, parent, [T(pos, rot, scale), ...components]);

add("tavern", "The Anchor Tavern", null, [
  T(),
  C("engine.AudioReverbZone", { shape: "box", center: [0, H / 2, 0], size: [2 * IN_X, H, 2 * IN_Z], preset: "room", wet: 0.6, blendDistance: 0.6, priority: 10 }),
  C("engine.AudioZone", { sound: "asset:audio/tavern/murmur.wav", heard: "inside", feather: 1.5, volume: -9, width: 2 * IN_X, depth: 2 * IN_Z, bottom: 0, top: H }),
]);

// Light probes and reflections, both captured when the scene loads (refresh onLoad); the probe grid at 1 m, its bottom and
// top layers 10 cm off the floor and ceiling: a probe on a surface is in or out of the room by a rounding.
add("probes", "Light Probes", "tavern", [T([0, H / 2, 0]), C("engine.LightProbeVolume", { size: [2 * IN_X, H - 0.2, 2 * IN_Z], spacing: 1, bounces: 2, refresh: "baked", bakedData: "asset:scenes/main.probes/probes.lpv", normalBias: 0.3, blendDistance: 0.5 })]);
add("reflections", "Reflection Probe", "tavern", [T([0, 1.4, 0]), C("engine.ReflectionProbe", { size: [2 * IN_X, H, 2 * IN_Z], intensity: 1, refresh: "baked", bakedMap: "asset:scenes/main.probes/tavern.env", boxProjection: true, blendDistance: 0.4 })]);

// Shell.
add("shell", "Shell", "tavern", [T()]);
part("plinth", "Stone Plinth", "shell", [0, -1.55, 0], [2 * OUT_X + 0.2, 3, 2 * OUT_Z + 0.2], [box(M.stone, 0.5)]);
part("floor", "Polished Floor", "shell", [0, -0.05, 0], [2 * IN_X, 0.1, 2 * IN_Z], [box(M.floor, 1.5)]);
part("ceiling", "Ceiling", "shell", [0, H + 0.125, 0], [2 * IN_X, 0.25, 2 * IN_Z], [box(M.plaster, 0.6)]);
for (let i = 0; i < 5; i++) part(`beam-${i}`, `Beam ${i + 1}`, "shell", [-5 + 2.5 * i, H - 0.15, 0], [0.26, 0.3, 2 * IN_Z], [box(M.beam)]);
part("wall-east", "East Wall", "shell", [IN_X + WT / 2, TOP / 2, 0], [WT, TOP, 2 * OUT_Z], [box(M.plaster), ...wall("concrete")]);
part("wall-south", "South Wall", "shell", [0, TOP / 2, -(IN_Z + WT / 2)], [2 * IN_X, TOP, WT], [box(M.plaster), ...wall("concrete")]);
// North wall, round the door.
part("wall-north-w", "North Wall (west)", "shell", [(-IN_X + DOOR.x0) / 2, TOP / 2, IN_Z + WT / 2], [DOOR.x0 + IN_X, TOP, WT], [box(M.plaster), ...wall("concrete")]);
part("wall-north-e", "North Wall (east)", "shell", [(IN_X + DOOR.x1) / 2, TOP / 2, IN_Z + WT / 2], [IN_X - DOOR.x1, TOP, WT], [box(M.plaster), ...wall("concrete")]);
part("wall-north-lintel", "Door Lintel", "shell", [(DOOR.x0 + DOOR.x1) / 2, (DOOR.h + TOP) / 2, IN_Z + WT / 2], [DOOR.x1 - DOOR.x0, TOP - DOOR.h, WT], [box(M.plaster), ...wall("concrete")]);
// The door stands open (no collider: sound comes through the doorway).
add("door", "Door", "shell", [T([DOOR.x0 + 0.04, 0, IN_Z + WT + 0.04], yawQ(-100))]);
part("door-leaf", "Door Leaf", "door", [(DOOR.x1 - DOOR.x0) / 2, DOOR.h / 2, 0], [DOOR.x1 - DOOR.x0, DOOR.h - 0.02, 0.06], [box(M.wood)]);
// West wall: a band below the sills, one above the lintels, piers between three windows.
part("wall-west-low", "West Wall (below sills)", "shell", [WX, SILL / 2, 0], [WT, SILL, 2 * OUT_Z], [box(M.plaster), ...wall("concrete")]);
part("wall-west-high", "West Wall (above windows)", "shell", [WX, (LINTEL + TOP) / 2, 0], [WT, TOP - LINTEL, 2 * OUT_Z], [box(M.plaster), ...wall("concrete")]);
const edges = [-OUT_Z, ...WINDOWS.flatMap((z) => [z - WIN_W / 2, z + WIN_W / 2]), OUT_Z];
for (let i = 0; i < edges.length; i += 2) {
  const z0 = edges[i], z1 = edges[i + 1];
  part(`wall-west-pier-${i / 2}`, `West Wall Pier ${i / 2 + 1}`, "shell", [WX, (SILL + LINTEL) / 2, (z0 + z1) / 2], [WT, LINTEL - SILL, z1 - z0], [box(M.plaster), ...wall("concrete")]);
}
// The shafts and the room's haze only read right lit and shadowed: volumetric-only (ADR 0712), or on tiers without
// volumetric fog the analytic copies filled the room with the sky's light.
WINDOWS.forEach((z, i) => {
  const id = `window-${i}`;
  add(id, `Window ${i + 1}`, "shell", [T([WX, (SILL + LINTEL) / 2, z])]);
  part(`${id}-glass`, "Glass", id, [0, 0, 0], [0.03, LINTEL - SILL, WIN_W], [mesh("builtin:cube", M.glass), ...wall("glass")]);
  part(`${id}-mullion`, "Mullion", id, [0.03, 0, 0], [0.05, LINTEL - SILL, 0.06], [box(M.beam)]);
  part(`${id}-transom`, "Transom", id, [0.03, 0.2, 0], [0.05, 0.06, WIN_W], [box(M.beam)]);
  part(`${id}-sill`, "Sill", id, [WT / 2 + 0.05, -(LINTEL - SILL) / 2 - 0.03, 0], [0.3, 0.06, WIN_W + 0.2], [box(M.wood)]);
});

// Roof: two pitched slabs between crow-stepped gables, and the hearth's chimney stack.
const PITCH = 40, EAVE = OUT_X + 0.4, RISE = EAVE * Math.tan((PITCH * Math.PI) / 180);
const SLAB = Math.hypot(EAVE, RISE);
add("roof", "Roof", "tavern", [T()]);
for (const side of [-1, 1])
  part(`roof-${side < 0 ? "west" : "east"}`, `Roof (${side < 0 ? "west" : "east"})`, "roof", [(side * EAVE) / 2, TOP + RISE / 2 + 0.12, 0], [SLAB, 0.24, 2 * OUT_Z - 0.3], [box(M.roof, 0.5)], qAxis([0, 0, 1], -side * PITCH));
for (const [end, z] of [["south", -(IN_Z + WT / 2)], ["north", IN_Z + WT / 2]]) {
  const steps = 6, stepH = (RISE + 0.6) / steps;
  for (let s = 0; s < steps; s++) {
    const y = s * stepH, w = Math.max(1.0, 2 * OUT_X * (1 - (y + stepH) / (RISE + 0.6)) + 0.9);
    part(`gable-${end}-${s}`, `Gable (${end}) step ${s + 1}`, "roof", [0, TOP + y + stepH / 2, z], [w, stepH, WT], [box(M.stone, 0.5)]);
  }
}
part("chimney", "Chimney Stack", "roof", [OUT_X - 0.1, (TOP + RISE + 2) / 2, 0], [1.0, TOP + RISE + 2, 1.6], [box(M.stone, 0.5)]);
const CHIMNEY_TOP = TOP + RISE + 2;

// The hearth on the east wall: cheeks, a lintel to the ceiling, a hearthstone, coals, the fire, its light and crackle.
add("hearth", "Hearth", "tavern", [T([HEARTH_X, 0, 0])]);
part("hearth-cheek-s", "Cheek (south)", "hearth", [0, 0.6, -1.0], [0.7, 1.2, 0.4], [box(M.stone)]);
part("hearth-cheek-n", "Cheek (north)", "hearth", [0, 0.6, 1.0], [0.7, 1.2, 0.4], [box(M.stone)]);
part("hearth-breast", "Chimney Breast", "hearth", [0, (1.2 + H) / 2, 0], [0.7, H - 1.2, 2.4], [box(M.stone)]);
part("hearth-stone", "Hearthstone", "hearth", [-0.35, 0.04, 0], [1.4, 0.08, 2.8], [box(M.stone)]);
part("hearth-coals", "Coals", "hearth", [0.05, 0.12, 0], [0.5, 0.1, 1.2], [mesh("builtin:cube", M.coals)]);
add("hearth-fire", "Fire", "hearth", [
  T([0.05, 0.15, 0]),
  C("engine.ParticleSystem", { effect: "asset:effects/brazier_fire.particles.json" }),
]);
add("hearth-light", "Firelight", "hearth", [
  T([-0.5, 0.7, 0]),
  C("engine.Light", { type: "point", unit: "lumen", intensity: 1100, color: [1, 0.55, 0.25, 1], range: 10, castShadows: true, shadowQuality: "pcf", volumetricIntensity: 0.8, bakeMode: "mixed" }),
  C("techdemo.Flicker", { amount: 0.25, speed: 7 }),
]);
add("hearth-crackle", "Crackle", "hearth", [T([-0.2, 0.5, 0]), C("engine.AudioSource", { clip: "asset:audio/market/brazier_crackle.wav", loop: true, volume: 0.6, playOnAwake: true, spatial: true, minDistance: 1, maxDistance: 14, rolloff: "inverse", output: "SFX", dopplerLevel: 0 })]);

// The bar along the south wall: counter, polished top, back shelves with bottles, barrels.
add("bar", "Bar", "tavern", [T([1.4, 0, -IN_Z + 1.5])]);
part("bar-counter", "Counter", "bar", [0, 0.52, 0], [5.2, 1.04, 0.6], [box(M.wood)]);
part("bar-top", "Bar Top", "bar", [0, 1.07, 0.04], [5.4, 0.06, 0.75], [box(M.barTop, 2)]);
part("bar-foot", "Foot Rail", "bar", [0, 0.18, 0.42], [5.0, 0.05, 0.05], [box(M.iron)]);
for (const [s, y] of [[0, 1.3], [1, 1.85], [2, 2.4]]) part(`shelf-${s}`, `Shelf ${s + 1}`, "bar", [0, y, -1.3], [4.6, 0.05, 0.3], [box(M.wood)]);
const rand = seeded(77);
let bottles = 0;
for (const y of [1.3, 1.85, 2.4])
  for (let x = -2.1; x <= 2.1; x += 0.28 + rand() * 0.12) {
    const h = 0.24 + rand() * 0.1;
    part(`bottle-${bottles}`, `Bottle ${++bottles}`, "bar", [r3(x), r3(y + 0.025 + h / 2), -1.3 + (rand() - 0.5) * 0.1], [0.07, h, 0.07], [mesh("builtin:cylinder", rand() < 0.5 ? M.bottle : M.bottleAmber)]);
  }
for (const [i, [x, z]] of [[-5.6, -4.9], [-5.0, -4.9], [-5.3, -4.3], [4.8, -4.9]].entries()) {
  part(`barrel-${i}`, `Barrel ${i + 1}`, "tavern", [x, 0.45, z], [0.6, 0.9, 0.6], [cyl(M.barrel)]);
  part(`barrel-${i}-hoop`, "Hoop", `barrel-${i}`, [0, 0.3, 0], [1.03, 0.04, 1.03], [cylinder(M.iron)]);
}

// Tables and stools.
const TABLES = [[-3.6, -1.6], [-3.6, 2.4], [-0.4, 0.8], [2.6, 2.6]];
TABLES.forEach(([x, z], i) => {
  const id = `table-${i}`;
  add(id, `Table ${i + 1}`, "tavern", [T([x, 0, z])]);
  part(`${id}-top`, "Top", id, [0, 0.76, 0], [1.1, 0.05, 1.1], [cyl(M.barTop)]);
  part(`${id}-leg`, "Leg", id, [0, 0.37, 0], [0.12, 0.74, 0.12], [cyl(M.wood)]);
  part(`${id}-foot`, "Foot", id, [0, 0.02, 0], [0.6, 0.04, 0.6], [cyl(M.wood)]);
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * 2 * Math.PI + i;
    part(`${id}-stool-${k}`, `Stool ${k + 1}`, id, [r3(0.85 * Math.cos(a)), 0.23, r3(0.85 * Math.sin(a))], [0.36, 0.46, 0.36], [cyl(M.wood)]);
  }
});
// Stools along the bar.
for (let k = 0; k < 5; k++) part(`bar-stool-${k}`, `Bar Stool ${k + 1}`, "tavern", [r3(-0.6 + k * 1.0), 0.36, -IN_Z + 2.35], [0.34, 0.72, 0.34], [cyl(M.wood)]);

// Window light: an area light in each window facing in (east, the node's +Z), and a fog shaft along the sun's beam.
const SUN_DIP = 6; // the sun is due west, 6° up: its beam runs east and slightly down
WINDOWS.forEach((z, i) => {
  add(`window-light-${i}`, `Window Light ${i + 1}`, "tavern", [
    T([-IN_X + 0.02, (SILL + LINTEL) / 2, z], yawQ(90)),
    C("engine.Light", { type: "area", unit: "nits", intensity: 1600, color: [1, 0.78, 0.55, 1], width: WIN_W, height: LINTEL - SILL, volumetricIntensity: 1.5, bakeMode: "mixed" }),
  ]);
  add(`shaft-${i}`, `Light Shaft ${i + 1}`, "tavern", [
    T([-IN_X + 2.6, (SILL + LINTEL) / 2 - 0.25, z], qAxis([0, 0, 1], -SUN_DIP), [2.6, 0.75, 0.6]),
    C("engine.FogVolume", { density: 0.35, color: [1, 0.86, 0.68, 1], falloff: 1.5, radius: 1, noise: 0.6, noiseScale: 0.8, wind: [0.05, 0.02, 0], volumetricOnly: true }),
  ]);
});
add("haze", "Room Haze", "tavern", [T([0, H / 2, 0], ID, [IN_X, H / 2, IN_Z]), C("engine.FogVolume", { density: 0.05, color: [1, 0.9, 0.78, 1], falloff: 0.5, radius: 1, noise: 0.4, noiseScale: 2, wind: [0.02, 0.01, 0.01], volumetricOnly: true }), C("techdemo.IndoorFog", { size: [2 * IN_X, H, 2 * IN_Z], factor: 0.05, fadeSeconds: 0 })]);

// The IES-profiled spot over the bar, pointing down (the node's +Z turned to -Y).
add("bar-spot", "Bar Spot (IES)", "tavern", [
  T([1.4, H - 0.35, -IN_Z + 1.5], qAxis([1, 0, 0], 90)),
  C("engine.Light", { type: "spot", unit: "lumen", intensity: 900, color: [1, 0.82, 0.6, 1], range: 8, spotAngle: 80, spotSoftness: 0.3, iesProfile: "asset:lights/tavern_bar.ies", castShadows: true, shadowQuality: "pcss", sourceRadius: 0.05, bakeMode: "mixed" }),
]);
part("bar-spot-fixture", "Fixture", "bar-spot", [0, 0, -0.08], [0.22, 0.22, 0.16], [mesh("builtin:cylinder", M.iron)], qAxis([1, 0, 0], 90));

const tavernPrefab = tool.prefab("tavern/tavern", room, "station 7: the tavern room (shapes, probes, area/IES/point lights, fog shafts, audio occluders and reverb; lightmap-ready)");

// A candle (flickering point light, mixed) and a lantern (steady oil lamp, baked).
const candlePrefab = tool.prefab("tavern/candle", [
  n("candle", "Candle", null, [T()]),
  n("wax", "Wax", "candle", [T([0, 0.07, 0], ID, [0.05, 0.14, 0.05]), cylinder(M.wax)]),
  n("flame", "Flame", "candle", [T([0, 0.165, 0], ID, [0.018, 0.04, 0.018]), sphere(M.flame, { castShadows: false })]),
  n("light", "Candlelight", "candle", [
    T([0, 0.2, 0]),
    C("engine.Light", { type: "point", unit: "lumen", intensity: 60, color: [1, 0.66, 0.36, 1], range: 3.5, bakeMode: "mixed" }),
    C("techdemo.Flicker", { amount: 0.18, speed: 11 }),
  ]),
], "station 7: a candle (a flickering point light, bakeMode mixed)");
const lanternPrefab = tool.prefab("tavern/lantern", [
  n("lantern", "Lantern", null, [T()]),
  n("chain", "Chain", "lantern", [T([0, 0.35, 0], ID, [0.02, 0.5, 0.02]), cylinder(M.iron)]),
  n("cap", "Cap", "lantern", [T([0, 0.08, 0], ID, [0.2, 0.05, 0.2]), cylinder(M.iron)]),
  n("glass", "Glass", "lantern", [T([0, -0.06, 0], ID, [0.14, 0.22, 0.14]), cube(M.glow, { castShadows: false })]),
  n("base", "Base", "lantern", [T([0, -0.19, 0], ID, [0.2, 0.04, 0.2]), cylinder(M.iron)]),
  n("light", "Lamplight", "lantern", [T([0, -0.06, 0]), C("engine.Light", { type: "point", unit: "lumen", intensity: 280, color: [1, 0.72, 0.42, 1], range: 6, castShadows: false, volumetricIntensity: 0.6, bakeMode: "baked" })]),
], "station 7: a hanging lantern (a steady point light, bakeMode baked)");

// The fiddler: the townsfolk figure (idle, looking at the camera) with the jig as a spatial source on the Music bus.
const fiddlerPrefab = tool.prefab("tavern/fiddler", [
  n("figure", "Fiddler", null, [
    T(),
    C("engine.Skeleton", { skeleton: "asset:models/RiggedFigure.glb#Skeleton" }),
    C("engine.Animator", { graph: "asset:graphs/townsfolk.animgraph.json", cullingMode: "always", lodMetric: "distance", lodEvery2: 40, lodEvery4: 80, rigCullDistance: 60, ikTargets: ["look"], ikTargetNodes: [null] }),
  ]),
  n("body", "Body", "figure", [T([0, 0, 0], ID, 1.15), C("engine.SkinnedMeshRenderer", { mesh: "asset:models/RiggedFigure.glb", material: "asset:materials/townsfolk_plum.material.json", castShadows: true })]),
  n("fiddle", "Fiddle", "figure", [
    T([0, 1.25, 0.25]),
    C("engine.AudioSource", { clip: "asset:audio/tavern/fiddle_jig.wav", loop: true, volume: 0.8, playOnAwake: true, spatial: true, minDistance: 1.5, maxDistance: 30, rolloff: "inverse", output: "Music", dopplerLevel: 0, occlusion: true }),
  ]),
], "station 7: the fiddler (Animator idle with look-at; the jig is diegetic, a spatial source on the Music bus)");

// =====================================================================================================================
// The IES profile (LM-63-2002, generated): a downlight with a bright ring at 35° and a soft edge, for the bar
// =====================================================================================================================

const vertical = Array.from({ length: 19 }, (_, i) => i * 5);
const candela = vertical.map((a) => Math.round(420 * Math.exp(-(((a - 35) / 16) ** 2)) + 260 * Math.exp(-((a / 22) ** 2)) + (a < 85 ? 12 : 0)));
const ies = [
  "IESNA:LM-63-2002",
  "[TEST] Generated by tools/tavern.mjs (no source data)",
  "[MANUFAC] Golden Hour Harbour tech demo",
  "[LUMCAT] TAVERN-BAR-1",
  "[LUMINAIRE] Bar downlight, bright ring at 35 degrees, axially symmetric",
  "TILT=NONE",
  `1 900 1.0 ${vertical.length} 1 1 2 0.12 0.12 0.08`,
  "1.0 1.0 15",
  vertical.join(" "),
  "0",
  candela.join(" "),
  "",
].join("\n");
tool.write("lights/tavern_bar.ies", ies, "IES profile (LM-63, generated by tools/tavern.mjs)");

// =====================================================================================================================
// Sound (generated, no source data): the fiddler's jig and the room's murmur
// =====================================================================================================================

/** A bowed-string voice: band-limited sawtooth through body resonances, a bow attack and delayed vibrato. */
function fiddle(out, start, dur, midi, gain) {
  const f0 = 440 * 2 ** ((midi - 69) / 12);
  const first = Math.floor(start * AUDIO_RATE), len = Math.floor((dur + 0.06) * AUDIO_RATE);
  const amps = [];
  for (let h = 1; h * f0 < 6000; h++) {
    const f = h * f0;
    amps.push((1 / h) * (1 + 1.6 * Math.exp(-(((f - 470) / 120) ** 2)) + 1.2 * Math.exp(-(((f - 2900) / 700) ** 2)) + 0.5 * Math.exp(-(((f - 1150) / 220) ** 2))));
  }
  let phase = 0;
  for (let i = 0; i < len && first + i < out.length; i++) {
    const t = i / AUDIO_RATE;
    const vib = 1 + 0.004 * Math.min(1, Math.max(0, (t - 0.12) / 0.15)) * Math.sin(2 * Math.PI * 5.6 * t);
    phase += (2 * Math.PI * f0 * vib) / AUDIO_RATE;
    const env = Math.min(1, t / 0.025) * (0.85 + 0.15 * Math.exp(-t * 8)) * Math.min(1, Math.max(0, (dur + 0.06 - t) / 0.06));
    let v = 0;
    for (let h = 0; h < amps.length; h++) v += amps[h] * Math.sin((h + 1) * phase);
    out[first + i] += gain * env * v;
  }
}
/** A foot tapping on the boards. */
function tap(out, start, gain) {
  const first = Math.floor(start * AUDIO_RATE);
  for (let i = 0; i < 0.09 * AUDIO_RATE && first + i < out.length; i++) {
    const t = i / AUDIO_RATE;
    out[first + i] += gain * Math.exp(-t * 45) * Math.sin(2 * Math.PI * (95 - 300 * t) * t);
  }
}
// An original jig in D (6/8): 16 bars of six quavers, 0 continuing the note before.
const TUNE = [
  [62, 66, 69, 74, 69, 66], [67, 71, 74, 71, 67, 64], [66, 69, 74, 78, 76, 74], [73, 69, 64, 69, 0, 0],
  [62, 66, 69, 74, 69, 66], [67, 71, 74, 76, 74, 71], [69, 74, 78, 76, 73, 69], [74, 0, 69, 74, 0, 0],
  [78, 76, 74, 76, 74, 73], [74, 71, 67, 71, 0, 67], [76, 74, 73, 74, 73, 71], [73, 69, 64, 69, 0, 0],
  [78, 76, 74, 76, 78, 79], [81, 78, 74, 79, 76, 73], [74, 73, 71, 69, 67, 64], [62, 0, 0, 62, 0, 0],
];
const QUAVER = 60 / 112 / 3, TAIL = 0.5;
const tuneLength = TUNE.length * 6 * QUAVER;
const jig = new Float32Array(Math.ceil((tuneLength + TAIL) * AUDIO_RATE));
const notes = TUNE.flat();
for (let i = 0; i < notes.length; i++) {
  if (!notes[i]) continue;
  let k = 1;
  while (i + k < notes.length && notes[i + k] === 0) k++;
  fiddle(jig, i * QUAVER, k * QUAVER - 0.01, notes[i], 1);
}
for (let b = 0; b < TUNE.length * 2; b++) tap(jig, b * 3 * QUAVER, b % 2 ? 2.2 : 3.2);
// A quiet open-string drone under it (D and A).
for (let bar = 0; bar < TUNE.length; bar++) for (const m of [50, 57]) fiddle(jig, bar * 6 * QUAVER, 6 * QUAVER - 0.02, m, 0.12);
tool.write("audio/tavern/fiddle_jig.wav", wav(loopCrossfade(Array.from(jig), TAIL), 0.6), "sound: generated jig for fiddle, foot taps and drone (tools/tavern.mjs, no source data)");

// The room's murmur: overlapping babble of several voices, quiet and low.
{
  const r = seeded(4242), seconds = 14;
  const murmur = new Float32Array(seconds * AUDIO_RATE);
  for (let v = 0; v < 9; v++) {
    let t = r() * 1.5;
    while (t < seconds - 1.5) {
      t = babble(murmur, r, { start: t, count: 4 + Math.floor(r() * 6), pitch: 95 + r() * 110, gain: 0.25 + r() * 0.2 });
      t += 0.6 + r() * 2.2;
    }
  }
  // Low-pass: voices through a busy room.
  let y = 0;
  for (let i = 0; i < murmur.length; i++) murmur[i] = y += 0.25 * (murmur[i] - y);
  tool.write("audio/tavern/murmur.wav", wav(loopCrossfade(Array.from(murmur), 1), 0.35), "sound: generated room murmur (speech-like babble, tools/tavern.mjs, no source data)");
}

// =====================================================================================================================
// Scene
// =====================================================================================================================

const add2 = (node) => tool.add(node);
add2(inst("t-tavern", "The Anchor Tavern", tavernPrefab, null, [CX, FLOOR, CZ]));
// Candles on every table and along the bar; lanterns from the beams.
TABLES.forEach(([x, z], i) => add2(inst(`t-candle-table-${i}`, `Candle (table ${i + 1})`, candlePrefab, "t-tavern", [x + 0.12, 0.785, z - 0.08])));
for (let k = 0; k < 3; k++) add2(inst(`t-candle-bar-${k}`, `Candle (bar ${k + 1})`, candlePrefab, "t-tavern", [r3(1.4 - 1.8 + k * 1.8), 1.1, -IN_Z + 1.6]));
for (const [k, x] of [-5, 0, 2.5].entries()) add2(inst(`t-lantern-${k}`, `Lantern ${k + 1}`, lanternPrefab, "t-tavern", [x, H - 0.85, k === 1 ? 0.8 : -1.2]));
// One outside by the door.
add2(inst("t-lantern-door", "Lantern (door)", lanternPrefab, "t-tavern", [DOOR.x1 + 0.5, 2.5, OUT_Z + 0.25]));
add2(inst("t-fiddler", "Fiddler", fiddlerPrefab, "t-tavern", [IN_X - 1.4, 0, 2.6], yawQ(-120), undefined, [{ component: "engine.Animator", field: "ikTargetNodes", value: [ref("camera")] }]));
// Smoke from the chimney (life.mjs's prefab).
add2(inst("t-smoke", "Chimney Smoke (tavern)", "prefabs/life/chimney_smoke.prefab.json", "t-tavern", [OUT_X - 0.1, CHIMNEY_TOP + 0.1, 0]));
// Steps down from the door to the ground.
const doorGround = heightAt(CX + (DOOR.x0 + DOOR.x1) / 2, CZ + OUT_Z + 1.2);
const drop = FLOOR - doorGround, stepCount = Math.max(1, Math.ceil(drop / 0.2));
add2(n("t-steps", "Tavern Steps", "t-tavern", [T()]));
for (let s = 0; s < stepCount; s++) {
  const top = -(s * drop) / stepCount, bottom = -drop - 0.3, depth = 0.32; // the first step (a landing) at floor level
  add2(n(`t-step-${s}`, `Step ${s + 1}`, "t-steps", [T([(DOOR.x0 + DOOR.x1) / 2, r3((top + bottom) / 2), r3(OUT_Z + 0.1 + depth * (s + 0.5))], ID, [1.6, r3(top - bottom), depth]), box(M.stone)]));
}
// The station's viewpoint: inside the door, looking across the floor to the sunlit windows.
add2(n("t-station-7", "Station 7: The Tavern", "viewpoints", [T([CX + 4.6, FLOOR + 1.65, CZ + 4.4], viewQ(-128, -9))]));

tool.mergeScene((s) => {
  // The sun's bounce is baked with the scene's lightmaps; its direct light and shadows stay real-time.
  const sun = s.nodes.find((x) => x.id === "sun")?.components.find((c) => c.type === "engine.Light");
  if (!sun) throw new Error("the scene has no sun");
  sun.data.bakeMode = "mixed";
});
tool.writeLicences("Tavern (M5)");
console.log(`${tool.written.length} files, ${tool.nodes.length} scene nodes; floor at ${FLOOR} m (ground ${groundMin.toFixed(2)}–${groundMax.toFixed(2)}), ${room.length} room nodes, ${bottles} bottles, ${stepCount} steps, jig ${tuneLength.toFixed(1)} s`);
