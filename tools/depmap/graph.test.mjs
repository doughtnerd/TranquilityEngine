// Tests for tools/depmap/graph.mjs (the dependency metrics and map). Run: node --test tools/depmap/graph.test.mjs
// (or `npm run test:tools`). Each test builds the graph of a small src/ tree in a temporary folder.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildGraph } from "./graph.mjs";

/** The graph of a src/ tree made of `files` (path under src/ → text), as a set of "from -> to" strings. */
function edgesOf(files) {
  const root = mkdtempSync(join(tmpdir(), "depmap-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      const full = join(root, "src", path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
    const g = buildGraph(root);
    return { files: g.files, edges: new Set(g.edges.map(([a, b]) => `${g.files[a]} -> ${g.files[b]}`)) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("an import named only in a comment, a string or a code template is no edge", () => {
  const { edges } = edgesOf({
    "a.ts": '// Load it lazily: import("./b") when the panel opens.\nexport const template = `import { x } from "./c";`;\nexport const s = \'require("./c")\';\n',
    "b.ts": "export const b = 1;\n",
    "c.ts": "export const x = 1;\n",
  });
  assert.deepEqual([...edges], []);
});

test("an import after a comment with a quote in it is still an edge", () => {
  const { edges } = edgesOf({
    "a.ts": '/** The import\'s maths come from the core. */\nimport { Quaternion } from "./math";\nexport const q = Quaternion;\n',
    "math.ts": "export class Quaternion {}\n",
  });
  assert.deepEqual([...edges], ["a.ts -> math.ts"]);
});

test("export * as, import types, dynamic imports and module augmentations are edges", () => {
  const { edges } = edgesOf({
    "index.ts": 'export * as kit from "./kit";\nexport type T = import("./types").T;\nexport const load = () => import("./lazy");\ndeclare module "./surface" { interface Surface { extra: number } }\n',
    "kit.ts": "export const k = 1;\n",
    "types.ts": "export type T = number;\n",
    "lazy.ts": "export const l = 1;\n",
    "surface.ts": "export interface Surface { a: number }\n",
  });
  assert.deepEqual([...edges].sort(), ["index.ts -> kit.ts", "index.ts -> lazy.ts", "index.ts -> surface.ts", "index.ts -> types.ts"]);
});

test("a Svelte component's script imports are edges", () => {
  const { edges } = edgesOf({
    "ui/Hud.svelte": '<script lang="ts">\n  import { score } from "./score";\n</script>\n<p>{score}</p>\n',
    "ui/score.ts": "export const score = 1;\n",
  });
  assert.deepEqual([...edges], ["ui/Hud.svelte -> ui/score.ts"]);
});

test("benchmarks and __fixtures__ folders are left out, as tests are", () => {
  const { files } = edgesOf({
    "core/mixer.ts": "export const m = 1;\n",
    "core/mixer.bench.ts": 'import { m } from "./mixer";\n',
    "core/mixer.test.ts": 'import { m } from "./mixer";\n',
    "core/__fixtures__/scenes.ts": 'import { m } from "../mixer";\n',
  });
  assert.deepEqual(files, ["core/mixer.ts"]);
});
