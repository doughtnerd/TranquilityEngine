// The fixture registry: every fixture folder has an entry and every entry a folder; each entry's sets, sequence and
// stations parse; `--project <fixture>` finds it by its bare name or its folder (and not a sample of the same name);
// each README gives the short command and the export it reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SETS } from "../compare.mjs";
import { parseSequence } from "../shadows/lib.mjs";
import { parseStations } from "../stations.mjs";
import { FIXTURES, FIXTURES_DIR, defaultBuild, defaultOut, fixtureOf, shortCommand } from "./index.mjs";

const folders = () => readdirSync(FIXTURES_DIR, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(FIXTURES_DIR, e.name, "project.json"))).map((e) => e.name).sort();

test("every fixture folder is registered, and every entry is a folder", () => {
  assert.deepEqual(Object.keys(FIXTURES).sort(), folders());
  assert.equal(Object.keys(FIXTURES).length, 10);
});

test("each entry's sets, sequence and stations are the harness's", () => {
  for (const [name, e] of Object.entries(FIXTURES)) {
    assert.ok(e.sets.length && e.sets.every((s) => Object.hasOwn(SETS, s)), `${name}: sets ${e.sets}`);
    if (e.sequence) assert.deepEqual(parseSequence(e.sequence.length ? e.sequence.join(",") : "none"), [...e.sequence], name);
    if (e.stations) assert.ok(parseStations(e.stations.join(",")).length, name);
    if (e.tier) assert.equal(typeof e.tier, "string", name);
    assert.ok(e.kind === null || typeof e.kind === "object", name);
    if (e.kind) assert.equal(e.kind.fixture, name, `${name}'s kind file names its fixture`);
  }
});

test("a fixture is found by its bare name or its folder; another folder of the same name is not it", () => {
  const f = fixtureOf("clusters3d");
  assert.equal(f.name, "clusters3d");
  assert.equal(f.dir, join(FIXTURES_DIR, "clusters3d"));
  assert.equal(fixtureOf(join(FIXTURES_DIR, "static3d")).name, "static3d");
  assert.equal(fixtureOf("tools/render-core-frame/fixtures/impostor3d")?.name, "impostor3d", "the folder relative to the repository (the tests run from its root)");
  assert.equal(fixtureOf("samples/clusters3d"), null);
  assert.equal(fixtureOf("nothing3d"), null);
  assert.equal(fixtureOf(null), null);
  assert.match(defaultBuild("crowds3d").replaceAll("\\", "/"), /test-results\/crowds3d-export$/);
  assert.match(defaultOut("crowds3d").replaceAll("\\", "/"), /test-results\/render-core-frame-crowds3d$/);
});

test("each README gives the short command and the export it reads", () => {
  for (const name of Object.keys(FIXTURES)) {
    const readme = readFileSync(join(FIXTURES_DIR, name, "README.md"), "utf8");
    assert.ok(readme.includes(shortCommand(name)), `${name}: ${shortCommand(name)}`);
    assert.ok(readme.includes(`npm run export -- tools/render-core-frame/fixtures/${name} --out test-results/${name}-export`), `${name}: the export into the default build`);
    assert.doesNotMatch(readme, /run\.mjs --build/, `${name}: the long form is gone`);
  }
});
