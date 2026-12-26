// run.mjs's pure parts: the command line, the load order, the file names, the page calls. The browser part is run by the
// coordinator (the brief: no browser here).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { actSource, call, checkBuildProject, coreFileName, loadOrder, parseArgs, recompare, setTierName, shadowTiersFor, usage } from "./run.mjs";

test("the plain set runs on the plain tier, the shadows set on the shadow tier, the others on the harness tier; the served project holds the tiers the sets need", () => {
  assert.deepEqual(["geometry", "colour", "shadows", "plain"].map(setTierName), ["Harness", "Harness", "HarnessShadows", "HarnessPlain"]);
  assert.deepEqual(shadowTiersFor(["geometry", "colour"]), []);
  assert.deepEqual(shadowTiersFor(["shadows"]).map((t) => t.name), ["HarnessShadows"]);
  assert.deepEqual(shadowTiersFor(["plain", "shadows"]).map((t) => t.name), ["HarnessShadows", "HarnessPlain"]);
  assert.deepEqual(shadowTiersFor(["plain"]).map((t) => t.name), ["HarnessPlain"]);
  assert.deepEqual(parseArgs(["--build", "b", "--sets", "shadows,plain"]).sets, ["shadows", "plain"]);
  assert.match(usage(), /--sets LIST\s+geometry,colour,shadows,plain/);
});

test("the defaults: both arms, two loads each, two captures, two stations, both sets, the harness tier, the paused start", () => {
  const o = parseArgs(["--build", "out/pg"]);
  assert.equal(o.build, "out/pg");
  assert.deepEqual(o.arms, ["babylon", "core"]);
  assert.deepEqual([o.loads, o.captures, o.warm, o.hold, o.between], [2, 2, 30, 120, 30]);
  assert.deepEqual(o.stations.map((s) => s.name), ["scene", "yaw15"]);
  assert.deepEqual(o.sets, ["geometry", "colour"]);
  assert.equal(o.tier, "harness");
  assert.equal(o.pause, true);
  assert.equal(o.browser, "msedge");
  assert.match(o.out.replaceAll("\\", "/"), /test-results\/render-core-frame$/);
});

test("options and the usage errors", () => {
  const o = parseArgs(["--build", "b", "--arms", "core", "--loads", "3", "--captures", "1", "--stations", "scene,pitch-10", "--sets", "colour", "--tier", "Ultra", "--no-pause", "--headless", "--no-pngs", "--size", "640x360"]);
  assert.deepEqual([o.arms, o.loads, o.captures, o.sets, o.tier, o.pause, o.headless, o.pngs, o.size], [["core"], 3, 1, ["colour"], "Ultra", false, true, false, "640x360"]);
  assert.deepEqual(o.stations[1], { name: "pitch-10", yaw: 0, pitch: -10 });
  assert.throws(() => parseArgs([]), /--build DIR is required/);
  assert.throws(() => parseArgs(["--build", "b", "--arms", "three"]), /--arms wants some of babylon, core/);
  assert.throws(() => parseArgs(["--build", "b", "--sets", "post"]), /--sets wants some of geometry, colour/);
  assert.throws(() => parseArgs(["--build", "b", "--loads", "1", "--captures", "1"]), /two captures of an arm/);
  assert.throws(() => parseArgs(["--build", "b", "--size", "big"]), /WxH/);
  assert.throws(() => parseArgs(["--build", "b", "--frobnicate"]), /unknown option/);
  assert.match(usage(), /--stations LIST/);
});

test("--compare: no build, an output folder of its own, never the run it reads", () => {
  const o = parseArgs(["--compare", "test-results/render-core-frame"]);
  assert.equal(o.compare, "test-results/render-core-frame");
  assert.equal(o.build, null);
  assert.match(o.out.replaceAll("\\", "/"), /test-results\/render-core-frame-recompared$/);
  assert.equal(parseArgs(["--compare", "a", "--out", "b"]).out, "b");
  assert.throws(() => parseArgs(["--compare", "a", "--out", "a"]), /--out must not be the run --compare reads/);
  assert.throws(() => parseArgs(["--compare", "a", "--build", "b"]), /leave --build out/);
  assert.match(usage(), /--compare RUN_DIR/);
});

test("--compare over a folder with no report says so and exits 2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "f6-recompare-"));
  try {
    const errors = [], was = console.error;
    console.error = (m) => errors.push(String(m));
    try {
      assert.equal(await recompare(parseArgs(["--compare", dir, "--out", join(dir, "out")])), 2);
    } finally {
      console.error = was;
    }
    assert.match(errors.join("\n"), /has no readable report\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the arms' loads alternate, Babylon first", () => {
  assert.deepEqual(loadOrder(["babylon", "core"], 2), [{ arm: "babylon", load: 0 }, { arm: "core", load: 0 }, { arm: "babylon", load: 1 }, { arm: "core", load: 1 }]);
  assert.deepEqual(loadOrder(["core"], 2), [{ arm: "core", load: 0 }, { arm: "core", load: 1 }]);
});

test("a core target's file is the surface's, or its own set's; a name outside the harness's alphabet is refused", () => {
  assert.equal(coreFileName("gbuffer.normal"), "surface.gbuffer.normal.mtgt");
  assert.equal(coreFileName("gbuffer.normal", 0), "surface.gbuffer.normal.mtgt");
  assert.equal(coreFileName("finish", 2), "own2.finish.mtgt");
  assert.throws(() => coreFileName("../x"), /not a target name/);
  assert.throws(() => coreFileName("finish", -1), /not a target set/);
});

test("a page call is the function's source applied to expressions of the page", () => {
  const f = (a, b) => a + b;
  assert.equal(new Function(`return ${call(f, "1", "2")};`)(), 3);
  assert.equal(call(f, "globalThis", '"x"'), `(${f.toString()})(globalThis, "x")`);
});

test("--project: the report is named after the folder unless --sample says otherwise; not with --compare", () => {
  assert.equal(parseArgs(["--build", "b"]).sample, "playground3d");
  const o = parseArgs(["--build", "b", "--project", "tools/render-core-frame/fixtures/basic3d"]);
  assert.match(o.project.replaceAll("\\", "/"), /tools\/render-core-frame\/fixtures\/basic3d$/, "a registered fixture's folder, resolved");
  assert.equal(o.sample, "basic3d");
  assert.equal(parseArgs(["--build", "b", "--project", "p/basic3d", "--sample", "mine"]).sample, "mine");
  assert.throws(() => parseArgs(["--compare", "a", "--project", "p"]), /leave --project out/);
  assert.match(usage(), /--project DIR/);
});

test("a build of another project is refused; a stale one is noted; a scene the build lacks is not checked", () => {
  const dir = mkdtempSync(join(tmpdir(), "f6-project-"));
  const write = (path, value) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), typeof value === "string" ? value : JSON.stringify(value));
  };
  try {
    write("proj/project.json", { name: "Fixture", display: { width: 1280 } });
    write("proj/scenes/main.scene.json", { format: "myco.scene@5", nodes: [{ id: "a" }] });
    write("proj/scenes/other.scene.json", { format: "myco.scene@5", nodes: [] });
    const proj = join(dir, "proj"), build = join(dir, "build");
    assert.match(checkBuildProject(build, proj).refused, /no readable project\/project\.json/);
    assert.match(checkBuildProject(build, join(dir, "nowhere")).refused, /no readable project\.json/);
    write("build/project/project.json", { name: "Other" });
    assert.match(checkBuildProject(build, proj).refused, /an export of "Other"/);
    write("build/project/project.json", { display: { width: 1280 }, name: "Fixture" }); // keys in another order
    write("build/project/scenes/main.scene.json", "{\n  \"nodes\": [{ \"id\": \"a\" }],\n  \"format\": \"myco.scene@5\"\n}\n");
    assert.deepEqual(checkBuildProject(build, proj), { refused: null, notes: [] });
    write("build/project/project.json", { name: "Fixture", display: { width: 640 } });
    write("build/project/scenes/main.scene.json", { format: "myco.scene@5", nodes: [] });
    const { refused, notes } = checkBuildProject(build, proj);
    assert.equal(refused, null);
    assert.equal(notes.length, 2);
    assert.match(notes[0], /project\.json differs/);
    assert.match(notes[1], /scenes\/main\.scene\.json differs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--sets shadows and --sequence: the cache sequence's steps by default, none, or some in order", () => {
  const o = parseArgs(["--build", "b", "--sets", "shadows"]);
  assert.deepEqual(o.sets, ["shadows"]);
  assert.deepEqual(o.sequence, ["drawn", "enter", "restore", "settled"]);
  assert.deepEqual(parseArgs(["--build", "b", "--sets", "shadows", "--sequence", "none"]).sequence, []);
  assert.deepEqual(parseArgs(["--build", "b", "--sequence", "enter,restore"]).sequence, ["enter", "restore"]);
  assert.throws(() => parseArgs(["--build", "b", "--sequence", "wobble"]), /--sequence wants none or some of/);
  assert.match(usage(), /--sequence LIST/);
  assert.match(usage(), /shadows \(task H1\)/);
});

test("a sequence step's action runs in the page as one function: the step, then the station held again where the step says", () => {
  assert.equal(actSource(null, { name: "scene" }), "null");
  assert.equal(actSource({ name: "settled", act: null }, { name: "scene" }), "null");
  const drawn = actSource({ name: "drawn", act: { away: false }, hold: true }, { name: "scene", yaw: 0, pitch: 0 });
  assert.match(drawn, /^\(\) => \{ const moved = \(function applyStep\(engine, a\)/);
  assert.match(drawn, /\(function holdStation\(engine, s\)[\s\S]*\(globalThis\.__myco, \{"name":"scene","yaw":0,"pitch":0\}\);/);
  assert.match(drawn, /"away":false/);
  assert.equal(typeof new Function(`return ${drawn}`)(), "function", "it parses as a function");
  assert.doesNotMatch(actSource({ name: "enter", act: { move: 1 } }, { name: "scene" }), /holdStation/);
  // A step that advances puts the movers at its planned step count (shadows/lib.mjs sequencePlan).
  assert.match(actSource({ name: "restore", act: { advance: true }, move: 3 }, { name: "scene" }), /"move":3/);
});

test("--project <fixture>: the registry's entry fills every option not given; a flag given wins", () => {
  const o = parseArgs(["--project", "clusters3d"]);
  assert.equal(o.fixture, "clusters3d");
  assert.equal(o.sample, "clusters3d");
  assert.match(o.project.replaceAll("\\", "/"), /tools\/render-core-frame\/fixtures\/clusters3d$/);
  assert.match(o.build.replaceAll("\\", "/"), /test-results\/clusters3d-export$/);
  assert.match(o.out.replaceAll("\\", "/"), /test-results\/render-core-frame-clusters3d$/);
  assert.deepEqual(o.sets, ["shadows", "colour"]);
  assert.deepEqual(o.sequence, []);
  assert.deepEqual(o.stations.map((s) => s.name), ["scene", "yaw15"]);
  assert.equal(o.kind?.fixture, "clusters3d");
  const shadows = parseArgs(["--project", "tools/render-core-frame/fixtures/shadows3d"]);
  assert.deepEqual(shadows.sequence, ["drawn", "enter", "restore", "restore", "restore", "next", "still", "settled"]);
  assert.equal(shadows.kind, null);
  // the scene reference's scene file (H6) comes with the fixture; a station no kind owns is still refused
  assert.deepEqual([shadows.reference?.scene, shadows.reference?.project === shadows.project], ["scenes/main.scene.json", true]);
  assert.equal(parseArgs(["--project", "clusters3d"]).reference, null);
  assert.throws(() => parseArgs(["--project", "shadows3d", "--stations", "near"]), /"near" is not a station/);
  const mine = parseArgs(["--project", "impostor3d", "--sets", "colour", "--build", "b", "--out", "o", "--sequence", "drawn", "--stations", "scene", "--tier", "Ultra"]);
  assert.deepEqual([mine.sets, mine.build, mine.out, mine.sequence, mine.stations.map((s) => s.name), mine.tier], [["colour"], "b", "o", ["drawn"], ["scene"], "Ultra"]);
  // A project that is not a fixture keeps the old rules: --build is needed.
  assert.throws(() => parseArgs(["--project", "samples/playground3d"]), /--build DIR is required/);
  assert.match(usage(), /--project FIXTURE/);
});

test("--sequence takes a step more than once, and the steps that show whether a restore holds", () => {
  assert.deepEqual(parseArgs(["--build", "b", "--sets", "shadows", "--sequence", "drawn,enter,restore,restore,restore,settled"]).sequence, ["drawn", "enter", "restore", "restore", "restore", "settled"]);
  assert.deepEqual(parseArgs(["--build", "b", "--sequence", "drawn,enter,restore,next,next,still,settled"]).sequence, ["drawn", "enter", "restore", "next", "next", "still", "settled"]);
  assert.match(usage(), /a step as often as wanted/);
});

test("a frame that threw, or an uncaught error, is a problem of the run; Babylon's own console errors stay notes", async () => {
  const { thrownFrames } = await import("./run.mjs");
  const notes = [
    'babylon shadows: babylon load 0: console: BJS - [11:58:59]: Texture "reflectionSampler" not found in the material context.',
    "babylon shadows: babylon load 0: console: [myco] A frame threw (logged once per message; the loop goes on): TypeError: Required member is undefined.",
    "core colour: core load 1: uncaught: x is not a function",
    "babylon colour: a target named by its place",
  ];
  assert.deepEqual(thrownFrames(notes), [notes[1], notes[2]]);
  assert.deepEqual(thrownFrames([notes[0], notes[3]]), []);
});
