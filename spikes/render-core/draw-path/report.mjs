// node report.mjs [results.json]: markdown tables from results.json
import { readFileSync } from "node:fs";
const r = JSON.parse(readFileSync(process.argv[2] ?? new URL("./results.json", import.meta.url)));
const f = (x, d = 3) => (x === undefined ? "" : x.toFixed(d));
const impls = [...new Set([...r.browser, ...r.native].map((x) => x.impl))];
const rows = [...r.browser, ...r.native];
const modes = ["per-draw", "indirect", "bundle", "instanced"];
for (const mode of modes) {
  const ids = [...new Set(rows.filter((x) => x.mode === mode).map((x) => x.n))].sort((a, b) => a - b);
  console.log(`\n### ${mode} (ms per frame, encode start to submit return; pooled over ${r.meta.runs} runs x ${r.meta.frames} frames)\n`);
  console.log("| draws | impl | p50 | p99 | p99.9 | max | run p50 range |\n|---|---|---|---|---|---|---|");
  for (const n of ids) for (const i of impls) {
    const x = rows.find((y) => y.mode === mode && y.n === n && y.impl === i); if (!x) continue;
    console.log(`| ${n || "100,000 inst / 50 draws"} | ${i} | ${f(x.p50)} | ${f(x.p99)} | ${f(x.p999)} | ${f(x.max, 2)} | ${f(Math.min(...x.runP50))}-${f(Math.max(...x.runP50))} |`);
  }
}
console.log("\n### bundle record time, once (ms, median)\n\n| draws | " + impls.join(" | ") + " |\n|---|" + impls.map(() => "---").join("|") + "|");
for (const n of [...new Set(rows.filter((x) => x.mode === "bundle").map((x) => x.n))].sort((a, b) => a - b))
  console.log(`| ${n} | ` + impls.map((i) => f(rows.find((y) => y.mode === "bundle" && y.n === n && y.impl === i)?.prepareMs, 2)).join(" | ") + " |");
console.log("\n### correctness (bgra8 readback of the offscreen frame, 1280x720)\n\n| draws | mode | lit px | js/wgpu/websys hash equal | wgpu vs js max diff | websys vs js max diff | native vs js (max diff, bytes differing) |\n|---|---|---|---|---|---|---|");
for (const v of Array.isArray(r.verify) ? r.verify : []) {
  const h = Object.values(v.hashes);
  console.log(`| ${v.n || "inst"} | ${["per-draw", "instanced", "indirect", "bundle"][v.mode]} | ${v.litPixels} | ${h.every((x) => x === h[0])} | ${v.wgpu_vs_js?.maxChannelDiff} | ${v.websys_vs_js?.maxChannelDiff} | ${v.native_vs_js ? `${v.native_vs_js.maxChannelDiff}, ${v.native_vs_js.differingBytes}` : "n/a"} |`);
}
