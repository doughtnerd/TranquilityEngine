import { describe, expect, it } from "vitest";
import { UI_RUNTIME_SPECIFIERS } from "./uiModules";
import { loadUIRuntimeModule } from "../plugins/ui/svelte/runtimeModules";

describe("UI runtime modules", () => {
  // The host's loaders (plugins/ui) and the list compiled UI code may import (here) are kept apart so the dependency
  // points one way (ADR 0511); this is the check the loaders once ran on themselves at load.
  it("the in-memory host loads every specifier compiled UI code may import", async () => {
    for (const s of UI_RUNTIME_SPECIFIERS) {
      const mod = await loadUIRuntimeModule(s).catch((e: unknown) => e);
      expect(mod instanceof Error ? `${s}: ${mod.message}` : s).toBe(s);
    }
  }, 60_000);

  it("refuses a specifier that isn't a UI runtime module", async () => {
    await expect(loadUIRuntimeModule("svelte/server")).rejects.toThrow(`"svelte/server" isn't a UI runtime module.`);
  });
});
