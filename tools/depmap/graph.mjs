// The file-level import graph of src/, for the dependency metrics and map (.claude/skills/architecture/SKILL.md).
// Tests, stories, generated code and navigation (frozen) are left out.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, normalize, relative } from "node:path";

// Declared contracts: stable interface modules other domains are meant to depend on. An edge that lands only
// inside one is expected, so it is drawn dashed on the map and left out of colour counts and SDP violations.
// Add a module here when an ADR declares it a contract or port for other domains.
export const CONTRACTS = [
  "engine/ui/draw/", // ADR 0505: what the UI core gives a drawing backend
  "editor/sdk/", // the plugin SDK (myco/editor): plugins are meant to depend on it
  "myco.ts", // the public engine API
  "engine/scene/particleKernelProgram.ts", // ADR 0537: the kernel program format the render executors run
  "engine/wasm/", // ADR 0610: the wasm loading and metering library every core loader imports
  "editor/debugLink/hostLink.ts", // ADR 0617: the host-side link setup the editor and Studio share
];
export const inContract = (rel) => CONTRACTS.some((c) => rel === c || (c.endsWith("/") && rel.startsWith(c)));
export function buildGraph(ROOT = ".") {
const SRC = join(ROOT, "src");
const EXT = [".ts", ".tsx", ".mts", ".mjs", ".js", ".svelte"];
const excluded = { test: 0, story: 0, generated: 0, nav: 0 };
const isNav = (p) => /^(engine\/nav|plugins\/navigation|nav-cli)(\/|$)/.test(p);
const isTest = (p) => /\.(test|spec)\.[a-z]+$/.test(p) || /(^|\/)(tests|__tests__|fixtures|testing)\//.test(p)
  || /(^|\/)(testing|testSetup|testPlugins|testEditorPlugins|testKit|testSupport|testWav)\.[a-z]+$/.test(p) || /(Harness|BenchRig|TestSupport)\.[a-z]+$/.test(p) || /\.soak\.[a-z]+$/.test(p) || /(^|\/)testComponents\//.test(p);
const isStory = (p) => /\.stories\.[a-z]+$/.test(p);
function isGenerated(p, text) {
  // `wasm/` folders hold committed wasm-bindgen glue, except `engine/wasm/`: the hand-written boundary library (ADR 0610).
  if (/\.generated\.[a-z]+$/.test(p) || (/(^|\/)wasm\//.test(p) && !p.startsWith("engine/wasm/")) || /\.d\.ts$/.test(p)) return true;
  const head = text.split("\n").slice(0, 6).join("\n");
  return /@generated|DO NOT EDIT|auto-?generated/i.test(head);
}
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { if (name !== "node_modules") walk(full); continue; }
    if (!EXT.some((e) => name.endsWith(e))) continue;
    const rel = relative(SRC, full).split("\\").join("/");
    const text = readFileSync(full, "utf8");
    if (isNav(rel)) { excluded.nav++; continue; }
    if (isStory(rel)) { excluded.story++; continue; }
    if (isTest(rel)) { excluded.test++; continue; }
    if (isGenerated(rel, text)) { excluded.generated++; continue; }
    files.push({ rel, text });
  }
})(SRC);
const index = new Map(files.map((f, i) => [f.rel, i]));
const ALIAS = { myco: "myco.ts", tranquility: "myco.ts", "myco/editor": "editor/sdk/index.ts" };
function resolve(from, spec) {
  spec = spec.replace(/\?.*$/, "");
  let base;
  if (ALIAS[spec]) base = ALIAS[spec];
  else if (spec.startsWith(".")) base = normalize(join(dirname(from), spec)).split("\\").join("/");
  else return null;
  const cands = [base, ...EXT.map((e) => base + e), ...EXT.map((e) => base.replace(/\.(m?js)$/, "") + e), ...EXT.map((e) => base + "/index" + e)];
  for (const c of cands) if (index.has(c)) return index.get(c);
  return undefined; // resolves to an excluded or non-code file
}
const RE = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;
const edges = new Set();
let typeOnly = 0;
files.forEach((f, i) => {
  const src = f.rel.endsWith(".svelte") ? (f.text.match(/<script[^>]*>([\s\S]*?)<\/script>/g) || []).join("\n") : f.text;
  for (const m of src.matchAll(RE)) {
    const spec = m[1] || m[2] || m[3] || m[4];
    const j = resolve(f.rel, spec);
    if (j == null || j === i) continue;
    edges.add(i * 100000 + j);
  }
});
const lines = files.map((f) => f.text.split("\n").length);
const out = { contracts: CONTRACTS, generated: new Date().toISOString().slice(0, 10), excluded, files: files.map((f) => f.rel), lines,
  edges: [...edges].map((e) => [Math.floor(e / 100000), e % 100000]) };
return out;
}
