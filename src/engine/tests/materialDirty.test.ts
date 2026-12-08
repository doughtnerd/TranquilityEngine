// ADR 0698 §3: making material copies and new passes without Babylon's scene-wide dirty marking
// (`render/babylon/materialDirty.ts`), on Babylon's NullEngine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unmarked } from "../render/babylon/materialDirty";

describe("work without the scene's dirty marking (ADR 0698 §3)", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it("gives back what it made, with marking blocked meanwhile, and leaves it as it was without marking every material", () => {
    const base = new PBRMaterial("base", scene);
    CreateBox("box", {}, scene).material = base;
    const markAll = vi.spyOn(scene, "markAllMaterialsAsDirty");
    const copy = unmarked(scene, () => {
      expect(scene.blockMaterialDirtyMechanism).toBe(true);
      return base.clone("copy");
    });
    expect(copy.name).toBe("copy");
    expect(scene.blockMaterialDirtyMechanism).toBe(false);
    expect(markAll).not.toHaveBeenCalled(); // Babylon's own switch marks every material when turned back on
  });

  it("keeps marking blocked when it already was, and restores it when the work throws", () => {
    scene.blockMaterialDirtyMechanism = true;
    unmarked(scene, () => null);
    expect(scene.blockMaterialDirtyMechanism).toBe(true);
    scene.blockMaterialDirtyMechanism = false;
    expect(() =>
      unmarked(scene, () => {
        throw new Error("failed");
      }),
    ).toThrow("failed");
    expect(scene.blockMaterialDirtyMechanism).toBe(false);
  });
});
