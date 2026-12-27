// The crowds3d fixture: its committed files are what fixtures/crowds3d.mjs makes (the bakes by the engine's crowd bake);
// the project loads as the export reads it, with the crowd plugin's component and nothing the core frame cannot draw;
// the bakes decode and match the walker; the crowd's own simulation, started as the crowd service starts it, puts 42
// agents in the frame at both stations, a lane a drawn tier (1 skinned and casting, 2 skinned far, 3 vertex-animated,
// 4 impostors), and further steps of a paused World change nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { BAKES, CROWD, FIXTURE_DIR, IMPOSTOR_BAKE, WALKER, agentProblems, crowdAgents, crowdSet, differences } from "./crowds3d.mjs";
import { engine, loadFixture } from "./clusters3d.mjs";

const bytes = (path) => new Uint8Array(readFileSync(join(FIXTURE_DIR, path)));

function size(dir) {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) total += e.isDirectory() ? size(join(dir, e.name)) : statSync(join(dir, e.name)).size;
  return total;
}

// The bake in Node logs once that the Animation plugin isn't active to guess bone roles (seven bones: all are kept).
const warn = console.warn;
console.warn = (...m) => (/bone map wasn't guessed/.test(String(m[0])) ? undefined : warn(...m));

test("crowds3d: the committed files are the script's, the bakes the engine's crowd bake's (node tools/render-core-frame/fixtures/crowds3d.mjs writes them)", async () => {
  assert.deepEqual(await differences(), []);
  assert.ok(size(FIXTURE_DIR) < 1024 * 1024, `${size(FIXTURE_DIR)} bytes`);
}, 120_000);

test("crowds3d: the project loads as the export reads it; one Crowd, the sun and the ambient light, a floor; nothing else", async () => {
  const { scene, project } = await loadFixture(FIXTURE_DIR);
  const components = scene.nodes.flatMap((n) => n.components.map((c) => ({ node: n.name, ...c })));
  const allowed = ["engine.Transform", "engine.Camera", "engine.PostProcessing", "engine.Light", "engine.Environment", "engine.MeshRenderer", "engine.Crowd"];
  assert.deepEqual(components.filter((c) => !allowed.includes(c.type)).map((c) => `${c.node}: ${c.type}`), []);
  assert.deepEqual(components.filter((c) => c.type === "engine.Light").map((c) => [c.data.type, !!c.data.castShadows]), [["directional", true], ["ambient", false]]);
  assert.deepEqual(components.filter((c) => c.type === "engine.MeshRenderer").map((c) => c.node), ["floor"]);
  const crowd = components.filter((c) => c.type === "engine.Crowd");
  assert.equal(crowd.length, 1);
  assert.deepEqual(crowd[0].data, { ...CROWD, heroPrefab: "" });
  assert.equal(project.settings.plugins, undefined, "first-party plugins (crowds, animation) are on by default");
});

test("crowds3d: the bakes decode, are of the walker's walk, and the set's clip is as the bake measured it", async () => {
  const src = await engine();
  const { decodeCrowdClips } = await src("engine/models/crowd/clipsFile.ts");
  const { decodeVat } = await src("engine/models/crowd/vat.ts");
  const { decodeImpostor } = await src("engine/models/crowd/impostor.ts");
  const { withBakedClips } = await src("plugins/crowds/editor/crowdSetEdits.ts");
  const { parseCrowdSet } = await src("plugins/crowds/runtime/format.ts");
  const clips = decodeCrowdClips(bytes(BAKES.palettes));
  assert.deepEqual(clips.palettes.clips.map((c) => c.name), [WALKER.clip]);
  const vat = decodeVat(bytes(BAKES.vat));
  assert.equal(vat.vertices, 6 * 24, "every vertex of the six boxes");
  const imp = decodeImpostor(bytes(BAKES.impostor));
  assert.deepEqual([imp.directions, imp.frames, imp.tileWidth, imp.tileHeight], [IMPOSTOR_BAKE.directions, IMPOSTOR_BAKE.frames, IMPOSTOR_BAKE.tileWidth, IMPOSTOR_BAKE.tileHeight]);
  assert.ok(imp.columns * imp.rows >= imp.directions * imp.frames);
  assert.ok(Math.abs(imp.top - 1.68) < 1e-3 && Math.abs(imp.bottom) < 1e-3, `card ${imp.bottom} to ${imp.top}`);
  let covered = 0;
  for (let i = 3; i < imp.color.length; i += 4) if (imp.color[i] === 255) covered++;
  assert.ok(covered > imp.width * imp.height * 0.15, `${covered} covered texels`);
  // Bake crowd writes the measured clip back (crowdSetEdits.ts `withBakedClips`): the set already holds it.
  const set = parseCrowdSet(crowdSet()).value;
  const baked = new Map(clips.palettes.clips.map((c) => [c.name, { duration: c.duration, speed: c.speed }]));
  assert.deepEqual(withBakedClips(set, 0, baked), set);
});

test("crowds3d: 42 agents in the frame at scene and yaw15, each on its lane's tier, 1 to 4 (sim.ts tierFor)", async () => {
  const r = await crowdAgents();
  assert.deepEqual(agentProblems(r), []);
  assert.deepEqual(r.stats.byTier, [0, 8, 8, 10, 16, 0]);
  // Still animation times: every agent has its own phase, and a paused World's steps move nothing.
  assert.equal(new Set(r.agents.map((g) => g.phase)).size, r.agents.length);
  assert.deepEqual((await crowdAgents(FIXTURE_DIR, 10)).agents, r.agents);
});

test("crowds3d: the layout check refuses an agent out of the frame and a lane on another tier", async () => {
  const r = await crowdAgents();
  const moved = { ...r, agents: r.agents.map((g, i) => (i === 0 ? { ...g, x: 30 } : i === 1 ? { ...g, tier: 0 } : g)) };
  const problems = agentProblems(moved);
  assert.ok(problems.some((p) => /scene: agent 0 .* leaves the frame/.test(p)));
  assert.ok(problems.some((p) => /is on tier 0/.test(p)));
  const without = { ...r, agents: r.agents.filter((g) => g.tier !== 3) };
  assert.deepEqual(agentProblems(without), ["tier 3's lane has 0 agents"]);
});

test("crowds3d: the README gives the harness's commands and says the impostor's layout", () => {
  const readme = readFileSync(join(FIXTURE_DIR, "README.md"), "utf8");
  assert.match(readme, /npm run export -- tools\/render-core-frame\/fixtures\/crowds3d/);
  assert.match(readme, /4 frames a clip, 32 × 64/);
});
