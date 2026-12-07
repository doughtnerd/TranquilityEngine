// Dev server (ADR 0015): `npm run dev` serves the editor at /editor.html (/ redirects there) and the
// Audio Studio at /studio.html (ADR 0341; root pages are served as they are), with the engine imported
// from src/, and the sample projects at /samples/ (ADR 0031). The editor bundle and the engine library
// have their own configs: vite.editor.config.ts and
// vite.engine.config.ts. Games build from the prebuilt player (vite.player.config.ts, ADR 0041), served
// here at /player/ once built, for the editor's Export.
import { defineConfig } from "vite";
import { engineTypes, playerFiles, rendezvousFile, samples, svelteCheckPath, svelteUI, typescriptTranspile, uiRuntimeFiles, UNWATCHED } from "./vite.shared.ts";
import { rendezvous } from "./src/vite/rendezvousPlugin";
import { dependencyFingerprint } from "./src/vite/dependencyFingerprint";

export default defineConfig({
  plugins: [svelteUI(), svelteCheckPath(), typescriptTranspile(), engineTypes(), samples(), playerFiles(), rendezvousFile(), rendezvous(), uiRuntimeFiles(), dependencyFingerprint(["src", "samples"])],
  // Monaco's language workers (the editor's Code panel, ADR 0030) and the navigation bake worker (ADR 0065)
  // are ES modules; worker bundles get their own plugins, so TypeScript is transpiled there too.
  worker: { format: "es", plugins: () => [typescriptTranspile()] },
  oxc: false,
  // Tauri (src-tauri/) expects a fixed dev port, its own output left on screen, and Rust sources unwatched
  // (UNWATCHED also keeps Rust build output and agent worktrees out of the watcher, which stalled start-up).
  clearScreen: false,
  server: {
    port: 3000,
    strictPort: true,
    watch: { ignored: UNWATCHED },
    // Start-up (ADR 0082): transform the Projects window's and the editor's entries as the server
    // starts, before a window asks for them. Projects first: it is the window shown first.
    warmup: { clientFiles: ["./src/launcher/main.tsx", "./src/editor/main.tsx"] },
  },
  optimizeDeps: {
    // The dependency scanner compiles JSX itself and never sees the `preact/jsx-runtime` import that
    // tsc (typescriptTranspile) adds, so on a cold cache it was found late, re-bundled, and every open
    // page reloaded: both desktop windows started over (ADR 0082).
    include: ["preact/jsx-runtime"],
    // xatlas-wasm (ADR 0690 §2) finds its `xatlas.wasm` beside its own module (`new URL(…, import.meta.url)`); bundled
    // into the dependency cache it would look for it there, so it's served from node_modules as it is.
    exclude: ["xatlas-wasm"],
    // A cache built from older sources lacked modules newer ones import, found late with a reload of every page:
    // `dependencyFingerprint` (plugins, above) rescans when the sources' imports change.
    // svelte2tsx's `path` (ADR 0432), in the bundle of dependencies as in the build.
    rolldownOptions: { plugins: [svelteCheckPath()] },
  },
});
