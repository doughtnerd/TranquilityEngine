// The kinds' entries against their fixtures: every key a kind waits on or checks is one kindStats reads, and every value
// it expects is what the fixture's own script says the scene holds (the groups' levels, the cells drawn, the crowd).
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURES } from "../fixtures/index.mjs";
import { GROUPS, WANTED as IMPOSTOR_WANTED } from "../fixtures/impostor3d.mjs";
import { WANTED as STATIC_WANTED } from "../fixtures/static3d.mjs";
import { CELLS as FADE_CELLS, GROUPS as FADE_GROUPS } from "../fixtures/lodfade3d.mjs";
import { crowdAgents } from "../fixtures/crowds3d.mjs";
import { fakePage } from "./fakePage.mjs";
import { kindStats } from "./page.mjs";
import { KIND as clusters3d } from "./clusters3d.mjs";
import { KIND as crowds3d } from "./crowds3d.mjs";
import { KIND as impostor3d } from "./impostor3d.mjs";
import { KIND as lodfade3d } from "./lodfade3d.mjs";
import { CORE_COUNTERS } from "./lib.mjs";
import { KIND as manylights3d } from "./manylights3d.mjs";
import { KIND as occluded3d } from "./occluded3d.mjs";
import { KIND as skinmorph3d } from "./skinmorph3d.mjs";
import { KIND as skinned3d } from "./skinned3d.mjs";
import { KIND as static3d } from "./static3d.mjs";
import { KIND as terrain3d } from "./terrain3d.mjs";

const KINDS = { clusters3d, crowds3d, impostor3d, lodfade3d, manylights3d, occluded3d, skinmorph3d, skinned3d, static3d, terrain3d };
const OPS = ["==", "!=", ">", ">=", "<", "<="];

/** Every key kindStats gives on a page holding everything the kinds draw. */
function keysRead() {
  const page = fakePage({
    groups: [...GROUPS, ...FADE_GROUPS].map(([name]) => ({ name, level: 0 })),
    crowds: [{ running: true, count: 1, stats: { agents: 1, target: 1, byTier: new Uint32Array(6) } }],
    partition: { unloaded: 0, loading: 0, loaded: 0, active: 0, cellsPending: 0, hlodLoaded: 0, hlodDrawn: 0, loadFailures: 0 },
    features: { coreFrame: { counters: Object.fromEntries(CORE_COUNTERS.map((name) => [name, 1])) } },
  });
  return new Set(Object.keys(page.evaluate(`(${kindStats})(globalThis.__myco)`).values));
}

test("each kind is its fixture's registry entry, and waits on and checks only keys kindStats reads", () => {
  const read = keysRead();
  for (const [name, kind] of Object.entries(KINDS)) {
    assert.equal(FIXTURES[name].kind, kind, name);
    assert.equal(kind.fixture, name);
    assert.ok(kind.what, name);
    const keys = [...kind.idle.stable, ...kind.idle.require.map((r) => r.key), ...kind.expect.map((e) => e.key)];
    assert.deepEqual(keys.filter((k) => !read.has(k)), [], name);
    for (const r of [...kind.idle.require, ...kind.expect]) assert.ok(OPS.includes(r.op), `${name}: ${r.op}`);
    assert.ok(kind.idle.bound > kind.idle.frames, `${name}: the bound leaves room for the frames`);
  }
  assert.deepEqual(Object.entries(FIXTURES).filter(([, e]) => e.kind).map(([n]) => n).sort(), Object.keys(KINDS).sort());
});

test("a wait on the core's counters is the core's arm's alone: Babylon reports none, and would wait to its bound", () => {
  const waits = Object.entries(KINDS).flatMap(([name, kind]) => kind.idle.require.filter((r) => r.key.startsWith("counters.")).map((r) => ({ name, ...r })));
  assert.deepEqual(waits.map((r) => [r.name, r.key, r.op, r.value]), [
    ["occluded3d", "counters.gpuCulledInstances", ">", 0],
    ["skinmorph3d", "counters.skinnedVertices", ">", 0],
    ["skinned3d", "counters.skinnedVertices", ">", 0],
    ["terrain3d", "counters.terrainPatches", ">", 0],
  ]);
  for (const r of waits) assert.deepEqual(r.arms, ["core"], r.name);
  assert.equal(waits[0].tier, FIXTURES.occluded3d.tier, "culled on the fixture's own tier only");
});

test("impostor3d: the levels expected are the fixture's, the fade is its fade group's, held on the dither's rank", () => {
  const level = { mesh: 0, impostor: 1 };
  for (const [name] of GROUPS) {
    const e = impostor3d.expect.find((x) => x.key === `lod.${name}.level` && x.step === null);
    assert.equal(e.value, level[IMPOSTOR_WANTED[name]], name);
  }
  const f = impostor3d.fade;
  assert.equal(f.authored, GROUPS.find(([n]) => n === f.group)[2], "the group's own duration is put back");
  assert.equal(f.level, 0);
  assert.equal(Math.round(f.steps * f.fraction), f.steps * f.fraction, "the fraction is one of the dither's ranks");
  assert.ok(f.fraction < 0.5, "casters still draw the outgoing level (select.ts: they switch at 0.5)");
  assert.ok(f.early < 0.5, "frozen within the rank");
  assert.ok((f.duration / 60) * f.steps < 0.5 * f.duration, "a frame moves the fade by much less than a rank");
  assert.deepEqual(impostor3d.dither, { period: 64, phase: 0 });
  assert.equal(impostor3d.fade.set, "colour");
});

test("static3d: the cells active and proxies drawn expected are the fixture's draw rule's", () => {
  const values = Object.values(STATIC_WANTED);
  const want = (key) => static3d.expect.find((e) => e.key === key).value;
  assert.equal(want("partition.active"), values.filter((v) => v === "block").length);
  assert.equal(want("partition.hlodDrawn"), values.filter((v) => v === "proxy").length);
  assert.equal(static3d.idle.require.find((r) => r.key === "partition.active").value, want("partition.active"));
});

test("lodfade3d: the levels, cells and proxies expected are the fixture's, captured on the frames its script holds", () => {
  const want = (key) => lodfade3d.expect.find((e) => e.key === key).value;
  for (const [name, , force] of FADE_GROUPS) assert.equal(want(`lod.${name}.level`), force < 0 ? 0 : force, name);
  const cells = (...shows) => FADE_CELLS.filter(([, s]) => shows.includes(s)).length;
  assert.equal(want("partition.active"), cells("whole", "fading"));
  assert.equal(want("partition.hlodDrawn"), cells("fading", "proxy"));
  assert.deepEqual(lodfade3d.dither, { period: 2, phase: 0 });
  assert.equal(lodfade3d.fade, null, "the harness's fade step needs its own tiers; the script holds both fades");
});

test("crowds3d: the agents and tiers expected are the crowd's own simulation's, held at dt 0", async () => {
  const { stats } = await crowdAgents(undefined, 10);
  const want = (key) => crowds3d.expect.find((e) => e.key === key).value;
  assert.equal(want("crowds.agents"), stats.agents);
  assert.equal(want("crowds.tier1"), stats.byTier[1]);
  assert.equal(want("crowds.tier4"), stats.byTier[4]);
  assert.equal(crowds3d.idle.require.find((r) => r.key === "crowds.target").value, stats.target);
});
