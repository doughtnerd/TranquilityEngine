// Tests for tools/caseCollisions.mjs (npm run check:filenames). Run: node --test tools/caseCollisions.test.mjs
// (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { caseCollisions } from "./caseCollisions.mjs";

test("files equal ignoring case collide", () => {
  assert.deepEqual(caseCollisions(["src/ui/Panel.tsx", "src/ui/panel.tsx", "src/ui/other.ts"]), [["src/ui/Panel.tsx", "src/ui/panel.tsx"]]);
});

test("files differing only in the extension's case collide", () => {
  assert.deepEqual(caseCollisions(["src/a/foo.ts", "src/a/foo.TS"]), [["src/a/foo.TS", "src/a/foo.ts"]]);
  assert.deepEqual(caseCollisions(["docs/Notes.md", "docs/Notes.MD"]), [["docs/Notes.MD", "docs/Notes.md"]]);
});

test("folders equal ignoring case collide, whatever files they hold", () => {
  assert.deepEqual(caseCollisions(["src/ui/Panels/a.ts", "src/ui/panels/b.ts"]), [["src/ui/Panels/", "src/ui/panels/"]]);
});

test("script files equal ignoring case and extension collide; same-case siblings don't", () => {
  assert.deepEqual(caseCollisions(["src/fx/ambisonicBlock.ts", "src/fx/AmbisonicBlock.tsx"]), [["src/fx/AmbisonicBlock.tsx", "src/fx/ambisonicBlock.ts"]]);
  assert.deepEqual(caseCollisions(["src/wasm/glue.js", "src/wasm/glue.d.ts", "src/memory.ts", "src/memory.mjs", "src/Readme.md", "src/readme.txt"]), []);
});

test("the same name in different folders is fine", () => {
  assert.deepEqual(caseCollisions(["src/a/Panel.tsx", "src/b/panel.tsx"]), []);
});
