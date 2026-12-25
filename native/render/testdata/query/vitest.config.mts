// Runs the live queries' vector writer (`query.vectors.ts` beside this file, ADR 0827 task B10) as a plain Vitest file,
// apart from `npm test` (whose include is `src/**/*.test.ts`). It checks the committed vectors against what the real
// TypeScript computes now, and writes them with `MYCO_WRITE_VECTORS=1`:
//
//   npx vitest run --config native/render/testdata/query/vitest.config.mts
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { MYCO_ALIASES, engineTypes, typescriptTranspile } from "../../../../vite.shared.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

export default defineConfig({
  root,
  // Its own cache: node_modules is shared between worktrees, and a sibling Vitest run clears its cache directory.
  cacheDir: join(tmpdir(), "myco-render-query-vectors-vite"),
  plugins: [typescriptTranspile(), engineTypes()],
  oxc: false,
  resolve: { alias: MYCO_ALIASES },
  test: {
    environment: "node",
    include: ["native/render/testdata/query/*.vectors.ts"],
    setupFiles: ["./src/plugins/testSetup.ts"],
    testTimeout: 120_000,
  },
});
