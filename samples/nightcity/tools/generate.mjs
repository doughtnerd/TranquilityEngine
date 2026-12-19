// Builds the night city benchmark sample (ADR 0780 §3.1): a rainy Cyberpunk-like street grid at night, dense with
// lights, neon, wet streets, fog, props and walkers. Run by hand, never by the build, after prepare-assets.mjs:
//
//   node samples/nightcity/tools/generate.mjs
//
// It is seeded (SEED) and writes the same files every run: the textures (facades, signs, rain), the meshes (buildings,
// streets, props), the materials, the prefabs, scenes/main.scene.json (components in prefab and scene data, never added
// by scripts), the sky, the rain effect, the crowd's animation graph, and LICENSES.md. Every count is a constant
// below. The scene's node "BenchPath" holds the benchmark's camera path as waypoint children (in order: Catmull-Rom
// control points), and "BenchPoses" its fixed poses; scripts/bench/ (ADR 0780 §3.2) drives the camera along them.
// It also writes the crowd's sidewalk lanes (crowd/sidewalks.crowdlanes.json, lanes.mjs; ADR 0786 §4.10).
//
//   node samples/nightcity/tools/generate.mjs --world 6 [--out DIR]
//
// builds the partition bench's world instead (ADR 0786 §1.10, world.mjs): 6 × 6 districts, each this city with a seed
// of its own, written outside the sample (test-results/nightcity-world/). world.mjs runs this file once per district.
import { C, ID, MeshBuilder, SCENE_FORMAT, T, inst, lookAngles, matRef, meshR, node, r3, rng, sceneText, viewQ, world, write, written, yawQ } from "./lib.mjs";
import { lanesText, sidewalkLanes } from "./lanes.mjs";
import { buildStation } from "./station.mjs";
import { PROPS, buildingMesh, markingsMesh, meshTriangles, propParts, roadMesh, sidewalkMesh } from "./models.mjs";
import { FACADES, FLOOR_M, SIGN_SHAPES, facadeTextures, fanCookie, floodlightCookie, hologramTexture, manholeDecal, rainTexture, signTexture } from "./textures.mjs";
import { HIFI, gltfOf, hifiLicences, hifiRef, modelSlotOverride, nodeAt, slotMaterials, writeHifiMeta } from "./hifi.mjs";

if (world.district === null && process.argv.includes("--world")) {
  const { buildWorld } = await import("./world.mjs");
  await buildWorld(process.argv.slice(2));
  process.exit(0);
}
/** The world mode's district being built (world.mjs), or null for the sample. */
const district = world.district;

// =====================================================================================================================
// Counts and layout (ADR 0780 §3.1's table)
// =====================================================================================================================

const BASE_SEED = 20261216;
const SEED = district?.seed ?? BASE_SEED;
/** Blocks per side (8 × 8), a block's side from curb to curb, a street's width, the sidewalk's depth and curb height. */
const BLOCKS = 8, BLOCK = 60, STREET = 14, SIDEWALK = 4, CURB = 0.18;
const PITCH = BLOCK + STREET;
/** The plaza: the block with no buildings that the benchmark path crosses. */
const PLAZA = [4, 3];
/** A block's building zone is CELLS × CELLS lots round its edge; two lots along a side merge with this chance. */
const CELLS = 4, MERGE_CHANCE = 0.3;
/** Building heights (floors) the generator picks from; above CROWN_FROM a tower has a setback crown. */
const FLOOR_SET = [3, 4, 5, 6, 8, 10, 12, 15, 18, 22, 27, 33, 40];
const CROWN_FROM = 18;

// Lights: ~400 points and 120 spots without shadows, 16 shadowed spots, a moon with cascades.
const LAMP_LIGHTS = 200, SIGN_LIGHTS = 140, VENDING_LIGHTS = 60; // 400 point lights
const CAR_LIGHTS = 70, STOREFRONT_SPOTS = 50; // 120 spot lights
const SHADOW_SPOTS = 16;
// Signs: ~300, a third animated.
const NEON_SIGNS = 270, HOLOGRAMS = 30, ANIMATED_SHARE = 1 / 3;
/** The share of emblems that are backlit acrylic (transmissive) rather than neon tubes. */
const ACRYLIC_EMBLEMS = 0.45;
// Props (~6,000): per block side, per block, per building.
const LAMPS_PER_SIDE = 4, CARS_PER_SIDE = 3, BOLLARDS_PER_CORNER = 1, BINS_PER_BLOCK = 4, VENDING_PER_BLOCK = 2, HYDRANTS_PER_BLOCK = 2, BENCHES_PER_BLOCK = 2;
const AC_PER_BUILDING = [3, 4], WATER_TANK_CHANCE = 0.4, ANTENNA_CHANCE = 0.3, PIPES_PER_BUILDING = 1;
const PLAZA_BENCHES = 16, PLAZA_BOLLARDS = 40;
// Crowds: walkers on the sidewalks, round their block.
const WALKERS = 250;
/**
 * The same walkers as a Crowd (ADR 0786 §4.10): the agents' pool, with room over the crowd station's 5,000 (density 20)
 * so a full city never asks for more than it holds, and its range, which takes in every lane from anywhere in the city
 * (its diagonal is about 840 m), so a count is the same wherever the camera is.
 */
const CROWD_CAPACITY = 6000, CROWD_RANGE = 900;
/** The walk clip's root speed at rate 1, m/s: the walkers' graph blends to it, and the crowd set gives it to its agents. */
const WALK_CLIP_SPEED = 1.322;
// Atmosphere.
const STEAM_VENTS = 40, ALLEY_HAZE = 24;
/** One reflection probe per PROBE_SPAN × PROBE_SPAN blocks (refreshed on load). */
const PROBE_SPAN = 2;
// ADR 0785 §8 (planar reflections, cookies, area shapes, decals that change the surface): what the city gains, each
// under its own root group so the bench can turn it off (`planar=`, `cookies=`, `tubes=`, `decals=`; benchFlags.ts).
/** Shop windows on the wet avenue (station 14's street) that take a planar reflection probe. */
const WINDOW_MIRRORS = 4;
/** Ceiling-fan lights over the boulevard's east sidewalk (the walk station's): spot lights with a turning fan cookie. */
const FAN_LIGHTS = 8;
/** Neon signs along the sign wall's street (station 8's) that gain a tube light. */
const SIGN_TUBES = 24;
/** Manhole covers along the boulevard's lanes: decals that change the road's colour and its normal. */
const MANHOLES = 24;
const FLOOD_COOKIE = "asset:textures/cookies/floodlight_grille.png";
// The shadow and many-lights stations (ADR 0782 §10, 0783 §11; scripts/bench/FeatureStation.ts).
/**
 * The avenue the many-lights station's sixth view looks down: point lights along both curbs of one street, in the
 * inactive node "Light Avenue" that the station switches on for that view only (the city's own bench never sees them).
 * With the street's own lamps and signs in view it holds over 1,000 lights.
 */
const AVENUE_LIGHTS = 1000, AVENUE_X = -PITCH, AVENUE_RANGE = 7;
/**
 * Whether the street lamps', signs' and avenue's point lights cast shadows (ADR 0783 §11's content). Off: the rig has no
 * cap on shadowed point and spot lights off the many-lights pass yet (every one would be a scene light with a cube map:
 * the clustered side of the A/B, WebGL2 and the Low and Medium tiers), so they stay unshadowed until it has.
 */
const LOCAL_SHADOWS = false;
/** The stations' camera speeds (m/s): a street walk, and a car along an avenue. */
const WALK_SPEED = 1.5, CAR_SPEED = 15;
/**
 * The GI station's garage (ADR 0784 §12, station 15): a closed room past the city's south edge, east of the boulevard,
 * lit inside, whose door the station opens toward the boulevard, and the 40 cars the station drives past it. In the
 * inactive node "GI Garage" until the station's garage view.
 */
const GARAGE = { x: 24, z: -(BLOCKS * PITCH) / 2 - 30, w: 12, h: 4.5, d: 10, wall: 0.4 }, GARAGE_CARS = 40;

const rand = rng(SEED);
/** The third-party dressing's own random source (hifi.mjs: kit facades, variants, new clutter), so the city's other draws stay as they were. */
const dress = rng(SEED + 7919);
const half = (BLOCKS * PITCH) / 2;
/** A block's centre. */
const blockCentre = (i, j) => [(i - (BLOCKS - 1) / 2) * PITCH, (j - (BLOCKS - 1) / 2) * PITCH];
const isPlaza = (i, j) => i === PLAZA[0] && j === PLAZA[1];
const P = (x, y, z) => [r3(x), r3(y), r3(z)];

// =====================================================================================================================
// Textures and materials
// =====================================================================================================================

const materials = new Map();
function material(name, settings) {
  materials.set(name, { format: "myco.material@1", shader: "lit", ...settings });
  return name;
}

const facadeMaps = {};
// A world district's facades are its set's (world.mjs): 2,048², a material and a folder per set.
Object.keys(FACADES).forEach((style, k) => (facadeMaps[style] = district ? facadeTextures(style, BASE_SEED + 1000 * (district.set + 1) + k, { set: district.set, scale: 2 }) : facadeTextures(style, SEED + k)));
const facade = (style) => (district ? `facade_${style}_s${district.set}` : `facade_${style}`);
for (const [style, maps] of Object.entries(facadeMaps))
  material(facade(style), { texture: `asset:${maps.albedo}`, emissionMap: `asset:${maps.emission}`, emission: "#ffffff", emissionIntensity: 2.2, metalRoughMap: `asset:${maps.arm}`, roughness: 1, metalness: 1 });

const ground = (set, normalScale) => ({ texture: `asset:textures/${set}_color.jpg`, normalMap: `asset:textures/${set}_normal.jpg`, metalRoughMap: `asset:textures/${set}_arm.jpg`, roughness: 1, metalness: 1, normalScale });
material("asphalt_wet", ground("asphalt_wet", 0.6));
material("concrete_damp", ground("concrete_damp", 0.8));
material("road_marking", { color: "#d6d4c8", roughness: 0.3 });
material("storefront_glass", { shader: "physical", color: "#ffffff", roughness: 0.03, transmission: 1, thickness: 0.01, ior: 1.52, doubleSided: true });
/** Storefront interiors: dim enough that a lit shop reads as a room, not a light box (2.4 clipped to white at exposure 1). */
const SHOPS = { warm: "#ffd8a0", cool: "#cfe4ff", pink: "#ff9fd8", green: "#a8ffcf" };
for (const [k, c] of Object.entries(SHOPS)) material(`shop_${k}`, { color: "#101010", roughness: 0.8, emission: c, emissionIntensity: 0.9 });

/** The neon colours (sRGB) signs are tinted with. */
const NEON = { pink: "#ff2fa8", cyan: "#26e0ff", amber: "#ffae2a", violet: "#a24bff", green: "#3dff8a", red: "#ff3838" };
const NEON_INTENSITY = 7, HOLO_INTENSITY = 4, ACRYLIC_INTENSITY = 4;
const SIGN_VARIANTS = 2;
const signMaps = {};
let signSeed = BASE_SEED + 100;
for (const shape of Object.keys(SIGN_SHAPES)) for (let v = 0; v < SIGN_VARIANTS; v++) signMaps[`${shape}_${v}`] = signTexture(shape, v, signSeed++);
const holoMaps = [0, 1].map((v) => hologramTexture(v, signSeed++));
for (const [key, tex] of Object.entries(signMaps))
  for (const [colour, hex] of Object.entries(NEON)) material(`sign_${key}_${colour}`, { color: "#060606", roughness: 0.35, emissionMap: `asset:${tex}`, emission: hex, emissionIntensity: NEON_INTENSITY });
// Backlit acrylic (transmissive) emblems.
for (let v = 0; v < SIGN_VARIANTS; v++)
  for (const colour of ["cyan", "pink", "amber"])
    material(`acrylic_${v}_${colour}`, { shader: "physical", color: NEON[colour], roughness: 0.18, transmission: 0.6, thickness: 0.05, ior: 1.49, emissionMap: `asset:${signMaps[`emblem_${v}`]}`, emission: NEON[colour], emissionIntensity: ACRYLIC_INTENSITY });
holoMaps.forEach((tex, v) => {
  for (const colour of ["cyan", "violet"])
    // ADR 0780 §1.4: blended, animated and velocity-less: a reactive floor so the upscaler keeps no hologram trails.
    material(`holo_${v}_${colour}`, { color: "#ffffff", texture: `asset:${tex}`, alphaMode: "blend", reactive: 0.5, doubleSided: true, roughness: 1, emissionMap: `asset:${tex}`, emission: NEON[colour], emissionIntensity: HOLO_INTENSITY });
});

// Props.
material("metal_dark", { color: "#26282c", metalness: 0.8, roughness: 0.45 });
material("metal_grey", { color: "#7a7e84", metalness: 0.6, roughness: 0.5 });
material("lamp_glow", { color: "#fff2d8", roughness: 0.4, emission: "#ffd9a0", emissionIntensity: 12 });
const PAINTS = { red: "#8e1020", blue: "#183a7a", white: "#c8ccd0", black: "#0c0d10", yellow: "#c89a12" };
for (const [k, c] of Object.entries(PAINTS)) material(`car_paint_${k}`, { shader: "physical", color: c, metalness: 0.6, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.05 });
material("car_glass", { color: "#0b0f14", metalness: 0.2, roughness: 0.05 });
material("rubber", { color: "#111214", roughness: 0.9 });
material("headlight", { color: "#ffffff", roughness: 0.2, emission: "#f4f6ff", emissionIntensity: 10 });
material("taillight", { color: "#400000", roughness: 0.2, emission: "#ff2020", emissionIntensity: 6 });
material("bin_green", { color: "#2f5a3a", roughness: 0.55 });
material("bollard_yellow", { color: "#d8a020", roughness: 0.45 });
material("vending_body", { color: "#a3172a", metalness: 0.3, roughness: 0.4 });
material("vending_screen", { color: "#202428", roughness: 0.2, emission: "#9fe8ff", emissionIntensity: 4 });
material("hydrant_red", { color: "#a01818", roughness: 0.5 });
material("pipe_rust", { color: "#5a3a2a", metalness: 0.5, roughness: 0.7 });
material("wood_dark", { color: "#3a2a1e", roughness: 0.75 });
material("beacon_red", { color: "#400000", emission: "#ff1010", emissionIntensity: 8 });
material("shelter_glass", { shader: "physical", color: "#ffffff", roughness: 0.05, transmission: 0.9, thickness: 0.01, ior: 1.5, doubleSided: true });
material("ad_panel", { color: "#101010", emissionMap: `asset:${signMaps.banner_1}`, emission: "#c0e0ff", emissionIntensity: 3 });
// The third-party models' lit parts (hifi.mjs): a lantern's glass and bulb glow in its lamp's colour; a kit facade's
// windows are dark glass or lit rooms (in their style's palette, about as many lit as the generated facades have).
const LANTERNS = { sodium: ["#ffd4a0", "#ffb46a"], led: ["#e4ecff", "#cfe0ff"] };
for (const [k, [glass, glow]] of Object.entries(LANTERNS)) {
  material(`lantern_${k}`, { color: `${glass}66`, alphaMode: "blend", roughness: 0.15, doubleSided: true, emission: glow, emissionIntensity: 5 });
  material(`bulb_${k}`, { color: "#fff6e8", roughness: 0.3, emission: glow, emissionIntensity: 16 });
}
material("window_dark", { color: "#07090c", metalness: 0, roughness: 0.05, doubleSided: true });
const toHex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
for (const style of ["tenement", "neon"]) FACADES[style].palette.forEach((rgb, k) => material(`window_lit_${style}_${k}`, { color: "#0b0b0b", roughness: 0.08, doubleSided: true, emission: toHex(rgb), emissionIntensity: 1.6 }));
const JACKETS = { navy: "#2b3f5c", wine: "#5c2b3f", olive: "#3f4f2f", grey: "#5a5a5e" };
for (const [k, c] of Object.entries(JACKETS)) material(`walker_${k}`, { color: c, roughness: 0.7 });

// =====================================================================================================================
// Prefabs
// =====================================================================================================================

const prefab = (rel, nodes, note) => write(`prefabs/${rel}.prefab.json`, { format: SCENE_FORMAT, nodes }, note);
const pointLight = (color, intensity, range, castShadows = false) => C("engine.Light", { type: "point", color, intensity, range, castShadows, volumetricIntensity: 0.6 });
const spotLight = (color, intensity, range, spotAngle, more = {}) => C("engine.Light", { type: "spot", color, intensity, range, spotAngle, spotSoftness: 0.4, castShadows: false, volumetricIntensity: 0.8, ...more });

/** A prop prefab: a root with its LODGroup and occlusion role, a child per part (one mesh, one material); `extra` children. */
function propPrefab(rel, prop, { swap = {}, extra = [] } = {}) {
  const parts = propParts(prop);
  const nodes = [node("root", prop, null, [T(), C("engine.LODGroup", { levels: [...PROPS[prop].levels], fade: "crossfade", fadeDuration: 0.3 })])];
  for (const [part, [mesh, mat]] of Object.entries(parts)) nodes.push(node(part, part, "root", [T(), meshR(mesh, swap[mat] ?? mat, { castShadows: true, receiveShadows: true, occlusion: "occludee" })]));
  nodes.push(...extra);
  return prefab(rel, nodes, `prefab: ${prop}`);
}

// The props no third-party model replaces stay generated (models.mjs).
for (const prop of ["flood_pole", "bollard", "vending", "ac_unit", "water_tank", "antenna", "bus_shelter"]) propPrefab(`props/${prop}`, prop);
propPrefab("props/vending_lit", "vending", { extra: [node("light", "Screen Glow", "root", [T([0, 1.2, 0.9]), pointLight([0.6, 0.9, 1, 1], 4, 5)])] });

/**
 * A prefab of a third-party model (hifi.mjs): a root with its LODGroup (`levels`: the screen heights where each of the
 * model's levels stops drawing, the last culling it), a child per renderer, `extra` children. A part:
 * `{ id, mesh, at?, rot?, scale?, materials?, variant? }`.
 */
function hifiPrefab(rel, name, key, levels, parts, extra = []) {
  const nodes = [node("root", name, null, [T(), C("engine.LODGroup", { levels, fade: "crossfade", fadeDuration: 0.3 })])];
  for (const p of parts)
    nodes.push(node(p.id, p.id, "root", [T(p.at ?? [0, 0, 0], p.rot ?? ID, p.scale), meshR(p.mesh, null, { castShadows: true, receiveShadows: true, occlusion: "occludee", ...(p.materials ? { materials: p.materials } : {}), ...(p.variant ? { variant: p.variant } : {}) })]));
  nodes.push(...extra);
  return prefab(rel, nodes, `prefab: ${name} (${HIFI[key].what}, ${HIFI[key].source}, ${HIFI[key].licence})`);
}
/** Parts in model space (`#node#model`), moved across the ground so `centre` (a node's place in the file) stands over the prefab's origin; heights stay the file's. */
const modelParts = (key, names, centre) => {
  const c = nodeAt(key, centre);
  return names.map((n) => ({ id: n, mesh: hifiRef(key, n, { model: true }), at: [-c[0], 0, -c[2]] }));
};

// Street lamps: a lantern post. The lit ones' glass and bulb glow, and their light sits at the bulb.
const LAMP_COLOURS = { sodium: [1, 0.72, 0.42, 1], led: [0.82, 0.9, 1, 1] };
const LAMP_LEVELS = [0.24, 0.1, 0.05, 0.03];
const LAMP_BULB = [0, 3.27, 0];
hifiPrefab("props/streetlamp", "streetlamp", "streetLamp", LAMP_LEVELS, [{ id: "lamp", mesh: hifiRef("streetLamp") }]);
for (const [k, c] of Object.entries(LAMP_COLOURS)) {
  const lit = slotMaterials("streetLamp", "street_lamp_01", [[/glass/, matRef(`lantern_${k}`)], [/bulb/, matRef(`bulb_${k}`)]]);
  hifiPrefab(`props/streetlamp_lit_${k}`, "streetlamp", "streetLamp", LAMP_LEVELS, [{ id: "lamp", mesh: hifiRef("streetLamp"), materials: lit }], [node("light", "Lamp Light", "root", [T(LAMP_BULB), pointLight(c, 12, 12, LOCAL_SHADOWS)])]);
}
// A wall lamp (a lantern on a bracket, lit by its glow alone) for the corner buildings' side streets.
{
  const lit = slotMaterials("wallLamp", "street_lamp_02", [[/glass/, matRef("lantern_sodium")], [/bulb/, matRef("bulb_sodium")]]);
  hifiPrefab("props/wall_lamp", "wall lamp", "wallLamp", [0.1, 0.04, 0.02, 0.01], [{ id: "lamp", mesh: hifiRef("wallLamp"), materials: lit }]);
}

// Cars: the Car Concept, whole, in its three paint variants; blue and yellow cars paint its body with the generated
// clearcoat paints. Its headlights and tail lights draw the generated emissive materials (the GI station's signs view
// darkens those by name, scripts/bench/FeatureStation.ts). Its body is centred on the prefab's origin, front to +Z.
const CAR_VARIANTS = { red: "Carmine Candy", white: "Pearly Swirly", black: "Torched Graphite" };
const CAR_LEVELS = [0.15, 0.06, 0.025, 0.012];
const carMaterials = (paint) => {
  const out = [];
  const put = (slot, ref) => modelSlotOverride("car", slot, ref).forEach((m, i) => m && (out[i] = m));
  put("Headlight", matRef("headlight"));
  put("Brakelight", matRef("taillight"));
  if (!CAR_VARIANTS[paint]) put("Paint 1 Carmine", matRef(`car_paint_${paint}`));
  return Array.from(out, (m) => m ?? "");
};
for (const paint of Object.keys(PAINTS)) {
  const car = { id: "car", mesh: hifiRef("car"), at: [0, 0, -0.23], materials: carMaterials(paint), variant: CAR_VARIANTS[paint] };
  hifiPrefab(`props/car_${paint}`, "car", "car", CAR_LEVELS, [car]);
  hifiPrefab(`props/car_${paint}_lit`, "car", "car", CAR_LEVELS, [car], [node("light", "Headlights", "root", [T([0, 0.66, 2.3], viewQ(0, -8)), spotLight([0.95, 0.97, 1, 1], 40, 22, 55)])]);
}

// Bins and hydrants: the clean and the worn of each file, every part in model space round the body.
const BIN_PARTS = (s) => [`metal_trash_can${s}`, `metal_trash_can${s}_lid`, `metal_trash_can${s}_handle_left`, `metal_trash_can${s}_handle_right`];
hifiPrefab("props/bin", "bin", "bin", [0.16, 0.07, 0.035, 0.02], modelParts("bin", BIN_PARTS(""), "metal_trash_can"));
hifiPrefab("props/bin_rust", "bin", "bin", [0.16, 0.07, 0.035, 0.02], modelParts("bin", BIN_PARTS("_rust"), "metal_trash_can_rust"));
const HYDRANT_PARTS = (s) => [`fire_hydrant${s}`, `fire_hydrant_cap_01${s}`, `fire_hydrant_cap_02${s}`, `fire_hydrant_cap_03${s}`, `fire_hydrant_chain${s}`];
hifiPrefab("props/hydrant", "hydrant", "hydrant", [0.12, 0.05, 0.025, 0.015], modelParts("hydrant", HYDRANT_PARTS(""), "fire_hydrant"));
hifiPrefab("props/hydrant_aged", "hydrant", "hydrant", [0.12, 0.05, 0.025, 0.015], modelParts("hydrant", HYDRANT_PARTS("_aged"), "fire_hydrant_aged"));
// Benches: the street seating's backed two-seater (the file's left module), facing +Z.
hifiPrefab("props/bench", "bench", "seating", [0.16, 0.06, 0.02],
  modelParts("seating", ["legs_single", "legs_double", "seat", "seat_back", "back_support_r", "back_support_l", "arm_rest_01", "arm_rest_02", "crossbar", "suspended_support_01"], "seat"));
// Wall pipes: a downpipe (one gutter section drawn the pipe's height) under its funnel.
hifiPrefab("props/pipe", "pipe", "gutter", [0.3, 0.1, 0.02], [
  { id: "section", mesh: hifiRef("gutter", "modular_metal_gutter_section"), at: [0, 0.2, 0], scale: [1, 9.6, 1] },
  { id: "funnel", mesh: hifiRef("gutter", "modular_metal_gutter_funnel"), at: [0, 9.8, 0] },
]);
// New street clutter (placed below from a random source of its own, so the rest of the city stays as it was).
hifiPrefab("props/trashbag", "rubbish bag", "trashbag", [0.08, 0.03, 0.012], [{ id: "bag", mesh: hifiRef("trashbag") }]);
hifiPrefab("props/utility_box", "utility box", "utilityBox", [0.12, 0.05, 0.02], [{ id: "box", mesh: hifiRef("utilityBox") }]);
hifiPrefab("props/kiosk", "kiosk", "kiosk", [0.2, 0.08, 0.04, 0.02], [{ id: "cart", mesh: hifiRef("kiosk"), at: [0.31, 0, 0] }]);
hifiPrefab("props/barrier", "road barrier", "barrier", [0.15, 0.06, 0.03, 0.015], [{ id: "barrier", mesh: hifiRef("barrier") }]);
hifiPrefab("props/barrier_2", "road barrier", "barrier2", [0.15, 0.06, 0.03, 0.015], [{ id: "barrier", mesh: hifiRef("barrier2") }]);
for (const [k, n] of Object.entries({ shutter_door: ["shutterDoor", "rollershutter_door"], shutter_door_graffiti: ["shutterDoor", "rollershutter_door_graffiti"], shutter_window: ["shutterWindow", "rollershutter_window_01"], shutter_window_graffiti: ["shutterWindow", "rollershutter_window_01_graffiti"] }))
  hifiPrefab(`props/${k}`, "shutter", n[0], [0.02], [{ id: "shutter", mesh: hifiRef(n[0], n[1]) }]);

// Signs: one prefab per shape (the instance sets its material), an animated twin with the NeonSign behaviour.
const SIGN_MESH = {};
{
  // Sign meshes with 0–1 UVs on every face (the face's texture upright on the two big faces).
  const signModel = (name, sx, sy, sz) => {
    const rel = `models/${name}.glb`;
    const mb = new MeshBuilder(1).box(0, 0, 0, sx, sy, sz, { skip: [], uv: "unit" });
    write(rel, mb.glb(name), `generated sign panel (${name})`);
    write(`${rel}.meta.json`, { format: "myco.import@1", occluder: "none" }, "import settings");
    meshTriangles.set(name, mb.triangles);
    return `asset:${rel}`;
  };
  SIGN_MESH.blade = signModel("sign_blade", 0.14, 4, 1); // seen from the street's length: faces ±X
  SIGN_MESH.banner = signModel("sign_banner", 6, 1.5, 0.14);
  SIGN_MESH.emblem = signModel("sign_emblem", 2.4, 2.4, 0.14);
  SIGN_MESH.hologram = signModel("hologram", 3, 6, 0.02);
}
const neonSign = (mode) => C("nightcity.NeonSign", { mode, color: [1, 1, 1, 1], intensity: NEON_INTENSITY, speed: 1, seed: 1 });
for (const shape of ["blade", "banner", "emblem", "hologram"]) {
  const base = (more) => [node("root", shape, null, [T(), meshR(SIGN_MESH[shape], null, { castShadows: false, receiveShadows: false, occlusion: "occludee" }), ...more])];
  prefab(`signs/${shape}`, base([]), `prefab: ${shape} sign`);
  prefab(`signs/${shape}_animated`, base([neonSign("flicker")]), `prefab: animated ${shape} sign`);
}

// The crowd: the tech demo's Rigged Figure (CC BY 4.0), its walk and idle clips, a graph blending them by speed.
write("graphs/walker.animgraph.json", {
  format: "myco.animgraph-source@1",
  name: "Walker",
  skeleton: "asset:models/RiggedFigure.glb#Skeleton",
  output: "move",
  parameters: [{ name: "speed", type: "float", default: 1.3 }],
  nodes: [
    { id: "idle", family: "sources", kind: "clipPlayer", params: { clip: "asset:clips/idle.anim.json" } },
    { id: "walk", family: "sources", kind: "clipPlayer", params: { clip: "asset:clips/walk.anim.json" } },
    { id: "brisk", family: "sources", kind: "clipPlayer", params: { clip: "asset:clips/walk.anim.json", speed: 1.4 } },
    { id: "move", family: "sources", kind: "blendSpace1D", name: "Locomotion by speed", inputs: ["idle", "walk", "brisk"], params: { x: "speed", coords: [0, WALK_CLIP_SPEED, 1.851] } },
  ],
}, "the walkers' graph: idle, walk and brisk walk blended by speed");
for (const jacket of Object.keys(JACKETS))
  prefab(`crowd/walker_${jacket}`, [
    node("figure", "Walker", null, [
      T(),
      C("engine.Skeleton", { skeleton: "asset:models/RiggedFigure.glb#Skeleton" }),
      C("engine.Animator", { graph: "asset:graphs/walker.animgraph.json", cullingMode: "always", lodMetric: "distance", lodEvery2: 30, lodEvery4: 60, rigCullDistance: 90 }),
      C("nightcity.SidewalkWalker", { centerX: 0, centerZ: 0, half: 27, speed: 1.3, phase: 0, clockwise: false }),
    ]),
    node("body", "Body", "figure", [T([0, 0, 0], ID, 1.1), C("engine.SkinnedMeshRenderer", { mesh: "asset:models/RiggedFigure.glb", material: matRef(`walker_${jacket}`), castShadows: true })]),
  ], `prefab: walker (${jacket} jacket)`);

// =====================================================================================================================
// The city
// =====================================================================================================================

const nodes = [];
const add = (n) => (nodes.push(n), n);
const group = (id, name, parent) => add(node(id, name, parent, [T()]));
const counts = { buildings: 0, crowns: 0, storefronts: 0, props: {}, pointLights: 0, spotLights: 0, shadowSpots: 0, signs: 0, animatedSigns: 0, holograms: 0, walkers: 0, fogVolumes: 0, probes: 0 };
const countProp = (kind) => (counts.props[kind] = (counts.props[kind] ?? 0) + 1);

group("city", "City");
nodes[0].components.push(C("nightcity.CityClock", {}));
group("streets", "Streets", "city");
group("buildings", "Buildings", "city");
group("props", "Props", "city");
group("signs", "Signs", "city");
group("lights", "Lights", "city");
group("crowd", "Crowd", "city");
group("atmosphere", "Atmosphere", "city");

// --- Streets ----------------------------------------------------------------------------------------------------------

// A world's districts share their border streets, so a district's road ends there.
const MARGIN = district ? 0 : 60;
add(node("road", "Road", "streets", [T([0, 0, 0]), meshR(roadMesh(BLOCKS * PITCH + MARGIN * 2), "asphalt_wet", { castShadows: false, occlusion: "none" })]));
const stripes = [];
for (let k = 0; k <= BLOCKS; k++) {
  const s = -half + k * PITCH; // a street's centre line
  for (let t = -half - MARGIN + 2; t < half + MARGIN - 2; t += 6) {
    const inCrossing = Math.abs(((t + half) % PITCH) - 0) < STREET / 2 + 2 || Math.abs(((t + half) % PITCH) - PITCH) < STREET / 2 + 2;
    if (inCrossing) continue;
    stripes.push([s, t + 1.5, 0.15, 3]); // along Z
    stripes.push([t + 1.5, s, 3, 0.15]); // along X
  }
}
// Crosswalks at every intersection, on all four sides.
for (let a = 0; a <= BLOCKS; a++)
  for (let b = 0; b <= BLOCKS; b++) {
    const x = -half + a * PITCH, z = -half + b * PITCH;
    for (let k = -5; k <= 5; k++) {
      stripes.push([x + k * 1.2, z + STREET / 2 + 2, 0.6, 3]);
      stripes.push([x + k * 1.2, z - STREET / 2 - 2, 0.6, 3]);
      stripes.push([x + STREET / 2 + 2, z + k * 1.2, 3, 0.6]);
      stripes.push([x - STREET / 2 - 2, z + k * 1.2, 3, 0.6]);
    }
  }
add(node("markings", "Road Markings", "streets", [T([0, 0, 0]), meshR(markingsMesh(stripes), "road_marking", { castShadows: false, receiveShadows: true, occlusion: "none" })]));
const sidewalk = sidewalkMesh(BLOCK, CURB);
for (let i = 0; i < BLOCKS; i++)
  for (let j = 0; j < BLOCKS; j++) {
    const [x, z] = blockCentre(i, j);
    add(node(`walk-${i}-${j}`, `Sidewalk ${i},${j}`, "streets", [T([x, 0, z]), meshR(sidewalk, "concrete_damp", { castShadows: false, occlusion: "none" })]));
  }

// --- Buildings --------------------------------------------------------------------------------------------------------

/** The ring of perimeter lots, in order, with the side each faces: 0 south (-Z), 1 east (+X), 2 north (+Z), 3 west (-X). */
const RING = [];
for (let a = 0; a < CELLS; a++) RING.push([a, 0, 0]);
for (let b = 1; b < CELLS; b++) RING.push([CELLS - 1, b, 1]);
for (let a = CELLS - 2; a >= 0; a--) RING.push([a, CELLS - 1, 2]);
for (let b = CELLS - 2; b >= 1; b--) RING.push([0, b, 3]);
const SIDE_YAW = [180, 90, 0, -90];
const LOT = (BLOCK - SIDEWALK * 2) / CELLS;
const lotCentre = (a) => -(BLOCK / 2 - SIDEWALK) + LOT * (a + 0.5);

/** Every building: its block, world position, yaw (its +Z faces the street), size, floors and style. */
const buildings = [];
const pickFloors = (x, z) => {
  const r = Math.min(1, Math.hypot(x, z) / (half * 1.1));
  const target = (34 - 28 * r) * rand.range(0.45, 1.35);
  let best = FLOOR_SET[0];
  for (const f of FLOOR_SET) if (Math.abs(f - target) < Math.abs(best - target)) best = f;
  return best;
};
const pickStyle = (floors) => (floors >= 22 ? (rand.chance(0.8) ? "tower" : "office") : floors >= 12 ? rand.pick(["office", "office", "neon", "tower"]) : rand.pick(["tenement", "tenement", "neon"]));

for (let i = 0; i < BLOCKS; i++)
  for (let j = 0; j < BLOCKS; j++) {
    if (isPlaza(i, j)) continue;
    const [bx, bz] = blockCentre(i, j);
    for (let k = 0; k < RING.length; k++) {
      const [a, b, side] = RING[k];
      const next = RING[k + 1];
      const merge = next && next[2] === side && rand.chance(MERGE_CHANCE);
      const cells = merge ? [RING[k], next] : [RING[k]];
      if (merge) k++;
      const cx = cells.reduce((s, c) => s + lotCentre(c[0]), 0) / cells.length;
      const cz = cells.reduce((s, c) => s + lotCentre(c[1]), 0) / cells.length;
      const w = merge ? LOT * 2 - 2 : LOT - 1, d = LOT - 1;
      const x = bx + cx, z = bz + cz;
      const floors = pickFloors(x, z);
      buildings.push({ i, j, side, x, z, yaw: SIDE_YAW[side], w: Math.round(w), d: Math.round(d), floors, style: pickStyle(floors), id: `bld-${buildings.length}` });
    }
  }

/** A point `along` metres across a building's street face and `out` metres in front of it, `y` up, in world space. */
const facePoint = (bld, along, out, y) => {
  const local = [along, y, bld.d / 2 + out];
  const s = Math.sin((bld.yaw * Math.PI) / 180), c = Math.cos((bld.yaw * Math.PI) / 180);
  return [bld.x + local[0] * c + local[2] * s, CURB + y, bld.z - local[0] * s + local[2] * c];
};

/**
 * Kit facades (hifi.mjs): the low tenement and neon buildings' street faces above the shop are built from Poly Haven's
 * modular facade kits (3 m bays and storeys), the apartments' plaster for tenements and the factory's brick for neon
 * blocks; one window design per building. The kit stands KIT_DEPTH in front of the generated wall, so its recessed
 * windows clear it, and that building's signs move out by SIGN_CLEAR. Beyond the kit's LODGroup the generated facade
 * behind it is what shows. Chosen from the dressing's own random source.
 */
const KITS = {
  tenement: { key: "apartments", windows: ["centered_large", "centered_small", "centered_double", "offset_small"], pier: "wall_pier_standard_01", cornice: "cornice_standard_standard_01", crown: "crown_standard_standard_01" },
  neon: { key: "factory", windows: ["centered_large", "centered_medium", "centered_small", "centered_double"], pier: null, cornice: "cornice01_standard_standard_01", crown: "crown_standard_standard_01" },
};
const KIT_MAX_FLOORS = 10, KIT_BAY = 3, KIT_DEPTH = 0.21, SIGN_CLEAR = 0.26;
const kitSuffixes = (key, type) => {
  const names = new Set(gltfOf(key).nodes.map((n) => n.name));
  return [...names].filter((n) => n?.startsWith(`wall_window_${type}_`) && names.has(n.slice("wall_".length))).map((n) => n.slice(`wall_window_${type}_`.length)).sort();
};
for (const bld of buildings) {
  const kit = KITS[bld.style];
  if (!kit || bld.floors > KIT_MAX_FLOORS) continue;
  const type = dress.pick(kit.windows);
  bld.kit = { ...kit, type, suffix: dress.pick(kitSuffixes(kit.key, type)) };
}
const signClear = (bld) => (bld.kit ? SIGN_CLEAR : 0);

for (const bld of buildings) {
  counts.buildings++;
  add(node(bld.id, `Building ${counts.buildings}`, "buildings", [T([bld.x, CURB, bld.z], yawQ(bld.yaw)), meshR(buildingMesh(bld.w, bld.d, bld.floors), facade(bld.style), { occlusion: "occluder" })]));
  const top = bld.floors * FLOOR_M;
  bld.top = top;
  if (bld.floors >= CROWN_FROM) {
    counts.crowns++;
    const crownFloors = rand.int(2, 5);
    add(node(`${bld.id}c`, "Crown", bld.id, [T([0, top, 0]), meshR(buildingMesh(bld.w - 6, bld.d - 6, crownFloors), facade(bld.style === "tower" ? "tower" : "office"), { occlusion: "occluder" })]));
    bld.top = top + crownFloors * FLOOR_M;
    bld.crown = [bld.w - 6, bld.d - 6];
  }
  // A glass storefront over a lit shop interior on the street face.
  counts.storefronts++;
  add(node(`${bld.id}i`, "Shop Interior", bld.id, [T([0, 1.6, bld.d / 2 + 0.03], ID, [bld.w - 1.4, 2.8, 0.04]), meshR("builtin:cube", `shop_${rand.pick(Object.keys(SHOPS))}`, { castShadows: false, occlusion: "occludee" })]));
  add(node(`${bld.id}g`, "Storefront Glass", bld.id, [T([0, 1.7, bld.d / 2 + 0.4], ID, [bld.w - 1.2, 3.1, 0.04]), meshR("builtin:cube", "storefront_glass", { castShadows: false, occlusion: "occludee" })]));
}

// --- Lights, props and signs on the buildings ------------------------------------------------------------------------

/** Score a world point by closeness to the benchmark's street and plaza, so the path sees the most of what's chosen. */
const [plazaX, plazaZ] = blockCentre(...PLAZA);
const nearPath = ([x, , z]) => Math.min(Math.abs(x), Math.hypot(x - plazaX, z - plazaZ) - BLOCK / 2, 1e9);
/** The first `n` of `list` by a seeded shuffle weighted toward the path. */
function choose(list, n, pos) {
  const keyed = list.map((item) => ({ item, key: rand() * 0.6 + Math.min(1, nearPath(pos(item)) / 300) * 0.4 }));
  keyed.sort((a, b) => a.key - b.key);
  return keyed.slice(0, n).map((k) => k.item);
}

// Storefront downlights (spots, no shadows).
for (const bld of choose(buildings, STOREFRONT_SPOTS, (b) => facePoint(b, 0, 0, 0))) {
  counts.spotLights++;
  add(node(`${bld.id}s`, "Storefront Downlight", bld.id, [T([0, 3.4, bld.d / 2 + 0.9], viewQ(0, -80)), spotLight([1, 0.85, 0.65, 1], 25, 10, 70)]));
}

// Rooftop clutter and wall pipes.
let propId = 0;
const prop = (kind, prefabName, parent, position, rotation = ID, scale = undefined) => {
  countProp(kind);
  return add(inst(`p${propId++}`, kind, prefabName, parent, position, rotation, scale));
};
for (const bld of buildings) {
  const roofY = bld.floors * FLOOR_M; // local, on the main roof (round the crown when there is one)
  const [rw, rd] = [bld.w - 2, bld.d - 2];
  const ac = rand.int(...AC_PER_BUILDING);
  for (let k = 0; k < ac; k++) {
    let lx = rand.range(-rw / 2, rw / 2), lz = rand.range(-rd / 2, rd / 2);
    if (bld.crown && Math.abs(lx) < bld.crown[0] / 2 + 0.8 && Math.abs(lz) < bld.crown[1] / 2 + 0.8) lz = Math.sign(lz || 1) * (bld.crown[1] / 2 + 1.2);
    prop("ac_unit", "props/ac_unit", bld.id, [lx, roofY, lz], yawQ(rand.pick([0, 90])));
  }
  if (!bld.crown && bld.floors <= 12 && rand.chance(WATER_TANK_CHANCE)) prop("water_tank", "props/water_tank", bld.id, [rand.range(-rw / 4, rw / 4), roofY, -rd / 4]);
  if (rand.chance(ANTENNA_CHANCE)) prop("antenna", "props/antenna", bld.id, [rand.range(-1, 1), bld.top, 0]); // on the crown when there is one
  for (let k = 0; k < PIPES_PER_BUILDING; k++) {
    const sideX = rand.chance(0.5) ? 1 : -1;
    prop("pipe", "props/pipe", bld.id, [sideX * (bld.w / 2 + 0.15), 0, bld.d / 2 - rand.range(1, 3)]);
  }
}

// Signs on the street faces: blades out from the wall, banners over the storefronts, emblems higher up; holograms
// over the plaza and the boulevard. A third animate; some light the street in their colour.
const signSlots = [];
for (const bld of buildings) {
  signSlots.push({ bld, shape: "banner", along: rand.range(-0.5, 0.5), out: 0.25, y: 3.95 });
  for (let k = 0; k < 2; k++) signSlots.push({ bld, shape: "blade", along: (k ? 1 : -1) * (bld.w / 2 - 1.2), out: 0.1, y: rand.range(5, Math.max(5, Math.min(4 + Math.min(bld.floors, 5) * FLOOR_M * 0.6, bld.floors * FLOOR_M - 2.2))) });
  if (bld.floors >= 6) signSlots.push({ bld, shape: "emblem", along: rand.range(-bld.w / 4, bld.w / 4), out: 0.1, y: rand.range(8, Math.min(bld.floors * FLOOR_M - 2, 30)) });
}
const chosenSigns = choose(signSlots.filter((s) => s.shape !== "banner" || s.bld.w >= 7), NEON_SIGNS, (s) => facePoint(s.bld, s.along, s.out, s.y));
const animatedEvery = Math.round(1 / ANIMATED_SHARE);
let signN = 0;
/** Every sign placed, with its colour and place on its building (ADR 0785's tube lights pick from them; no random draws). */
const placedSigns = [];
const MODES = ["flicker", "pulse", "cycle"];
const lightSigns = new Set(choose(chosenSigns, SIGN_LIGHTS, (s) => facePoint(s.bld, s.along, s.out, s.y)));
for (const s of chosenSigns) {
  const colour = rand.pick(Object.keys(NEON));
  const variant = rand.int(0, SIGN_VARIANTS - 1);
  const acrylic = s.shape === "emblem" && rand.chance(ACRYLIC_EMBLEMS) ? rand.pick(["cyan", "pink", "amber"]) : null;
  const mat = acrylic ? `acrylic_${variant}_${acrylic}` : `sign_${s.shape}_${variant}_${colour}`;
  const hex = NEON[acrylic ?? colour];
  const animated = signN % animatedEvery === 0;
  const id = `sg${signN++}`;
  // Local to the building: a blade stands out from the wall (its centre `out` in front), the others lie on it.
  // Emblems stand clear of a kit facade's window sills (hifi.mjs).
  const pos = [s.along, s.y, s.bld.d / 2 + signClear(s.bld) + (s.shape === "blade" ? 0.5 + s.out : s.out + (s.shape === "emblem" ? 0.14 : 0))];
  const more = [{ component: "engine.MeshRenderer", field: "material", value: matRef(mat) }];
  if (animated) more.push({ component: "nightcity.NeonSign", field: "mode", value: MODES[((signN - 1) / animatedEvery) % MODES.length] }, { component: "nightcity.NeonSign", field: "color", value: hexColour(hex) }, { component: "nightcity.NeonSign", field: "intensity", value: acrylic ? ACRYLIC_INTENSITY : NEON_INTENSITY }, { component: "nightcity.NeonSign", field: "seed", value: signN });
  add(inst(id, `${s.shape} sign`, `signs/${s.shape}${animated ? "_animated" : ""}`, s.bld.id, pos, ID, undefined, more));
  placedSigns.push({ s, hex, pos });
  counts.signs++;
  if (animated) counts.animatedSigns++;
  if (lightSigns.has(s)) {
    counts.pointLights++;
    add(node(`${id}l`, "Sign Light", s.bld.id, [T([pos[0], pos[1], pos[2] + (s.shape === "blade" ? 0 : 1.2)]), pointLight(hexColour(hex), 8, 9, LOCAL_SHADOWS)]));
  }
}
function hexColour(hex) {
  return [1, 3, 5].map((k) => r3(parseInt(hex.slice(k, k + 2), 16) / 255)).concat(1);
}

// --- Street furniture, per block --------------------------------------------------------------------------------------

/** A point on block (i, j)'s sidewalk: side 0–3 as the RING's, `t` along it (-1..1 of the side), `inset` metres from the curb. */
const curbPoint = (i, j, side, t, inset, y = CURB) => {
  const [bx, bz] = blockCentre(i, j), e = BLOCK / 2 - inset, u = t * (BLOCK / 2 - 3);
  return [[bx + u, y, bz - e], [bx + e, y, bz + u], [bx - u, y, bz + e], [bx - e, y, bz - u]][side];
};
const lamps = [], cars = [], vendings = [], bins = [];
for (let i = 0; i < BLOCKS; i++)
  for (let j = 0; j < BLOCKS; j++) {
    const plaza = isPlaza(i, j);
    for (let side = 0; side < 4; side++) {
      const out = SIDE_YAW[side]; // faces the street
      for (let k = 0; k < LAMPS_PER_SIDE; k++) lamps.push({ pos: curbPoint(i, j, side, -0.9 + (1.8 * (k + 0.5)) / LAMPS_PER_SIDE, 0.5), yaw: out });
      for (let k = 0; k < CARS_PER_SIDE; k++) {
        const t = -0.7 + (1.4 * (k + rand.range(0.2, 0.8))) / CARS_PER_SIDE;
        const p = curbPoint(i, j, side, t, -1.3, 0);
        cars.push({ pos: p, yaw: out + 90 + (rand.chance(0.5) ? 180 : 0) });
      }
      // Bollards at the corners.
      for (const t of [-1, 1]) for (let k = 0; k < BOLLARDS_PER_CORNER; k++) prop("bollard", "props/bollard", "props", curbPoint(i, j, side, t * (1.04 - k * 0.04), 0.4));
    }
    const sides = [0, 1, 2, 3];
    for (let k = 3; k > 0; k--) {
      const r = rand.int(0, k);
      [sides[k], sides[r]] = [sides[r], sides[k]];
    }
    for (let k = 0; k < BINS_PER_BLOCK; k++) {
      const pos = curbPoint(i, j, sides[k % 4], rand.range(-0.6, 0.6), plaza ? 1 : SIDEWALK - 0.45);
      bins.push({ pos, side: sides[k % 4] });
      prop("bin", dress.chance(0.4) ? "props/bin_rust" : "props/bin", "props", pos, yawQ(dress.range(0, 360)));
    }
    for (let k = 0; k < HYDRANTS_PER_BLOCK; k++) prop("hydrant", dress.chance(0.35) ? "props/hydrant_aged" : "props/hydrant", "props", curbPoint(i, j, sides[(k + 1) % 4], rand.range(-0.8, 0.8), 0.7), yawQ(SIDE_YAW[sides[(k + 1) % 4]]));
    for (let k = 0; k < BENCHES_PER_BLOCK; k++) {
      const side = sides[(k + 2) % 4];
      prop("bench", "props/bench", "props", curbPoint(i, j, side, rand.range(-0.5, 0.5), plaza ? 1.2 : SIDEWALK - 0.6), yawQ(SIDE_YAW[side]));
    }
    for (let k = 0; k < VENDING_PER_BLOCK; k++) {
      const side = sides[(k + 3) % 4];
      vendings.push({ pos: curbPoint(i, j, side, rand.range(-0.7, 0.7), plaza ? 1.5 : SIDEWALK - 0.45), yaw: SIDE_YAW[side] });
    }
    const shelterSide = (i + j) % 4;
    prop("bus_shelter", "props/bus_shelter", "props", curbPoint(i, j, shelterSide, 0.1, 1.15), yawQ(SIDE_YAW[shelterSide]));
  }
const litLamps = new Set(choose(lamps, LAMP_LIGHTS, (l) => l.pos));
for (const l of lamps) {
  const lit = litLamps.has(l);
  if (lit) counts.pointLights++;
  prop("streetlamp", lit ? `props/streetlamp_lit_${rand.chance(0.6) ? "sodium" : "led"}` : "props/streetlamp", "props", l.pos, yawQ(l.yaw));
}
const litCars = new Set(choose(cars, CAR_LIGHTS, (c) => c.pos));
for (const c of cars) {
  const lit = litCars.has(c);
  if (lit) counts.spotLights++;
  prop("car", `props/car_${rand.pick(Object.keys(PAINTS))}${lit ? "_lit" : ""}`, "props", c.pos, yawQ(c.yaw));
}
const litVending = new Set(choose(vendings, VENDING_LIGHTS, (v) => v.pos));
for (const v of vendings) {
  const lit = litVending.has(v);
  if (lit) counts.pointLights++;
  prop("vending", lit ? "props/vending_lit" : "props/vending", "props", v.pos, yawQ(v.yaw));
}

// --- The plaza --------------------------------------------------------------------------------------------------------

group("plaza", "Plaza", "city");
for (let k = 0; k < PLAZA_BENCHES; k++) {
  const a = (k / PLAZA_BENCHES) * Math.PI * 2;
  prop("bench", "props/bench", "plaza", [plazaX + Math.sin(a) * 14, CURB, plazaZ + Math.cos(a) * 14], yawQ((a * 180) / Math.PI + 180));
}
for (let k = 0; k < PLAZA_BOLLARDS; k++) {
  const a = (k / PLAZA_BOLLARDS) * Math.PI * 2;
  prop("bollard", "props/bollard", "plaza", [plazaX + Math.sin(a) * 20, CURB, plazaZ + Math.cos(a) * 20]);
}
// Holograms: over the plaza in a ring, the rest along the boulevard (x = 0) high on poles of light.
for (let k = 0; k < HOLOGRAMS; k++) {
  let pos, yaw;
  if (k < 12) {
    const a = (k / 12) * Math.PI * 2;
    pos = [plazaX + Math.sin(a) * 9, CURB + 6 + (k % 3) * 2, plazaZ + Math.cos(a) * 9];
    yaw = (a * 180) / Math.PI;
  } else {
    const t = k - 12;
    pos = [(t % 2 ? 1 : -1) * (STREET / 2 + 1.5), CURB + 9 + (t % 3) * 3, -half + 20 + t * 30];
    yaw = t % 2 ? -90 : 90;
  }
  const animated = k % 3 === 0;
  const v = k % 2, colour = k % 4 < 2 ? "cyan" : "violet";
  const more = [{ component: "engine.MeshRenderer", field: "material", value: matRef(`holo_${v}_${colour}`) }];
  if (animated) more.push({ component: "nightcity.NeonSign", field: "mode", value: "flicker" }, { component: "nightcity.NeonSign", field: "color", value: hexColour(NEON[colour]) }, { component: "nightcity.NeonSign", field: "intensity", value: HOLO_INTENSITY }, { component: "nightcity.NeonSign", field: "seed", value: 1000 + k });
  add(inst(`holo${k}`, "Hologram", `signs/hologram${animated ? "_animated" : ""}`, "signs", pos, yawQ(yaw), undefined, more));
  counts.signs++;
  counts.holograms++;
  if (animated) counts.animatedSigns++;
}

// --- Shadowed spots: floodlights round the plaza and on the boulevard's facades ---------------------------------------

for (let k = 0; k < SHADOW_SPOTS; k++) {
  let pos, target;
  if (k < 8) {
    const a = ((k + 0.5) / 8) * Math.PI * 2;
    pos = [plazaX + Math.sin(a) * 26, CURB + 9, plazaZ + Math.cos(a) * 26];
    target = [plazaX + Math.sin(a) * 4, 0, plazaZ + Math.cos(a) * 4];
  } else {
    const t = k - 8;
    const sx = t % 2 ? 1 : -1;
    pos = [sx * (STREET / 2 + 0.9), CURB + 9, -half + 40 + t * 34];
    target = [-sx * 2, 0, pos[2] + 6];
  }
  const { yaw, pitch } = lookAngles(pos, target);
  counts.shadowSpots++;
  prop("flood_pole", "props/flood_pole", "lights", [pos[0], CURB, pos[2]], yawQ(yaw));
  // The light sits half a metre in front of the lamp head, so the pole's own parts don't shadow it.
  const ahead = [Math.sin(yaw * Math.PI / 180) * Math.cos(pitch * Math.PI / 180), Math.sin(pitch * Math.PI / 180), Math.cos(yaw * Math.PI / 180) * Math.cos(pitch * Math.PI / 180)];
  const at = pos.map((v, c) => v + ahead[c] * 0.6);
  add(node(`flood${k}`, `Floodlight ${k + 1}`, "lights", [T(at, viewQ(yaw, pitch)), spotLight([0.85, 0.92, 1, 1], 120, 36, 60, { castShadows: true, shadowQuality: "pcf", shadowSoftness: 0.3, volumetricIntensity: 1.5, cookie: FLOOD_COOKIE })]));
}

// --- Crowd --------------------------------------------------------------------------------------------------------------

{
  const blocks = [];
  for (let i = 0; i < BLOCKS; i++) for (let j = 0; j < BLOCKS; j++) blocks.push([i, j]);
  for (let k = 0; k < WALKERS; k++) {
    const [i, j] = blocks[k % blocks.length];
    const [bx, bz] = blockCentre(i, j);
    const clockwise = k % 2 === 1;
    const halfSide = BLOCK / 2 - (clockwise ? 2.8 : 2.2);
    const speed = r3(rand.range(1.15, 1.75));
    const phase = r3(rand.range(0, 8 * halfSide));
    const jacket = rand.pick(Object.keys(JACKETS));
    add(inst(`w${k}`, "Walker", `crowd/walker_${jacket}`, "crowd", [bx, CURB, bz], ID, undefined, [
      { component: "nightcity.SidewalkWalker", field: "centerX", value: r3(bx) },
      { component: "nightcity.SidewalkWalker", field: "centerZ", value: r3(bz) },
      { component: "nightcity.SidewalkWalker", field: "half", value: halfSide },
      { component: "nightcity.SidewalkWalker", field: "speed", value: speed },
      { component: "nightcity.SidewalkWalker", field: "phase", value: phase },
      { component: "nightcity.SidewalkWalker", field: "clockwise", value: clockwise },
    ]));
    counts.walkers++;
  }
}
// The walkers as a Crowd (ADR 0786 §4.10): the Rigged Figure in its four jackets on the sidewalk lanes, as typed-array
// agents instead of entities. Inactive: the walkers above stay the city's crowd, and the crowd station (scripts/bench/
// CrowdStation.ts) switches between the two for its A/B. No random draws, so the rest of the city's files stay as they were.
if (!district)
  add({
    ...node("crowd-agents", "Crowd Agents", null, [
      T(),
      C("engine.Crowd", { set: "asset:crowd/walkers.crowdset.json", lanes: "asset:crowd/sidewalks.crowdlanes.json", capacity: CROWD_CAPACITY, seed: 1, density: 1, range: CROWD_RANGE }),
    ]),
    active: false,
  });

// --- Atmosphere: fog volumes (steam from the vents, haze in the back courts), reflection probes ------------------------

const vents = [];
for (let k = 0; k < STEAM_VENTS; k++) {
  const a = rand.int(0, BLOCKS), b = rand.int(0, BLOCKS - 1);
  const along = rand.chance(0.5);
  const s = -half + a * PITCH, t = -half + b * PITCH + PITCH / 2 + rand.range(-12, 12);
  const pos = along ? [s + rand.range(-3, 3), 1.5, t] : [t, 1.5, s + rand.range(-3, 3)];
  vents.push(pos);
  add(node(`steam${k}`, "Steam Vent", "atmosphere", [T(pos, ID, [1, 2.2, 1]), C("engine.FogVolume", { density: 0.35, color: [0.85, 0.88, 0.95, 1], falloff: 1.5, radius: 3, noise: 0.7, noiseScale: 1.5, wind: [0.3, 1.2, 0.1] })]));
  counts.fogVolumes++;
}
for (let k = 0; k < ALLEY_HAZE; k++) {
  let i, j;
  do (i = rand.int(0, BLOCKS - 1)), (j = rand.int(0, BLOCKS - 1));
  while (isPlaza(i, j));
  const [bx, bz] = blockCentre(i, j);
  add(node(`haze${k}`, "Back Court Haze", "atmosphere", [T([bx, 6, bz], ID, [1, 0.5, 1]), C("engine.FogVolume", { density: 0.08, color: [0.7, 0.75, 0.95, 1], falloff: 1, radius: 14, noise: 0.5, noiseScale: 6, wind: [0.4, 0, 0.2] })]));
  counts.fogVolumes++;
}
for (let i = 0; i < BLOCKS; i += PROBE_SPAN)
  for (let j = 0; j < BLOCKS; j += PROBE_SPAN) {
    const [x0, z0] = blockCentre(i, j), [x1, z1] = blockCentre(i + PROBE_SPAN - 1, j + PROBE_SPAN - 1);
    add(node(`probe-${i}-${j}`, "Reflection Probe", "atmosphere", [T([(x0 + x1) / 2, 30, (z0 + z1) / 2]), C("engine.ReflectionProbe", { size: [PITCH * PROBE_SPAN, 80, PITCH * PROBE_SPAN], intensity: 1, refresh: "onLoad", boxProjection: false, blendDistance: 8 })]));
    counts.probes++;
  }

// --- Third-party dressing (hifi.mjs): kit facades, corner shutters, street clutter, road barriers ----------------------
// From the dressing's own random source, after everything else, so the city's other files keep their draws and ids.

const kitNode = (id, name, parent, mesh, at, scale, materials) =>
  add(node(id, name, parent, [T(at, ID, scale), meshR(mesh, null, { castShadows: true, receiveShadows: true, occlusion: "occludee", ...(materials ? { materials } : {}) })]));
for (const bld of buildings) {
  const kit = bld.kit;
  if (!kit) continue;
  counts.kitFacades = (counts.kitFacades ?? 0) + 1;
  const g = add(node(`${bld.id}k`, "Kit Facade", bld.id, [T(), C("engine.LODGroup", { levels: [0.3, 0.12, 0.05], fade: "crossfade", fadeDuration: 0.3 })])).id;
  const bays = Math.max(1, Math.round(bld.w / KIT_BAY)), sx = bld.w / (bays * KIT_BAY);
  const top = bld.floors * FLOOR_M, rows = Math.floor((top - FLOOR_M) / KIT_BAY), y0 = top - rows * KIT_BAY;
  const z = bld.d / 2 + KIT_DEPTH;
  const wall = `wall_window_${kit.type}_${kit.suffix}`, win = `window_${kit.type}_${kit.suffix}`;
  const palette = FACADES[bld.style].palette;
  let n = 0;
  const piece = (name, at, scale, materials) => kitNode(`${g}${n++}`, name, g, hifiRef(kit.key, name), at, scale, materials);
  // The band between the shop and the first kit storey: plain wall, as tall as it needs to be.
  if (y0 - FLOOR_M > 0.05) for (let k = 0; k < bays; k++) piece("wall_standard_standard_01", [-bld.w / 2 + (k + 1) * KIT_BAY * sx, FLOOR_M, z], [sx, (y0 - FLOOR_M) / KIT_BAY, 1]);
  for (let r = 0; r < rows; r++)
    for (let k = 0; k < bays; k++) {
      const at = [-bld.w / 2 + (k + 1) * KIT_BAY * sx, y0 + r * KIT_BAY, z];
      piece(wall, at, [sx, 1, 1]);
      const lit = dress.chance(FACADES[bld.style].lit);
      piece(win, at, [sx, 1, 1], slotMaterials(kit.key, win, [[/glass/, matRef(lit ? `window_lit_${bld.style}_${dress.int(0, palette.length - 1)}` : "window_dark")]]));
    }
  if (kit.pier) for (const side of [-1, 1]) for (let r = 0; r < rows; r++) piece(kit.pier, [side * bld.w / 2, y0 + r * KIT_BAY, z], undefined);
  for (let k = 0; k < bays; k++) {
    const at = [-bld.w / 2 + (k + 1) * KIT_BAY * sx, top, z];
    piece(kit.cornice, at, [sx, 1, 1]);
    piece(kit.crown, [at[0], top + 0.2, z], [sx, 1, 1]);
  }
}

// Corner buildings' side streets: roller shutters at the ground floor, a wall lamp over the door.
const blockOf = (bld) => blockCentre(bld.i, bld.j);
for (const bld of buildings) {
  const [bx, bz] = blockOf(bld);
  for (const side of [-1, 1]) {
    // The side face's centre, a metre out, in world space: past the lots' edge means it faces a street.
    const [wx, , wz] = facePoint(bld, side * (bld.w / 2 + 1), -bld.d / 2, 0);
    if (Math.max(Math.abs(wx - bx), Math.abs(wz - bz)) < BLOCK / 2 - SIDEWALK + 0.5) continue;
    counts.cornerFaces = (counts.cornerFaces ?? 0) + 1;
    const yaw = yawQ(side * 90), x = side * (bld.w / 2);
    const graffiti = () => (dress.chance(0.4) ? "_graffiti" : "");
    prop("shutter", `props/shutter_door${graffiti()}`, bld.id, [x, 0, -0.8], yaw);
    prop("shutter", `props/shutter_window${graffiti()}`, bld.id, [x, 0.35, -3.4], yaw);
    prop("shutter", `props/shutter_window${graffiti()}`, bld.id, [x, 0.35, 1.8], yaw);
    prop("wall lamp", "props/wall_lamp", bld.id, [x, 2.75, -0.8], yaw);
  }
}

// Street clutter: rubbish bags by the bins, utility boxes against the shops, kiosks on the plaza and a few sidewalks.
for (const b of bins) {
  const along = [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]][b.side];
  for (let k = 0, n = dress.int(1, 3); k < n; k++) {
    const t = (k % 2 ? -1 : 1) * dress.range(0.55, 1.1);
    prop("trashbag", "props/trashbag", "props", [b.pos[0] + along[0] * t, CURB, b.pos[2] + along[2] * t], yawQ(dress.range(0, 360)), [dress.range(0.85, 1.15), dress.range(0.85, 1.15), dress.range(0.85, 1.15)]);
  }
}
for (let i = 0; i < BLOCKS; i++)
  for (let j = 0; j < BLOCKS; j++) {
    if (isPlaza(i, j)) continue;
    for (let k = 0; k < 2; k++) {
      const side = dress.int(0, 3);
      prop("utility box", "props/utility_box", "props", curbPoint(i, j, side, dress.range(-0.8, 0.8), SIDEWALK - 0.75), yawQ(SIDE_YAW[side]));
    }
    if (dress.chance(0.2)) {
      const side = dress.int(0, 3);
      prop("kiosk", "props/kiosk", "props", curbPoint(i, j, side, dress.range(-0.5, 0.5), 2.2), yawQ(SIDE_YAW[side] + 90));
    }
  }
for (let k = 0; k < 4; k++) {
  const a = ((k + 0.5) / 4) * Math.PI * 2;
  prop("kiosk", "props/kiosk", "plaza", [plazaX + Math.sin(a) * 17, CURB, plazaZ + Math.cos(a) * 17], yawQ((a * 180) / Math.PI + 180));
}

// Road barriers: the streets closed where the city ends, and roadworks round the steam vents off the boulevard.
const barrier = (parent, pos, yawDeg) => prop("road barrier", dress.chance(0.5) ? "props/barrier" : "props/barrier_2", parent, pos, yawQ(yawDeg + dress.range(-6, 6)));
if (!district)
  for (let k = 0; k <= BLOCKS; k++) {
    const s = -half + k * PITCH, e = half + MARGIN - 4;
    for (const end of [-1, 1])
      for (const off of [-4.5, -1.5, 1.5, 4.5]) {
        barrier("props", [s + off, 0, end * e], 0);
        barrier("props", [end * e, 0, s + off], 90);
      }
  }
for (const v of vents.filter((p) => Math.abs(p[0]) > 10).slice(0, 12)) {
  const alongZ = Math.abs(((v[0] + half) % PITCH + PITCH) % PITCH) < STREET || Math.abs(((v[0] + half) % PITCH + PITCH) % PITCH - PITCH) < STREET;
  for (const side of [-1, 1]) barrier("atmosphere", alongZ ? [v[0] + side * 2.4, 0, v[2]] : [v[0], 0, v[2] + side * 2.4], alongZ ? 90 : 0);
}

// =====================================================================================================================
// World: sky, moon, fog, rain, camera, the benchmark's path
// =====================================================================================================================

write("skies/night-city.sky.json", {
  format: "myco.sky@1",
  mode: "atmosphere",
  sun: { placement: "manual", timeOfDay: 23.5, latitude: 45, dayOfYear: 300, northOffset: 0, elevation: -30, azimuth: 135 },
  atmosphere: { rayleigh: 1, mie: 2, mieAnisotropy: 0.76, groundColor: "#1a1820" },
  gradient: { zenith: "#05070f", horizon: "#2a1a38", ground: "#0a0a10", sharpness: 2 },
  sunDisc: { enabled: false, size: 0.8, glow: 0.4, color: "#fff6e6", intensity: 1 },
  moon: { enabled: true, size: 1.6, glow: 0.6, color: "#dfe6ff", intensity: 1, autoPhase: false, phase: 0.55, texture: "" },
  clouds: [{ enabled: true, coverage: 0.7, density: 0.6, scale: 1, speed: 0.6, direction: 60, altitude: 2, color: "#3a3448" }],
  stars: { enabled: true, density: 0.25, brightness: 0.6, twinkle: 0.4, milkyWay: "", milkyWayIntensity: 0 },
  horizon: { fogBlend: 0.6, height: 10, color: "#3a2442" },
  exposure: 2,
  lighting: { driveSunLight: false, sunIntensity: 0, moonIntensity: 0.25, bake: true, bakeSize: 128, rebakeHours: 0, rebakeInterval: 0 },
}, "the night sky (moon, clouds lit by the city, few stars)");

write("effects/rain.particles.json", {
  format: "myco.particles@2",
  properties: [],
  systems: [
    {
      id: "s1",
      name: "Rain",
      position: [0, 0],
      settings: { space: "world", capacity: 6000 },
      spawn: { settings: { duration: 1, looping: true, startDelay: 0, prewarm: true }, blocks: [{ id: "b1", type: "spawn.rate", inputs: { rate: 3500 } }] },
      initialize: {
        blocks: [
          { id: "b2", type: "init.lifetime", inputs: { lifetime: { random: [1.2, 1.5] } } },
          { id: "b3", type: "init.velocity", inputs: { speed: { random: [22, 28] } } },
          { id: "b4", type: "init.size", inputs: { size: { random: [0.03, 0.06] } } },
          { id: "b5", type: "init.color", inputs: { color: "#b8c8e0a0" } },
          { id: "b6", type: "init.positionCone", inputs: { radius: 36, angle: 4, arc: 360, thickness: 1, mode: "random", spread: 0, offset: [0, 0, 0], rotation: [180, 0, 0] } },
        ],
      },
      update: { blocks: [{ id: "b7", type: "update.collisionDepth", inputs: { bounce: 0, kill: true, thickness: 0.6 } }] },
      output: { type: "stretched", settings: { material: "", texture: `asset:${rainTexture()}`, blending: "alpha", renderOrder: 0, mesh: "builtin:cube", speedScale: 0.05, lengthScale: 1, trailLength: 20 }, blocks: [] },
    },
  ],
  events: [],
}, "rain: GPU streaks round the camera, killed on the depth buffer");

// The benchmark path (ADR 0780 §3.2): south up the boulevard at eye height, east into the plaza and round it, then up
// over the rooftops toward downtown. Each waypoint looks at the next.
const PATH = [
  [0, 1.8, -half + 8], [1.5, 1.8, -half + 60], [-1, 1.8, -half + 120], [0.5, 2.2, -half + 170],
  [2, 2.4, plazaZ - 40], [10, 2.2, plazaZ - 24], [plazaX - 18, 2, plazaZ - 10], [plazaX - 4, 2.6, plazaZ + 2],
  [plazaX + 10, 3.5, plazaZ + 12], [plazaX + 20, 8, plazaZ + 26], [plazaX + 26, 25, plazaZ + 48], [plazaX + 20, 60, plazaZ + 80],
  [plazaX, 95, plazaZ + 120], [plazaX - 40, 125, plazaZ + 150], [plazaX - 90, 140, plazaZ + 170], [plazaX - 140, 140, plazaZ + 160],
].map(([x, y, z]) => P(x, y + CURB, z));
group("bench-path", "BenchPath");
PATH.forEach((p, k) => {
  const nextP = PATH[Math.min(k + 1, PATH.length - 1)], prev = PATH[Math.max(k - 1, 0)];
  const look = k === PATH.length - 1 ? [p[0] + (p[0] - prev[0]), p[1] - 30, p[2] + (p[2] - prev[2])] : nextP;
  const { yaw, pitch } = lookAngles(p, look);
  add(node(`wp${String(k).padStart(2, "0")}`, `Waypoint ${String(k).padStart(2, "0")}`, "bench-path", [T(p, viewQ(yaw, pitch))]));
});
const POSES = [
  ["Boulevard", [0, 1.8, -half + 30], [0, 3, -half + 200]],
  ["Plaza", [plazaX - 22, 2, plazaZ - 18], [plazaX + 10, 4, plazaZ + 8]],
  ["Crowd", [plazaX - 32, 1.7, plazaZ - 33], [plazaX - 32, 1.5, plazaZ + 20]],
  ["Sign Wall", [-2, 3, -half + 110], [-12, 8, -half + 125]],
  ["Wet Street", [STREET / 2 - 1, 1.2, plazaZ - 70], [-STREET / 2, 0, plazaZ - 20]],
  ["Back Street", [-PITCH, 2, -half + 60], [-PITCH, 4, 0]],
  ["Rooftops", [plazaX + 30, 70, plazaZ + 90], [0, 20, 100]],
  ["Overview", [-half - 40, 180, -half - 40], [0, 0, 0]],
];
group("bench-poses", "BenchPoses");
POSES.forEach(([name, p, look], k) => {
  const { yaw, pitch } = lookAngles(p, look);
  add(node(`pose${k}`, `Pose ${k + 1}: ${name}`, "bench-poses", [T(P(p[0], p[1] + CURB, p[2]), viewQ(yaw, pitch))]));
});

// The 1,000-light avenue (ADR 0783 §11, station 6): strings of small lights along both curbs of one street, inactive
// until the many-lights station's avenue view. No random draws, so the rest of the city's files stay as they were.
add({ ...node("avenue", "Light Avenue", null, [T()]), active: false });
{
  const colours = Object.values(NEON).map(hexColour);
  const perSide = AVENUE_LIGHTS / 2, from = -half + 4, step = (BLOCKS * PITCH - 8) / perSide;
  for (let k = 0; k < AVENUE_LIGHTS; k++) {
    const side = k % 2 ? 1 : -1, n = Math.floor(k / 2);
    const pos = P(AVENUE_X + side * (STREET / 2 - 0.3), 4 + (n % 3), from + (n + (side > 0 ? 0.5 : 0)) * step);
    add(node(`avenue${k}`, "Avenue Light", "avenue", [T(pos), pointLight(colours[k % colours.length], 2, AVENUE_RANGE, LOCAL_SHADOWS)]));
  }
}

// The GI station's garage and its traffic (ADR 0784 §12, station 15): a room of built-in cubes whose west wall is a door
// ("Garage Door", raised by the station), lit by a warm point light and a glowing ceiling panel, and 40 cars ("GI Cars")
// in the boulevard's two lanes south of the city, which the station drives north past the garage. Inactive until the
// station's garage view. No random draws, so the rest of the city's files stay as they were.
add({ ...node("gi-garage", "GI Garage", null, [T()]), active: false });
{
  const { x, z, w, h, d, wall } = GARAGE;
  const box = (id, name, centre, size, mat) => add(node(id, name, "gi-garage", [T(P(centre[0], centre[1], centre[2]), ID, size), meshR("builtin:cube", mat, { occlusion: "none" })]));
  box("gi-garage-floor", "Garage Floor", [x, -0.05 + CURB, z], [w, 0.1, d], "concrete_damp");
  box("gi-garage-roof", "Garage Roof", [x, h + wall / 2, z], [w + wall * 2, wall, d + wall * 2], "concrete_damp");
  box("gi-garage-back", "Garage Back Wall", [x + w / 2 + wall / 2, h / 2, z], [wall, h, d + wall * 2], "concrete_damp");
  box("gi-garage-north", "Garage North Wall", [x, h / 2, z + d / 2 + wall / 2], [w, h, wall], "concrete_damp");
  box("gi-garage-south", "Garage South Wall", [x, h / 2, z - d / 2 - wall / 2], [w, h, wall], "concrete_damp");
  // The door: the west wall, facing the boulevard; the station slides it up.
  box("gi-garage-door", "Garage Door", [x - w / 2 - wall / 2, h / 2, z], [wall, h, d + wall * 2], "concrete_damp");
  box("gi-garage-panel", "Garage Ceiling Panel", [x, h - 0.06, z], [w * 0.6, 0.05, d * 0.3], "lamp_glow");
  add(node("gi-garage-light", "Garage Light", "gi-garage", [T(P(x, h - 0.6, z)), pointLight([1, 0.82, 0.62, 1], 60, 14)]));
  const paints = Object.keys(PAINTS);
  for (let k = 0; k < GARAGE_CARS; k++) {
    const lane = k % 2 ? 3 : -3;
    add(inst(`gi-car${k}`, "GI Car", `props/car_${paints[k % paints.length]}`, "gi-garage", P(lane, CURB, -half - 55 + Math.floor(k / 2) * 14), yawQ(0)));
  }
}

// ADR 0785 §8: planar reflections on the wet avenue's shop windows and a mirror in a shop on the sign wall's street,
// cookies on the floodlights (above) and on ceiling-fan lights, tube lights in the signs, and manhole covers whose
// decals change the road's normal. No random draws, so the rest of the city's files stay as they were.
floodlightCookie();
const FAN_COOKIE = `asset:${fanCookie()}`;
const manhole = manholeDecal();
material("mirror", { color: "#f2f4f6", roughness: 0.02, metalness: 1 });
{
  /** A building's street face: its outward normal in world space. */
  const faceNormal = (bld) => [Math.sin((bld.yaw * Math.PI) / 180), 0, Math.cos((bld.yaw * Math.PI) / 180)];
  const byDistance = (list, at) => list.map((b) => [b, Math.hypot(b.x - at[0], b.z - at[2])]).sort((a, b) => a[1] - b[1] || (a[0].id < b[0].id ? -1 : 1)).map(([b]) => b);
  // Buildings fronting the boulevard (x = 0) on its west side (facing +X) or its east side (facing −X).
  const boulevard = (sign) => buildings.filter((b) => Math.abs(faceNormal(b)[0] + sign) < 1e-6 && Math.abs(facePoint(b, 0, 0, 0)[0]) < STREET / 2 + SIDEWALK + 1);
  group("planar", "Planar Probes");
  // The wet avenue's shop windows: west of the boulevard, facing the wet station's camera.
  const wetAt = [-STREET / 2, 0, plazaZ - 45];
  for (const bld of byDistance(boulevard(-1), wetAt).slice(0, WINDOW_MIRRORS)) {
    const at = facePoint(bld, 0, 0.43, 1.7);
    add(node(`planar-${bld.id}`, "Shop Window Probe", "planar", [T(P(...at), yawQ(bld.yaw)), C("engine.PlanarReflectionProbe", { size: [bld.w - 1.2, 3.1], influenceDepth: 0.3, maxRoughness: 0.2, refresh: "everyFrame", far: 60, resolution: "tier", roughReflections: true })]));
  }
  // A mirror inside a shop on the sign wall's street (the GI station's view 8), behind its glass.
  const signsAt = [-6, 0, -half + 110];
  const shop = byDistance(boulevard(-1), signsAt)[0];
  if (shop) {
    const at = facePoint(shop, 0, 0.1, 1.5);
    add(node("station8-mirror", "Station 8 Mirror", "planar", [T(P(...at), yawQ(shop.yaw)), C("engine.PlanarReflectionProbe", { size: [2, 2.4], influenceDepth: 0.1, maxRoughness: 0.1, refresh: "everyFrame", far: 30, resolution: "half", roughReflections: false })]));
    add(node("station8-mirror-glass", "Mirror", "station8-mirror", [T([0, 0, -0.02], ID, [2, 2.4, 0.02]), meshR("builtin:cube", "mirror", { castShadows: false, occlusion: "occludee" })]));
  }
  // Ceiling-fan lights under the awnings of the boulevard's east side, the walk station's sidewalk: each turns its cookie.
  group("fans", "Fan Lights");
  const walkFrom = -half + 40;
  const fronts = boulevard(1).filter((b) => b.z > walkFrom - 20).sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
  fronts.slice(0, FAN_LIGHTS).forEach((bld, k) => {
    const at = facePoint(bld, 0, 1.6, 3.4);
    add(node(`fan${k}`, "Fan Light", "fans", [T(P(...at), viewQ(bld.yaw, -90)), spotLight([1, 0.86, 0.66, 1], 30, 8, 80, { cookie: FAN_COOKIE }), C("nightcity.FanLight", { speed: 120 + 15 * (k % 4), phase: 37 * k })]));
  });
  // Tube lights along the signs nearest the sign wall's street: a neon tube in front of each, the sign's colour.
  group("tubes", "Sign Tubes");
  const near = placedSigns.filter((p) => p.s.shape !== "blade").map((p) => [p, Math.hypot(...[0, 2].map((c) => facePoint(p.s.bld, p.s.along, p.s.out, p.s.y)[c] - signsAt[c]))]);
  near.sort((a, b) => a[1] - b[1]);
  near.slice(0, SIGN_TUBES).forEach(([p], k) => {
    const length = SIGN_SHAPES[p.s.shape].size[0] * 0.9;
    const at = facePoint(p.s.bld, p.s.along, p.s.out + 0.25, p.s.y - SIGN_SHAPES[p.s.shape].size[1] / 2 - 0.1);
    add(node(`tube${k}`, "Sign Tube", "tubes", [T(P(...at), yawQ(p.s.bld.yaw)), C("engine.Light", { type: "area", areaShape: "tube", width: r3(length), height: 0.05, color: hexColour(p.hex), intensity: 6, range: 10, castShadows: false, volumetricIntensity: 0.6 })]));
  });
  // Manhole covers down the boulevard's two lanes: decals over the road that change its colour, normal and smoothness.
  group("decals", "Street Decals");
  for (let k = 0; k < MANHOLES; k++) {
    const lane = k % 2 ? 3.5 : -3.5, z = -half + 18 + Math.floor(k / 2) * 23 + (k % 2) * 9;
    add(node(`manhole${k}`, "Manhole", "decals", [T(P(lane, 0.3, z), viewQ(0, -90)), C("engine.DecalProjector", { texture: `asset:${manhole.colour}`, normalMap: `asset:${manhole.normal}`, size: [0.9, 0.9, 0.6], blend: "alpha", roughness: 0.35, metallic: 0.8 })]));
  }
}

// The shadow and many-lights stations (ADR 0782 §10, 0783 §11; scripts/bench/FeatureStation.ts): a node per view under
// "BenchStations", whose children are the camera's poses: one for a still view, a turn, or a light's sweep; the start
// and the end for a walk, a drive or a cut. The station script reads the motion from its own table, by the view's name.
const STATIONS = [];
const addStation = (name, ...poses) => STATIONS.push([name, poses]);
const plazaStill = [[plazaX - 22, 2, plazaZ - 18], [plazaX + 10, 4, plazaZ + 8]];
addStation("plaza", plazaStill);
// A walk along the boulevard's east sidewalk, through its walkers: 15 m (10 s at 1.5 m/s).
addStation("walk", [[STREET / 2 + 2, 1.7, -half + 40], [STREET / 2 + 2, 1.7, -half + 200]], [[STREET / 2 + 2, 1.7, -half + 40 + WALK_SPEED * 10], [STREET / 2 + 2, 1.7, -half + 200]]);
// A car up the boulevard: 150 m (10 s at 15 m/s).
addStation("car", [[3, 1.2, -half + 20], [3, 1.2, -half + 200]], [[3, 1.2, -half + 20 + CAR_SPEED * 10], [3, 1.2, half]]);
// The turn starts looking into the plaza from its south-west corner.
addStation("turn", [[plazaX - 30, 1.8, plazaZ - 30], [plazaX, 2, plazaZ]]);
// The cut: from the boulevard at eye height to the rooftops.
addStation("cut", [[0, 1.8, -half + 30], [0, 3, -half + 200]], [[plazaX + 30, 70, plazaZ + 90], [0, 20, 100]]);
// The moon's sweep, seen from the plaza (the script turns the moon, not the camera).
addStation("moon", plazaStill);
// The 16 shadowed floodlights at once: high behind the boulevard's south end, looking up it to the plaza.
addStation("spots", [[20, 60, -half - 24], [25, 0, -110]]);
// The neon block: the sign wall, a third of its signs animated (flicker, pulse, cycle).
addStation("neon", [[-2, 3, -half + 110], [-12, 8, -half + 125]]);
// The 1,000-light avenue, looked down from its south end.
addStation("avenue", [[AVENUE_X, 2, -half + 10], [AVENUE_X, 3, 0]]);
// The fog street: beside the steam vent with the most vents near it, looking at it along its street.
{
  const near = (v) => vents.filter((w) => Math.hypot(w[0] - v[0], w[2] - v[2]) < 40).length;
  const vent = vents.reduce((best, v) => (near(v) > near(best) ? v : best));
  const onLine = (c) => Math.abs(((((c + half) % PITCH) + PITCH + PITCH / 2) % PITCH) - PITCH / 2) <= 3;
  const alongZ = onLine(vent[0]);
  const back = alongZ ? [vent[0], 1.8, vent[2] - 14] : [vent[0] - 14, 1.8, vent[2]];
  addStation("fog", [back, [vent[0], 1.5, vent[2]]]);
}
// The GI station's own views (ADR 0784 §12; its others are the views above): station 8, the street lit by its signs alone
// (the station turns the moon, the lamps and the windows off), down the sign wall's street; station 14, the wet avenue,
// at its smoothest puddles; station 15, the garage across the boulevard, its door opening and 40 cars passing.
addStation("signs", [[-4, 1.8, -half + 90], [-8, 5, -half + 130]]);
addStation("wet", [[STREET / 2 - 1, 1.2, plazaZ - 70], [-STREET / 2, 0, plazaZ - 20]]);
addStation("garage", [[-4, 1.8, GARAGE.z - 6], [GARAGE.x, 2, GARAGE.z]]);
// The crowd station's own views (ADR 0786 §4.10; its street walk is "walk" above): 0780's pose 3 at eye height in the
// crowd, and the plaza from above with tiers 2–4 in view.
addStation("crowd", [[plazaX - 32, 1.7, plazaZ - 33], [plazaX - 32, 1.5, plazaZ + 20]]);
addStation("overhead", [[plazaX - 70, 55, plazaZ - 70], [plazaX, 0, plazaZ]]);
group("bench-stations", "BenchStations");
for (const [name, poses] of STATIONS) {
  const id = `station-${name}`;
  add(node(id, name, "bench-stations", [T()]));
  poses.forEach(([p, look], k) => {
    const { yaw, pitch } = lookAngles(p, look);
    add(node(`${id}-${k}`, k === 0 ? "From" : "To", id, [T(P(p[0], p[1] + CURB, p[2]), viewQ(yaw, pitch))]));
  });
}

const start = lookAngles(PATH[0], PATH[1]);
const camera = node("camera", "Main Camera", null, [
  T(PATH[0], viewQ(start.yaw, start.pitch)),
  C("engine.Camera", { projection: "perspective", fieldOfView: 60, near: 0.2, far: 1500, occlusionCulling: true }),
  C("engine.PostProcessing", {
    toneMapping: "agx",
    exposureMode: "manual",
    exposure: 1.3,
    bloom: true,
    bloomIntensity: 0.9,
    bloomThreshold: 0.9,
    bloomRadius: 0.8,
    ambientOcclusion: true,
    aoIntensity: 1.2,
    aoRadius: 1,
    contrast: 0.08,
    saturation: 0.1,
    vignette: true,
    vignetteDarkness: 0.4,
    vignetteOffset: 0.6,
    chromaticAberration: true,
    chromaticAberrationAmount: 0.0015,
    screenSpaceReflections: true,
    ssrIntensity: 1,
    ssrMaxDistance: 80,
    ssrThickness: 0.5,
    screenSpaceGI: true,
    ssgiIntensity: 0.8,
    ssgiRadius: 4,
  }),
  C("nightcity.FlyCamera", { yaw: r3(start.yaw), pitch: r3(start.pitch), speed: 12, lookSensitivity: 0.15, minHeight: 0.8 }),
]);
const rain = node("rain", "Rain", "camera", [T([0, 22, 6]), C("engine.ParticleSystem", { effect: "asset:effects/rain.particles.json" })]);
const moon = node("moon", "Moon", null, [
  T([0, 200, 0], viewQ(-40, -35)),
  C("engine.Light", { type: "directional", color: [0.62, 0.7, 1, 1], intensity: 0.12, sun: false, castShadows: true, shadowArea: 200, shadowQuality: "pcf", shadowSoftness: 0.4, volumetricIntensity: 1 }),
]);
const environment = node("environment", "Sky and Environment", null, [T(), C("engine.Environment", { map: "asset:skies/night-city.sky.json", intensity: 0.35, skybox: true })]);
const fog = node("fog", "Fog", null, [
  T(),
  C("engine.Fog", {
    mode: "exponential",
    colorMode: "constant",
    color: [0.08, 0.07, 0.13, 1],
    density: 0.006,
    affectsSkybox: true,
    skyboxFog: 0.6,
    heightFog: true,
    heightFogDensity: 0.03,
    heightFogBase: 0,
    heightFogFalloff: 0.12,
    volumetric: true,
    volumetricDistance: 120,
    albedo: [0.9, 0.92, 1, 1],
    anisotropy: 0.55,
    ambient: 0.5,
    temporal: true,
    volumetricSampling: "jittered",
    noise: 0.4,
    noiseScale: 18,
    wind: [1.2, 0, 0.6],
  }),
]);

const scene = { format: SCENE_FORMAT, nodes: [camera, rain, moon, environment, fog, ...nodes] };
const stationNodes = [];
let station = null;
if (district) {
  // A world district: its city for world.mjs, without the sample's bench path, poses and stations (the world has its own).
  const benchOnly = new Set(["bench-path", "bench-poses", "bench-stations"]);
  for (const n of nodes) if (benchOnly.has(n.parent)) benchOnly.add(n.id);
  world.built = { nodes: nodes.filter((n) => !benchOnly.has(n.id)), camera, rain, moon, environment, fog, counts };
} else {
  write("scenes/main.scene.json", sceneText(scene), "the city (this generator)");

  // The cluster station (ADR 0781 §9) is a scene of its own, so the city's scene (and its benchmark) stays as it is: the
  // station's district built after everything above, from a random source of its own, under the city's camera, moon,
  // sky and fog. The bench loads it for `?station=clusters`.
  station = buildStation({ add: (n) => (stationNodes.push(n), n), paints: Object.keys(PAINTS) });
  const stationCamera = { ...camera, components: camera.components.map((c) => (c.type === "engine.Transform" ? T(PATH[0]) : c)) };
  write("scenes/station.scene.json", sceneText({ format: SCENE_FORMAT, nodes: [stationCamera, rain, moon, environment, fog, ...stationNodes] }), "the cluster station (this generator)");

  // The crowd's lanes (ADR 0786 §4.10), from the blocks alone.
  write("crowd/sidewalks.crowdlanes.json", lanesText(sidewalkLanes({ blocks: BLOCKS, block: BLOCK, pitch: PITCH, sidewalk: SIDEWALK, curb: CURB, agents: WALKERS })), "the crowd's sidewalk lanes: a loop round each block and the crossings between them (lanes.mjs)");
  // The crowd set: one archetype, the walkers' figure, its jackets as variants and their idle and walk clips.
  write("crowd/walkers.crowdset.json", {
    format: "myco.crowdset@1",
    archetypes: [{
      model: "asset:models/RiggedFigure.glb",
      variants: Object.values(JACKETS).map((c) => [c]),
      clips: [{ name: "idle", clip: "asset:clips/idle.anim.json", speed: 0 }, { name: "walk", clip: "asset:clips/walk.anim.json", speed: WALK_CLIP_SPEED }],
      tierDistances: [6, 40, 120, 250],
      weight: 1,
      radius: 0.3,
    }],
  }, "the crowd set: the walkers' figure, its four jackets and its clips, for the Crowd Agents node (ADR 0786 §4.10)");
}

// The third-party models' import settings (listed with their models under Third-party art).
writeHifiMeta();
// Materials last (their files are listed with the rest).
for (const [name, m] of materials) write(`materials/${name}.material.json`, m, m.texture?.includes("asphalt") || m.texture?.includes("concrete") ? "material: ambientCG maps, made wet by prepare-assets.mjs (see Third-party art)" : "material");

// The tiled surfaces' maps repeat: the road, the sidewalks and the facades take their UVs in metres (one tile every few
// metres), and an image clamps unless its import settings say otherwise (ADR 0040), which smeared the edge texels down
// every sidewalk and up every tall facade.
const TILED = ["asphalt_wet", "concrete_damp", ...Object.keys(facadeMaps).map(facade)];
for (const name of TILED)
  for (const map of ["texture", "normalMap", "metalRoughMap", "emissionMap"]) {
    const ref = materials.get(name)[map];
    if (ref) write(`${ref.slice("asset:".length)}.meta.json`, { format: "myco.import@1", wrap: "repeat" }, "import settings: repeats across a tiled surface");
  }

// =====================================================================================================================
// Counts, LICENSES.md
// =====================================================================================================================

const propTotal = Object.values(counts.props).reduce((a, b) => a + b, 0);
const summary = { ...counts, propTotal, station, stationNodes: stationNodes.length, nodes: scene.nodes.length, meshes: meshTriangles.size, materials: materials.size, stripes: stripes.length };
if (!district) console.log(JSON.stringify(summary, null, 2));

const THIRD_PARTY = [
  ["textures/asphalt_wet_color.jpg", "ambientCG Asphalt026C", "colour, resized to 1024², darkened where wet"],
  ["textures/asphalt_wet_normal.jpg", "ambientCG Asphalt026C", "OpenGL normal, resized, flattened in puddles"],
  ["textures/asphalt_wet_arm.jpg", "ambientCG Asphalt026C", "roughness, resized, damp and mirror-smooth in seeded puddles; occlusion white, metalness black"],
  ["textures/concrete_damp_color.jpg", "ambientCG Concrete034", "colour, resized, darkened (damp)"],
  ["textures/concrete_damp_normal.jpg", "ambientCG Concrete034", "OpenGL normal, resized"],
  ["textures/concrete_damp_arm.jpg", "ambientCG Concrete034", "roughness, resized, damp"],
];
const ours = [...written.entries()].filter(([f]) => !THIRD_PARTY.some(([t]) => t === f) && !f.startsWith("models/hifi/")).sort(([a], [b]) => a.localeCompare(b));
const licences = `# Night city: licences

Every file of the sample that isn't code or text, where it came from and under what licence. Code (\`scripts/\`,
\`tools/\`) and text (\`README.md\`, \`project.json\`, \`sample.json\`) are the engine's own.

## Generated (CC0 1.0)

Written by \`tools/generate.mjs\` (seed ${SEED}) from no source data, dedicated to the public domain under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

| File | Notes |
|---|---|
${ours.map(([f, note]) => `| \`${f}\` | ${note} |`).join("\n")}
| \`clips/walk.anim.json\` | the walk cycle authored for the Rigged Figure by the tech demo's \`tools/life.mjs\`, copied by \`tools/prepare-assets.mjs\` |
| \`clips/idle.anim.json\` | the idle authored for the Rigged Figure by the tech demo's \`tools/life.mjs\`, copied by \`tools/prepare-assets.mjs\` |

## Third-party art

### ambientCG (CC0 1.0)

Fetched and prepared by \`tools/prepare-assets.mjs\`. ambientCG's assets are CC0 (<https://ambientcg.com/>, by Lennart
Demes and contributors).

| File | Source | Change |
|---|---|---|
${THIRD_PARTY.map(([f, src, change]) => `| \`${f}\` | [${src.split(" ")[1]}](https://ambientcg.com/view?id=${src.split(" ")[1]}) | ${change} |`).join("\n")}

### Khronos glTF Sample Assets (CC BY 4.0)

**Attribution required:** \`models/RiggedFigure.glb\` is the Khronos glTF sample model *Rigged Figure*, (c) 2017 Cesium,
licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See CREDITS.md.

| File | Source | Author | Licence | Notes |
|---|---|---|---|---|
| \`models/RiggedFigure.glb\` | [Rigged Figure](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/RiggedFigure) | Cesium (© 2017 Cesium) | CC BY 4.0 | copied unchanged from the tech demo: the walkers |
| \`models/RiggedFigure.glb.meta.json\` | as above | Cesium (© 2017 Cesium) | CC BY 4.0 | import settings |

${hifiLicences()}`;
write("LICENSES.md", licences, "this file");
// LICENSES.md lists itself; take it back out of the next run's table.
written.delete("LICENSES.md");
