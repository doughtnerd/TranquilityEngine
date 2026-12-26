// Writes native/render/testdata/shadows/vectors.txt: the cascades, spot views and point faces Babylon.js's shadow
// generators make for the seeded cases of shadowVectors.ts, which render-plan's test `shadow_vectors.rs` must equal
// (task F8).
//
//   node native/render/testdata/shadows/generate.mjs           writes vectors.txt
//   node native/render/testdata/shadows/generate.mjs --check   fails (exit 1) when vectors.txt is not what Babylon gives now
//
// Run from the repository's root after `npm ci`. The TypeScript is bundled with the repository's esbuild into one
// module in memory and run by this Node; nothing is written but vectors.txt. Run it again whenever the cases, the
// engine's generator settings or Babylon change, and commit the output with them.
import { build } from "esbuild";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const check = process.argv.includes("--check");
const result = await build({
  entryPoints: [join(here, "shadowVectors.ts")],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  target: "node22",
  logLevel: "error",
  // Babylon registers its engines' extensions by side effect: keep every module the bundle reaches.
  ignoreAnnotations: true,
});
const dir = mkdtempSync(join(tmpdir(), "myco-shadows-"));
let text;
try {
  const file = join(dir, "shadowVectors.mjs");
  writeFileSync(file, result.outputFiles[0].text);
  text = (await import(pathToFileURL(file).href)).vectors();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const out = join(here, "vectors.txt");
const lines = (t) => t.split(/\r?\n/).filter((l, i, all) => i < all.length - 1 || l !== "");
if (check) {
  if (!existsSync(out)) {
    console.error(`${out} does not exist: run without --check to write it`);
    process.exit(1);
  }
  const a = lines(readFileSync(out, "utf8")), b = lines(text);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      console.error(`vectors.txt differs from what Babylon gives now at line ${i + 1}:\n  committed ${a[i]?.slice(0, 100)}\n  now       ${b[i]?.slice(0, 100)}`);
      process.exit(1);
    }
  }
  console.log(`${out}: ${a.length} lines, what Babylon gives now`);
} else {
  writeFileSync(out, text);
  console.log(`wrote ${out}: ${text.split("\n").filter((l) => l.endsWith("_case") || / \d+$/.test(l.split(" ").slice(0, 2).join(" ")) && l.includes("_case")).length} cases`);
}
