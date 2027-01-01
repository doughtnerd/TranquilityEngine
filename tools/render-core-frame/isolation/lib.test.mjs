// Tests for lib.mjs: which files are the core's, the size sums, the command line, the verdicts and the report's text.
// Run: node --test tools/render-core-frame/isolation/lib.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { bytesText, findCoreFiles, isCoreFile, judge, pageProblems, parseArgs, reportText, runOk, sizes, totalSize } from "./lib.mjs";

const file = (path, size = 10) => ({ path, size });

test("the core's modules, glue and declarations are found by name, hashed or not, in any folder", () => {
  for (const p of ["myco_render.wasm", "assets/myco_render_null.wasm", "assets/myco_render_page.wasm", "assets/myco_render-3fa9c1.wasm", "assets/myco_render.3fa9c1.js", "myco_render.d.ts", "myco_render.wasm.d.ts", "assets\\myco_render_null.js", "x/myco_render.js.map", "assets/myco_render.gi-3fa9c1.wgsl"]) {
    assert.equal(isCoreFile(p), true, p);
  }
});

test("a file in the core's own folder is the core's whatever it is called", () => {
  assert.equal(isCoreFile("src/engine/render/core/wasm/hash.json"), true);
  assert.equal(isCoreFile("src/engine/render/core/wasm/other.bin"), true);
});

test("other files are not, even with a similar name", () => {
  for (const p of ["index.html", "assets/index-1234.js", "myco_audio.wasm", "assets/myco_renderer.js", "assets/myco_render_extra_thing.wasm", "render/core/CoreHost.js", "samples/flappy/scripts/Render.ts", "assets/nav.wasm"]) {
    assert.equal(isCoreFile(p), false, p);
  }
});

test("an extra pattern from the command line adds files", () => {
  assert.equal(isCoreFile("assets/renderer-glue-ab12.js"), false);
  assert.equal(isCoreFile("assets/renderer-glue-ab12.js", [/renderer-glue/]), true);
});

test("findCoreFiles returns only the core's files, sorted", () => {
  const files = [file("b/myco_render.wasm"), file("index.html"), file("a/myco_render_null.wasm")];
  assert.deepEqual(findCoreFiles(files).map((f) => f.path), ["a/myco_render_null.wasm", "b/myco_render.wasm"]);
});

test("sizes sums the whole build, the core's part and the rest", () => {
  const files = [file("index.html", 100), file("assets/app.js", 900), file("assets/myco_render.wasm", 4000), file("assets/myco_render.js", 250)];
  assert.equal(totalSize(files), 5250);
  assert.deepEqual(sizes(files), { files: 4, coreFiles: 2, withCore: 5250, core: 4250, withoutCore: 1000 });
  assert.deepEqual(sizes([file("index.html", 7)]), { files: 1, coreFiles: 0, withCore: 7, core: 0, withoutCore: 7 });
});

test("bytesText picks a unit", () => {
  assert.equal(bytesText(37), "37 B");
  assert.equal(bytesText(2048), "2.0 KB");
  assert.equal(bytesText(3 * 1024 * 1024), "3.00 MB");
});

test("the command line: the build is required, the defaults and the options", () => {
  assert.throws(() => parseArgs([], "/r"), /--build DIR is required/);
  const o = parseArgs(["--build", "out/flappy"], "/r");
  assert.equal(o.editor, "/r/dist/editor");
  assert.equal(o.sample, "flappy");
  assert.equal(o.frames, 30);
  assert.equal(o.isolated, false);
  const p = parseArgs(["--build", "b", "--editor", "e", "--sample", "arena", "--frames", "5", "--isolated", "--headless", "--core-file", "glue-\\d+"], "/r");
  assert.deepEqual({ editor: p.editor, sample: p.sample, frames: p.frames, isolated: p.isolated, headless: p.headless }, { editor: "e", sample: "arena", frames: 5, isolated: true, headless: true });
  assert.equal(p.extra[0].test("glue-12"), true);
});

test("the command line refuses an unknown option, a missing value and a bad number", () => {
  assert.throws(() => parseArgs(["--build", "b", "--nope"], "/r"), /unknown option --nope/);
  assert.throws(() => parseArgs(["--build"], "/r"), /--build wants a value/);
  assert.throws(() => parseArgs(["--build", "b", "--frames", "many"], "/r"), /--frames wants a number/);
});

const goodPage = () => ({ url: "http://x/", framesWanted: 30, frames: 61, switches: { extraction: false, casterFeed: false, cascades: false }, crossOriginIsolated: false, consoleErrors: [], pageErrors: [], failedRequests: [], loadError: null });

test("a page that stepped its frames with switches off and nothing failed has no problems", () => {
  assert.deepEqual(pageProblems(goodPage()), []);
  assert.equal(judge(goodPage()).ok, true);
});

test("each way a page can fail is a problem: too few frames, a switch on, console and uncaught errors, a failed request, no load", () => {
  assert.match(pageProblems({ ...goodPage(), frames: 3 }).join(), /stepped 3 frames, wanted 30/);
  assert.match(pageProblems({ ...goodPage(), frames: null }).join(), /stepped 0 frames/);
  assert.match(pageProblems({ ...goodPage(), switches: { cascades: true } }).join(), /renderCore\.cascades is on/);
  assert.match(pageProblems({ ...goodPage(), consoleErrors: ["boom"] }).join(), /console error: boom/);
  assert.match(pageProblems({ ...goodPage(), pageErrors: ["TypeError"] }).join(), /uncaught error: TypeError/);
  assert.match(pageProblems({ ...goodPage(), failedRequests: ["http://x/a.wasm (HTTP 404)"] }).join(), /failed request: http:\/\/x\/a\.wasm/);
  const dead = pageProblems({ ...goodPage(), frames: null, loadError: "Timeout 60000ms exceeded." });
  assert.deepEqual(dead, ["did not load: Timeout 60000ms exceeded."]); // not also "0 frames"
  assert.equal(judge({ ...goodPage(), consoleErrors: ["x"] }).ok, false);
});

test("switches that cannot be read are not a failure by themselves", () => {
  assert.deepEqual(pageProblems({ ...goodPage(), switches: null }), []);
});

const copy = (name, over = {}) => ({ name, source: `/b/${name}`, sizes: sizes([file("index.html", 1000), file("myco_render.wasm", 2 * 1024 * 1024)]), deleted: ["myco_render.wasm"], page: goodPage(), problems: [], ok: true, ...over });
const run = (copies) => ({ when: "2026-12-25T00:00:00Z", browser: "msedge", isolated: false, copies });

test("the report names each copy's sizes, deleted files, frames, isolation and the verdict", () => {
  const text = reportText(run([copy("player"), copy("editor")]));
  assert.match(text, /player \(\/b\/player\)/);
  assert.match(text, /size: 2\.00 MB with the core, 1000 B without|size: 2\.00 MB with the core, 1000\.0 B without|with the core, 1000 B without/);
  assert.match(text, /deleted: myco_render\.wasm/);
  assert.match(text, /frames stepped: 61 \(wanted 30\); crossOriginIsolated: false/);
  assert.match(text, /Graphics\.renderCore: extraction=false casterFeed=false cascades=false/);
  assert.match(text, /served without COOP\/COEP headers/);
  assert.match(text, /PASS: both run with the core's files deleted/);
});

test("the report lists the problems and fails the run; a copy with nothing deleted proves nothing and fails", () => {
  const bad = copy("editor", { ok: false, problems: ["console error: boom"] });
  const text = reportText(run([copy("player"), bad]));
  assert.match(text, /PROBLEM: console error: boom/);
  assert.match(text, /FAIL: editor/);
  assert.equal(runOk(run([copy("player"), bad])), false);
  const none = copy("player", { deleted: [] });
  assert.match(reportText(run([none])), /no core file was found, so this proves nothing/);
  assert.equal(runOk(run([none])), false);
  assert.equal(runOk(run([copy("player"), copy("editor")])), true);
});
