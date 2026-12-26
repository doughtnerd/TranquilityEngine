// The worker build check's pure parts on small made-up builds. The check on a real export is exportCheck.test.mjs.
// node --test tools/render-core-frame/worker-build/buildCheck.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkBuild, chunkReferences, htmlEntries, resolveFrom, servedAddress, staticClosure, typeProblems } from "./buildCheck.mjs";

const HTML = `<!doctype html><script>var x=1</script><script type="module" crossorigin src="./assets/player-A.js"></script>
<link rel="modulepreload" crossorigin href="./assets/shared-B.js"><link rel="icon" href="./assets/icon.png">`;

/** A build as Vite emits it with the worker settings: the worker's chunk imports its glue on demand and finds its module by URL. */
function goodBuild() {
  return {
    "index.html": HTML,
    "myco.js": `import{t as e}from"./assets/engine-C.js";export{e as World};`,
    "assets/player-A.js": `import{a}from"./shared-B.js";import"./engine-C.js";a();`,
    "assets/shared-B.js": `export const a=()=>import("./lazy-D.js");`,
    "assets/engine-C.js": `function w(){return new Worker(new URL(new URL(\`coreWorker-W1.js\`,import.meta.url).href,\`\`+import.meta.url),{type:\`module\`})}export{w as t};`,
    "assets/lazy-D.js": `export const x=1;`,
    "assets/coreWorker-W1.js": `async function l(n){if(n)return{glue:await import(\`./myco_render_null-N1.js\`),source:new URL(new URL(\`myco_render_null-N2.wasm\`,import.meta.url).href,\`\`+import.meta.url)};let g=await import(\`./myco_render-G1.js\`),s=new URL(new URL(\`myco_render-G2.wasm\`,import.meta.url).href,\`\`+import.meta.url);return g.default({module_or_path:s})}`,
    "assets/myco_render-G1.js": `export default async function(){}`,
    "assets/myco_render-G2.wasm": "\0asm",
    "assets/myco_render_null-N1.js": `export default async function(){}`,
    "assets/myco_render_null-N2.wasm": "\0asm",
    "assets/icon.png": "",
  };
}

const run = (build) => checkBuild(Object.keys(build), (p) => build[p]);

test("paths resolve against the referring file's folder", () => {
  assert.equal(resolveFrom("assets/a.js", "./b.js"), "assets/b.js");
  assert.equal(resolveFrom("assets/a.js", "b.wasm"), "assets/b.wasm");
  assert.equal(resolveFrom("assets/a.js", "../myco.js"), "myco.js");
  assert.equal(resolveFrom("index.html", "./assets/x.js?v=1"), "assets/x.js");
});

test("a chunk's static imports, dynamic imports and import.meta.url files are told apart", () => {
  const r = chunkReferences("assets/x.js", `import{a as b}from"./y.js";import"./z.js";export{q}from"../w.js";const m=import(\`./lazy.js\`);new URL(\`f.wasm\`,import.meta.url);foo.import("./not.js")`);
  assert.deepEqual(r.statics, ["assets/y.js", "assets/z.js", "w.js"]);
  assert.deepEqual(r.dynamics, ["assets/lazy.js"]);
  assert.deepEqual(r.urls, ["assets/f.wasm"]);
});

test("the page's entries are its module scripts and module preloads, not its icon or inline script", () => {
  assert.deepEqual(htmlEntries("index.html", HTML), ["assets/player-A.js", "assets/shared-B.js"]);
});

test("the static closure follows static imports from the page and myco.js, and stops at dynamic ones", () => {
  const b = goodBuild();
  assert.deepEqual(staticClosure(Object.keys(b), (p) => b[p]), ["assets/engine-C.js", "assets/player-A.js", "assets/shared-B.js", "myco.js"]);
});

test("a build as Vite emits it with the worker settings passes, and its facts name the worker, its starter, glue and module", () => {
  const r = run(goodBuild());
  assert.deepEqual(r.problems, []);
  assert.equal(r.facts.worker, "assets/coreWorker-W1.js");
  assert.deepEqual(r.facts.startedBy, ["assets/engine-C.js"]);
  assert.equal(r.facts.glue, "assets/myco_render-G1.js");
  assert.equal(r.facts.wasm, "assets/myco_render-G2.wasm");
});

test("a build with no worker chunk fails", () => {
  const b = goodBuild();
  delete b["assets/coreWorker-W1.js"];
  assert.match(run(b).problems.join("\n"), /no coreWorker chunk/);
});

test("a worker that names a module the build lacks fails", () => {
  const b = goodBuild();
  delete b["assets/myco_render-G2.wasm"];
  assert.match(run(b).problems.join("\n"), /names assets\/myco_render-G2\.wasm, which the build does not have/);
});

test("a classic (IIFE) worker with its glue inlined and its module found by self.location fails: the glue and module are not the build's files", () => {
  // What the player's build emits without `worker: { format: "es" }` (observed: one 141 KB chunk, both glues inlined).
  const b = goodBuild();
  b["assets/coreWorker-W1.js"] = `(function(){let s=new URL(new URL(\`myco_render-G2.wasm\`,self.location.href).href,\`\`+self.location.href)})()`;
  const problems = run(b).problems.join("\n");
  assert.match(problems, /imports no myco_render glue/);
  assert.match(problems, /locates no myco_render \.wasm/);
});

test("a worker nothing starts fails", () => {
  const b = goodBuild();
  b["assets/engine-C.js"] = `export const t=1;`;
  assert.match(run(b).problems.join("\n"), /nothing starts the worker/);
});

test("a page that imports the core's glue statically fails", () => {
  const b = goodBuild();
  b["assets/shared-B.js"] = `import g from"./myco_render-G1.js";export const a=g;`;
  assert.match(run(b).problems.join("\n"), /the page loads assets\/myco_render-G1\.js, one of the core's files/);
});

test("a chunk loaded at start that names the core's module fails, even without importing it", () => {
  const b = goodBuild();
  b["assets/lazy-D.js"] = `export const x=1;`;
  b["assets/shared-B.js"] = `export const a=()=>new URL(new URL(\`myco_render-G2.wasm\`,import.meta.url).href,import.meta.url);`;
  assert.match(run(b).problems.join("\n"), /assets\/shared-B\.js, which the page loads at start, names myco_render-G2\.wasm/);
});

test("a page that imports the worker's chunk statically fails", () => {
  const b = goodBuild();
  b["assets/player-A.js"] = `import"./coreWorker-W1.js";import"./engine-C.js";`;
  assert.match(run(b).problems.join("\n"), /imports the worker's chunk/);
});

test("serve.mjs's address is read from the line it prints", () => {
  assert.equal(servedAddress("Serving the game at http://127.0.0.1:51234/ (Ctrl+C stops)"), "http://127.0.0.1:51234/");
  assert.equal(servedAddress("Serving at http://127.0.0.1:8080"), "http://127.0.0.1:8080/");
  assert.equal(servedAddress("nothing here"), null);
});

test("content types: .wasm must be application/wasm, the worker's .js a JavaScript type", () => {
  assert.deepEqual(typeProblems([{ path: "assets/a.wasm", status: 200, type: "application/wasm" }, { path: "assets/w.js", status: 200, type: "text/javascript; charset=utf-8" }]), []);
  assert.equal(typeProblems([{ path: "assets/a.wasm", status: 200, type: "application/octet-stream" }]).length, 1);
  assert.equal(typeProblems([{ path: "assets/w.js", status: 200, type: "text/plain" }]).length, 1);
  assert.equal(typeProblems([{ path: "assets/w.js", status: 404, type: "text/plain" }]).length, 1);
});
