// The live board's pins per project (ADR 0562): each project's pins read from and written back to one store.
import { signal } from "@preact/signals";
import { describe, expect, it } from "vitest";
import { projectPins } from "./mixerPins";

describe("a project's pins", () => {
  it("start from what the store keeps for the project", () => {
    const store = signal<Record<string, string[]>>({ "/games/a": ["Music"] });
    expect(projectPins(store, "/games/a").pins.value).toEqual(["Music"]);
    expect(projectPins(store, "/games/b").pins.value).toEqual([]);
  });

  it("write back under the project's key, keeping other projects' pins", () => {
    const store = signal<Record<string, string[]>>({ "/games/a": ["Music"] });
    const { pins, stop } = projectPins(store, "/games/b");
    expect(store.value).toEqual({ "/games/a": ["Music"] }); // none yet: nothing written
    pins.value = ["SFX", "Dialogue"];
    expect(store.value).toEqual({ "/games/a": ["Music"], "/games/b": ["SFX", "Dialogue"] });
    pins.value = [];
    expect(store.value["/games/b"]).toEqual([]); // unpinning everything is kept
    stop();
    pins.value = ["Ambience"];
    expect(store.value["/games/b"]).toEqual([]);
  });
});
