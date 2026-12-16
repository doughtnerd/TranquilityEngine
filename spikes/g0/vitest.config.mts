// Unit tests of the kit's pure helpers (statistics, report formatting, the seeded generator):
// `npx vitest run --config spikes/g0/vitest.config.mts`. Same transpile rules as every Myco Vite config (CLAUDE.md).
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { typescriptTranspile } from "../../vite.shared.ts";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [typescriptTranspile()],
  oxc: false,
  test: { environment: "node", include: ["lib/**/*.test.ts"] },
});
