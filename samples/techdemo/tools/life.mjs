// Brings the market square to life (milestone M4, docs/design/techdemo/plan.md §2.2 station 6). Run by hand, never by
// the build, after village.mjs (it reads the square, the stalls and the houses from the scene):
//
//   node samples/techdemo/tools/life.mjs
//   npm run nav:bake -- samples/techdemo        # the square's navmesh (scenes/main.nav.bin)
//
// It writes:
// - particle effects: chimney smoke (ambient effect type, half resolution, soft, fed to volumetric fog), the fish
//   stall's ice mist, a brazier (flames, sparks that bounce off the cobbles' collider and leave trails, smoke), gull
//   feathers drifting down onto the square;
// - the townsfolk: authored clips for the Khronos Rigged Figure (idle, walk, talk; the model's own clip is a 2-key arm
//   pose, not a walk), an Animator graph (locomotion blend space by speed, a talk state, look-at on the neck bound to
//   the camera), walker prefabs on the navmesh (NavAgent) and vendor prefabs behind the stalls;
// - the fish stall and the brazier prefabs, a chimney smoke prefab placed on every house chimney;
// - sound (generated: no source data): the crowd murmur (an AudioZone over the square), the brazier's crackle (a
//   spatial source) and the barks' voices (speech-like babble; the words are in the subtitles);
// - barks: a line table, its string table with French and German translations, dialogue events picked by topic
//   (`Audio.say`), speakers with names and colours, the line index; a SubtitleDisplay in the scene;
// - the station captions' string table (en, fr, de);
// - audio.json (buses, occlusion layer, localised root) and project.json's navigation, languages and subtitles
//   sections, a "Walls" physics layer;
// - scene nodes with ids starting "l-" (re-running replaces them), the camera's AudioListener, and its block of
//   LICENSES.md.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SAMPLE } from "./lib.mjs";
import {
  AUDIO_RATE, C, ID, Q, T, Tool, babble, cube, cylinder, inst, loopCrossfade, mesh, n, placement, qAxis, qConj, qMul, qRot, r3, ref, seeded, softDot, sphere,
  svgToPng, viewQ, wav, yawQ,
} from "./scenekit.mjs";

const tool = new Tool("life", "l-");
const scene = JSON.parse(readFileSync(join(SAMPLE, "scenes/main.scene.json"), "utf8"));
const byId = new Map(scene.nodes.map((x) => [x.id, x]));
const square = byId.get("v-square");
if (!square) throw new Error("run village.mjs first: the scene has no v-square");
const sqT = square.components.find((c) => c.type === "engine.Transform").data;
const SQ = { x0: sqT.position[0] - sqT.scale[0] / 2, x1: sqT.position[0] + sqT.scale[0] / 2, z0: sqT.position[2] - sqT.scale[2] / 2, z1: sqT.position[2] + sqT.scale[2] / 2 };
const TOP = sqT.position[1] + sqT.scale[1] / 2;

// =====================================================================================================================
// Materials and textures
// =====================================================================================================================

const CLOTH = { red: "#8e3b2f", blue: "#34506e", green: "#4d6b3c", ochre: "#b98a3a", grey: "#6d6a66", plum: "#5e3a52", cream: "#d9ccb0", teal: "#2f6b68" };
for (const [k, c] of Object.entries(CLOTH)) tool.material(`townsfolk_${k}`, { pbr: "Fabric085", shader: "physical", color: c, sheen: 0.5, sheenColor: "#f2e3c8", sheenRoughness: 0.6, tiling: [3, 3] });
tool.material("fish_scales", { shader: "physical", color: "#9fb0b8", roughness: 0.22, metalness: 0.65, iridescence: 0.4, iridescenceIor: 1.4 });
tool.material("fish_dark", { color: "#3b4a52", roughness: 0.3, metalness: 0.4 });
tool.material("ice_bed", { shader: "physical", color: "#e8f2f6", roughness: 0.18, transmission: 0.35, ior: 1.31, thickness: 0.2 });
tool.material("stall_wood", { pbr: "Wood098", color: "#8a6142", tiling: [3, 1] });
tool.material("stall_board", { pbr: "Wood098", color: "#efe6d6", tiling: [2, 1] });
tool.material("awning_stripe", { pbr: "Fabric085", shader: "physical", color: "#e9e4d8", sheen: 0.8, sheenColor: "#ffffff", sheenRoughness: 0.4, tiling: [2, 1.5], doubleSided: true });
tool.material("brazier_iron", { pbr: "Metal049A", color: "#4a4038", tiling: [2, 1] });
tool.material("coals", { color: "#2a1a12", roughness: 0.9, emission: "#ff6a1c", emissionIntensity: 5000 });
tool.material("gull_perched_body", { color: "#f4f1ea", roughness: 0.7 });
tool.material("gull_perched_wing", { color: "#9aa0a6", roughness: 0.7 });
tool.material("gull_beak", { color: "#e2a93b", roughness: 0.5 });

const featherSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <path d="M64 6 C88 30 92 70 66 120 L62 120 C36 70 40 30 64 6 Z" fill="#f6f4ef"/>
  <path d="M64 10 L64 122" stroke="#b9b4aa" stroke-width="3"/>
  <path d="M64 40 L46 30 M64 56 L44 48 M64 72 L46 66 M64 40 L82 30 M64 56 L84 48 M64 72 L82 66" stroke="#d9d4ca" stroke-width="2"/></svg>`;
await svgToPng(tool, "textures/generated/feather.png", featherSvg, "gull feather sprite (SVG drawn by tools/life.mjs)", { width: 64, height: 64 });
await softDot(tool, "textures/generated/spark.png", 32, [255, 236, 190], 2.2, "spark sprite: a soft dot (tools/life.mjs)");
await softDot(tool, "textures/generated/flame.png", 64, [255, 190, 110], 1.4, "flame sprite: a soft dot (tools/life.mjs)");

// =====================================================================================================================
// Particle effects (ADR 0057, 0094, 0096, 0126, 0671, 0673, 0675)
// =====================================================================================================================

let bid = 0;
const block = (type, inputs = {}) => ({ id: `b${++bid}`, type, inputs });
const grad = (colors, alphas) => ({ gradient: { colors, alphas } });
const rnd = (a, b) => ({ random: [a, b] });
const out = (type, settings, blocks = []) => ({ type, settings: { material: "", texture: "", blending: "alpha", renderOrder: 0, mesh: "builtin:cube", speedScale: 0, lengthScale: 1, trailLength: 20, ...settings }, blocks });
// `bounds` (ADR 0753): the box around the node the camera culls a GPU system by, as recorded on the CPU executor.
function system(id, name, { space = "world", capacity, bounds, duration = 1, looping = true, prewarm = false, spawn, init, update, output, extra }) {
  return { id, name, position: [0, 0], settings: { space, capacity, ...(bounds ? { bounds } : {}) }, spawn: { settings: { duration, looping, startDelay: 0, prewarm }, blocks: spawn }, initialize: { blocks: init }, update: { blocks: update }, output, ...(extra ? { extraOutputs: extra } : {}) };
}
const effect = (rel, systems, effectType, note) => tool.write(`effects/${rel}.particles.json`, { format: "myco.particles@2", ...(effectType ? { settings: { effectType } } : {}), properties: [], systems }, note);

bid = 0;
const chimneySmoke = effect("chimney_smoke", [
  system("s1", "Smoke", {
    capacity: 160, bounds: { center: [0, 4.5, 0], size: [26, 16, 26] }, duration: 4, prewarm: true,
    spawn: [block("spawn.rate", { rate: 6 })],
    init: [
      block("init.lifetime", { lifetime: rnd(7, 10) }),
      block("init.positionCone", { radius: 0.18, angle: 8, arc: 360, thickness: 1, mode: "random", spread: 0, offset: [0, 0, 0], rotation: [0, 0, 0] }),
      block("init.velocity", { speed: rnd(0.6, 0.9) }),
      block("init.size", { size: rnd(0.5, 0.8) }),
      block("init.rotation", { rotation: rnd(0, 360) }),
      block("init.color", { color: rnd("#8d8781ff", "#b2aca4ff") }),
    ],
    update: [
      // The sea breeze from the west pushes the column east and it flattens as it rises.
      block("update.forceOverLife", { x: 0.16, y: -0.02, z: 0.03 }),
      block("update.noise", { frequency: 0.35, power: 0.4, positionAmount: 0.5, rotationAmount: 0.2 }),
      block("update.rotationOverLife", { speed: rnd(-14, 14) }),
      block("update.sizeOverLife", { size: { curve: [[0, 0.6], [0.3, 1.6], [1, 4.2]] } }),
      block("update.colorOverLife", { color: grad([[0, "#ffffff"], [1, "#ffffff"]], [[0, 0], [0.12, 0.55], [0.6, 0.3], [1, 0]]) }),
    ],
    output: out("quad", { texture: "asset:textures/generated/smoke.png", softness: 1.2, resolution: "half", cameraFade: [0.5, 2], lighting: "lit" }), // ADR 0706: lit by the sun and sky
    // ADR 0675: the same particles thicken the volumetric fog, so the column catches the low sun.
    extra: [out("volumetricFog", { density: 0.12 })],
  }),
], "builtin:effecttype/ambient", "chimney smoke: ambient effect type, half resolution, soft, a volumetric fog output");

bid = 0;
const iceMist = effect("ice_mist", [
  system("s1", "Mist", {
    capacity: 90, duration: 3, prewarm: true,
    spawn: [block("spawn.rate", { rate: 16 })],
    init: [
      block("init.lifetime", { lifetime: rnd(2.5, 4) }),
      block("init.positionRectangle", { width: 1.7, height: 0.55, thickness: 1, mode: "random", spread: 0, offset: [0, 0, 0], rotation: [90, 0, 0] }),
      block("init.velocity", { speed: rnd(0.04, 0.12) }),
      block("init.size", { size: rnd(0.35, 0.6) }),
      block("init.rotation", { rotation: rnd(0, 360) }),
      block("init.color", { color: rnd("#eef6faff", "#dce9f0ff") }),
    ],
    update: [
      // Cold air sinks: it rolls off the counter's front and pools.
      block("update.gravity", { strength: 0.025 }),
      block("update.forceOverLife", { x: 0, y: 0, z: 0.12 }),
      block("update.noise", { frequency: 0.8, power: 0.15, positionAmount: 0.3, rotationAmount: 0.3 }),
      block("update.sizeOverLife", { size: { curve: [[0, 0.8], [1, 2.4]] } }),
      block("update.colorOverLife", { color: grad([[0, "#ffffff"], [1, "#ffffff"]], [[0, 0], [0.25, 0.32], [0.7, 0.18], [1, 0]]) }),
    ],
    output: out("quad", { texture: "asset:textures/generated/smoke.png", softness: 0.6, lighting: "lit" }),
  }),
], "", "the fish stall's ice mist: sinking, soft");

bid = 0;
const brazierFire = effect("brazier_fire", [
  system("s1", "Flames", {
    capacity: 90, duration: 2, prewarm: true,
    spawn: [block("spawn.rate", { rate: 45 })],
    init: [
      block("init.lifetime", { lifetime: rnd(0.45, 0.85) }),
      block("init.positionCone", { radius: 0.26, angle: 10, arc: 360, thickness: 1, mode: "random", spread: 0, offset: [0, 0, 0], rotation: [0, 0, 0] }),
      block("init.velocity", { speed: rnd(0.8, 1.4) }),
      block("init.size", { size: rnd(0.35, 0.55) }),
      block("init.rotation", { rotation: rnd(0, 360) }),
      block("init.color", { color: "#ffffffff" }),
    ],
    update: [
      block("update.turbulence", { scale: [1.5, 1.5, 1.5], octaves: 2, velocity: [0.4, 0.6, 0.4], timeScale: [1, 1, 1] }),
      block("update.sizeOverLife", { size: { curve: [[0, 1], [0.5, 0.8], [1, 0.2]] } }),
      block("update.colorOverLife", { color: grad([[0, "#ffd27a"], [0.45, "#ff7a26"], [1, "#a8250c"]], [[0, 0], [0.15, 0.95], [0.7, 0.6], [1, 0]]) }),
    ],
    output: out("quad", { texture: "asset:textures/generated/flame.png", blending: "additive", softness: 0.3, intensity: 6000 }), // ADR 0706: emissive, in nits
  }),
  system("s2", "Sparks", {
    // ADR 0096: sparks bounce off the World's colliders (the square's paving), on the CPU; ADR 0126: and leave trails.
    capacity: 120, bounds: { center: [0, -4.5, 0], size: [14, 16, 14] }, duration: 1.5,
    spawn: [block("spawn.rate", { rate: 9 }), block("spawn.burst", { time: 0.7, count: 8, probability: 0.6 })],
    init: [
      block("init.lifetime", { lifetime: rnd(1.4, 2.4) }),
      block("init.positionCone", { radius: 0.2, angle: 28, arc: 360, thickness: 1, mode: "random", spread: 0, offset: [0, 0.1, 0], rotation: [0, 0, 0] }),
      block("init.velocity", { speed: rnd(2.4, 4.6) }),
      block("init.size", { size: rnd(0.025, 0.045) }),
      block("init.color", { color: rnd("#fff3c0ff", "#ffc46aff") }),
    ],
    update: [
      block("update.gravity", { strength: 0.55 }),
      block("update.turbulence", { scale: [2, 2, 2], octaves: 1, velocity: [0.6, 0.2, 0.6], timeScale: [1, 1, 1] }),
      block("update.collisionColliders", { bounce: 0.35, friction: 0.25, kill: false, radius: 0.01 }),
      block("update.colorOverLife", { color: grad([[0, "#fff3c0"], [0.5, "#ff9a3a"], [1, "#7a1e08"]], [[0, 1], [0.8, 0.9], [1, 0]]) }),
    ],
    output: out("stretched", { texture: "asset:textures/generated/spark.png", blending: "additive", speedScale: 0.035, lengthScale: 1, intensity: 15000 }),
    extra: [out("trail", { texture: "asset:textures/generated/spark.png", blending: "additive", trailLength: 10, intensity: 15000 }, [block("output.widthOverLength", { width: { curve: [[0, 1], [1, 0]] } })])],
  }),
  system("s3", "Smoke", {
    capacity: 40, duration: 3, prewarm: true,
    spawn: [block("spawn.rate", { rate: 5 })],
    init: [
      block("init.lifetime", { lifetime: rnd(3, 4.5) }),
      block("init.positionCone", { radius: 0.2, angle: 6, arc: 360, thickness: 1, mode: "random", spread: 0, offset: [0, 0.7, 0], rotation: [0, 0, 0] }),
      block("init.velocity", { speed: rnd(0.7, 1) }),
      block("init.size", { size: rnd(0.4, 0.6) }),
      block("init.rotation", { rotation: rnd(0, 360) }),
      block("init.color", { color: rnd("#3d3733ff", "#57504aff") }),
    ],
    update: [
      block("update.forceOverLife", { x: 0.12, y: 0, z: 0.02 }),
      block("update.sizeOverLife", { size: { curve: [[0, 0.7], [1, 3]] } }),
      block("update.colorOverLife", { color: grad([[0, "#ffffff"], [1, "#ffffff"]], [[0, 0], [0.2, 0.4], [1, 0]]) }),
    ],
    output: out("quad", { texture: "asset:textures/generated/smoke.png", softness: 1, lighting: "lit" }),
  }),
], "", "the brazier: additive flames, sparks colliding with colliders and leaving trails, smoke");

bid = 0;
const feathers = effect("gull_feathers", [
  system("s1", "Feathers", {
    // A squabble every few seconds (the burst's chance), feathers that tumble down and settle on the paving.
    capacity: 60, duration: 5,
    spawn: [block("spawn.burst", { time: 0, count: 7, probability: 0.55 })],
    init: [
      block("init.lifetime", { lifetime: rnd(6, 9) }),
      block("init.positionSphere", { radius: 0.25, arc: 360, thickness: 1, mode: "random", spread: 0, offset: [0, 0, 0], rotation: [0, 0, 0] }),
      block("init.velocity", { speed: rnd(0.4, 1.1) }),
      block("init.size", { size: rnd(0.07, 0.12) }),
      block("init.rotation", { rotation: rnd(0, 360) }),
      block("init.color", { color: rnd("#ffffffff", "#d8d6d0ff") }),
    ],
    update: [
      block("update.gravity", { strength: 0.035 }),
      block("update.limitSpeed", { speed: 0.9, dampen: 0.3 }),
      block("update.noise", { frequency: 0.6, power: 0.5, positionAmount: 0.6, rotationAmount: 0.8 }),
      block("update.rotationOverLife", { speed: rnd(-120, 120) }),
      block("update.collisionColliders", { bounce: 0, friction: 1, kill: false, radius: 0.01 }),
      block("update.colorOverLife", { color: grad([[0, "#ffffff"], [1, "#ffffff"]], [[0, 0], [0.05, 1], [0.85, 1], [1, 0]]) }),
    ],
    output: out("quad", { texture: "asset:textures/generated/feather.png", lighting: "lit" }),
  }),
], "builtin:effecttype/burst", "gull feathers: bursts that tumble down and settle on the paving's collider");

// =====================================================================================================================
// The townsfolk: clips for the Rigged Figure, the Animator graph (ADR 0371, 0372)
// =====================================================================================================================

/** The figure's rest pose (its glTF nodes; the Z_UP root turns it to Y up), as global rotations by joint name. */
function rigOf(path) {
  const b = readFileSync(join(SAMPLE, path));
  const len = b.readUInt32LE(12);
  const j = JSON.parse(b.subarray(20, 20 + len).toString("utf8"));
  const parent = new Map();
  j.nodes.forEach((x, i) => (x.children ?? []).forEach((c) => parent.set(c, i)));
  const glob = new Map();
  const g = (i) => {
    if (glob.has(i)) return glob.get(i);
    const x = j.nodes[i];
    // Z_UP's matrix maps (x, y, z) to (x, z, -y): a -90° turn about X.
    const local = { r: x.matrix ? qAxis([1, 0, 0], -90) : x.rotation ?? ID, t: x.matrix ? [0, 0, 0] : x.translation ?? [0, 0, 0] };
    const p = parent.has(i) ? g(parent.get(i)) : { r: ID, t: [0, 0, 0] };
    const out = { r: qMul(p.r, local.r), t: qRot(p.r, local.t).map((v, k) => v + p.t[k]), local, parent: parent.has(i) ? j.nodes[parent.get(i)].name : null };
    glob.set(i, out);
    return out;
  };
  return new Map(j.nodes.map((x, i) => [x.name, g(i)]));
}
const RIG = rigOf("models/RiggedFigure.glb");
const side = (name) => Math.sign(RIG.get(name).t[0]); // +1: the figure's left (+X; it faces +Z)

/**
 * The engine's view of a glTF pose (ADR 0371, 0164): the import mirrors x (handedness), so a rotation's y and z parts
 * and a translation's x change sign; and the static nodes above the root bone (Z_UP, Armature) fold into the root's
 * rest, so the root bone's local pose is its global one (Y up). Anim-source tracks are read in that space.
 */
const mirrorQ = ([x, y, z, w]) => [x, -y, -z, w];
const mirrorT = ([x, y, z]) => [-x, y, z];
const isBone = (name) => name?.includes("_joint_");

/**
 * An authored clip from world-space turns: `pose(t)` gives, per joint, a rotation applied to its rest global rotation
 * (`W · G`), and optionally the pelvis's lift in metres. Each key's local rotation is `(W_p G_p)⁻¹ · W_b G_b` (the
 * root bone's is its global `W_b G_b`), so a joint keeps the turn its parent was given (feet stay level when `W` is
 * identity). Turns are authored in the file's frame (Y up after Z_UP, the figure faces +Z, its left is +X) and every
 * key is written in the engine's (mirrored; see `mirrorQ`), so the pelvis keys sit around the root's engine rest
 * position (≈ [0, 0.686, 0]).
 */
function clip(rel, name, { duration, loop, keys, pose, note }) {
  const joints = [...RIG.keys()].filter(isBone);
  const tracks = new Map(joints.map((j) => [j, []]));
  const restLocal = (j) => mirrorQ(isBone(RIG.get(j).parent) ? RIG.get(j).local.r : RIG.get(j).r);
  const lift = [];
  for (let k = 0; k <= keys; k++) {
    const t = (k / keys) * duration;
    const { turns, pelvis = 0 } = pose(t / duration);
    const world = (j) => qMul(turns[j] ?? ID, RIG.get(j).r);
    for (const j of joints) {
      const rig = RIG.get(j);
      const parentWorld = isBone(rig.parent) ? world(rig.parent) : ID;
      const local = mirrorQ(qMul(qConj(parentWorld), world(j)));
      tracks.get(j).push([r3(t), ...Q(local)]);
    }
    // The pelvis's lift: the root bone's rest position in the engine's model space (Y up), raised by `pelvis`.
    const base = mirrorT(RIG.get("torso_joint_1").t);
    lift.push([r3(t), ...base.map((v, i) => +(v + (i === 1 ? pelvis : 0)).toFixed(5))]);
  }
  const same = (a, b) => Math.abs(a.reduce((s, v, i) => s + v * b[i], 0)) / (Math.hypot(...a) * Math.hypot(...b)) > 1 - 1e-9; // one rotation (q or -q)
  const out = [];
  for (const [bone, rotation] of tracks) {
    const atRest = rotation.every((key) => same(key.slice(1), restLocal(bone))); // the rest pose holds it
    const track = { kind: "bone", target: { bone }, ...(atRest ? {} : { rotation }), ...(bone === "torso_joint_1" ? { translation: lift } : {}) };
    if (track.rotation || track.translation) out.push(track);
  }
  return tool.write(`clips/${rel}.anim.json`, { format: "myco.anim-source@1", name, rate: 30, duration, loop, rotation: "slerp", tracks: out }, note);
}
const X = (deg) => qAxis([1, 0, 0], deg);
const Y = (deg) => qAxis([0, 1, 0], deg);
const Zr = (deg) => qAxis([0, 0, 1], deg);
const TAU = Math.PI * 2;
/** Arms hanging: the rest pose holds them 27° below level; turn each about the facing axis toward the body. */
const hang = (j, deg = 52) => Zr(-side(j) * deg);

const idleClip = clip("townsfolk_idle", "Idle", {
  duration: 4, loop: true, keys: 24,
  note: "townsfolk idle (authored for the Rigged Figure by tools/life.mjs): arms down, breathing, a slow weight shift",
  pose: (u) => {
    const b = Math.sin(u * TAU), s = Math.sin(u * TAU * 0.5);
    const turns = {};
    for (const a of ["L", "R"]) {
      const sh = `arm_joint_${a}_1`;
      turns[sh] = qMul(X(-3 + b * 1.5), hang(sh, 54));
      turns[`arm_joint_${a}_2`] = qMul(X(-12 + b * 2), hang(sh, 54));
      turns[`arm_joint_${a}_3`] = turns[`arm_joint_${a}_2`];
    }
    turns.torso_joint_2 = qMul(Zr(s * 2), X(b * 1.2));
    turns.torso_joint_3 = turns.torso_joint_2;
    for (const k of ["arm_joint_L_1", "arm_joint_L_2", "arm_joint_L_3", "arm_joint_R_1", "arm_joint_R_2", "arm_joint_R_3", "neck_joint_1", "neck_joint_2"]) turns[k] = qMul(turns.torso_joint_2, turns[k] ?? ID);
    return { turns, pelvis: 0.004 * b };
  },
});

const WALK_PERIOD = 1.0; // seconds per stride (two steps) at clip speed 1
const walkClip = clip("townsfolk_walk", "Walk", {
  duration: WALK_PERIOD, loop: true, keys: 24,
  note: "townsfolk walk cycle (authored for the Rigged Figure by tools/life.mjs): legs, knees, counter-swinging arms, pelvis bob",
  pose: (u) => {
    const phi = u * TAU;
    const turns = {};
    for (const [a, off] of [["L", 0], ["R", Math.PI]]) {
      const p = phi + off;
      const hip = 24 * Math.sin(p); // + forward
      const knee = 6 + 46 * Math.max(0, Math.cos(p)) ** 1.6; // bends while the leg swings forward
      turns[`leg_joint_${a}_1`] = X(-hip);
      turns[`leg_joint_${a}_2`] = X(-hip + knee);
      // Ankle and toe keep the foot level (identity world turn).
      const sh = `arm_joint_${a}_1`;
      const swing = -0.7 * hip;
      turns[sh] = qMul(X(-swing), hang(sh, 56));
      turns[`arm_joint_${a}_2`] = qMul(X(-swing - 14 - Math.max(0, swing) * 0.5), hang(sh, 56));
      turns[`arm_joint_${a}_3`] = turns[`arm_joint_${a}_2`];
    }
    const twist = Y(5 * Math.sin(phi));
    turns.torso_joint_2 = qMul(twist, X(-3));
    turns.torso_joint_3 = turns.torso_joint_2;
    for (const k of ["arm_joint_L_1", "arm_joint_L_2", "arm_joint_L_3", "arm_joint_R_1", "arm_joint_R_2", "arm_joint_R_3"]) turns[k] = qMul(turns.torso_joint_2, turns[k]);
    turns.neck_joint_1 = qMul(Y(-5 * Math.sin(phi)), turns.torso_joint_2);
    turns.neck_joint_2 = turns.neck_joint_1;
    return { turns, pelvis: 0.022 * Math.cos(2 * phi) };
  },
});

const talkClip = clip("townsfolk_talk", "Talk", {
  duration: 2.2, loop: false, keys: 33,
  note: "townsfolk talk gesture (authored for the Rigged Figure by tools/life.mjs): the right hand comes up, a nod",
  pose: (u) => {
    const env = Math.sin(Math.min(1, u * 1.15) * Math.PI) ** 0.8;
    const turns = {};
    const r = side("arm_joint_R_1") > 0 ? "L" : "R"; // the figure's right arm is the one on -X
    for (const a of ["L", "R"]) {
      const sh = `arm_joint_${a}_1`;
      const up = a === r ? env : 0;
      turns[sh] = qMul(X(-3 - 38 * up), hang(sh, 54 - 18 * up));
      turns[`arm_joint_${a}_2`] = qMul(X(-12 - 95 * up + 8 * up * Math.sin(u * TAU * 3)), hang(sh, 54 - 18 * up));
      turns[`arm_joint_${a}_3`] = turns[`arm_joint_${a}_2`];
    }
    turns.neck_joint_1 = X(6 * env * Math.sin(u * TAU * 2));
    turns.neck_joint_2 = turns.neck_joint_1;
    return { turns };
  },
});

// Speeds: the figure is scaled 1.15 (≈ 1.67 m); a stride covers ≈ 1.15 m × 1.15 per period.
const FIG_SCALE = 1.15;
const WALK_SPEED = r3((1.15 * FIG_SCALE) / WALK_PERIOD);
const gnode = (id, family, kind, extra = {}) => ({ id, family, kind, ...extra });
const townsfolkGraph = tool.write("graphs/townsfolk.animgraph.json", {
  format: "myco.animgraph-source@1",
  name: "Townsfolk",
  skeleton: "asset:models/RiggedFigure.glb#Skeleton",
  output: "look",
  parameters: [
    { name: "speed", type: "float", default: 0 },
    { name: "lookWeight", type: "float", default: 1 },
  ],
  nodes: [
    gnode("idle", "sources", "clipPlayer", { params: { clip: `asset:${idleClip}` } }),
    gnode("walk", "sources", "clipPlayer", { params: { clip: `asset:${walkClip}` } }),
    gnode("brisk", "sources", "clipPlayer", { params: { clip: `asset:${walkClip}`, speed: 1.4 } }),
    gnode("stand", "sources", "clipPlayer", { params: { clip: `asset:${idleClip}` } }),
    gnode("move", "sources", "blendSpace1D", { name: "Locomotion by speed", inputs: ["stand", "walk", "brisk"], params: { x: "speed", coords: [0, WALK_SPEED, r3(WALK_SPEED * 1.4)] } }),
    gnode("talk", "sources", "clipPlayer", { params: { clip: `asset:${talkClip}`, loop: "once" } }),
    gnode("machine", "logic", "stateMachine", {
      name: "Base",
      machine: {
        entry: "Idle",
        states: [
          { name: "Idle", root: "idle", transitions: [{ to: "Talk", if: { request: "Talk" }, duration: 0.25, shape: "smoothstep" }, { to: "Move", if: { param: "speed", op: ">", value: 0.12 }, duration: 0.3, shape: "smoothstep" }] },
          { name: "Move", root: "move", transitions: [{ to: "Talk", if: { request: "Talk" }, duration: 0.3, shape: "smoothstep" }, { to: "Idle", if: { param: "speed", op: "<=", value: 0.12 }, duration: 0.45, shape: "smoothstep" }] },
          { name: "Talk", root: "talk", transitions: [{ to: "Move", if: { all: [{ operand: "normalizedTime", op: ">=", value: 0.92 }, { param: "speed", op: ">", value: 0.12 }] }, duration: 0.3, shape: "smoothstep" }, { to: "Idle", if: { operand: "normalizedTime", op: ">=", value: 0.92 }, duration: 0.4, shape: "smoothstep" }] },
        ],
        anyState: [],
      },
    }),
    // Look-at over the neck (ADR 0372 rig nodes): the target slot "look" is bound to a node by the Animator's IK
    // bindings (the main camera, per instance). The figure's bones are Z-up exported: their local forward is a guess.
    gnode("look", "rig", "lookAt", { inputs: ["machine"], params: { weight: "lookWeight", target: "look", maxAngle: 1.1, upWeight: 0.5, bones: ["torso_joint_3", "neck_joint_1", "neck_joint_2"], shares: [0.2, 0.4, 0.4], forward: [0, 1, 0], up: [0, 0, 1] } }),
  ],
}, "the townsfolk's graph: locomotion blend space by speed, a talk state, look-at on the neck");

// =====================================================================================================================
// Prefabs
// =====================================================================================================================

const SPEAKERS = { maud: { name: "speaker.maud", color: "#e3a35b" }, tobias: { name: "speaker.tobias", color: "#9fc46b" }, townsfolk: { name: "speaker.townsfolk", color: "#a9c3dc" } };

/** The figure under a node: Skeleton, Animator (the townsfolk graph, look-at bound per instance), a skinned body. */
function figureNodes(rootComponents, { cloth = "grey" } = {}) {
  return [
    n("figure", "Townsfolk", null, [
      T(),
      C("engine.Skeleton", { skeleton: "asset:models/RiggedFigure.glb#Skeleton" }),
      C("engine.Animator", { graph: `asset:${townsfolkGraph}`, cullingMode: "always", lodMetric: "distance", lodEvery2: 40, lodEvery4: 80, rigCullDistance: 60, ikTargets: ["look"], ikTargetNodes: [null] }),
      C("engine.AudioSpeaker", { speaker: "townsfolk" }),
      ...rootComponents,
    ]),
    n("body", "Body", "figure", [T([0, 0, 0], ID, FIG_SCALE), C("engine.SkinnedMeshRenderer", { mesh: "asset:models/RiggedFigure.glb", material: `asset:materials/townsfolk_${cloth}.material.json`, castShadows: true })]),
  ];
}

// A walker: a NavAgent (the Villager agent type) that strolls between the stalls; techdemo.Townsfolk picks stops
// and feeds the graph's speed; techdemo.Barker says a passer-by line when the listener comes near.
const townsfolkPrefab = tool.prefab("life/townsfolk", figureNodes([
  C("engine.NavAgent", { agentType: "villager", speed: 0, updatePosition: true, updateRotation: true }),
  C("techdemo.Townsfolk", { stops: null, dwellMin: 2, dwellMax: 7, seed: 1 }),
  C("techdemo.Barker", { event: "market.passerby", topic: "", radius: 7, interval: 14 }),
], { cloth: "blue" }), "station 6: a walker (Rigged Figure, Animator graph with look-at, NavAgent, speaker, barks)");

// A vendor stands behind a counter (no agent): idles, looks at the camera, calls out wares.
const vendorPrefab = tool.prefab("life/vendor", figureNodes([
  C("techdemo.Barker", { event: "market.vendor", topic: "fish", radius: 9, interval: 11 }),
], { cloth: "ochre" }), "station 6: a vendor behind a stall (Animator graph with look-at, speaker, barks)");

let fishStallPrefab;
// The fish stall: a slanted ice bed under silver fish, the ice mist, a striped awning.
{
  const nodes = [n("stall", "Fish Stall", null, [T()])];
  const GI = { contributeGI: true }; // M8: the stall's frame bakes into the lightmaps (the fish and the gull don't)
  const p = (id, name, comps, parent = "stall") => nodes.push(n(id, name, parent, comps));
  for (const [i, [x, z, hh]] of [[-1.5, 1.0, 2.5], [1.5, 1.0, 2.5], [-1.5, -1.0, 2.2], [1.5, -1.0, 2.2]].entries()) p(`pole-${i}`, "Pole", [T([x, hh / 2, z], ID, [0.09, hh / 2, 0.09]), cylinder("stall_wood", GI)]);
  p("awning", "Awning (sheen cloth)", [T([0, 2.42, 0.05], qAxis([1, 0, 0], 8), [3.5, 0.04, 2.5]), cube("awning_stripe", GI)]);
  p("counter", "Counter", [T([0, 0.42, 0.45], ID, [3.1, 0.84, 0.95]), cube("stall_wood", GI)]);
  p("ice", "Ice Bed", [T([0, 0.92, 0.5], qAxis([1, 0, 0], 12), [2.9, 0.14, 0.85]), cube("ice_bed", { castShadows: false, ...GI })]);
  p("sign", "Price Board", [T([1.35, 1.25, 1.0], qAxis([1, 0, 0], -12), [0.5, 0.36, 0.03]), cube("stall_board", GI)]);
  const r = seeded(17);
  for (let f = 0; f < 14; f++) {
    const x = -1.25 + (f % 7) * 0.4 + (r() - 0.5) * 0.08, z = 0.32 + Math.floor(f / 7) * 0.32;
    const y = 1.02 - (z - 0.5) * Math.tan((12 * Math.PI) / 180); // on the tilted ice
    p(`fish-${f}`, "Fish", [T([x, y, z], qMul(yawQ(80 + (r() - 0.5) * 30), qAxis([0, 0, 1], 90)), [0.09, 0.2, 0.05]), sphere(f % 4 === 3 ? "fish_dark" : "fish_scales", { castShadows: false })]);
  }
  p("mist", "Ice Mist", [T([0, 1.02, 0.55]), C("engine.ParticleSystem", { effect: `asset:${iceMist}` })]);
  // Gulls watch the stall from the awning's ridge; every so often they squabble and feathers fly.
  p("gull", "Perched Gull", [T([0.9, 2.62, -0.3], yawQ(-30))]);
  p("gull-body", "Body", [T([0, 0.1, 0], ID, [0.16, 0.16, 0.34]), sphere("gull_perched_body")], "gull");
  p("gull-head", "Head", [T([0, 0.22, 0.17], ID, 0.11), sphere("gull_perched_body")], "gull");
  p("gull-beak", "Beak", [T([0, 0.21, 0.25], ID, [0.025, 0.025, 0.07]), cube("gull_beak")], "gull");
  for (const s of [1, -1]) p(`gull-wing-${s > 0 ? "l" : "r"}`, "Wing", [T([s * 0.08, 0.13, -0.02], qAxis([0, 0, 1], s * 12), [0.03, 0.1, 0.3]), cube("gull_perched_wing")], "gull");
  p("feathers", "Feathers", [T([0, 0.2, 0]), C("engine.ParticleSystem", { effect: `asset:${feathers}` })], "gull");
  fishStallPrefab = tool.prefab("life/fish_stall", nodes, "station 6: the fish stall (ice bed, fish, ice mist, a gull and its feathers)");
}

// The brazier: an iron bowl on legs, glowing coals, the fire effect, a flickering warm light, the crackle (spatial),
// a collider so walkers and the navmesh go round it.
const brazierPrefab = tool.prefab("life/brazier", [
  n("brazier", "Brazier", null, [T(), C("engine.BoxCollider", { size: [1.1, 1.1, 1.1], center: [0, 0.55, 0] }), C("engine.NavObstacle", { source: "collider" })]),
  ...[0, 1, 2].map((i) => n(`leg-${i}`, "Leg", "brazier", [T(qRot(yawQ(i * 120), [0.32, 0.38, 0]), qMul(yawQ(i * 120), qAxis([0, 0, 1], 14)), [0.05, 0.4, 0.05]), cylinder("brazier_iron")])),
  n("bowl", "Bowl", "brazier", [T([0, 0.86, 0], ID, [0.95, 0.22, 0.95]), cylinder("brazier_iron")]),
  n("rim", "Rim", "brazier", [T([0, 0.98, 0], ID, [1.0, 0.04, 1.0]), cylinder("brazier_iron")]),
  n("coals", "Coals", "brazier", [T([0, 0.99, 0], ID, [0.82, 0.05, 0.82]), cylinder("coals", { castShadows: false })]),
  n("fire", "Fire", "brazier", [T([0, 1.0, 0]), C("engine.ParticleSystem", { effect: `asset:${brazierFire}` })]),
  n("light", "Fire Light", "brazier", [
    T([0, 1.5, 0]),
    C("engine.Light", { type: "point", unit: "lumen", intensity: 1400, color: [1, 0.58, 0.28, 1], range: 11, castShadows: true, shadowQuality: "pcf", volumetricIntensity: 1.2 }),
    C("techdemo.Flicker", { amount: 0.25, speed: 9 }),
  ]),
  n("crackle", "Crackle", "brazier", [T([0, 1.1, 0]), C("engine.AudioSource", { clip: "asset:audio/market/brazier_crackle.wav", loop: true, volume: 0.7, playOnAwake: true, spatial: true, minDistance: 1.5, maxDistance: 22, rolloff: "inverse", output: "SFX", dopplerLevel: 0 })]),
], "station 6: the brazier (fire, sparks, smoke, a flickering shadowed light, its crackle)");

const chimneyPrefab = tool.prefab("life/chimney_smoke", [n("smoke", "Chimney Smoke", null, [T(), C("engine.ParticleSystem", { effect: `asset:${chimneySmoke}` })])], "chimney smoke emitter");

// =====================================================================================================================
// Sound (generated; no source data, CC0)
// =====================================================================================================================

// The crowd: 14 voices babbling at random over 9 s, a low hum of footsteps and clatter, low-passed; a seamless loop.
{
  const len = Math.floor(AUDIO_RATE * 10);
  const s = new Float32Array(len);
  const rand = seeded(4242);
  for (let v = 0; v < 18; v++) {
    let t = rand() * 0.8;
    const pitch = 95 + rand() * 120;
    while (t < 9.6) t = babble(s, rand, { start: t, count: 2 + Math.floor(rand() * 4), pitch, gain: 0.25 + rand() * 0.5 }) + 0.3 + rand() * 1.4;
  }
  for (let k = 0; k < 40; k++) {
    // Clatter: short filtered noise ticks (crates, cups, hooves far off).
    const at = Math.floor(rand() * (len - 2000)), g = 0.4 + rand() * 0.8;
    for (let i = 0; i < 900; i++) s[at + i] += g * (rand() * 2 - 1) * Math.exp(-i / 140);
  }
  let lp = 0;
  for (let i = 0; i < len; i++) s[i] = lp += (s[i] - lp) * 0.32; // one-pole low-pass: far voices, no words
  tool.write("audio/market/crowd_murmur.wav", wav(loopCrossfade(s, 0.8), 0.45), "market crowd murmur loop (synthesised babble and clatter, tools/life.mjs)");
}
// The brazier's crackle: pops and a soft roar.
{
  const len = Math.floor(AUDIO_RATE * 6.5);
  const s = new Float32Array(len);
  const rand = seeded(99);
  let lp = 0;
  for (let i = 0; i < len; i++) s[i] = (lp += ((rand() * 2 - 1) - lp) * 0.05) * 0.5;
  for (let k = 0; k < 70; k++) {
    const at = Math.floor(rand() * (len - 600)), g = 0.3 + rand() ** 3 * 2.5;
    for (let i = 0; i < 400; i++) s[at + i] += g * (rand() * 2 - 1) * Math.exp(-i / (30 + rand() * 40));
  }
  tool.write("audio/market/brazier_crackle.wav", wav(loopCrossfade(s, 0.5), 0.6), "brazier crackle loop (synthesised, tools/life.mjs)");
}

// =====================================================================================================================
// Barks: lines, subtitles in three languages, dialogue events (ADR 0354, 0355, 0356, 0357)
// =====================================================================================================================

const LINES = [
  // key, speaker, topic, en, fr, de
  ["bark.fish.1", "maud", "fish", "Fresh off the boats this morning! Mackerel, two a penny!", "Tout juste débarqué ce matin ! Maquereaux, deux pour un sou !", "Heute früh frisch vom Boot! Makrelen, zwei für einen Groschen!"],
  ["bark.fish.2", "maud", "fish", "Smell that? That's the sea, that is. Best herring on the coast.", "Vous sentez ça ? C'est la mer, ça. Le meilleur hareng de la côte.", "Riecht ihr das? Das ist das Meer. Der beste Hering der ganzen Küste."],
  ["bark.fish.late", "maud", "late", "Last of the catch, going cheap before the lamps are lit!", "Le reste de la pêche, à bas prix avant qu'on allume les lanternes !", "Der Rest vom Fang, billig, bevor die Laternen brennen!"],
  ["bark.fruit.1", "tobias", "fruit", "Apples from the hill farms, sweet as you like!", "Des pommes des fermes de la colline, douces à souhait !", "Äpfel von den Höfen am Hang, so süß, wie ihr wollt!"],
  ["bark.fruit.2", "tobias", "fruit", "Lemons off the southern trader. Mind the pips!", "Des citrons du marchand du sud. Attention aux pépins !", "Zitronen vom Händler aus dem Süden. Vorsicht, Kerne!"],
  ["bark.fruit.late", "tobias", "late", "Half price on the bruised ones, sun's nearly down!", "Moitié prix pour les abîmées, le soleil est presque couché !", "Die Angedrückten zum halben Preis, die Sonne ist fast weg!"],
  ["bark.passer.1", "townsfolk", "", "Evening! Lovely light on the water tonight.", "Bonsoir ! Belle lumière sur l'eau ce soir.", "Guten Abend! Schönes Licht auf dem Wasser heute."],
  ["bark.passer.2", "townsfolk", "", "Did you see the pinnace come round the point?", "Vous avez vu la pinasse passer la pointe ?", "Hast du die Pinasse um die Landspitze kommen sehen?"],
  ["bark.passer.3", "townsfolk", "", "Mind the gulls, they'll have the hat off your head.", "Gare aux mouettes, elles vous voleraient votre chapeau.", "Pass auf die Möwen auf, die klauen dir den Hut vom Kopf."],
  ["bark.passer.4", "townsfolk", "", "I'm off to the tavern, the fiddler's playing tonight.", "Je file à la taverne, le violoneux joue ce soir.", "Ich geh in die Taverne, heute spielt der Fiedler."],
];
const SPEAKER_NAMES = { "speaker.maud": ["Maud", "Maud", "Maud"], "speaker.tobias": ["Tobias", "Tobias", "Tobias"], "speaker.townsfolk": ["Villager", "Villageois", "Dorfbewohner"] };
// The barks' voices: babble whose length follows the text (about 13 characters a second), a pitch per speaker.
const PITCH = { maud: 205, tobias: 120, townsfolk: 150 };
LINES.forEach(([key, speaker, , en], i) => {
  const rand = seeded(1000 + i * 31);
  const seconds = Math.max(1.2, en.length / 13);
  const s = new Float32Array(Math.floor(AUDIO_RATE * (seconds + 0.3)));
  let t = 0.05;
  while (t < seconds - 0.2) t = babble(s, rand, { start: t, count: 3, pitch: PITCH[speaker] * (0.95 + rand() * 0.1), gain: 1 });
  tool.write(`audio/vo/en/market/${key}.wav`, wav(s, 0.7), "bark voice (synthesised speech-like babble; the words are in the subtitles)");
});
const lineTable = tool.write("audio/vo/market.lines.json", {
  format: "myco.lines@1",
  folder: "market",
  output: "Voice",
  priority: 40,
  speakers: Object.keys(SPEAKERS),
  strings: "strings/barks.strings.json",
  lines: LINES.map(([key, speaker]) => ({ key, speaker, cooldown: 20 })),
}, "the market barks' line table");

/** A string table (`rows`: [key, en, fr, de]) and its translations (`<stem>.<code>.strings.json`). */
function stringTable(stem, rows, note) {
  tool.write(`strings/${stem}.strings.json`, { format: "myco.strings@1", language: "en", strings: rows.map(([key, en]) => ({ key, text: en })) }, note);
  for (const [col, code] of [[2, "fr"], [3, "de"]]) tool.write(`strings/${stem}.${code}.strings.json`, { format: "myco.translation@1", language: code, strings: Object.fromEntries(rows.map((r) => [r[0], { text: r[col], status: "translated", source: null }])) }, `${note} (${code})`);
}
stringTable("barks", [...LINES.map(([key, , , en, fr, de]) => [key, en, fr, de]), ...Object.entries(SPEAKER_NAMES).map(([k, v]) => [k, ...v])], "subtitles of the market barks and speaker names");

const dialogue = tool.write("audio/vo/market.dialogue.json", {
  format: "myco.dialogue@1",
  events: [
    {
      name: "market.vendor",
      arguments: [{ name: "topic", labels: ["fish", "fruit", "late"], default: "fish" }],
      paths: [
        { path: ["fish"], lines: LINES.filter((l) => l[2] === "fish").map(([key]) => ({ key, weight: 50 })) },
        { path: ["fruit"], lines: LINES.filter((l) => l[2] === "fruit").map(([key]) => ({ key, weight: 50 })) },
        { path: ["late"], lines: LINES.filter((l) => l[2] === "late").map(([key]) => ({ key, weight: 50 })) },
      ],
      whenBusy: "drop",
      cooldown: 6,
      avoidRepeat: 1,
      skipMissing: false,
    },
    {
      name: "market.passerby",
      arguments: [],
      paths: [{ path: [], lines: LINES.filter((l) => l[2] === "").map(([key]) => ({ key, weight: 25 })) }],
      whenBusy: "drop",
      cooldown: 9,
      chance: 0.7,
      avoidRepeat: 2,
      skipMissing: false,
    },
  ],
}, "dialogue events: vendors' calls by topic, passers-by's greetings");
tool.write("audio/lines/index.json", { format: "myco.lineindex@1", tables: [lineTable], dialogue: [dialogue] }, "the line index (where the runtime finds line tables and dialogue files)");

// Station captions (M7 shows them; the keys are here for stations 6 and 7).
stringTable("stations", [
  ["station.6.name", "Market Square", "Place du marché", "Marktplatz"],
  ["station.6.features", "Particles: smoke, sparks with collisions and trails, ice mist, feathers. Townsfolk on the navmesh with Animator graphs and look-at. Crowd ambience, barks with subtitles in three languages.", "Particules : fumée, étincelles avec collisions et traînées, brume glacée, plumes. Villageois sur le navmesh avec graphes d'animation et regard. Ambiance de foule, répliques sous-titrées en trois langues.", "Partikel: Rauch, Funken mit Kollisionen und Spuren, Eisnebel, Federn. Dorfbewohner auf dem Navmesh mit Animator-Graphen und Blickrichtung. Menschenmenge als Klangkulisse, Zurufe mit Untertiteln in drei Sprachen."],
  ["station.7.name", "The Tavern", "La taverne", "Die Taverne"],
  ["station.7.features", "Light probe volume, reflection probe, area window light, IES wall lamp, candles, volumetric light shafts, SSR on the polished floor, SSGI. Reverb and occlusion, diegetic music.", "Volume de sondes de lumière, sonde de réflexion, lumière de fenêtre surfacique, applique IES, bougies, rayons volumétriques, SSR sur le parquet ciré, SSGI. Réverbération et occlusion, musique diégétique.", "Lichtsonden-Volumen, Reflexionssonde, Flächenlicht am Fenster, IES-Wandlampe, Kerzen, volumetrische Lichtstrahlen, SSR auf dem polierten Boden, SSGI. Hall und Verdeckung, diegetische Musik."],
], "station captions (stations 6 and 7)");

// =====================================================================================================================
// Project settings: audio.json, navigation, languages, subtitles, physics layers
// =====================================================================================================================

const bus = (name, volumeDb = 0) => ({ name, parent: name === "Master" ? null : "Master", volumeDb, mute: false, voiceLimit: null, bed: name === "Master" ? { own: true, priority: 255 } : null, meter: name === "Master", effects: [], sends: [] });
{
  const path = join(SAMPLE, "audio.json");
  let audio;
  try {
    audio = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    audio = { format: "myco.audio@1", settings: {}, parameters: [], buses: [] };
  }
  audio.settings = { ...audio.settings, occlusion: { layers: ["Walls"], budgetMs: 0.25, defaultMaterial: "concrete", smoothingMs: 100, materials: [] } };
  for (const [name, db] of [["Master", 0], ["Music", -4], ["Ambience", -3], ["SFX", 0], ["Voice", 0], ["UI", -2]]) if (!audio.buses.some((b) => b.name === name)) audio.buses.push(bus(name, db));
  audio.localisation = { ...(audio.localisation ?? {}), roots: ["audio/vo"] };
  writeFileSync(path, JSON.stringify(audio, null, 2) + "\n");
}
{
  const path = join(SAMPLE, "project.json");
  const project = JSON.parse(readFileSync(path, "utf8"));
  if (!project.physics.layers.includes("Walls")) project.physics.layers.push("Walls");
  project.navigation = {
    agentTypes: [{
      id: "villager",
      name: "Villager",
      canWalk: true,
      walk: { radius: 0.32, height: 1.8, pivotOffset: 0, stepHeight: 0.32, speed: WALK_SPEED, turnSpeed: 6, motion: { ease: "inOutSine", easeInTime: 0.6, easeOutTime: 0.8 }, waypointReachedDistance: 0.4, arrivalDistance: 0.5, maxSnapDistance: 2, offPathDistance: 4 },
      canFly: false,
      avoidance: { neighborDistance: 5, radius: 0.4 },
    }],
    areas: [],
    chunkGrid: 4,
    avoidanceLayers: ["Default"],
  };
  project.languages = { list: [{ code: "en", name: "English" }, { code: "fr", name: "Français" }, { code: "de", name: "Deutsch" }], reference: "en" };
  project.subtitles = { defaults: { enabled: true, size: "medium", background: 0.55, speakerNames: true, captions: true }, speakers: SPEAKERS };
  writeFileSync(path, JSON.stringify(project, null, 2) + "\n");
}

// =====================================================================================================================
// Scene: the square's life (ids "l-…")
// =====================================================================================================================

const add = (node) => tool.add(node);
add(n("l-market-life", "Market Life (station 6)", null, [T()]));

// The navmesh (ADR 0065): one chunk over the square, baked from colliders (the paving, the steps, the obstacles
// below). The village's stalls and props have no colliders, so static boxes stand in for them as NavObstacles.
const CH = { center: [r3((SQ.x0 + SQ.x1) / 2), r3(TOP), r3((SQ.z0 + SQ.z1) / 2)], size: [r3(SQ.x1 - SQ.x0 + 2), 6, r3(SQ.z1 - SQ.z0 + 2)] };
add(n("l-navchunk", "Square Navigation", "l-market-life", [T(), C("engine.NavChunk", { bake: "asset:scenes/main.nav.bin", useChunkBounds: true, center: CH.center, size: CH.size, collect: "colliders", scope: "scene" })]));
tool.list("scenes/main.nav.bin", "the square's navmesh, baked by `npm run nav:bake -- samples/techdemo` from the scene");
const obstacles = [];
const obstacle = (id, name, pos, yaw, size) => {
  obstacles.push({ pos, yaw, half: [size[0] / 2, size[2] / 2] });
  add(n(id, name, "l-obstacles", [T([pos[0], TOP + size[1] / 2, pos[2]], yawQ(yaw)), C("engine.BoxCollider", { size }), C("engine.NavObstacle", { source: "collider" })]));
};
add(n("l-obstacles", "Stall Footprints (colliders, nav obstacles)", "l-market-life", [T()]));
const yawOf = (rot) => (Math.atan2(2 * (rot[3] * rot[1] + rot[0] * rot[2]), 1 - 2 * (rot[1] * rot[1] + rot[2] * rot[2])) * 180) / Math.PI;
const stalls = scene.nodes.filter((x) => /^v-stall-\d+$/.test(x.id)).map((x) => ({ id: x.id, ...placement(x), prefab: x.prefab }));
for (const s of stalls) obstacle(`l-ob-${s.id.slice(2)}`, `Footprint ${s.id}`, s.pos, yawOf(s.rot), [4.9, 2.2, 2.4]);
for (const x of scene.nodes.filter((x) => /^v-sq-barrel(-\d+|s)$/.test(x.id) || /^v-lamp-sq-\d+$/.test(x.id))) {
  const { pos } = placement(x);
  obstacle(`l-ob-${x.id.slice(2)}`, `Footprint ${x.id}`, pos, 0, x.id.startsWith("v-lamp") ? [0.5, 3, 0.5] : x.id.endsWith("barrels") ? [1.8, 1.4, 1.8] : [0.8, 1.1, 0.8]);
}

// New pieces: the fish stall and its vendor, a fruit vendor at a village stall, the brazier.
/** Whether a disc of radius r at (x, z) is on the square and clear of every obstacle box. */
const free = (x, z, r) =>
  x > SQ.x0 + r && x < SQ.x1 - r && z > SQ.z0 + r && z < SQ.z1 - r &&
  obstacles.every((o) => {
    const l = qRot(yawQ(-o.yaw), [x - o.pos[0], 0, z - o.pos[2]]);
    return Math.abs(l[0]) > o.half[0] + r || Math.abs(l[2]) > o.half[1] + r;
  });
const pick = (candidates, r) => {
  const c = candidates.find(([x, z]) => free(x, z, r));
  if (!c) throw new Error(`no free spot among ${JSON.stringify(candidates)}`);
  return c;
};
const [fx, fz, fyaw] = pick([[76.5, 9, -90], [76.5, 22, -90], [53.5, 9.5, 90], [53.5, 18, 90]], 2.4);
add(inst("l-fish-stall", "Fish Stall", fishStallPrefab, "l-market-life", [fx, TOP, fz], yawQ(fyaw)));
obstacle("l-ob-fish-stall", "Footprint (fish stall)", [fx, 0, fz], fyaw, [3.6, 2.4, 2.4]);
const behind = (x, z, yaw, d) => {
  const o = qRot(yawQ(yaw), [0, 0, -d]);
  return [x + o[0], TOP, z + o[2]];
};
const SAY_TOPIC = (topic) => [{ component: "techdemo.Barker", field: "topic", value: topic }];
const LOOK = [{ component: "engine.Animator", field: "ikTargetNodes", value: [ref("camera")] }];
const speakerIs = (s) => [{ component: "engine.AudioSpeaker", field: "speaker", value: s }];
const clothIs = (c) => [{ target: ["body"], component: "engine.SkinnedMeshRenderer", field: "material", value: `asset:materials/townsfolk_${c}.material.json` }];
add(inst("l-vendor-fish", "Maud (fish vendor)", vendorPrefab, "l-market-life", behind(fx, fz, fyaw, 1.6), yawQ(fyaw), undefined, [...SAY_TOPIC("fish"), ...LOOK, ...speakerIs("maud"), ...clothIs("teal")]));
const fruit = stalls.find((s) => s.id === "v-stall-0") ?? stalls[0];
const fyaw0 = yawOf(fruit.rot);
add(inst("l-vendor-fruit", "Tobias (fruit vendor)", vendorPrefab, "l-market-life", behind(fruit.pos[0], fruit.pos[2], fyaw0, 1.3), yawQ(fyaw0), undefined, [...SAY_TOPIC("fruit"), ...LOOK, ...speakerIs("tobias"), ...clothIs("green")]));
const [bx, bz] = pick([[65, 13.5], [62, 13.5], [68, 13.5], [65, 11]], 1.4);
add(inst("l-brazier", "Brazier", brazierPrefab, "l-market-life", [bx, TOP, bz]));
obstacles.push({ pos: [bx, 0, bz], yaw: 0, half: [0.55, 0.55] });

// Stops the walkers stroll between: in front of every stall, by the brazier, the steps' top, the square's corners.
add(n("l-stops", "Walker Stops", "l-market-life", [T()]));
const stops = [];
const stop = (x, z) => {
  if (!free(x, z, 0.5)) return;
  stops.push([x, z]);
  add(n(`l-stop-${stops.length - 1}`, `Stop ${stops.length}`, "l-stops", [T([r3(x), r3(TOP), r3(z)])]));
};
for (const s of [...stalls, { pos: [fx, 0, fz], rot: yawQ(fyaw) }]) {
  const o = qRot(s.rot, [0, 0, 2.3]);
  stop(s.pos[0] + o[0], s.pos[2] + o[2]);
}
for (const [x, z] of [[bx + 2.2, bz + 0.6], [bx - 2.2, bz - 0.6], [SQ.x0 + 1.6, SQ.z0 + 13.5], [SQ.x0 + 3, SQ.z0 + 3], [SQ.x1 - 3, SQ.z1 - 3], [SQ.x0 + 3, SQ.z1 - 3], [SQ.x1 - 3, SQ.z0 + 3], [SQ.x1 - 2, SQ.z0 + 14]]) stop(x, z);
if (stops.length < 6) throw new Error(`only ${stops.length} walker stops are free`);

// Eight walkers, each starting at a stop, in their own colours, with their own seed.
const cloths = Object.keys(CLOTH);
for (let w = 0; w < 8; w++) {
  const [x, z] = stops[(w * 3) % stops.length];
  add(inst(`l-walker-${w}`, `Townsfolk ${w + 1}`, townsfolkPrefab, "l-market-life", [r3(x + 0.4 * Math.sin(w)), TOP, r3(z + 0.4 * Math.cos(w))], yawQ(w * 47), undefined, [
    { component: "techdemo.Townsfolk", field: "stops", value: ref("l-stops") },
    { component: "techdemo.Townsfolk", field: "seed", value: 11 + w * 7 },
    { component: "engine.NavAgent", field: "speed", value: r3(WALK_SPEED * (0.8 + ((w * 37) % 10) / 25)) },
    { component: "techdemo.Barker", field: "interval", value: 12 + (w % 4) * 3 },
    ...LOOK,
    ...clothIs(cloths[w % cloths.length]),
  ]));
}

// Smoke from every house chimney (the houses are village.mjs's prefabs: read each one's chimney).
let chimneys = 0;
for (const house of scene.nodes.filter((x) => /^v-house-\d+$/.test(x.id))) {
  const prefab = JSON.parse(readFileSync(join(SAMPLE, house.prefab), "utf8"));
  const ch = prefab.nodes.find((x) => x.id === "chimney");
  if (!ch) continue;
  const t = ch.components.find((c) => c.type === "engine.Transform").data;
  const { pos, rot } = placement(house);
  const o = qRot(rot, [t.position[0], t.position[1] + t.scale[1] / 2 + 0.05, t.position[2]]);
  add(inst(`l-smoke-${chimneys++}`, `Chimney Smoke (${house.name})`, chimneyPrefab, "l-market-life", [pos[0] + o[0], pos[1] + o[1], pos[2] + o[2]]));
}

// The crowd: an AudioZone over the square, heard from its edge outside and all round inside (ADR 0347).
add(n("l-crowd", "Crowd Murmur", "l-market-life", [
  T([CH.center[0], TOP, CH.center[2]]),
  C("engine.AudioZone", { sound: "asset:audio/market/crowd_murmur.wav", heard: "edge", feather: 18, volume: -4, width: r3(SQ.x1 - SQ.x0), depth: r3(SQ.z1 - SQ.z0), bottom: 0, top: 8 }),
]));
// Subtitles for the barks (and, later, the fisherman): the built-in display (ADR 0357).
add(n("l-subtitles", "Subtitles", null, [T(), C("engine.SubtitleDisplay", { position: "bottom", maxStack: 3, speakerNames: "always" })]));
// A closer viewpoint into the square's life.
add(n("l-station-6-life", "Station 6: Market Life (close)", "viewpoints", [T([bx - 9, TOP + 2.2, bz - 6], viewQ(55, -6))]));

tool.writeMaterials();
tool.mergeScene((s) => {
  // The camera hears the world (spatial audio needs a listener).
  const camera = s.nodes.find((x) => x.id === "camera");
  camera.components = camera.components.filter((c) => c.type !== "engine.AudioListener");
  camera.components.push(C("engine.AudioListener", {}));
});
tool.writeLicences("Market life (M4)");
console.log(`${tool.written.length} files, ${tool.nodes.length} scene nodes; square top ${TOP.toFixed(2)} m, ${stops.length} stops, ${chimneys} chimneys, walk speed ${WALK_SPEED} m/s; fish stall at ${fx}, ${fz}; brazier at ${bx}, ${bz}`);
