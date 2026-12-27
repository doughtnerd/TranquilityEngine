#!/usr/bin/env node
// The reference harness's crowd fixture (tasks S0d-2 and D8c′; core-frame.md §3 f3): one crowd of 42 agents on four
// lanes, a lane a drawn tier, held still (the World paused: no step moves an agent or its animation): the nearest
// lane's agents drawn as skinned meshes that cast, then the skinned far tier, the vertex animation and, farthest, the
// animated impostors, under the cascaded sun on a plain ground. This script
// makes every file of `fixtures/crowds3d/`: the project, the scene, the floor's material, the crowd set and lanes, the
// walker (`models/walker.glb`: a skinned figure of boxes with a one-second walk, written here as glTF binary) and the
// crowd bakes beside it (`walker.glb.crowdclips`, `.crowdvat`, `.crowdimpostor`).
//
//   node tools/render-core-frame/fixtures/crowds3d.mjs [--check]
//
// The bakes are made by the engine's own crowd bake, run in Node (`bakeCrowdFiles`): the walker loaded by the scene's
// model loader (as the editor's Bake crowd reads it, plugins/crowds/editor/bakePorts.ts `readBakeModel`), then the same
// steps as Bake crowd's `bakeModel` (plugins/crowds/editor/bakeCrowd.ts: `bakeClipPalettes`, `reduceSkeleton`,
// `selectBones`, `remapWeights`, `bakeVat`, `bakeImpostor`, `encodeCrowdClips`; engine/models/crowd/), with one
// difference: the impostor atlas is baked at 4 frames a clip and 32 × 64 texel tiles (`IMPOSTOR_BAKE`) instead of
// §4.2's 16 and 64 × 128, so the fixture stays under a megabyte. The file records its layout and the renderer reads it
// from there (crowdDraws.ts 476). The engine's TypeScript loads through src/server/tsLoader.mjs's hooks, as
// tools/partition.mjs loads it (clusters3d.mjs `engine`).
//
// The layout check (`crowdAgents`) runs the crowd's own simulation (plugins/crowds/runtime/sim.ts `CrowdSim`) on the
// fixture's files as the crowd service starts it (crowdService.ts `start`), for its first step: where each agent stands,
// its tier, clip and phase.
import { isMainModule } from "../../isMainModule.mjs";
import { fileURLToPath } from "node:url";
import { CAMERA, STATIONS, baseNodes, baseProject, differencesOf, engine, inFrame, json, loadFixture, materialFiles, transform, view, writeFiles } from "./clusters3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./crowds3d/", import.meta.url));

// --- the walker -------------------------------------------------------------------------------------------------------

/** The walker's path, its clip's reference as the crowd set names it, and the bakes' paths (crowdService.ts `crowdBakePaths`). */
export const WALKER = Object.freeze({ path: "models/walker.glb", clip: "asset:models/walker.glb#Walk", speed: 1.2, duration: 1 });
export const BAKES = Object.freeze({ palettes: `${WALKER.path}.crowdclips`, vat: `${WALKER.path}.crowdvat`, impostor: `${WALKER.path}.crowdimpostor` });

/**
 * The walker's bones, parents first: `[name, parent index, position in the world at rest]`. No rotations at rest, so
 * each inverse bind matrix is a translation.
 */
export const BONES = Object.freeze([
  ["Hips", -1, [0, 0.85, 0]],
  ["LeftLeg", 0, [0.1, 0.85, 0]],
  ["RightLeg", 0, [-0.1, 0.85, 0]],
  ["Spine", 0, [0, 1.1, 0]],
  ["Head", 3, [0, 1.42, 0]],
  ["LeftArm", 3, [0.27, 1.38, 0]],
  ["RightArm", 3, [-0.27, 1.38, 0]],
]);

/** The walker's boxes: `[bone, min corner, max corner]`, each skinned wholly to its bone. 1.68 m tall. */
const PARTS = [
  [1, [0.03, 0, -0.07], [0.17, 0.85, 0.07]],
  [2, [-0.17, 0, -0.07], [-0.03, 0.85, 0.07]],
  [3, [-0.2, 0.85, -0.11], [0.2, 1.42, 0.11]],
  [4, [-0.11, 1.44, -0.11], [0.11, 1.68, 0.11]],
  [5, [0.21, 0.82, -0.05], [0.33, 1.4, 0.05]],
  [6, [-0.33, 0.82, -0.05], [-0.21, 1.4, 0.05]],
];

/** The walk: each leg and arm swings about x, a quarter turn of a sine a quarter second; legs 28°, arms 22°, opposite. */
const SWINGS = [[1, 28], [2, -28], [5, -22], [6, 22]];
const KEYS = [0, 0.25, 0.5, 0.75, 1];

/** A quaternion `[x, y, z, w]` turning `degrees` about +X. */
const aboutX = (degrees) => [Math.sin((degrees * Math.PI) / 360), 0, 0, Math.cos((degrees * Math.PI) / 360)];

/**
 * The walker as glTF 2.0 binary: one mesh of six boxes (24 vertices a box, flat normals), `JOINTS_0` and `WEIGHTS_0`
 * (one bone a vertex, weight 1), a skin over the seven bones and one animation, `Walk`, of 1 s (rotation keys on the
 * legs and arms, linear). Every float is written as an f32; the byte layout is fixed, so two runs give the same bytes.
 */
export function walkerGlb() {
  const positions = [], normals = [], joints = [], weights = [], indices = [];
  const faces = [
    [[1, 0, 0], (a, b) => [[b[0], a[1], b[2]], [b[0], a[1], a[2]], [b[0], b[1], a[2]], [b[0], b[1], b[2]]]],
    [[-1, 0, 0], (a, b) => [[a[0], a[1], a[2]], [a[0], a[1], b[2]], [a[0], b[1], b[2]], [a[0], b[1], a[2]]]],
    [[0, 1, 0], (a, b) => [[a[0], b[1], b[2]], [b[0], b[1], b[2]], [b[0], b[1], a[2]], [a[0], b[1], a[2]]]],
    [[0, -1, 0], (a, b) => [[a[0], a[1], a[2]], [b[0], a[1], a[2]], [b[0], a[1], b[2]], [a[0], a[1], b[2]]]],
    [[0, 0, 1], (a, b) => [[a[0], a[1], b[2]], [b[0], a[1], b[2]], [b[0], b[1], b[2]], [a[0], b[1], b[2]]]],
    [[0, 0, -1], (a, b) => [[b[0], a[1], a[2]], [a[0], a[1], a[2]], [a[0], b[1], a[2]], [b[0], b[1], a[2]]]],
  ];
  for (const [bone, lo, hi] of PARTS) {
    for (const [n, quad] of faces) {
      const base = positions.length / 3;
      for (const p of quad(lo, hi)) {
        positions.push(...p);
        normals.push(...n);
        joints.push(bone, 0, 0, 0);
        weights.push(1, 0, 0, 0);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3); // counter-clockwise seen from outside
    }
  }
  const inverseBinds = BONES.flatMap(([, , at]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -at[0], -at[1], -at[2], 1]);
  const times = KEYS;
  const rotations = SWINGS.map(([, amplitude]) => KEYS.flatMap((t) => aboutX(amplitude * Math.sin(2 * Math.PI * t))));

  // The binary chunk: each array 4-byte aligned, in this order.
  const chunks = [];
  let offset = 0;
  const view = (array, target) => {
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    const at = offset;
    chunks.push(bytes);
    offset += bytes.length;
    const pad = (4 - (offset % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      offset += pad;
    }
    return { buffer: 0, byteOffset: at, byteLength: bytes.length, ...(target ? { target } : {}) };
  };
  const views = [], accessors = [];
  const accessor = (array, type, componentType, target, extra = {}) => {
    views.push(view(array, target));
    const width = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    accessors.push({ bufferView: views.length - 1, componentType, count: array.length / width, type, ...extra });
    return accessors.length - 1;
  };
  const f32 = (a) => Float32Array.from(a);
  const bounds = (a) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < a.length; i += 3) for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], Math.fround(a[i + k]));
      max[k] = Math.max(max[k], Math.fround(a[i + k]));
    }
    return { min, max };
  };
  const POSITION = accessor(f32(positions), "VEC3", 5126, 34962, bounds(positions));
  const NORMAL = accessor(f32(normals), "VEC3", 5126, 34962);
  const JOINTS_0 = accessor(Uint8Array.from(joints), "VEC4", 5121, 34962);
  const WEIGHTS_0 = accessor(f32(weights), "VEC4", 5126, 34962);
  const INDICES = accessor(Uint16Array.from(indices), "SCALAR", 5123, 34963);
  const IBM = accessor(f32(inverseBinds), "MAT4", 5126);
  const TIMES = accessor(f32(times), "SCALAR", 5126, undefined, { min: [0], max: [1] });
  const outputs = rotations.map((r) => accessor(f32(r), "VEC4", 5126));

  const nodes = [{ name: "Walker", mesh: 0, skin: 0 }];
  BONES.forEach(([name, parent, at]) => {
    const from = parent < 0 ? [0, 0, 0] : BONES[parent][2];
    nodes.push({ name, translation: [at[0] - from[0], at[1] - from[1], at[2] - from[2]].map((v) => Math.round(v * 1e6) / 1e6) });
  });
  BONES.forEach(([, parent], i) => {
    if (parent < 0) return;
    const p = nodes[parent + 1];
    (p.children ??= []).push(i + 1);
  });
  const gltf = {
    asset: { version: "2.0", generator: "render-core-frame fixtures/crowds3d.mjs" },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes,
    meshes: [{ name: "Walker", primitives: [{ attributes: { POSITION, NORMAL, JOINTS_0, WEIGHTS_0 }, indices: INDICES, material: 0 }] }],
    materials: [{ name: "Walker", pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1], metallicFactor: 0, roughnessFactor: 0.7 } }],
    skins: [{ name: "Walker", joints: BONES.map((_, i) => i + 1), inverseBindMatrices: IBM, skeleton: 1 }],
    animations: [{ name: "Walk", samplers: outputs.map((output) => ({ input: TIMES, output, interpolation: "LINEAR" })), channels: SWINGS.map(([bone], i) => ({ sampler: i, target: { node: bone + 1, path: "rotation" } })) }],
    buffers: [{ byteLength: offset }],
    bufferViews: views,
    accessors,
  };
  const text = Buffer.from(JSON.stringify(gltf));
  const jsonChunk = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(chunks);
  const header = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + bin.length, 8);
  jh.writeUInt32LE(jsonChunk.length, 0);
  jh.write("JSON", 4, "latin1");
  bh.writeUInt32LE(bin.length, 0);
  bh.write("BIN\0", 4, "latin1");
  return Buffer.concat([header, jh, jsonChunk, bh, bin]);
}

// --- the crowd --------------------------------------------------------------------------------------------------------

/**
 * Where the crowd's tiers start (the set's first archetype's `tierDistances`, scaled by the tier's
 * `crowdTierDistances`, 1 on the harness's tiers): skinned near (tier 1) under 11 m, the skinned far mesh under 17, the
 * vertex animation under 23, impostors from 23 m to the draw range (sim.ts `tierFor`). Each lane keeps clear of the
 * boundaries, so all its agents are of its tier.
 */
export const TIER_DISTANCES = Object.freeze([1, 11, 17, 23]);

/** The lanes, each straight across the view at its `z` from x `from` to `to`, and the tier its agents are on. */
export const LANES = Object.freeze([
  Object.freeze({ tier: 1, z: -1, from: 3.5, to: -2.5 }),
  Object.freeze({ tier: 2, z: 6, from: 5, to: -3 }),
  Object.freeze({ tier: 3, z: 12, from: 7, to: -5 }),
  Object.freeze({ tier: 4, z: 18, from: 10, to: -6 }),
]);

/** Agents a metre of lane, and so in all: 42 m of lanes. */
export const AGENTS_PER_METRE = 1;
export const AGENTS = 42;

/** The impostor bake's layout (see the head of the file): 8 directions as §4.2, 4 frames a clip, 32 × 64 texels a tile. */
export const IMPOSTOR_BAKE = Object.freeze({ directions: 8, frames: 4, tileWidth: 32, tileHeight: 64 });

/** The crowd set: one archetype, the walker in four colours, its walk clip (1 s, 1.2 m/s, in place). */
export function crowdSet() {
  return {
    format: "myco.crowdset@1",
    archetypes: [{ model: `asset:${WALKER.path}`, variants: [["#2b3f5c"], ["#8c3a2b"], ["#3f6f2f"], ["#c9a227"]], clips: [{ name: "walk", clip: WALKER.clip, speed: WALKER.speed, duration: WALKER.duration }], tierDistances: [...TIER_DISTANCES], weight: 1, radius: 0.3 }],
  };
}

/**
 * The lanes file: `LANES` (7, 14, 20 and 26 m out; 6, 8, 12 and 16 m long), 2 m wide, both ways, one agent a metre: 42
 * agents, all spawned on the crowd's first step (which spawns 64 at most).
 */
export function crowdLanes() {
  return { format: "myco.crowdlanes@1", nodes: LANES.flatMap((l) => [[l.from, 0, l.z], [l.to, 0, l.z]]), edges: LANES.map((_, i) => [i * 2, i * 2 + 1, 2]), agentsPerMetre: AGENTS_PER_METRE };
}

/** The Crowd component's fields: room for 48, the seed, the set's density, a 64 m range around the camera (the source). */
export const CROWD = Object.freeze({ set: "asset:crowd/walkers.crowdset.json", lanes: "asset:crowd/lanes.crowdlanes.json", capacity: 48, seed: 39, density: 1, range: 64 });

/** The floor: 40 × 60 m. */
export const FLOOR = Object.freeze({ position: [0, 0, 10], scale: [4, 1, 6] });

export function scene() {
  const nodes = baseNodes({ floor: FLOOR });
  nodes.push({ id: "crowd", name: "crowd", components: [transform(), { type: "engine.Crowd", data: { ...CROWD, heroPrefab: "" } }] });
  return { format: "myco.scene@5", nodes };
}

export const materials = () => materialFiles({ floor: { color: "#8a8a8a", roughness: 0.8 } });
export const project = () => baseProject("Render core fixture: crowds 3D");

// --- the bake ---------------------------------------------------------------------------------------------------------

/**
 * The crowd bakes of `glb` (the walker's bytes), made by the engine's crowd bake in Node (see the head of the file):
 * `{ files: Map(path → bytes), clips: Map(clip → { duration, speed }) }`.
 */
export async function bakeCrowdFiles(glb = walkerGlb()) {
  const src = await engine();
  const { Assets } = await src("engine/scene/Assets.ts");
  const { loadModel } = await src("engine/scene/models.ts");
  const { mergeSkinnedParts } = await src("plugins/crowds/editor/bakeCrowd.ts");
  const { encodeCrowdClips, selectBones } = await src("engine/models/crowd/clipsFile.ts");
  const { bakeImpostor, encodeImpostor } = await src("engine/models/crowd/impostor.ts");
  const { bakeClipPalettes, reduceSkeleton, remapWeights } = await src("engine/models/crowd/palettes.ts");
  const { trackPoseSampler } = await src("engine/models/crowd/trackSampler.ts");
  const { bakeVat, encodeVat } = await src("engine/models/crowd/vat.ts");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ [WALKER.path]: `data:model/gltf-binary;base64,${Buffer.from(glb).toString("base64")}` }));
  // bakePorts.ts `readBakeModel`: the skeleton, the clips and every skinned part merged.
  const data = await loadModel(WALKER.path);
  const animation = data.animation;
  const parts = data.meshes.flatMap((m) => (m.skin && !m.hidden ? [{ positions: m.data.positions, normals: m.data.normals, colors: m.data.colors ?? null, indices: m.data.indices, joints: m.skin.joints, weights: m.skin.weights, influences: m.skin.influences }] : []));
  const skeleton = animation?.skeleton ?? null, mesh = mergeSkinnedParts(parts);
  if (!skeleton || !mesh) throw new Error(`${WALKER.path}: not a skinned model`);
  // bakeCrowd.ts `bakeModel`, the impostor at IMPOSTOR_BAKE's layout.
  const sampler = trackPoseSampler(skeleton, animation.clips);
  const palettes = bakeClipPalettes(skeleton, sampler, [WALKER.clip]);
  const reduced = reduceSkeleton(skeleton);
  const farPalettes = selectBones(palettes, reduced.kept);
  const skin = remapWeights(mesh.joints, mesh.weights, mesh.influences, reduced);
  const farMesh = { ...mesh, joints: skin.joints, weights: skin.weights };
  const files = new Map([
    [BAKES.palettes, encodeCrowdClips({ palettes, reduced: { palettes: farPalettes, kept: reduced.kept } })],
    [BAKES.vat, encodeVat(bakeVat(farPalettes, farMesh))],
    [BAKES.impostor, encodeImpostor(bakeImpostor(farPalettes, farMesh, undefined, IMPOSTOR_BAKE))],
  ]);
  return { files, clips: new Map(palettes.clips.map((c) => [c.name, { duration: c.duration, speed: c.speed }])) };
}

// --- the files --------------------------------------------------------------------------------------------------------

/** The files that need no engine: project path → bytes or text. */
export function plainFiles() {
  const out = new Map();
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  for (const [path, value] of Object.entries(materials())) out.set(path, json(value));
  out.set("crowd/walkers.crowdset.json", json(crowdSet()));
  out.set("crowd/lanes.crowdlanes.json", json(crowdLanes()));
  out.set(WALKER.path, walkerGlb());
  return out;
}

/** Every file the script makes (the bakes run the engine). */
export async function files() {
  const out = plainFiles();
  for (const [path, bytes] of (await bakeCrowdFiles(out.get(WALKER.path))).files) out.set(path, Buffer.from(bytes));
  return out;
}

export const differences = async (dir = FIXTURE_DIR) => differencesOf(await files(), dir);

// --- the layout check -------------------------------------------------------------------------------------------------

/**
 * The crowd's agents after its first step, as the crowd service starts it on the harness's tiers (crowdService.ts
 * `start`: the set's first archetype's tier distances times `crowdTierDistances` 1, density times `crowdDensity` 1, the
 * camera the one source) and steps it with the World paused (dt 0). Nothing is in view on that step (the renderer has
 * not yet told the crowd its view: `frames.view` is null), so every spawn is kept. `steps` more steps of dt 0 follow.
 * Returns `{ agents: [{ x, y, z, heading, tier, clip, phase, variant }], stats, impostor }` (`impostor`: the baked card).
 */
export async function crowdAgents(dir = FIXTURE_DIR, steps = 0) {
  const { project: folder, src } = await loadFixture(dir);
  const { parseCrowdLanes, parseCrowdSet } = await src("plugins/crowds/runtime/format.ts");
  const { buildLaneGraph } = await src("plugins/crowds/runtime/lanes.ts");
  const { simArchetypes } = await src("plugins/crowds/runtime/crowdService.ts");
  const { CrowdSim } = await src("plugins/crowds/runtime/sim.ts");
  const { decodeImpostor } = await src("engine/models/crowd/impostor.ts");
  const { readFile } = await import("node:fs/promises");
  const set = parseCrowdSet(folder.assets.get("crowd/walkers.crowdset.json"), CROWD.set).value;
  const lanes = parseCrowdLanes(folder.assets.get("crowd/lanes.crowdlanes.json"), CROWD.lanes).value;
  const sim = new CrowdSim(buildLaneGraph(lanes), simArchetypes(set), { capacity: CROWD.capacity, seed: CROWD.seed, density: CROWD.density, range: CROWD.range, tierDistances: set.archetypes[0].tierDistances.map((d) => d * 1) });
  const sources = Float64Array.from(CAMERA.position);
  for (let i = 0; i <= steps; i++) sim.step(0, sources, 1);
  const a = sim.agents, agents = [];
  for (let i = 0; i < a.count; i++) if (a.state[i] !== 0) agents.push({ x: a.x[i], y: a.y[i], z: a.z[i], heading: a.heading[i], tier: a.tier[i], clip: a.clipA[i], phase: a.phaseA[i], variant: a.variant[i] });
  const impostor = decodeImpostor(new Uint8Array(await readFile(`${dir}/${BAKES.impostor}`)));
  return { agents, stats: { agents: sim.stats.agents, target: sim.stats.target, byTier: Array.from(sim.stats.byTier) }, impostor };
}

/**
 * Where the layout fails: an agent's card (the impostor's box: `halfWidth` either side, `bottom` to `top`) leaves the
 * frame at a station, an agent is on another tier than its lane's (the lane nearest it), a lane has fewer than three
 * agents, or the crowd is short of its target.
 */
export function agentProblems({ agents, stats, impostor }) {
  const problems = [];
  if (stats.agents !== stats.target || stats.target !== AGENTS) problems.push(`${stats.agents} agents of a target of ${stats.target} (${AGENTS} wanted)`);
  for (const s of STATIONS) {
    const v = view(s);
    agents.forEach((g, i) => {
      const corners = [];
      for (const dx of [-impostor.halfWidth, impostor.halfWidth]) for (const dz of [-impostor.halfWidth, impostor.halfWidth]) for (const y of [impostor.bottom, impostor.top]) corners.push([g.x + dx, g.y + y, g.z + dz]);
      if (!corners.every((p) => inFrame(v, p, 0.02))) problems.push(`${s.name}: agent ${i} (at ${g.x.toFixed(2)}, ${g.z.toFixed(2)}) leaves the frame`);
    });
  }
  const on = LANES.map(() => 0);
  for (const g of agents) {
    let lane = 0;
    LANES.forEach((l, i) => Math.abs(g.z - l.z) < Math.abs(g.z - LANES[lane].z) && (lane = i));
    on[lane]++;
    if (g.tier !== LANES[lane].tier) problems.push(`an agent of tier ${LANES[lane].tier}'s lane at ${g.x.toFixed(2)}, ${g.z.toFixed(2)} is on tier ${g.tier}`);
  }
  on.forEach((n, i) => n < 3 && problems.push(`tier ${LANES[i].tier}'s lane has ${n} agents`));
  return problems;
}

export async function main(argv) {
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[crowds3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  const all = await files();
  writeFiles(all, FIXTURE_DIR);
  console.log(`[crowds3d] wrote ${all.size} files to ${FIXTURE_DIR}`);
  const problems = agentProblems(await crowdAgents());
  for (const p of problems) console.error(`[crowds3d] ${p}`);
  return problems.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
