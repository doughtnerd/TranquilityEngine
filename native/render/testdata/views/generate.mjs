// Writes native/render/testdata/views/vectors.txt: the view rows the engine's planFrame() and cameraView() give for
// the seeded cases of planFrameVectors.ts, which render-plan's test `plan_frame.rs` must equal (task B16).
//
//   node native/render/testdata/views/generate.mjs        (from the repository's root, after `npm install`)
//
// The TypeScript is bundled with the repository's esbuild into one module in memory and run by this Node; nothing is
// written but vectors.txt. Run it again whenever framePlan.ts, visibility/views.ts or the cases change, and commit
// the output with them.
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const result = await build({
  entryPoints: [join(here, "planFrameVectors.ts")],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  target: "node22",
  logLevel: "error",
});
// The bundle is run from a file of its own in the system's temporary folder (a module that large is not a URL), then
// removed.
const dir = mkdtempSync(join(tmpdir(), "myco-views-"));
let text;
try {
  const file = join(dir, "planFrameVectors.mjs");
  writeFileSync(file, result.outputFiles[0].text);
  text = (await import(pathToFileURL(file).href)).vectors();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
writeFileSync(join(here, "vectors.txt"), text);
console.log(`wrote ${join(here, "vectors.txt")}: ${text.split("\n").filter((l) => l.startsWith("case ")).length} cases`);
