import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UserConfig } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { dependencyFingerprint } from "./dependencyFingerprint";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "myco-deps-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** The exclude entry the plugin adds for `root`'s `src` folder. */
function marker(root: string): string {
  const plugin = dependencyFingerprint(["src"]);
  const out = (plugin.config as (c: UserConfig) => UserConfig)({ root });
  const exclude = out.optimizeDeps?.exclude ?? [];
  expect(exclude).toHaveLength(1);
  return exclude[0]!;
}

describe("dependencyFingerprint", () => {
  const base = {
    "src/a.ts": `import { Scene } from "some-lib/scene.js";\nimport { b } from "./b";\n`,
    "src/b.ts": `export const b = () => import("./c");\n`,
  };

  it("changes when a source file imports a new package, also behind a lazy import", () => {
    const before = marker(project(base));
    const after = marker(project({ ...base, "src/deep/c.ts": `export const l = () => import("some-lib/layers/layer.js");\n` }));
    expect(after).not.toBe(before);
  });

  it("stays the same for relative imports, Node built-ins, queries, tests and code changes", () => {
    const before = marker(project(base));
    const after = marker(
      project({
        ...base,
        "src/b.ts": `export const b = () => import("./c");\nimport x from "./x.json?raw";\nimport "node:fs";\nexport const more = 1;\n`,
        "src/a.ts": `import { Scene } from "some-lib/scene.js?v=1";\n`,
        "src/a.test.ts": `import { it } from "vitest";\n`,
        "src/tests/e.ts": `import { test } from "@playwright/test";\n`,
      }),
    );
    expect(after).toBe(before);
  });
});
