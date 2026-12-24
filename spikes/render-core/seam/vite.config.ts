// The seam proof's own dev server (run.mjs starts and stops it): the repository's sources served as the dev server
// serves them (tsc through `typescriptTranspile`, oxc off, ADR 0015), on a port of its own and with a dependency
// cache of its own, so it never meets a dev server somebody else is running.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { typescriptTranspile, UNWATCHED } from "../../../vite.shared.ts";

export default defineConfig({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  plugins: [typescriptTranspile()],
  oxc: false,
  clearScreen: false,
  cacheDir: "node_modules/.vite-seam-proof",
  server: { strictPort: true, watch: { ignored: UNWATCHED } },
  // Only this page: the repository's other pages need plugins this server does not load.
  optimizeDeps: { entries: ["spikes/render-core/seam/index.html"] },
});
