// Splits the baseline's CPU profiles (raw/*-profile.cpuprofile, written by `run.mjs --profile`) by who owns the code:
// node spikes/render-core/baseline/profile-split.mjs. Self time per frame of the measured frames (900 a run).
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const RAW = join(dirname(fileURLToPath(import.meta.url)), "raw"), FRAMES = 900;
const group = (fn, url) => {
  if (fn === "(idle)") return "idle";
  if (fn === "(garbage collector)") return "GC";
  if (fn === "(program)") return "browser";
  if (!url) return "native calls (WebGPU, DOM)";
  const u = url.replace(/\\/g, "/");
  if (u.includes("@babylonjs")) return "Babylon";
  if (u.includes("src/engine/render/babylon/")) return "engine: Babylon adapter (render/babylon)";
  if (u.includes("src/engine/render/")) return "engine: render, renderer-neutral";
  if (u.includes("src/engine/")) return "engine: other (ECS, scripts host, physics, audio)";
  if (u.includes("src/plugins/")) return "plugins";
  if (u.includes("samples/") || u.includes("/scripts/")) return "the sample's scripts";
  return "other";
};
const rows = {}, files = readdirSync(RAW).filter((f) => f.endsWith("-profile.cpuprofile")).sort();
for (const f of files) {
  const p = JSON.parse(readFileSync(join(RAW, f), "utf8")), self = new Map(), byId = new Map(p.nodes.map((n) => [n.id, n]));
  for (let i = 0; i < p.samples.length; i++) self.set(p.samples[i], (self.get(p.samples[i]) ?? 0) + (p.timeDeltas[i] ?? 0));
  const g = {};
  for (const [id, us] of self) { const n = byId.get(id).callFrame, k = group(n.functionName, n.url); g[k] = (g[k] ?? 0) + us / 1000 / FRAMES; }
  rows[f.replace("-profile.cpuprofile", "")] = g;
}
const keys = [...new Set(Object.values(rows).flatMap((g) => Object.keys(g)))].sort((a, b) => (rows[Object.keys(rows)[0]][b] ?? 0) - (rows[Object.keys(rows)[0]][a] ?? 0));
console.log(`| ms a frame (self) | ${Object.keys(rows).join(" | ")} |\n|---|${Object.keys(rows).map(() => "---:").join("|")}|`);
for (const k of keys) console.log(`| ${k} | ${Object.values(rows).map((g) => (g[k] ?? 0).toFixed(2)).join(" | ")} |`);
console.log(`| **all but idle** | ${Object.values(rows).map((g) => Object.entries(g).reduce((t, [k, v]) => t + (k === "idle" ? 0 : v), 0).toFixed(2)).join(" | ")} |`);
