// The static half of the worker build check (CM2 task W8′): what a built player or an exported web build must hold for
// `Graphics.renderCore.worker` to start the core frame's worker, read from its files alone, with no browser.
//
// - The worker's chunk: one `coreWorker-<hash>.js` (Vite names a `new Worker(new URL("./coreWorker.ts", import.meta.url))`
//   entry after its source), started by a chunk of the page (the `new Worker(new URL(...))` the build wrote).
// - The worker's loader: every file the worker's chunk names, by a static import, a dynamic `import()` or a
//   `new URL(<literal>, import.meta.url)`, exists in the build, relative to the worker's chunk (as `import.meta.url` is
//   resolved in a module worker); among them the GPU build's glue (`myco_render-<hash>.js`) and module
//   (`myco_render-<hash>.wasm`).
// - The page's static closure (the HTML's module scripts and module preloads, `myco.js`, `myco-ui-host.js`, and every
//   chunk they import statically, followed): none of it is the core's file or the worker's chunk, and none of it names the
//   core's glue or module. A page with the switches off fetches exactly that closure, so it fetches nothing of the core.
//
// Everything here is pure: it takes the build's file list and a function that reads a file's text. `checkBuildDir`
// (fs) is the one entry that reads a folder. Tests: node --test tools/render-core-frame/worker-build/buildCheck.test.mjs
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isCoreFile } from "../isolation/lib.mjs";

/** The worker's chunk, by the name Vite gives it: `coreWorker-<hash>.js` (or `coreWorker.js` unhashed), any folder. */
const WORKER_CHUNK = /(?:^|\/)coreWorker(?:[-.][\w-]+)?\.js$/;
/** The GPU build's glue and module (not `_null`, not `_page`): `myco_render-<hash>.js`, `myco_render-<hash>.wasm`. */
const GPU_GLUE = /(?:^|\/)myco_render(?:[-.][\w-]+)?\.js$/;
const GPU_WASM = /(?:^|\/)myco_render(?:[-.][\w-]+)?\.wasm$/;

/** The relative specifiers a chunk names statically: `import x from"./a.js"`, `import"./a.js"`, `export{x}from"./a.js"`. */
const STATIC_IMPORT = /(?:^|[^\w$.])(?:import|export)\s*(?:[^'"`();]*?[\s}*]from\s*)?(["'`])(\.\.?\/[^"'`]+)\1/g;
/** `import("./a.js")` with a literal specifier. */
const DYNAMIC_IMPORT = /(?:^|[^\w$.])import\(\s*(["'`])(\.\.?\/[^"'`]+)\1\s*\)/g;
/** `new URL("<file>", import.meta.url)`: Vite writes the emitted file's name, relative to the chunk, as the literal. */
const META_URL = /new URL\(\s*(["'`])([^"'`$]+)\1\s*,\s*(?:["'`]{2}\s*\+\s*)?import\.meta\.url\s*\)/g;
/** `<script type="module" src>` and `<link rel="modulepreload" href>` in an HTML page. */
const HTML_SCRIPT = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/gi;
const HTML_PRELOAD = /<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+)["']/gi;

const slashed = (p) => p.replace(/\\/g, "/");

/** `spec` (relative, `./` or `../`, or a bare file name) resolved against the folder of `from`, both build paths. */
export function resolveFrom(from, spec) {
  const parts = slashed(from).split("/");
  parts.pop();
  for (const seg of slashed(spec).split(/[?#]/)[0].split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/** Every match's group 2 (or 1) of `re` in `text`. */
function matches(re, text, group = 2) {
  const out = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[group]);
  return out;
}

/**
 * What a chunk names, each resolved to a build path: `statics` (static imports and re-exports), `dynamics` (literal
 * `import()`s) and `urls` (`new URL(<literal>, import.meta.url)`, the way a chunk finds a worker or a wasm module).
 */
export function chunkReferences(path, text) {
  const at = (spec) => resolveFrom(path, spec);
  return {
    statics: [...new Set(matches(STATIC_IMPORT, text).map(at))],
    dynamics: [...new Set(matches(DYNAMIC_IMPORT, text).map(at))],
    urls: [...new Set(matches(META_URL, text).map(at))],
  };
}

/** The module scripts and module preloads of an HTML page, as build paths. */
export function htmlEntries(path, html) {
  return [...new Set([...matches(HTML_SCRIPT, html, 1), ...matches(HTML_PRELOAD, html, 1)].filter((s) => !/^[a-z]+:|^\/\//i.test(s)).map((s) => resolveFrom(path, s)))];
}

/** The page's HTML in a build: `index.html` (an export) or `player.html` (`dist/player/`). */
export function pageOf(files) {
  return files.includes("index.html") ? "index.html" : files.includes("player.html") ? "player.html" : null;
}

/** The chunks the page loads before anything is asked of it: the HTML's entries, `myco.js`, `myco-ui-host.js`, and their static imports, followed. */
export function staticClosure(files, read) {
  const have = new Set(files);
  const page = pageOf(files);
  const roots = [...(page ? htmlEntries(page, read(page)) : []), ...["myco.js", "myco-ui-host.js"].filter((f) => have.has(f))];
  const seen = new Set();
  const queue = roots.filter((f) => have.has(f));
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    if (!f.endsWith(".js")) continue;
    for (const s of chunkReferences(f, read(f)).statics) if (have.has(s) && !seen.has(s)) queue.push(s);
  }
  return [...seen].sort();
}

/**
 * The check. `files`: every file of the build (paths relative to its root, `/`); `read(path)`: a file's text.
 * Returns `{ ok, problems, facts }`: `facts` names the worker's chunk, who starts it, the glue and module it loads, the
 * page's static closure and how many of its chunks there are.
 */
export function checkBuild(files, read) {
  const problems = [];
  const have = new Set(files.map(slashed));
  const list = [...have];
  const facts = { page: pageOf(list), worker: null, startedBy: [], glue: null, wasm: null, workerRefs: [], closure: [] };
  if (!facts.page) problems.push("the build has no index.html or player.html");

  const workers = list.filter((f) => WORKER_CHUNK.test(f));
  if (workers.length === 0) problems.push("no coreWorker chunk: the build did not emit the core frame's worker");
  else if (workers.length > 1) problems.push(`more than one coreWorker chunk: ${workers.join(", ")}`);
  const worker = workers[0] ?? null;
  facts.worker = worker;

  if (worker) {
    const refs = chunkReferences(worker, read(worker));
    const all = [...new Set([...refs.statics, ...refs.dynamics, ...refs.urls])].sort();
    facts.workerRefs = all;
    for (const r of all) if (!have.has(r)) problems.push(`the worker's chunk names ${r}, which the build does not have`);
    facts.glue = refs.dynamics.find((r) => GPU_GLUE.test(r)) ?? refs.statics.find((r) => GPU_GLUE.test(r)) ?? null;
    facts.wasm = refs.urls.find((r) => GPU_WASM.test(r)) ?? null;
    if (!facts.glue) problems.push("the worker's chunk imports no myco_render glue (the core's GPU build)");
    if (!facts.wasm) problems.push("the worker's chunk locates no myco_render .wasm by new URL(..., import.meta.url)");
    facts.startedBy = list.filter((f) => f.endsWith(".js") && f !== worker && chunkReferences(f, read(f)).urls.includes(worker)).sort();
    if (facts.startedBy.length === 0) problems.push(`no chunk of the page locates ${worker} by new URL(..., import.meta.url): nothing starts the worker`);
  }

  facts.closure = staticClosure(list, read);
  const named = [facts.glue, facts.wasm].filter(Boolean).map((p) => p.slice(p.lastIndexOf("/") + 1));
  for (const f of facts.closure) {
    if (isCoreFile(f)) problems.push(`the page loads ${f}, one of the core's files, before anything asks for the core`);
    if (worker && f === worker) problems.push(`the page imports the worker's chunk ${f} statically`);
    if (!f.endsWith(".js") || isCoreFile(f)) continue;
    const text = read(f);
    for (const n of named) if (text.includes(n)) problems.push(`${f}, which the page loads at start, names ${n}`);
  }
  return { ok: problems.length === 0, problems, facts };
}

/** Every file under `dir`, as build paths (relative, `/`). */
export function listBuildFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push(slashed(relative(dir, full)));
    }
  };
  walk(dir);
  return out.sort();
}

/** {@link checkBuild} on the build in folder `dir`. */
export function checkBuildDir(dir) {
  const cache = new Map();
  const read = (p) => {
    if (!cache.has(p)) cache.set(p, readFileSync(join(dir, p), "utf8"));
    return cache.get(p);
  };
  return checkBuild(listBuildFiles(dir), read);
}

/** The address a web build's `serve.mjs` prints when it listens (`Serving the game at http://127.0.0.1:PORT/`), or null. */
export function servedAddress(line) {
  const m = /\bhttps?:\/\/[^\s/]+\/?/.exec(line);
  return m ? (m[0].endsWith("/") ? m[0] : `${m[0]}/`) : null;
}

/** What a module worker and the core's loader need of the server: the content type each file must be sent with. */
export const WANTED_TYPES = [
  { what: "the worker's chunk", test: /\.js$/, type: /^text\/javascript\b|^application\/javascript\b/ },
  { what: "the core's module", test: /\.wasm$/, type: /^application\/wasm$/ },
];

/** Problems with the content types a server sent: `sent` is `[{ path, status, type }]`. */
export function typeProblems(sent) {
  const problems = [];
  for (const s of sent) {
    if (s.status !== 200) {
      problems.push(`${s.path}: HTTP ${s.status}`);
      continue;
    }
    const want = WANTED_TYPES.find((w) => w.test.test(s.path));
    if (want && !want.type.test((s.type ?? "").split(";")[0].trim() || "")) problems.push(`${s.path} (${want.what}) is sent as "${s.type ?? ""}"`);
  }
  return problems;
}
