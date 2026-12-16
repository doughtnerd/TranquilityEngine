// Builds the lighthouse on the north headland (milestone M7b, docs/design/techdemo/plan.md §2.2 station 9). Run by hand,
// never by the build, after village.mjs (it sets the camera's CameraShake the wind tunes):
//
//   node samples/techdemo/tools/lighthouse.mjs
//
// It writes:
// - the lighthouse prefab, from built-in shapes: a stone plinth, a tapering white tower with a red band, a gallery with a
//   rail, a lantern room glazed with thin glass (no shadows, so the beams pass), a verdigris dome, a keeper's cottage;
// - its lens carriage, turned by `techdemo.LighthouseLens` (a looping tween): a Fresnel lens of `physical` material
//   with transmission and iridescence, prism rings and bull's-eye panels, the lamp, and two back-to-back volumetric spot
//   beams (candela, PCSS shadows, a high `volumetricIntensity`) that sweep with it;
// - the headland's weather: a fog volume rolling up the cliff face, wind-blown spindrift particles (ambient effect
//   type), and a `techdemo.WindZone` that gives the main camera's `CameraShake` hand-held noise near the tower;
// - the station captions (`strings/lighthouse*.strings.json`, en, fr, de);
// - scene nodes with ids starting "lh-" (re-running replaces them) and its block of LICENSES.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { heightAt } from "./bay.mjs";
import { SAMPLE } from "./lib.mjs";
import { C, D, ID, T, Tool, inst, mesh, n, qAxis, qMul, r3, viewQ, yawQ } from "./scenekit.mjs";

const tool = new Tool("lighthouse", "lh-");
const scene = JSON.parse(readFileSync(join(SAMPLE, "scenes/main.scene.json"), "utf8"));
if (!scene.nodes.some((x) => x.id === "camera")) throw new Error("the scene has no main camera");

// The site: the north headland's seaward meadow, about 35 m back from the cliff edge (the shore is at x ≈ -234 here).
const CX = -196, CZ = 198, PLINTH_R = 4;
let groundMin = Infinity, groundMax = -Infinity;
for (let x = CX - PLINTH_R - 4; x <= CX + PLINTH_R + 4; x += 0.5)
  for (let z = CZ - PLINTH_R - 4; z <= CZ + PLINTH_R + 4; z += 0.5) {
    const h = heightAt(x, z);
    groundMin = Math.min(groundMin, h);
    groundMax = Math.max(groundMax, h);
  }
// The tower's base (the prefab's origin) stands 1 m below the highest ground under the plinth: its top is 0.2 m above it.
const GROUND = r3(groundMax - 1);
if (groundMax - groundMin > 3) throw new Error(`the lighthouse site is too steep (${groundMin.toFixed(2)}–${groundMax.toFixed(2)})`);

// =====================================================================================================================
// Materials
// =====================================================================================================================

const M = {
  plaster: tool.material("lh_plaster", { pbr: "Plaster001", color: "#f2eee6", tiling: [6, 2] }),
  red: tool.material("lh_red", { pbr: "PaintedPlaster017", color: "#9e2b22", tiling: [6, 2] }),
  stone: tool.material("lh_stone", { pbr: "Bricks105", color: "#bfb6a8", tiling: [8, 1] }),
  iron: tool.material("lh_iron", { pbr: "Metal049A", color: "#2f3a36", tiling: [2, 1] }),
  copper: tool.material("lh_copper", { pbr: "Metal049A", shader: "physical", color: "#5d8c78", metalness: 0.75, roughness: 0.45, tiling: [2, 2] }),
  glass: tool.material("lh_glass", { shader: "physical", color: "#eef4f2", roughness: 0.03, metalness: 0, transmission: 0.95, ior: 1.5, thickness: 0.01 }),
  // The Fresnel lens: thick, faintly green crown glass whose prisms throw rainbows (transmission + iridescence, ADR 0052).
  lens: tool.material("lh_lens", {
    shader: "physical", color: "#f4f8f6", roughness: 0.04, metalness: 0, transmission: 0.9, ior: 1.52, thickness: 0.12,
    attenuationColor: "#dff2e6", attenuationDistance: 0.6, iridescence: 0.6, iridescenceIOR: 1.35, iridescenceThicknessMin: 200, iridescenceThicknessMax: 520,
  }),
  prism: tool.material("lh_prism", {
    shader: "physical", color: "#f8fbfa", roughness: 0.02, metalness: 0, transmission: 0.85, ior: 1.6, thickness: 0.05,
    iridescence: 1, iridescenceIOR: 1.45, iridescenceThicknessMin: 250, iridescenceThicknessMax: 700,
  }),
  brass: tool.material("lh_brass", { shader: "physical", color: "#c39a4a", metalness: 1, roughness: 0.28, clearcoat: 0.4, clearcoatRoughness: 0.1 }),
  lamp: tool.material("lh_lamp", { color: "#fff1d0", roughness: 1, emission: "#ffe6b0", emissionIntensity: 80000, fog: false }),
  window: tool.material("lh_window", { color: "#2a2420", roughness: 0.3, emission: "#ffb760", emissionIntensity: 2500 }),
  wood: tool.material("lh_wood", { pbr: "Wood098", color: "#4a3324", tiling: [1, 2] }),
  roof: tool.material("lh_roof", { pbr: "RoofingTiles013A", color: "#7c4636", tiling: [3, 2] }),
};
tool.writeMaterials();

const box = (material, more) => mesh("builtin:cube", material, more);
const cyl = (material, more) => mesh("builtin:cylinder", material, more);
const ball = (material, more) => mesh("builtin:sphere", material, more);
/** See-through parts of the lantern room cast no shadows, so the beams' shadow maps don't stop at the glass. */
const clear = { castShadows: false };

// =====================================================================================================================
// Wind-blown spindrift (ADR 0057, 0094): streaks of spray and seed fluff blown east over the clifftop
// =====================================================================================================================

let bid = 0;
const block = (type, inputs = {}) => ({ id: `b${++bid}`, type, inputs });
const rnd = (a, b) => ({ random: [a, b] });
const grad = (colors, alphas) => ({ gradient: { colors, alphas } });
const out = (type, settings, blocks = []) => ({ type, settings: { material: "", texture: "", blending: "alpha", renderOrder: 0, mesh: "builtin:cube", speedScale: 0, lengthScale: 1, trailLength: 20, ...settings }, blocks });
const wind = tool.write("effects/lighthouse_wind.particles.json", {
  format: "myco.particles@2",
  settings: { effectType: "builtin:effecttype/ambient" },
  properties: [],
  systems: [
    {
      id: "s1", name: "Spindrift", position: [0, 0], settings: { space: "world", capacity: 260 },
      spawn: { settings: { duration: 3, looping: true, startDelay: 0, prewarm: true }, blocks: [block("spawn.rate", { rate: 55 })] },
      initialize: {
        blocks: [
          block("init.lifetime", { lifetime: rnd(3, 5) }),
          block("init.positionRectangle", { width: 60, height: 8, thickness: 1, mode: "random", spread: 0, offset: [0, 0, 0], rotation: [0, 90, 0] }),
          block("init.velocity", { speed: rnd(0.5, 1.5) }),
          block("init.size", { size: rnd(0.04, 0.09) }),
          block("init.color", { color: rnd("#f4f1eaff", "#dfe6e8ff") }),
        ],
      },
      update: {
        blocks: [
          // The westerly: a steady push east (the effect's +X) with gusty turbulence, lifting as it meets the cliff.
          block("update.forceOverLife", { x: 7, y: 0.6, z: 0.4 }),
          block("update.limitSpeed", { speed: 11 }),
          block("update.turbulence", { scale: [6, 3, 6], octaves: 2, velocity: [2.5, 1.2, 2.5], timeScale: [0.8, 0.8, 0.8] }),
          block("update.colorOverLife", { color: grad([[0, "#ffffff"], [1, "#ffffff"]], [[0, 0], [0.15, 0.7], [0.8, 0.5], [1, 0]]) }),
        ],
      },
      output: out("stretched", { texture: "asset:textures/generated/spark.png", speedScale: 0.06, lengthScale: 1, softness: 0.3, lighting: "lit" }), // ADR 0706: lit by the sun and sky
    },
  ],
}, "lighthouse spindrift: ambient effect type, stretched streaks blown east");

// =====================================================================================================================
// The lighthouse (prefab, local frame: origin on the ground at the tower's axis, +X east toward the meadow, +Z north)
// =====================================================================================================================

const nodes = [];
const add = (id, name, parent, components, extra) => nodes.push(n(id, name, parent, components, extra));
const part = (id, name, parent, pos, scale, components, rot = ID) => add(id, name, parent, [T(pos, rot, scale), ...components]);

const PLINTH_H = 4.5, BASE = 1.2; // the plinth reaches well into the sloping ground; the tower starts on it
const DRUMS = [5.6, 5.25, 4.9, 4.55, 4.2], DRUM_H = 3.6;
const TOWER_TOP = BASE + DRUMS.length * DRUM_H;
const GALLERY_Y = TOWER_TOP + 0.25, GALLERY_R = 2.75;
const LANTERN_WALL_Y = GALLERY_Y + 0.25, GLAZING_Y = LANTERN_WALL_Y + 0.9, GLAZING_H = 2.4, GLAZING_R = 1.6;
const CARRIAGE_Y = GLAZING_Y + GLAZING_H / 2;
const ROOF_Y = GLAZING_Y + GLAZING_H;

add("lighthouse", "Lighthouse", null, [
  T(),
  C("techdemo.WindZone", { radius: 45, noise: "handheld", strength: 0.8, frequency: 1.6, fadeSeconds: 1.5 }),
]);

// Tower.
add("tower", "Tower", "lighthouse", [T()]);
part("plinth", "Stone Plinth", "tower", [0, BASE - PLINTH_H / 2, 0], [2 * PLINTH_R, PLINTH_H, 2 * PLINTH_R], [cyl(M.stone)]);
DRUMS.forEach((d, i) => {
  // White drums with a red band below the gallery, as the coast's daymarks are painted.
  part(`drum-${i}`, `Drum ${i + 1}`, "tower", [0, BASE + DRUM_H * (i + 0.5), 0], [d, DRUM_H, d], [cyl(i === DRUMS.length - 2 ? M.red : M.plaster)]);
});
part("cornice", "Cornice", "tower", [0, TOWER_TOP + 0.12, 0], [DRUMS.at(-1) + 0.5, 0.24, DRUMS.at(-1) + 0.5], [cyl(M.stone)]);
part("door", "Door", "tower", [DRUMS[0] / 2 + 0.02, BASE + 1.1, 0], [0.12, 2.2, 1.1], [box(M.wood)]);
part("door-step", "Door Step", "tower", [DRUMS[0] / 2 + 0.5, BASE - 0.1, 0], [1.2, 0.2, 1.6], [box(M.stone)]);
// Small lit windows up the stair (the keeper's oil lamps), alternating sides.
for (let i = 0; i < 4; i++) {
  const y = BASE + 3 + i * 3.8, side = i % 2 ? -1 : 1, r = DRUMS[Math.min(DRUMS.length - 1, Math.floor((y - BASE) / DRUM_H))] / 2;
  part(`window-${i}`, `Stair Window ${i + 1}`, "tower", [0.0, y, side * (r - 0.02)], [0.5, 0.9, 0.1], [box(M.window, { castShadows: false })]);
}

// Gallery: a deck, posts and a rail of short straight segments.
add("gallery", "Gallery", "lighthouse", [T([0, GALLERY_Y, 0])]);
part("gallery-deck", "Gallery Deck", "gallery", [0, 0, 0], [2 * GALLERY_R + 0.3, 0.2, 2 * GALLERY_R + 0.3], [cyl(M.iron)]);
const POSTS = 16, SEG = 2 * GALLERY_R * Math.sin(Math.PI / POSTS), MID_R = GALLERY_R * Math.cos(Math.PI / POSTS);
for (let i = 0; i < POSTS; i++) {
  const a = (i / POSTS) * 2 * Math.PI, b = ((i + 0.5) / POSTS) * 2 * Math.PI;
  part(`post-${i}`, `Rail Post ${i + 1}`, "gallery", [r3(GALLERY_R * Math.cos(a)), 0.55, r3(GALLERY_R * Math.sin(a))], [0.05, 1, 0.05], [cyl(M.iron)]);
  // A segment runs along the tangent: its length on local Z, turned so Z is perpendicular to the radius at angle b.
  part(`rail-${i}`, `Rail ${i + 1}`, "gallery", [r3(MID_R * Math.cos(b)), 1.05, r3(MID_R * Math.sin(b))], [0.05, 0.05, r3(SEG + 0.04)], [box(M.iron)], yawQ(-(b * 180) / Math.PI));
}

// Lantern room: a low iron wall, glazing with mullions, a roof plate, a verdigris dome, a vent ball and a finial.
add("lantern-room", "Lantern Room", "lighthouse", [T()]);
part("lantern-wall", "Lantern Wall", "lantern-room", [0, LANTERN_WALL_Y + 0.45, 0], [2 * GLAZING_R + 0.2, 0.9, 2 * GLAZING_R + 0.2], [cyl(M.red)]);
part("glazing", "Glazing", "lantern-room", [0, GLAZING_Y + GLAZING_H / 2, 0], [2 * GLAZING_R, GLAZING_H, 2 * GLAZING_R], [cyl(M.glass, clear)]);
for (let i = 0; i < 8; i++) {
  const a = ((i + 0.5) / 8) * 2 * Math.PI;
  part(`mullion-${i}`, `Mullion ${i + 1}`, "lantern-room", [r3((GLAZING_R + 0.02) * Math.cos(a)), GLAZING_Y + GLAZING_H / 2, r3((GLAZING_R + 0.02) * Math.sin(a))], [0.07, GLAZING_H, 0.07], [box(M.iron, clear)]);
}
part("roof-plate", "Roof Plate", "lantern-room", [0, ROOF_Y + 0.1, 0], [2 * GLAZING_R + 0.5, 0.2, 2 * GLAZING_R + 0.5], [cyl(M.copper)]);
part("dome", "Dome", "lantern-room", [0, ROOF_Y + 0.2, 0], [2 * GLAZING_R + 0.2, 1.9, 2 * GLAZING_R + 0.2], [ball(M.copper)]);
part("vent", "Vent Ball", "lantern-room", [0, ROOF_Y + 1.3, 0], [0.55, 0.55, 0.55], [ball(M.copper)]);
part("finial", "Finial", "lantern-room", [0, ROOF_Y + 2.0, 0], [0.07, 1.1, 0.07], [cyl(M.iron)]);

// The lens carriage: everything on it turns with `techdemo.LighthouseLens`.
add("carriage", "Lens Carriage", "lighthouse", [T([0, CARRIAGE_Y, 0]), C("techdemo.LighthouseLens", { turnSeconds: 12, angle: 0 })]);
part("pedestal", "Pedestal", "lighthouse", [0, (LANTERN_WALL_Y + CARRIAGE_Y - 0.9) / 2, 0], [0.5, CARRIAGE_Y - 0.9 - LANTERN_WALL_Y, 0.5], [cyl(M.brass)]);
part("lens", "Fresnel Lens", "carriage", [0, 0, 0], [1.3, 1.7, 1.3], [cyl(M.lens, clear)]);
for (let i = 0; i < 6; i++) part(`prism-${i}`, `Prism Ring ${i + 1}`, "carriage", [0, r3(-0.75 + i * 0.3), 0], [1.42, 0.07, 1.42], [cyl(M.prism, clear)]);
for (const [side, z] of [["north", 0.68], ["south", -0.68]]) {
  part(`bullseye-${side}`, `Bull's-eye (${side})`, "carriage", [0, 0, z], [0.9, 0.08, 0.9], [cyl(M.prism, clear)], qAxis([1, 0, 0], 90));
}
part("frame-top", "Lens Frame (top)", "carriage", [0, 0.9, 0], [1.36, 0.1, 1.36], [cyl(M.brass)]);
part("frame-bottom", "Lens Frame (bottom)", "carriage", [0, -0.9, 0], [1.36, 0.1, 1.36], [cyl(M.brass)]);
part("lamp", "Lamp", "carriage", [0, 0, 0], [0.32, 0.32, 0.32], [ball(M.lamp, clear)]);
add("lamp-light", "Lamp Glow", "carriage", [T(), C("engine.Light", { type: "point", unit: "lumen", intensity: 900, color: [1, 0.9, 0.72, 1], range: 9, castShadows: false, volumetricIntensity: 1 })]);
// Two beams, back to back along the bull's-eyes (a spot shines along its node's +Z), dipped 1.5° to sweep the sea.
for (const [side, yaw] of [["north", 0], ["south", 180]]) {
  add(`beam-${side}`, `Beam (${side})`, "carriage", [
    T([0, 0, r3(Math.cos(yaw * D) * 0.75)], qMul(yawQ(yaw), qAxis([1, 0, 0], 1.5))),
    C("engine.Light", {
      type: "spot", unit: "candela", intensity: 180000, color: [1, 0.93, 0.8, 1], range: 900, spotAngle: 7, spotSoftness: 0.5,
      castShadows: true, shadowQuality: "pcss", sourceRadius: 0.3, shadowArea: 60, volumetricIntensity: 5,
    }),
  ]);
}

// The keeper's cottage, east of the tower on the meadow side.
// Its floor sits on the highest ground under it (relative to the tower's base).
const COTTAGE = [9.5, -1];
let cottageTop = -Infinity;
for (let x = -3.2; x <= 3.2; x += 0.4) for (let z = -2.4; z <= 2.4; z += 0.4) cottageTop = Math.max(cottageTop, heightAt(CX + COTTAGE[0] + x, CZ + COTTAGE[1] + z));
add("cottage", "Keeper's Cottage", "lighthouse", [T([COTTAGE[0], r3(cottageTop - GROUND - 0.6), COTTAGE[1]])]);
part("cottage-plinth", "Plinth", "cottage", [0, -0.6, 0], [6.4, 2.6, 4.8], [box(M.stone)]);
part("cottage-walls", "Walls", "cottage", [0, 2.0, 0], [6, 2.6, 4.4], [box(M.plaster)]);
// A plaster gable just inside the end walls and two roof slabs over it (a single cube turned 45° showed its lower half
// as a dark triangle where it overhung the end walls).
part("cottage-gable", "Gable", "cottage", [0, 3.3, 0], [r3(3 * Math.SQRT2), r3(3 * Math.SQRT2), 4.38], [box(M.plaster)], qAxis([0, 0, 1], 45));
for (const side of [1, -1]) {
  const eave = 0.3, pos = [side * (1.5 + 0.07 * Math.SQRT1_2 + (eave / 2) * Math.SQRT1_2), 3.3 + 1.5 + 0.07 * Math.SQRT1_2 - (eave / 2) * Math.SQRT1_2, 0];
  part(`cottage-roof-${side > 0 ? "east" : "west"}`, side > 0 ? "Roof (east)" : "Roof (west)", "cottage", pos.map(r3), [r3(3 * Math.SQRT2 + eave), 0.14, 4.9], [box(M.roof)], qAxis([0, 0, 1], -side * 45));
}
part("cottage-door", "Door", "cottage", [-3.02, 1.7, 0.8], [0.1, 1.9, 0.9], [box(M.wood)]);
part("cottage-window", "Window", "cottage", [-3.02, 2.1, -1.2], [0.1, 0.8, 0.8], [box(M.window, { castShadows: false })]);
part("cottage-chimney", "Chimney", "cottage", [2.2, 4.2, 1.2], [0.6, 1.8, 0.6], [box(M.stone)]);

// Weather: spindrift blown in over the cliff edge (west), and mist rolling up the cliff face below it.
add("spindrift", "Spindrift", "lighthouse", [T([-24, 4, 0]), C("engine.ParticleSystem", { effect: `asset:${wind}` })]);
add("cliff-mist", "Cliff Mist", "lighthouse", [
  T([-34, -13, 0], ID, [1.2, 0.55, 2.6]),
  C("engine.FogVolume", { density: 0.06, color: [1, 0.92, 0.84, 1], falloff: 1.2, radius: 16, noise: 0.7, noiseScale: 9, wind: [3, 0.8, 0.4] }),
]);

const lighthousePrefab = tool.prefab("lighthouse/lighthouse", nodes, "station 9: the lighthouse (shapes, a turning Fresnel lens with transmission and iridescence, two volumetric spot beams, cliff mist, spindrift, the wind zone)");

// =====================================================================================================================
// Strings (station captions, en, fr, de)
// =====================================================================================================================

const rows = [
  ["lighthouse.station.name", "The Lighthouse", "Le phare", "Der Leuchtturm"],
  [
    "lighthouse.station.features",
    "Volumetric spot beams sweeping with a turning Fresnel lens (transmission and iridescence, driven by a looping tween), PCSS shadows, a fog volume rolling up the cliff, wind-blown spindrift, camera shake noise in the wind.",
    "Faisceaux volumétriques qui balaient la baie avec une lentille de Fresnel tournante (transmission et iridescence, animée par une interpolation en boucle), ombres PCSS, un volume de brouillard qui monte la falaise, embruns portés par le vent, tremblement de caméra dans le vent.",
    "Volumetrische Spotstrahlen, die mit einer drehenden Fresnel-Linse kreisen (Transmission und Irisieren, von einem Endlos-Tween bewegt), PCSS-Schatten, ein Nebelvolumen, das die Klippe hinaufzieht, vom Wind getriebene Gischt, Kamerawackeln im Wind.",
  ],
];
const STRINGS_NOTE = "lighthouse station captions";
tool.write("strings/lighthouse.strings.json", { format: "myco.strings@1", language: "en", strings: rows.map(([key, en]) => ({ key, text: en })) }, STRINGS_NOTE);
for (const [col, code] of [[2, "fr"], [3, "de"]]) {
  tool.write(`strings/lighthouse.${code}.strings.json`, { format: "myco.translation@1", language: code, strings: Object.fromEntries(rows.map((r) => [r[0], { text: r[col], status: "translated", source: null }])) }, `${STRINGS_NOTE} (${code})`);
}

// =====================================================================================================================
// Scene
// =====================================================================================================================

tool.add(inst("lh-lighthouse", "Lighthouse", lighthousePrefab, null, [CX, GROUND, CZ]));
// The station's viewpoint: on the meadow south-east of the tower, looking up at the lantern with the sea behind.
tool.add(n("lh-station-9", "Station 9: The Lighthouse", "viewpoints", [T([CX + 30, GROUND + 6, CZ - 26], viewQ(-49, 14))]));
tool.mergeScene();
tool.writeLicences("Lighthouse (M7b)");
console.log(`${tool.written.length} files, ${tool.nodes.length} scene nodes; ground ${groundMin.toFixed(2)}–${groundMax.toFixed(2)}, tower top ${TOWER_TOP} m, carriage at ${CARRIAGE_Y.toFixed(2)} m, ${nodes.length} prefab nodes`);
