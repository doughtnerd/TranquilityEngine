// The adapter's and Babylon's self time by source file, from the same profiles profile-split.mjs reads:
// node spikes/render-core/baseline/profile-files.mjs [adapter|babylon] [rows]. ms a frame (self), 900 frames a run.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const RAW = join(dirname(fileURLToPath(import.meta.url)), "raw"), FRAMES = 900;
const which = process.argv[2] ?? "adapter", top = Number(process.argv[3] ?? 25);
const key = (url) => {
  const u = (url ?? "").replace(/\\/g, "/");
  if (which === "adapter") { const i = u.indexOf("src/engine/render/babylon/"); return i < 0 ? null : u.slice(i + 26).replace(/\?.*$/, ""); }
  const i = u.indexOf("@babylonjs/core/"); return i < 0 ? null : u.slice(i + 16).replace(/\?.*$/, "");
};
const names = readdirSync(RAW).filter((f) => f.endsWith("-profile.cpuprofile")).sort(), cols = {};
for (const f of names) {
  const p = JSON.parse(readFileSync(join(RAW, f), "utf8")), byId = new Map(p.nodes.map((n) => [n.id, n])), g = {};
  for (let i = 0; i < p.samples.length; i++) { const k = key(byId.get(p.samples[i]).callFrame.url); if (k) g[k] = (g[k] ?? 0) + (p.timeDeltas[i] ?? 0) / 1000 / FRAMES; }
  cols[f.replace("-profile.cpuprofile", "")] = g;
}
const c = Object.keys(cols), total = (k) => c.reduce((t, n) => t + (cols[n][k] ?? 0), 0);
const files = [...new Set(c.flatMap((n) => Object.keys(cols[n])))].sort((a, b) => total(b) - total(a));
console.log(`| ${which} file, ms a frame (self) | ${c.join(" | ")} |\n|---|${c.map(() => "---:").join("|")}|`);
for (const k of files.slice(0, top)) console.log(`| ${k} | ${c.map((n) => (cols[n][k] ?? 0).toFixed(2)).join(" | ")} |`);
console.log(`| the other ${Math.max(0, files.length - top)} files | ${c.map((n) => files.slice(top).reduce((t, k) => t + (cols[n][k] ?? 0), 0).toFixed(2)).join(" | ")} |`);
console.log(`| **total** | ${c.map((n) => files.reduce((t, k) => t + (cols[n][k] ?? 0), 0).toFixed(2)).join(" | ")} |`);
