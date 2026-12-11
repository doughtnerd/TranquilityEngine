import { describe, expect, it } from "vitest";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { SharedLooks, type LookRecipe, type SharedLookDeps } from "./sharedLooks";

/** A material library whose asset copies record whether textures were still loading when they were made. */
function library() {
  const state = { loading: true, copies: [] as { material: Material; disposed: boolean; texturesLoaded: boolean }[] };
  const materials = {
    loading: () => state.loading,
    copy: (_path: string, name: string) => {
      const made = { material: { name } as unknown as Material, disposed: false, texturesLoaded: !state.loading };
      state.copies.push(made);
      return { material: made.material, dispose: () => (made.disposed = true) };
    },
  };
  const deps = { scene: {}, materials, warnOnce: () => {} } as unknown as SharedLookDeps;
  return { state, deps };
}

const recipe: LookRecipe = {
  asset: "materials/rope.material.json",
  texture: "",
  name: "line:rope",
  missing: { key: "k", message: "m" },
  adapt: () => {},
  configure: () => {},
};

describe("shared looks (ADR 0492)", () => {
  it("copies an asset again once its textures have loaded, so the look draws them", () => {
    const { state, deps } = library();
    const looks = new SharedLooks(deps);
    const look = looks.acquire("rope", recipe);
    expect(look.material).not.toBeNull();
    expect(look.ready).toBe(false); // copied while textures were loading

    looks.refresh("rope");
    expect(state.copies).toHaveLength(1); // still loading: kept

    state.loading = false;
    looks.refresh("rope");
    expect(look.ready).toBe(true);
    expect(state.copies).toHaveLength(2);
    expect(state.copies[0]!.disposed).toBe(true);
    expect(look.material).toBe(state.copies[1]!.material);
    expect(state.copies[1]!.texturesLoaded).toBe(true);

    looks.refresh("rope");
    expect(state.copies).toHaveLength(2); // ready: never copied again
  });

  it("keeps a copy made after loading as it is", () => {
    const { state, deps } = library();
    state.loading = false;
    const looks = new SharedLooks(deps);
    const look = looks.acquire("rope", recipe);
    expect(look.ready).toBe(true);
    looks.refresh("rope");
    expect(state.copies).toHaveLength(1);
  });
});
