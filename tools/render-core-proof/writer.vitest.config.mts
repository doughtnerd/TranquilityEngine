// Proof task P3's stop rule: runs the mesh writer's write-time bench (`src/engine/render/core/meshWriter.bench.ts`)
// as a plain Vitest file, apart from `npm test` (whose include is `*.test.ts`) and from `vitest bench` (`bench/**`).
// The file prints its table with `console.log` and asserts nothing about time (ground rules). Run it on an idle
// machine:
//
//   npx vitest run --config tools/render-core-proof/writer.vitest.config.mts --disable-console-intercept
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { engineTypes, typescriptTranspile } from "../../vite.shared.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

export default defineConfig({
  root,
  // Its own cache: node_modules is shared between worktrees, and a sibling Vitest run clears its cache directory.
  cacheDir: join(tmpdir(), "myco-render-writer-bench-vite"),
  plugins: [typescriptTranspile(), engineTypes()],
  oxc: false,
  test: {
    environment: "node",
    include: ["src/engine/render/core/*.bench.ts"],
    testTimeout: 600_000,
    // One file, one fork: a timing figure must not share the process with a sibling.
    fileParallelism: false,
    pool: "forks",
  },
});
