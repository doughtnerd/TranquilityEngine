// Serves (and builds) the G0 spike kit: `npx vite spikes/g0`, or `node tools/g0-spikes/run.mjs`. Same transpile
// rules as every Myco Vite config (CLAUDE.md): typescriptTranspile() from vite.shared.ts and oxc: false.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { typescriptTranspile } from "../../vite.shared.ts";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [typescriptTranspile()],
  oxc: false,
  base: "./",
  server: { port: Number(process.env.G0_PORT ?? 3794), strictPort: false, host: "localhost", forwardConsole: false },
  build: { outDir: ".build", emptyOutDir: true, target: "esnext" },
});
