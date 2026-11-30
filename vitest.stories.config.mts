// Story tests (ADR 0219): every story in `src/**/*.stories.tsx` runs as a test, its `play` function included, in headless
// Chromium through Vitest's browser mode (Playwright provider), with the editor's Vite settings (`componentViteConfig`:
// tsc through `typescriptTranspile()`, oxc off, the `"myco"` alias, ES-module workers). `npm run test:stories` runs it;
// `npm test` (vitest.config.mts) stays headless under Node and never collects a story.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import { componentViteConfig } from "./vite.shared.ts";

// As in playwright.config.ts: a machine with another Chromium build than this Playwright's (cloud containers ship one in
// /opt/pw-browsers) uses that one when Playwright's own isn't installed; E2E_CHROMIUM picks one.
const chromiumPath = process.env.E2E_CHROMIUM ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);

export default mergeConfig(
  componentViteConfig(),
  defineConfig({
    // A server-side error (a module that fails to transform) is reported in the terminal, and the story that
    // imported it sees the failed import; Vite's error overlay would also cover the page of every story running at that moment, so a story in
    // another file that hit-tests with `elementFromPoint` or presses at a point failed at random under load.
    server: { hmr: { overlay: false } },
    plugins: [storybookTest({ configDir: fileURLToPath(new URL("./.storybook", import.meta.url)) })],
    test: {
      name: "stories",
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
        instances: [{ browser: "chromium" }],
      },
    },
  }),
);
