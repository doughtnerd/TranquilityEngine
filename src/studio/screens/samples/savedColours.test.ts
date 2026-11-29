// Saved colours: the Sequence Inspector's former list carries over into the shared one (ADR 0517).
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("saved colours", () => {
  it("folds the Sequence Inspector's former list into the shared one, once", async () => {
    const stored = new Map<string, string>([
      ["myco.studio.samples.savedColours", JSON.stringify(["#111111"])],
      ["myco.studio.savedColours", JSON.stringify(["#222222", "#111111", 7])],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
      removeItem: (k: string) => void stored.delete(k),
    });
    const { savedColours } = await import("./samplesState");
    expect(savedColours.value).toEqual(["#111111", "#222222"]);
    expect(stored.has("myco.studio.savedColours")).toBe(false);
    expect(JSON.parse(stored.get("myco.studio.samples.savedColours")!)).toEqual(["#111111", "#222222"]);
  });
});
