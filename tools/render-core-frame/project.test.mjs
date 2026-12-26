import { test } from "node:test";
import assert from "node:assert/strict";
import { HARNESS_FADE_TIER, HARNESS_FADE_TIER_VALUES, HARNESS_PLAIN_TIER, HARNESS_PLAIN_TIER_VALUES, HARNESS_SHADOW_TIER, HARNESS_SHADOW_TIER_VALUES, HARNESS_TIER, HARNESS_TIER_VALUES, harnessProject } from "./project.mjs";

// The playground's project.json as exported (samples/playground3d/project.json): no bootstrap, no graphics section.
const playground = { name: "3D Playground", display: { width: 1280, height: 720 }, time: { fixedDeltaTime: 1 / 60 }, autoload: [] };

test("a project with the default bootstrap and tiers: its World starts paused and the harness tier is its only and default tier", () => {
  const { project, held, notes } = harnessProject(playground);
  assert.equal(held, true);
  assert.deepEqual(project.bootstrap, { worlds: [{ name: "Default", timeScale: 0 }] });
  assert.deepEqual(project.graphics, { tiers: [HARNESS_TIER_VALUES], defaultTier: HARNESS_TIER, autoDetect: false });
  assert.equal(project.name, "3D Playground");
  assert.equal(notes.length, 2);
  assert.equal(playground.bootstrap, undefined, "the value given is not changed");
});

test("the harness tier turns off everything the core frame does not draw at CM1 and everything that moves between frames", () => {
  const t = HARNESS_TIER_VALUES;
  assert.equal(t.antialias, "off", "TAA's and the upscaler's jitter");
  assert.equal(t.shadows, "off");
  assert.equal(t.globalIllumination, "off");
  assert.equal(t.dynamicResolution, false);
  assert.equal(t.renderScale, 1);
  assert.equal(t.lodCrossfade, false);
  assert.equal(t.occlusionBuffer, "off");
  assert.deepEqual([t.volumetricFog, t.volumetricClouds], ["off", "off"]);
  assert.equal(t.postProcessing, true, "a camera can still ask for AO, SSR and SSGI: what makes Babylon write every geometry target");
  assert.deepEqual([t.bloom, t.depthOfField, t.motionBlur], [false, false, false]);
});

test("a project's own tiers are kept, the harness tier added (replacing one of its name) and made the default; a platform default goes", () => {
  const own = { graphics: { tiers: [{ name: "Low" }, { name: HARNESS_TIER, antialias: "taa" }, { name: "High" }], defaultTier: "High", autoDetect: true, platformDefaults: { web: "Low" }, textureMipBias: 0.5 } };
  const { project } = harnessProject(own);
  assert.deepEqual(project.graphics.tiers.map((t) => t.name), ["Low", "High", HARNESS_TIER]);
  assert.equal(project.graphics.tiers[2].antialias, "off");
  assert.equal(project.graphics.defaultTier, HARNESS_TIER);
  assert.equal(project.graphics.autoDetect, false);
  assert.equal("platformDefaults" in project.graphics, false);
  assert.equal(project.graphics.textureMipBias, 0.5);
});

test("a declarative bootstrap's every start-up World starts paused; a code bootstrap can't be, and says so", () => {
  const two = { bootstrap: { worlds: [{ name: "Game", scenes: ["main.scene.json"] }, { name: "UI", timeScale: 1 }], links: [] } };
  const a = harnessProject(two);
  assert.equal(a.held, true);
  assert.deepEqual(a.project.bootstrap.worlds.map((w) => w.timeScale), [0, 0]);
  assert.deepEqual(a.project.bootstrap.worlds[0].scenes, ["main.scene.json"]);
  const code = harnessProject({ bootstrap: "scripts/Bootstrap.ts" });
  assert.equal(code.held, false);
  assert.equal(code.project.bootstrap, "scripts/Bootstrap.ts");
  assert.match(code.notes[0], /a script \(scripts\/Bootstrap\.ts\).*stopped after the warm frames/);
});

test("without a tier the graphics section is left alone; without the pause the bootstrap is", () => {
  const { project, held } = harnessProject(playground, { tier: null, pause: false });
  assert.equal(held, false);
  assert.equal(project.graphics, undefined);
  assert.equal(project.bootstrap, undefined);
  assert.deepEqual(harnessProject(null, { tier: null }).project, { bootstrap: { worlds: [{ name: "Default", timeScale: 0 }] } });
});

test("the shadow tier is added beside the harness tier when the shadows set asks for it, the harness tier still the default", () => {
  const { project, notes } = harnessProject(playground, { shadowTier: HARNESS_SHADOW_TIER_VALUES });
  assert.deepEqual(project.graphics.tiers.map((t) => t.name), [HARNESS_TIER, HARNESS_SHADOW_TIER]);
  assert.equal(project.graphics.defaultTier, HARNESS_TIER);
  assert.match(notes.at(-1), /HarnessShadows" is added for the shadows set/);
  const t = HARNESS_SHADOW_TIER_VALUES;
  assert.deepEqual([t.shadows, t.shadowCascades, t.cascadedLights, t.softShadows, t.virtualShadows, t.contactShadows, t.manyLights], ["medium", 4, 4, false, false, false, "off"]);
  assert.deepEqual([t.antialias, t.dynamicResolution, t.globalIllumination], ["off", false, "off"], "the rest is the harness tier's");
  const own = harnessProject({ graphics: { tiers: [{ name: HARNESS_SHADOW_TIER, shadows: "ultra" }, { name: "Low" }] } }, { shadowTier: t }).project;
  assert.deepEqual(own.graphics.tiers.map((x) => [x.name, x.shadows]), [["Low", undefined], [HARNESS_TIER, "off"], [HARNESS_SHADOW_TIER, "medium"]]);
});

test("a kind's fade tier is the harness tier with LOD crossfade on, added beside it and never the default", () => {
  const { project, notes } = harnessProject(playground, { shadowTier: HARNESS_SHADOW_TIER_VALUES, extraTiers: [HARNESS_FADE_TIER_VALUES] });
  assert.deepEqual(project.graphics.tiers.map((t) => t.name), [HARNESS_TIER, HARNESS_SHADOW_TIER, HARNESS_FADE_TIER]);
  assert.equal(project.graphics.defaultTier, HARNESS_TIER);
  assert.match(notes.at(-1), /HarnessFade" is added for a step of the fixture's kind \(the harness tier with LOD crossfade on\)/);
  const { name, lodCrossfade, ...rest } = HARNESS_FADE_TIER_VALUES;
  const { name: _n, lodCrossfade: off, ...harness } = HARNESS_TIER_VALUES;
  assert.deepEqual([name, lodCrossfade, off], [HARNESS_FADE_TIER, true, false]);
  assert.deepEqual(rest, harness, "nothing else changes");
});

test("the plain tier is the shadow tier with one cascade, its maps the same size: a casting sun is not cascaded and has a plain map", () => {
  assert.equal(HARNESS_PLAIN_TIER_VALUES.name, HARNESS_PLAIN_TIER);
  assert.equal(HARNESS_PLAIN_TIER_VALUES.shadowCascades, 1);
  const { name: a, shadowCascades: b, ...restPlain } = HARNESS_PLAIN_TIER_VALUES;
  const { name: c, shadowCascades: d, ...restShadow } = HARNESS_SHADOW_TIER_VALUES;
  assert.deepEqual(restPlain, restShadow, "everything else, the map size (shadows: medium) included, is the shadow tier's");
  const { project, notes } = harnessProject(playground, { shadowTier: [HARNESS_SHADOW_TIER_VALUES, HARNESS_PLAIN_TIER_VALUES] });
  assert.deepEqual(project.graphics.tiers.map((t) => t.name), [HARNESS_TIER, HARNESS_SHADOW_TIER, HARNESS_PLAIN_TIER]);
  assert.equal(project.graphics.defaultTier, HARNESS_TIER, "the harness tier stays the default: each set switches at run time");
  assert.equal(notes.filter((n) => /is added for the/.test(n)).length, 2);
});
