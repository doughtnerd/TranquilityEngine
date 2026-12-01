import { defaultServerConditions } from "vite";
import { configDefaults, defineConfig } from "vitest/config";
import { MYCO_ALIASES, engineTypes, svelteUI, typescriptTranspile } from "./vite.shared.ts";

// Slow suites: audio goldens, audio loopbacks, soaks and whole-sample plays. `npm run test:quick` (`vitest --mode quick`, or
// MYCO_SKIP_SLOW=1) leaves them out, for the checks run while work is in progress (agents, mid-round merges); they run
// once, before a merge to master, when the change can affect them (.claude/skills/architecture/SKILL.md). A mode, not
// only the variable: `VAR=1 cmd` in an npm script fails in Windows' cmd.exe.
const SLOW_TESTS = [
  "src/plugins/audio/runtime/golden/**",
  "src/**/*[Gg]olden*.test.ts",
  "src/**/*[Ll]oopback*.test.ts", // `fooLoopback.test.ts` and `foo.loopback.test.ts`
  "src/**/*.soak.*",
  "src/engine/tests/piratesSample.test.ts",
  "src/engine/tests/piratesHudSteadyFrame.test.ts",
];

export default defineConfig(({ mode }) => ({
  plugins: [svelteUI(), typescriptTranspile(), engineTypes()],
  oxc: false,
  // Sample scripts (ADR 0031) import the engine as "myco", as project scripts do.
  resolve: { alias: MYCO_ALIASES },
  // Svelte picks its client runtime with the custom renderer (ADR 0423) through this condition; in Node it's required,
  // or `svelte/renderer` resolves to its server stub.
  ssr: { resolve: { conditions: ["svelte-custom-renderer", ...defaultServerConditions], externalConditions: ["svelte-custom-renderer"] } },
  test: {
    environment: "node",
    // Headless unit tests only: stories (`*.stories.tsx`) run in a browser through vitest.stories.config.mts (ADR 0219).
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ...(mode === "quick" || process.env.MYCO_SKIP_SLOW === "1" ? SLOW_TESTS : [])],
    // First-party runtime plugins active, as in the player (ADR 0135).
    setupFiles: ["./src/plugins/testSetup.ts"],
    // Svelte goes through Vite (not Node's resolver), so the condition above applies to it.
    server: { deps: { inline: [/[\\/]svelte[\\/]/] } },
    // `npm run bench` (vitest bench): ECS benchmarks, never part of `npm test`.
    benchmark: { include: ["bench/**/*.bench.ts"] },
  },
}));
